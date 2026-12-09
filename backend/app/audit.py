"""Append-only audit trail. Each row carries the SHA-256 of the previous row, so tampering is detectable."""
from __future__ import annotations

import hashlib
import json
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from .models import AuditLog, utcnow
from .redact import redact_obj


def _clip(obj: Any, limit: int = 400) -> Any:
    if isinstance(obj, str):
        return obj if len(obj) <= limit else obj[:limit] + "…"
    if isinstance(obj, dict):
        return {k: _clip(v, limit) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_clip(v, limit) for v in obj[:25]]
    return obj


def _digest(prev: str, row: AuditLog) -> str:
    body = json.dumps(
        [prev, row.owner_id, row.ts.isoformat(), row.actor, row.kind, row.name, row.detail, row.action_id],
        sort_keys=True,
        default=str,
    )
    return hashlib.sha256(body.encode()).hexdigest()


def record(
    db: Session,
    owner_id: str,
    actor: str,
    kind: str,
    name: str,
    detail: dict[str, Any] | None = None,
    action_id: str | None = None,
) -> AuditLog:
    last = db.execute(
        select(AuditLog.hash).where(AuditLog.owner_id == owner_id).order_by(AuditLog.id.desc()).limit(1)
    ).scalar()
    row = AuditLog(
        owner_id=owner_id,
        ts=utcnow(),
        actor=actor,
        kind=kind,
        name=name,
        detail=_clip(redact_obj(detail or {})),
        action_id=action_id,
        prev_hash=last or "",
    )
    row.hash = _digest(row.prev_hash, row)
    db.add(row)
    db.flush()
    return row


def verify_chain(db: Session, owner_id: str) -> bool:
    prev = ""
    for row in db.execute(select(AuditLog).where(AuditLog.owner_id == owner_id).order_by(AuditLog.id)).scalars():
        if row.prev_hash != prev or row.hash != _digest(prev, row):
            return False
        prev = row.hash
    return True
