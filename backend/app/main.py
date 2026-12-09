"""Jarvis API entry point: `uvicorn app.main:app`."""
from __future__ import annotations

import datetime as dt
import logging
import threading
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from .actions import ActionError
from .config import get_settings
from .db import init_db
from .models import set_clock_offset
from .observability import RequestLogMiddleware, setup_logging, setup_tracing
from .routes import auth, chat, connections, inbox, insights, plan
from .security import SecurityMiddleware
from .timeutil import parse_hm

log = logging.getLogger("jarvis")


def apply_demo_clock() -> None:
    """DEMO only: start the application clock at DEMO_CLOCK (local time) so a full day lies ahead."""
    s = get_settings()
    if not (s.demo_mode and s.demo_clock):
        return
    tz = ZoneInfo(s.owner_timezone)
    real = dt.datetime.now(tz)
    set_clock_offset(dt.datetime.combine(real.date(), parse_hm(s.demo_clock), tzinfo=tz) - real)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    s = get_settings()
    init_db()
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
    app = FastAPI(title="Jarvis API", version="0.1.0", lifespan=lifespan, docs_url=None, redoc_url=None,
                  openapi_url=None if s.is_prod else "/openapi.json")
    app.add_middleware(SecurityMiddleware)
    app.add_middleware(RequestLogMiddleware)
    for module in (auth, connections, inbox, plan, chat, insights):
        app.include_router(module.router)

    @app.exception_handler(ActionError)
    async def action_error(_: Request, e: ActionError) -> JSONResponse:
        return JSONResponse({"detail": e.message, "code": e.code, **e.extra}, status_code=e.status)

    @app.get("/health")
    def health() -> dict[str, Any]:
        from .jarvis.llm import get_provider

        return {"ok": True, "demo_mode": s.demo_mode, "llm": get_provider().name}

    setup_tracing(app)
    return app


app = create_app()
