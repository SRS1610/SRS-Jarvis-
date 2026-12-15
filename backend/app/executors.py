"""Executors run a confirmed action against the real provider (or the demo sandbox).

Only actions.confirm() calls execute(). In DEMO_MODE nothing ever reaches a real service.
"""
from __future__ import annotations

import datetime as dt
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from .actions import ActionError, connection_for, sending_connection
from .config import get_settings
from .connectors.base import secrets_of
from .items import NormalizedEvent, NormalizedItem, ingest_items, upsert_events
from .models import CalendarEvent, Connection, Item, Owner, PendingAction, uid
from .timeutil import parse_iso


def execute(db: Session, owner: Owner, a: PendingAction, p: dict[str, Any], now: dt.datetime) -> dict[str, Any]:
    demo = get_settings().demo_mode
    handler = _DEMO[a.type] if demo else _REAL[a.type]
    result = handler(db, owner, p, now)
    if p.get("in_reply_to_item_id"):
        src = db.get(Item, p["in_reply_to_item_id"])
        if src and src.owner_id == owner.id and src.status in ("new", "read"):
            src.status, src.needs_reply, src.replied_at = "replied", False, now
    return {"mode": "demo" if demo else "live", **result}


def _reply_context(db: Session, owner: Owner, p: dict[str, Any]) -> Item | None:
    item = db.get(Item, p["in_reply_to_item_id"]) if p.get("in_reply_to_item_id") else None
    return item if item and item.owner_id == owner.id else None


# ------------------------------------------------------------------ demo sandbox
def _demo_message(source: str, type_: str):
    def run(db: Session, owner: Owner, p: dict[str, Any], now: dt.datetime) -> dict[str, Any]:
        src = _reply_context(db, owner, p)
        conn = sending_connection(db, owner, type_, p)
        to = p["to"] if isinstance(p["to"], list) else [p["to"]]
        t = p.get("template")
        body = p.get("body") or (f"[template: {t['name']}]" if t else "")
        ext = f"demo-out-{uid()}"
        ingest_items(db, owner, conn, [NormalizedItem(
            source=source, external_id=ext, thread_id=src.thread_id if src else f"{source}:{to[0]}",
            sender=owner.email, sender_name=owner.name, recipients=to, received_at=now,
            subject=p.get("subject", ""), body=body, direction="out",
        )], now=now)
        return {"message_id": ext, "delivered_to": to, **({"from": conn.account_label} if conn else {})}

    return run


def _demo_create(db: Session, owner: Owner, p: dict[str, Any], now: dt.datetime) -> dict[str, Any]:
    ext = f"demo-ev-{uid()}"
    upsert_events(db, owner, None, [NormalizedEvent(
        external_id=ext, title=p["title"], start=parse_iso(p["start"]), end=parse_iso(p["end"]),
        location=p.get("location") or "", organizer=owner.email, is_organizer=True,
        attendees=[{"email": a, "name": "", "response": "needsAction"} for a in p.get("attendees", [])],
    )])
    return {"event_id": ext}


def _demo_move(db: Session, owner: Owner, p: dict[str, Any], now: dt.datetime) -> dict[str, Any]:
    ev = db.get(CalendarEvent, p["event_id"])
    assert ev is not None
    ev.start, ev.end = parse_iso(p["new_start"]), parse_iso(p["new_end"])
    return {"event_id": ev.id}


def _demo_decline(db: Session, owner: Owner, p: dict[str, Any], now: dt.datetime) -> dict[str, Any]:
    ev = db.get(CalendarEvent, p["event_id"])
    assert ev is not None
    ev.response_status = "declined"
    return {"event_id": ev.id}


_DEMO = {
    "send_email": _demo_message("gmail", "send_email"), "send_whatsapp": _demo_message("whatsapp", "send_whatsapp"),
    "send_sms": _demo_message("sms", "send_sms"),
    "create_event": _demo_create, "move_event": _demo_move, "decline_event": _demo_decline,
}


# ------------------------------------------------------------------------- live
def _google(db: Session, owner: Owner, conn: Connection | None = None):
    """A Google client for this account, or for the first Google account connected."""
    from .connectors.google import GoogleClient

    conn = conn if conn is not None and conn.status == "connected" else connection_for(db, owner, "google")
    if conn is None:
        raise ActionError("not_connected", "Google is not connected.")
    return GoogleClient(db, conn)


def _sender(db: Session, owner: Owner, type_: str, p: dict[str, Any]) -> Connection:
    conn = sending_connection(db, owner, type_, p)
    if conn is None:
        what = {"send_email": "Email", "send_whatsapp": "WhatsApp Business", "send_sms": "SMS"}[type_]
        raise ActionError("not_connected", "The account this would be sent from is no longer connected."
                          if p.get("from_account") else f"{what} is not connected.")
    return conn


