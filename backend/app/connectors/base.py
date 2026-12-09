"""Connector contract.

To add a connector:
  1. Write pure `parse_*` functions that turn the provider's payloads into NormalizedItem / NormalizedEvent.
  2. Implement a client that reads its secrets from the Connection vault blob.
  3. Register read sync in app/sync.py and (if it can send) an executor in app/executors.py.
  4. Add fixtures + tests under backend/tests.
"""
from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from .. import vault
from ..models import Connection


def secrets_of(conn: Connection) -> dict[str, Any]:
    if not conn.secrets_enc:
        return {}
    return vault.unseal_json(conn.secrets_enc, aad=conn.id.encode())


def store_secrets(db: Session, conn: Connection, secrets: dict[str, Any]) -> None:
    if not conn.id:
        db.flush()
    conn.secrets_enc = vault.seal_json(secrets, aad=conn.id.encode())
    db.flush()


class ConnectorError(Exception):
    pass
