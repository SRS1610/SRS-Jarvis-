"""Read sync for every connector, revocation and data purge."""
from __future__ import annotations

import datetime as dt
import logging
from typing import Any

from sqlalchemy import and_, delete, or_, select, update
from sqlalchemy.orm import Session

from . import audit
from .actions import CHANNEL, _rowcount
from .config import get_settings
from .connectors.base import ConnectorError
from .items import ingest_items, read_body, upsert_events
from .models import CalendarEvent, Connection, Item, ItemBody, Owner, PendingAction, utcnow
from .redact import redact

log = logging.getLogger("jarvis.sync")
SOURCES = {"google": ["gmail"], "imap": ["gmail"], "whatsapp": ["whatsapp"], "twilio_sms": ["sms"], "telnyx_sms": ["sms"]}
CHANNELS = {"google": {"email", "calendar"}, "imap": {"email"}, "whatsapp": {"whatsapp"}, "twilio_sms": {"sms"}, "telnyx_sms": {"sms"}}
PURGE_DEADLINE = dt.timedelta(hours=24)


def refine_triage(db: Session, owner: Owner, items: list[Item], limit: int = 25) -> int:
    """Second opinion from the fast model on new inbound mail. Text is redacted first; the heuristic
    result stays when the model is unavailable."""
    from .jarvis.llm import classify_item

    n = 0
    for it in [i for i in items if i.direction == "in" and i.suggested_action != "archive" and "call" not in (i.labels or [])][:limit]:
        r = classify_item(subject=redact(it.subject), body=redact(read_body(db, it) or it.preview),
                          sender=it.sender_name or it.sender, tier=it.contact_tier, source=it.source)
        if r is None:
            break
        it.needs_reply = r.needs_reply
        it.suggested_action = r.suggested_action
        it.urgency_score = round(min(1.0, 0.5 * it.urgency_score + 0.5 * r.urgency), 3)
        n += 1
    return n


def sync_connection(db: Session, owner: Owner, conn: Connection, now: dt.datetime | None = None) -> dict[str, Any]:
    now = now or utcnow()
    if conn.status != "connected":
        return {"skipped": conn.status}
    result: dict[str, Any] = {"items": 0, "events": 0}
    try:
        if (conn.sync_state or {}).get("demo") or get_settings().demo_mode:
            pass  # synthetic data is loaded when the demo connection is created
        elif conn.provider == "google":
            from .connectors.google import GoogleClient

            client = GoogleClient(db, conn)
            fresh = ingest_items(db, owner, conn, client.sync_gmail(), now=now, new_only=True)
            events = upsert_events(db, owner, conn, client.sync_calendar())
            result.update(items=len(fresh), events=len(events), refined=refine_triage(db, owner, fresh))
        elif conn.provider == "imap":
            from .connectors.base import secrets_of
            from .connectors.imap import ImapClient

            got, state = ImapClient(secrets_of(conn)).sync(dict(conn.sync_state or {}), now)
            fresh = ingest_items(db, owner, conn, got, now=now, new_only=True)
            conn.sync_state = state
            result.update(items=len(fresh), refined=refine_triage(db, owner, fresh))
        # WhatsApp and SMS arrive by webhook; there is nothing to poll.
        conn.last_sync_at, conn.last_error = now, None
    except ConnectorError as e:
        db.rollback()
        conn = db.get(Connection, conn.id) or conn
        conn.last_error = str(e)[:500]
        result["error"] = conn.last_error
        log.warning("sync failed for %s: %s", conn.provider, e)
    db.commit()
    return result


