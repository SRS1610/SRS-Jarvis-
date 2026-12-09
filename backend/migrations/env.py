"""Alembic environment. Uses the application's own engine settings and metadata."""
from __future__ import annotations

from logging.config import fileConfig

from alembic import context

from app import models
from app.config import get_settings
from app.db import make_engine

config = context.config
shared = config.attributes.get("connection")  # set when the app applies migrations at start-up (app.db.migrate)
if config.config_file_name is not None and shared is None:
    fileConfig(config.config_file_name, disable_existing_loggers=False)

target_metadata = models.Base.metadata


def run_migrations_offline() -> None:
    context.configure(url=get_settings().database_url, target_metadata=target_metadata, literal_binds=True,
                      dialect_opts={"paramstyle": "named"})
    with context.begin_transaction():
        context.run_migrations()


def _run(connection) -> None:
    context.configure(connection=connection, target_metadata=target_metadata, compare_type=True,
                      render_as_batch=connection.dialect.name == "sqlite")
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    if shared is not None:
        _run(shared)
        return
    with make_engine(get_settings().database_url).connect() as connection:
        _run(connection)


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
