from __future__ import annotations

import datetime as dt
import os
from zoneinfo import ZoneInfo

os.environ.update(ENV="test", DATABASE_URL="sqlite://", DEMO_MODE="false", LLM_PROVIDER="scripted",
                  OWNER_EMAIL="alex@acme.example", OWNER_NAME="Alex Rivera", OWNER_TIMEZONE="Asia/Manila",
                  FRONTEND_URL="http://localhost:3000", BASE_URL="http://localhost:8000",
                  WHATSAPP_APP_SECRET="wa-test-secret", WHATSAPP_VERIFY_TOKEN="wa-verify", GOOGLE_WEBHOOK_TOKEN="goog-token")
for key in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "REDIS_URL", "ELEVENLABS_API_KEY", "OPENAI_API_KEY", "DEEPGRAM_API_KEY"):
    os.environ.pop(key, None)

import httpx  # noqa: E402
import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import text  # noqa: E402

from app import db as dbmod  # noqa: E402
from app import demo, mail, models, security, weather  # noqa: E402
from app.config import get_settings  # noqa: E402
from app.jarvis import llm  # noqa: E402

TZ = ZoneInfo("Asia/Manila")
ORIGIN = {"Origin": "http://localhost:3000"}


PG_URL = os.environ.get("TEST_DATABASE_URL")  # optional: run the suite on PostgreSQL + pgvector (CI does)
_pg_ready = False


def _fresh_database() -> None:
    global _pg_ready
    if not PG_URL:
        dbmod.set_engine(dbmod.make_engine("sqlite://"))
        dbmod.init_db()
        return
    if not _pg_ready:
        dbmod.set_engine(dbmod.make_engine(PG_URL))
        dbmod.init_db()  # applies the Alembic migrations
        _pg_ready = True
    tables = ", ".join(f'"{t.name}"' for t in models.Base.metadata.sorted_tables)
    with dbmod.get_engine().begin() as c:
        c.execute(text(f"TRUNCATE {tables} RESTART IDENTITY CASCADE"))


def _no_network(request: httpx.Request) -> httpx.Response:
    pytest.fail(f"a test tried to reach {request.url.host}")


class _NoMailServer:
    def __init__(self, host: str, *a, **kw) -> None:
        pytest.fail(f"a test tried to reach the mail server {host}")


@pytest.fixture(autouse=True)
def _fresh(monkeypatch):
    """Every test gets an empty database, default settings and the offline model."""
    _fresh_database()
    s = get_settings()
    monkeypatch.setattr(s, "demo_mode", False)
    llm.set_provider(None)
    security.limiter.reset()
    # No test reaches the real weather service: one that needs an answer serves a recorded one.
    weather.forget()
    monkeypatch.setattr(weather, "_client", lambda: httpx.Client(transport=httpx.MockTransport(_no_network)))
    # Nor a real mail server: a test that sends mail uses the `mailbox` fixture in test_mail.py.
    monkeypatch.setattr(mail.smtplib, "SMTP", _NoMailServer)
    monkeypatch.setattr(mail.smtplib, "SMTP_SSL", _NoMailServer)
    monkeypatch.setattr(s, "smtp_url", None)
    models.set_clock_offset(dt.timedelta(0))
    yield
    if not PG_URL:
        dbmod.set_engine(None)


@pytest.fixture
def now() -> dt.datetime:
    """A Wednesday morning, 08:45 local."""
    return dt.datetime(2026, 12, 9, 8, 45, tzinfo=TZ).astimezone(dt.UTC)


@pytest.fixture
def db():
    s = dbmod.new_session()
    yield s
    s.close()


@pytest.fixture
def owner(db) -> models.Owner:
    return security.ensure_owner(db)


@pytest.fixture
def demo_mode(monkeypatch):
    monkeypatch.setattr(get_settings(), "demo_mode", True)


@pytest.fixture
def seeded(db, owner, now, demo_mode) -> models.Owner:
    """The synthetic demo world, with the clock frozen at `now`."""
    models.set_clock_offset(now - dt.datetime.now(dt.UTC))
    demo.seed_all(db, owner, now)
    db.commit()
    return owner


class Api(TestClient):
    """Test client that behaves like the web app: same-origin header plus the CSRF token."""

    csrf: str = ""

    def request(self, method, url, **kw):  # type: ignore[override]
        headers = {**ORIGIN, **(kw.pop("headers", None) or {})}
        if self.csrf and method.upper() in security.UNSAFE:
            headers.setdefault("X-CSRF-Token", self.csrf)
        return super().request(method, url, headers=headers, **kw)

    def login(self, db, owner) -> Api:
        token, sess = security.create_session(db, owner, "pytest")
        db.commit()
        self.cookies.set(security.SESSION_COOKIE, token)
        self.csrf = security.csrf_token(sess)
        return self


@pytest.fixture
def anon() -> Api:
    from app.main import app

    return Api(app)


@pytest.fixture
def api(db, owner) -> Api:
    from app.main import app

    return Api(app).login(db, owner)