def purge_connection_data(db: Session, owner: Owner, conn: Connection, now: dt.datetime | None = None) -> dict[str, int]:
    """Delete everything that was synced through this connection, and nothing from the owner's other accounts.
    When it was the last account of its kind, messages that belong to no account (sent in demo mode before
    accounts were told apart) go too, and so do proposals that could only have been sent through it."""
    now = now or utcnow()
    sources = SOURCES.get(conn.provider, [])
    others = db.execute(select(Connection).where(
        Connection.owner_id == owner.id, Connection.id != conn.id, Connection.status == "connected",
        Connection.provider.in_([p for p, src in SOURCES.items() if set(src) & set(sources)]))).scalars().all()
    mine = Item.connection_id == conn.id
    if not others:
        mine = or_(mine, and_(Item.connection_id.is_(None), Item.source.in_(sources)))
    item_ids = [i for (i,) in db.execute(select(Item.id).where(Item.owner_id == owner.id, mine))]
    counts = {"items": len(item_ids), "events": 0, "actions_cancelled": 0}
    ours = CalendarEvent.connection_id == conn.id
    if conn.provider == "google" and not [o for o in others if o.provider == "google"]:
        ours = or_(ours, CalendarEvent.connection_id.is_(None))
    event_ids = {e for (e,) in db.execute(select(CalendarEvent.id).where(CalendarEvent.owner_id == owner.id, ours))}
    channels = CHANNELS.get(conn.provider, set())
    gone = set(item_ids)
    for a in db.execute(select(PendingAction).where(
            PendingAction.owner_id == owner.id, PendingAction.status == "pending")).scalars():
        if CHANNEL[a.type] not in channels:
            continue
        p = a.payload or {}
        through_this = (p.get("from_account") == conn.id or p.get("in_reply_to_item_id") in gone
                        or p.get("event_id") in event_ids)
        sole = not [o for o in others if CHANNEL[a.type] in CHANNELS.get(o.provider, set())]
        if through_this or sole:
            a.status, a.decided_at, a.error = "cancelled", now, "Connection revoked"
            counts["actions_cancelled"] += 1
    if event_ids:
        counts["events"] = _rowcount(db.execute(delete(CalendarEvent).where(CalendarEvent.id.in_(event_ids))))
    if item_ids:
        db.execute(delete(ItemBody).where(ItemBody.item_id.in_(item_ids)))
        db.execute(delete(Item).where(Item.id.in_(item_ids)))
    conn.purged_at, conn.sync_state = now, {}
    audit.record(db, owner.id, "system", "data", "connection_purged", {"provider": conn.provider, **counts})
    db.flush()
    return counts


def revoke_connection(db: Session, owner: Owner, conn: Connection, now: dt.datetime | None = None) -> Connection:
    """Tokens are destroyed immediately; synced data is deleted right away and, should that fail,
    retried by the worker until it is gone (deadline: 24 hours)."""
    now = now or utcnow()
    if conn.provider == "google" and conn.secrets_enc and not get_settings().demo_mode:
        try:
            from .connectors.google import GoogleClient

            GoogleClient(db, conn).revoke()
        except Exception:  # noqa: BLE001 - local deletion must proceed even if Google is unreachable
            log.warning("could not revoke the Google grant remotely; deleting tokens locally")
    conn.secrets_enc, conn.status, conn.revoked_at = None, "revoked", now
    conn.purge_after, conn.scopes = now + PURGE_DEADLINE, []
    audit.record(db, owner.id, "owner", "connection", "revoked", {"provider": conn.provider})
    db.commit()
    try:
        purge_connection_data(db, owner, conn, now)
        db.commit()
    except Exception:  # noqa: BLE001
        db.rollback()
        log.exception("purge failed; the worker will retry")
    return conn


def purge_pending(db: Session, owner: Owner, now: dt.datetime | None = None) -> int:
    """Worker safety net for revocations whose purge did not complete."""
    n = 0
    for conn in db.execute(select(Connection).where(
            Connection.owner_id == owner.id, Connection.revoked_at.is_not(None), Connection.purged_at.is_(None))).scalars():
        purge_connection_data(db, owner, conn, now)
        n += 1
    db.commit()
    return n


def purge_expired_bodies(db: Session, owner: Owner, now: dt.datetime | None = None) -> int:
    """Retention: message bodies are deleted after the configured number of days; metadata stays."""
    now = now or utcnow()
    ids = [(b, i) for b, i in db.execute(select(ItemBody.id, ItemBody.item_id).where(
        ItemBody.owner_id == owner.id, ItemBody.expires_at <= now))]
    if not ids:
        return 0
    db.execute(update(Item).where(Item.id.in_([i for _, i in ids])).values(body_ref=None, preview="(expired)"))
    db.execute(delete(ItemBody).where(ItemBody.id.in_([b for b, _ in ids])))
    audit.record(db, owner.id, "system", "data", "retention_purge", {"bodies": len(ids)})
    db.commit()
    return len(ids)