def _send_email(db: Session, owner: Owner, p: dict[str, Any], now: dt.datetime) -> dict[str, Any]:
    src = _reply_context(db, owner, p)
    mid = next((label[4:] for label in (src.labels if src else []) if label.startswith("mid:")), None)
    conn = _sender(db, owner, "send_email", p)
    if conn.provider == "imap":
        from .connectors.imap import ImapClient

        sent = ImapClient(secrets_of(conn)).send(p["to"], p["subject"], p["body"], p.get("cc"), in_reply_to=mid)
        address = conn.account_label
        ingest_items(db, owner, conn, [NormalizedItem(
            source="gmail", external_id=f"imap-out:{sent}", thread_id=src.thread_id if src else f"imap:{sent}",
            sender=address, sender_name=owner.name, recipients=[*p["to"], *p.get("cc", [])], received_at=now,
            subject=p["subject"], body=p["body"], direction="out", labels=[f"mid:{sent}"],
        )], now=now)
        return {"message_id": sent, "delivered_to": p["to"], "from": address}
    res = _google(db, owner, conn).send_email(
        p["to"], p["subject"], p["body"], p.get("cc"),
        thread_id=src.thread_id if src and src.source == "gmail" and src.connection_id == conn.id else None,
        in_reply_to=mid,
    )
    return {"message_id": res.get("id"), "delivered_to": p["to"], **({"from": conn.account_label} if conn.account_label else {})}


def _send_whatsapp(db: Session, owner: Owner, p: dict[str, Any], now: dt.datetime) -> dict[str, Any]:
    from .connectors.whatsapp import WhatsAppClient

    conn = _sender(db, owner, "send_whatsapp", p)
    client = WhatsAppClient(secrets_of(conn))
    if p.get("template"):
        t = p["template"]
        res = client.send_template(p["to"], t["name"], t.get("language", "en"), t.get("params", []))
    else:
        res = client.send_text(p["to"], p["body"])
    mid = (res.get("messages") or [{}])[0].get("id") or f"wa-out-{uid()}"
    ingest_items(db, owner, conn, [NormalizedItem(
        source="whatsapp", external_id=mid, thread_id=f"wa:{p['to']}", sender=owner.email, sender_name=owner.name,
        recipients=[p["to"]], received_at=now, body=p.get("body") or f"[template: {p['template']['name']}]", direction="out",
    )], now=now)
    return {"message_id": mid, "delivered_to": [p["to"]]}


def _send_sms(db: Session, owner: Owner, p: dict[str, Any], now: dt.datetime) -> dict[str, Any]:
    conn = _sender(db, owner, "send_sms", p)
    if conn.provider == "telnyx_sms":
        from .connectors.telnyx_sms import TelnyxClient

        res = TelnyxClient(secrets_of(conn)).send_sms(p["to"], p["body"])
        mid = (res.get("data") or {}).get("id") or f"sms-out-{uid()}"
    else:
        from .connectors.twilio_sms import TwilioClient

        res = TwilioClient(secrets_of(conn)).send_sms(p["to"], p["body"])
        mid = res.get("sid") or f"sms-out-{uid()}"
    ingest_items(db, owner, conn, [NormalizedItem(
        source="sms", external_id=mid, thread_id=f"sms:{p['to']}", sender=owner.email, sender_name=owner.name,
        recipients=[p["to"]], received_at=now, body=p["body"], direction="out",
    )], now=now)
    return {"message_id": mid, "delivered_to": [p["to"]]}


def _create_event(db: Session, owner: Owner, p: dict[str, Any], now: dt.datetime) -> dict[str, Any]:
    from .connectors.google import parse_calendar_event

    client = _google(db, owner)
    raw = client.create_event(p)
    ev = parse_calendar_event(raw, owner.email)
    if ev:
        upsert_events(db, owner, client.conn, [ev])
    return {"event_id": raw.get("id")}


def _ext(db: Session, event_id: str) -> CalendarEvent:
    ev = db.execute(select(CalendarEvent).where(CalendarEvent.id == event_id)).scalar()
    if ev is None:
        raise ActionError("event_not_found", "That calendar event no longer exists.")
    return ev


def _conn_of(db: Session, ev: CalendarEvent) -> Connection | None:
    """The Google account whose calendar the event was read from: changes go back to that calendar."""
    return db.get(Connection, ev.connection_id) if ev.connection_id else None


def _move_event(db: Session, owner: Owner, p: dict[str, Any], now: dt.datetime) -> dict[str, Any]:
    ev = _ext(db, p["event_id"])
    _google(db, owner, _conn_of(db, ev)).move_event(ev.external_id, p["new_start"], p["new_end"])
    ev.start, ev.end = parse_iso(p["new_start"]), parse_iso(p["new_end"])
    return {"event_id": ev.id}


def _decline_event(db: Session, owner: Owner, p: dict[str, Any], now: dt.datetime) -> dict[str, Any]:
    ev = _ext(db, p["event_id"])
    _google(db, owner, _conn_of(db, ev)).decline_event(ev.external_id, p.get("message"))
    ev.response_status = "declined"
    return {"event_id": ev.id}


_REAL = {
    "send_email": _send_email, "send_whatsapp": _send_whatsapp, "send_sms": _send_sms,
    "create_event": _create_event, "move_event": _move_event, "decline_event": _decline_event,
}
