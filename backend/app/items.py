"""Normalization target shared by every connector, plus ingestion into the unified inbox."""
from __future__ import annotations

import datetime as dt
from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import vault
from .config import get_settings
from .models import ActivityEvent, CalendarEvent, Connection, Contact, Item, ItemBody, Owner, utcnow
from .timeutil import tz_of
from .triage import embed, triage


@dataclass
class NormalizedItem:
    source: str  # gmail | whatsapp | sms
    external_id: str
    thread_id: str
    sender: str
    received_at: dt.datetime
    sender_name: str = ""
    recipients: list[str] = field(default_factory=list)
    subject: str = ""
    body: str = ""
    direction: str = "in"
    labels: list[str] = field(default_factory=list)


@dataclass
class NormalizedEvent:
    external_id: str
    title: str
    start: dt.datetime
    end: dt.datetime
    all_day: bool = False
    location: str = ""
    organizer: str = ""
    attendees: list[dict] = field(default_factory=list)
    is_organizer: bool = False
    response_status: str = "accepted"
    status: str = "confirmed"


def tier_for(db: Session, owner: Owner, address: str) -> str:
    address = (address or "").lower()
    c = db.execute(select(Contact).where(Contact.owner_id == owner.id, Contact.address == address)).scalar()
    if c:
        return c.tier
    if "@" in address and address.split("@")[1] == owner.email.split("@")[1] and not owner.email.endswith(
        ("@gmail.com", "@example.com")
    ):
        return "team"
    return "other"


def read_body(db: Session, item: Item) -> str:
    if not item.body_ref:
        return ""
    body = db.get(ItemBody, item.body_ref)
    if body is None:
        return ""
    return vault.unseal(body.ciphertext, aad=item.id.encode()).decode()


def ingest_items(
    db: Session, owner: Owner, conn: Connection | None, items: list[NormalizedItem], now: dt.datetime | None = None,
    new_only: bool = False,
) -> list[Item]:
    """Store normalized messages. Idempotent on (source, external_id). Returns the stored rows in time order
    (with new_only: just the ones this call created, e.g. to ignore webhook redeliveries)."""
    now = now or utcnow()
    tz = tz_of(owner)
    retention = dt.timedelta(days=int(owner.pref("retention_days") or get_settings().retention_days))
    out: list[Item] = []
    for n in sorted(items, key=lambda x: x.received_at):
        existing = db.execute(
            select(Item).where(Item.owner_id == owner.id, Item.source == n.source, Item.external_id == n.external_id)
        ).scalar()
        if existing:
            if not new_only:
                out.append(existing)
            continue
        sender = n.sender.lower()
        tier = tier_for(db, owner, sender if n.direction == "in" else (n.recipients[0] if n.recipients else ""))
        t = triage(
            subject=n.subject, body=n.body, sender=sender, tier=tier, direction=n.direction,
            labels=n.labels, received_at=n.received_at, now=now, tz=tz,
        )
        item = Item(
            owner_id=owner.id, connection_id=conn.id if conn else None, source=n.source,
            external_id=n.external_id, thread_id=n.thread_id, direction=n.direction, sender=sender,
            sender_name=n.sender_name, recipients=[r.lower() for r in n.recipients], contact_tier=tier,
            received_at=n.received_at, subject=n.subject[:500],
            preview=" ".join(n.body.split())[:280], labels=n.labels,
            embedding=embed(f"{n.subject} {n.sender_name} {n.body[:2000]}"),
            status="read" if n.direction == "out" else "new", **t,
        )
        db.add(item)
        db.flush()
        if n.body:
            body = ItemBody(
                owner_id=owner.id, item_id=item.id,
                ciphertext=vault.seal(n.body.encode(), aad=item.id.encode()),
                expires_at=n.received_at + retention if n.received_at + retention > now else now + retention,
            )
            db.add(body)
            db.flush()
            item.body_ref = body.id
        if n.direction == "out":
            _mark_thread_replied(db, owner, item)
        out.append(item)
    db.flush()
    return out


def _mark_thread_replied(db: Session, owner: Owner, sent: Item) -> None:
    """An outbound message answers earlier inbound messages in the thread; record reply latency (metadata only)."""
    pending = db.execute(
        select(Item).where(
            Item.owner_id == owner.id, Item.thread_id == sent.thread_id, Item.source == sent.source,
            Item.direction == "in", Item.replied_at.is_(None), Item.received_at <= sent.received_at,
        ).order_by(Item.received_at)
    ).scalars().all()
    for i, it in enumerate(pending):
        it.replied_at = sent.received_at
        it.needs_reply = False
        if it.status in ("new", "read"):
            it.status = "replied"
        if i == len(pending) - 1:  # latency measured from the latest unanswered inbound message
            db.add(ActivityEvent(
                owner_id=owner.id, ts=sent.received_at, kind="reply_sent",
                props={"source": it.source, "tier": it.contact_tier,
                       "latency_s": int((sent.received_at - it.received_at).total_seconds())},
            ))


def upsert_events(db: Session, owner: Owner, conn: Connection | None, events: list[NormalizedEvent]) -> list[CalendarEvent]:
    out = []
    for n in events:
        ev = db.execute(
            select(CalendarEvent).where(CalendarEvent.owner_id == owner.id, CalendarEvent.external_id == n.external_id)
        ).scalar()
        if ev is None:
            ev = CalendarEvent(owner_id=owner.id, connection_id=conn.id if conn else None, external_id=n.external_id)
            db.add(ev)
        ev.title, ev.start, ev.end, ev.all_day = n.title[:500], n.start, n.end, n.all_day
        ev.location, ev.organizer, ev.attendees = n.location[:500], n.organizer, n.attendees
        ev.is_organizer, ev.response_status, ev.status = n.is_organizer, n.response_status, n.status
        out.append(ev)
    db.flush()
    return out


def item_dict(it: Item) -> dict:
    from .timeutil import iso

    return {
        "id": it.id, "source": it.source, "thread_id": it.thread_id, "direction": it.direction,
        "sender": it.sender, "sender_name": it.sender_name or it.sender, "contact_tier": it.contact_tier,
        "received_at": iso(it.received_at), "subject": it.subject, "preview": it.preview,
        "recipients": it.recipients or [], "body_ref": it.body_ref, "urgency_score": it.urgency_score, "needs_reply": it.needs_reply,
        "suggested_action": it.suggested_action, "status": it.status, "important": it.important,
        "deadline_at": iso(it.deadline_at), "labels": [x for x in (it.labels or []) if x in ("call", "missed")],
    }


def event_dict(ev: CalendarEvent) -> dict:
    from .timeutil import iso

    return {
        "id": ev.id, "title": ev.title, "start": iso(ev.start), "end": iso(ev.end), "all_day": ev.all_day,
        "location": ev.location, "organizer": ev.organizer, "attendees": ev.attendees,
        "is_organizer": ev.is_organizer, "response_status": ev.response_status, "status": ev.status,
    }
