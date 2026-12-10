from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager

from sqlalchemy import create_engine, event, select, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from .config import get_settings

_engine: Engine | None = None
_Session: sessionmaker[Session] | None = None


def make_engine(url: str) -> Engine:
    if url.startswith("sqlite"):
        kwargs: dict = {"connect_args": {"check_same_thread": False}}
        if ":memory:" in url or url == "sqlite://":
            kwargs["poolclass"] = StaticPool
        eng = create_engine(url, **kwargs)

        @event.listens_for(eng, "connect")
        def _fk(dbapi_conn, _):  # pragma: no cover - trivial
            dbapi_conn.execute("PRAGMA foreign_keys=ON")

        return eng
    if url.startswith("postgresql://"):
        url = url.replace("postgresql://", "postgresql+psycopg://", 1)
    return create_engine(url, pool_pre_ping=True)


def get_engine() -> Engine:
    global _engine, _Session
    if _engine is None:
        _engine = make_engine(get_settings().database_url)
        _Session = sessionmaker(_engine, expire_on_commit=False)
    return _engine


def set_engine(engine: Engine | None) -> None:
    global _engine, _Session
    _engine = engine
    _Session = sessionmaker(engine, expire_on_commit=False) if engine is not None else None


def lock_owner(db: Session, owner_id: str) -> None:
    """Make the rest of this transaction the only one rewriting the owner's derived data.

    The API and the worker can both recompute a day's figures or build the day's plan: the nightly
    job, "Run the analysis now", the demo seed, the morning brief, a plan asked for in the app. On
    PostgreSQL two of them at once would both delete, both insert, and one would fail on a unique
    key (or two plans would each propose the same fix). The owner's row lock, held until the
    transaction ends, makes them take turns. SQLite allows one writer at a time anyway and has no
    row locks; there this is a plain read.
    """
    from .models import Owner

    db.execute(select(Owner.id).where(Owner.id == owner_id).with_for_update())


def init_db() -> None:
    """SQLite (demo, dev, tests): create the tables directly. PostgreSQL: apply the Alembic migrations."""
    from . import models

    eng = get_engine()
    if eng.dialect.name == "postgresql":
        migrate()
    else:
        models.Base.metadata.create_all(eng)


MIGRATION_LOCK = 727274  # arbitrary advisory-lock key


def migrate() -> None:
    """`alembic upgrade head`, serialised with an advisory lock so the API, worker and scheduler can start together."""
    from pathlib import Path

    from alembic import command
    from alembic.config import Config

    root = Path(__file__).resolve().parent.parent
    cfg = Config(str(root / "alembic.ini"))
    cfg.set_main_option("script_location", str(root / "migrations"))
    with get_engine().connect() as conn:
        conn.execute(text("SELECT pg_advisory_lock(:k)"), {"k": MIGRATION_LOCK})
        try:
            cfg.attributes["connection"] = conn
            command.upgrade(cfg, "head")
            conn.commit()
        finally:
            conn.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": MIGRATION_LOCK})
            conn.commit()


def new_session() -> Session:
    """A session the caller closes itself (streaming responses outlive request-scoped dependencies)."""
    get_engine()
    assert _Session is not None
    return _Session()


def get_db() -> Iterator[Session]:
    get_engine()
    assert _Session is not None
    db = _Session()
    try:
        yield db
    finally:
        db.close()


@contextmanager
def session_scope() -> Iterator[Session]:
    get_engine()
    assert _Session is not None
    db = _Session()
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
