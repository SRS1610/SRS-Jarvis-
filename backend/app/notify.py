"""Notifications. During quiet hours Jarvis never speaks unprompted: the notification is text only."""
from __future__ import annotations

import datetime as dt

from sqlalchemy.orm import Session

from .models import Notification, Owner, utcnow
from .timeutil import in_quiet_hours, iso


def notify(db: Session, owner: Owner, kind: str, title: str, body: str = "", now: dt.datetime | None = None,
           speak: bool = True) -> Notification:
    now = now or utcnow()
    n = Notification(owner_id=owner.id, ts=now, kind=kind, title=title[:200], body=body,
                     speak=speak and not in_quiet_hours(owner, now))
    db.add(n)
    db.flush()
    return n


def notification_dict(n: Notification) -> dict:
    return {"id": n.id, "ts": iso(n.ts), "kind": n.kind, "title": n.title, "body": n.body, "speak": n.speak,
            "read": n.read_at is not None}
