"""Argus API entry point: `uvicorn app.main:app`."""
from __future__ import annotations

import logging
import threading
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from .actions import ActionError
from .config import get_settings
from .db import init_db
from .observability import RequestLogMiddleware, setup_logging, setup_tracing
from .routes import auth, chat, connections, face, inbox, insights, plan, weather
from .security import SecurityMiddleware
from .timeutil import apply_demo_clock

log = logging.getLogger("jarvis")


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    s = get_settings()
    init_db()
    from .db import session_scope
    from .security import ensure_owner

    with session_scope() as db:
        ensure_owner(db)  # the first owner, from OWNER_EMAIL, if there is no account yet
    apply_demo_clock()
    stop = threading.Event()
    if s.run_scheduler and not s.redis_url and s.env != "test":
        from .jobs import run_scheduler

        threading.Thread(target=run_scheduler, args=(stop,), daemon=True, name="jarvis-scheduler").start()
        log.info("in-process scheduler started (no REDIS_URL)")
    yield
    stop.set()


def create_app() -> FastAPI:
    s = get_settings()
    setup_logging()
    app = FastAPI(title="Argus API", version="0.1.0", lifespan=lifespan, docs_url=None, redoc_url=None,
                  openapi_url=None if s.is_prod else "/openapi.json")
    app.add_middleware(SecurityMiddleware)
    app.add_middleware(RequestLogMiddleware)
    for module in (auth, connections, inbox, plan, chat, insights, weather, face):
        app.include_router(module.router)

    @app.exception_handler(ActionError)
    async def action_error(_: Request, e: ActionError) -> JSONResponse:
        return JSONResponse({"detail": e.message, "code": e.code, **e.extra}, status_code=e.status)

    @app.get("/health")
    def health() -> dict[str, Any]:
        from . import mail
        from .jarvis.llm import get_provider
        from .routes.auth import google_sign_in_available

        return {"ok": True, "demo_mode": s.demo_mode, "google_sign_in": google_sign_in_available(),
                "email": mail.configured(), "llm": get_provider().name}

    setup_tracing(app)
    return app


app = create_app()
