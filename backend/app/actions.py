"""Pending actions: the only path by which Argus can cause a side effect.

propose()  -> stores a PENDING card. Nothing leaves the system.
confirm()  -> owner-initiated. Re-validates the payload against current state, records the
              confirmation in the audit log, then (and only then) executes.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import re
from typing import Any

from pydantic import BaseModel, EmailStr, Field, ValidationError, model_validator
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from . import audit
from .models import CalendarEvent, Connection, Item, Owner, PendingAction, utcnow
from .timeutil import fmt_local, iso, parse_iso

E164 = r"^\+[1-9]\d{6,14}$"
ACTION_TYPES = ("send_email", "send_whatsapp", "send_sms", "create_event", "move_event", "decline_event")
CHANNEL = {
    "send_email": "email", "send_whatsapp": "whatsapp", "send_sms": "sms",
    "create_event": "calendar", "move_event": "calendar", "decline_event": "calendar",
}


class ActionError(Exception):
    def __init__(self, code: str, message: str, status: int = 409, extra: dict[str, Any] | None = None):
        super().__init__(message)
        self.code, self.message, self.status, self.extra = code, message, status, extra or {}


class _Strict(BaseModel):
    model_config = {"extra": "forbid", "str_strip_whitespace": True}


class SendEmail(_Strict):
    to: list[EmailStr] = Field(min_length=1, max_length=20)
    cc: list[EmailStr] = Field(default_factory=list, max_length=20)
    subject: str = Field(min_length=1, max_length=300)
    body: str = Field(min_length=1, max_length=20000)
    in_reply_to_item_id: str | None = None
    from_account: str | None = Field(default=None, max_length=32)  # a connection id; default: see sending_connection


class WaTemplate(_Strict):
    name: str = Field(min_length=1, max_length=100)
    language: str = "en"
    params: list[str] = Field(default_factory=list, max_length=10)


class SendWhatsApp(_Strict):
    to: str = Field(pattern=E164)
    body: str | None = Field(default=None, max_length=4096)
    template: WaTemplate | None = None
    in_reply_to_item_id: str | None = None
    from_account: str | None = Field(default=None, max_length=32)

    @model_validator(mode="after")
    def _one(self):
        if not self.body and not self.template:
            raise ValueError("either body or template is required")
        return self


class SendSms(_Strict):
    to: str = Field(pattern=E164)
    body: str = Field(min_length=1, max_length=1600)
    in_reply_to_item_id: str | None = None


class _Timed(_Strict):
    def _check(self, start: str, end: str) -> None:
        try:
            s, e = parse_iso(start), parse_iso(end)
        except ValueError as exc:
            raise ValueError("start/end must be ISO-8601 datetimes") from exc
        if e <= s:
            raise ValueError("end must be after start")
        if e - s > dt.timedelta(hours=24):
            raise ValueError("event longer than 24h")


class CreateEvent(_Timed):
    title: str = Field(min_length=1, max_length=300)
    start: str
    end: str
    attendees: list[EmailStr] = Field(default_factory=list, max_length=50)
    location: str | None = Field(default=None, max_length=300)
    description: str | None = Field(default=None, max_length=5000)

    @model_validator(mode="after")
    def _t(self):
        self._check(self.start, self.end)
        return self


class MoveEvent(_Timed):
    event_id: str
    new_start: str
    new_end: str

    @model_validator(mode="after")
    def _t(self):
        self._check(self.new_start, self.new_end)
        return self


class DeclineEvent(_Strict):
    event_id: str
    message: str | None = Field(default=None, max_length=500)


SCHEMAS: dict[str, type[BaseModel]] = {
    "send_email": SendEmail, "send_whatsapp": SendWhatsApp, "send_sms": SendSms,
    "create_event": CreateEvent, "move_event": MoveEvent, "decline_event": DeclineEvent,
}


def validate_payload(type_: str, payload: dict[str, Any]) -> dict[str, Any]:
    if type_ not in SCHEMAS:
        raise ActionError("unknown_type", f"Unknown action type '{type_}'", 422)
    try:
        return SCHEMAS[type_].model_validate(payload).model_dump(mode="json", exclude_none=True)
    except ValidationError as e:
        msg = "; ".join(f"{'.'.join(str(x) for x in err['loc'])}: {err['msg']}" for err in e.errors())
        raise ActionError("invalid_payload", msg, 422) from e


def _event(db: Session, owner: Owner, event_id: str) -> CalendarEvent:
    ev = db.get(CalendarEvent, event_id)
    if ev is None or ev.owner_id != owner.id or ev.status == "cancelled":
        raise ActionError("event_not_found", "That calendar event no longer exists.", 409)
    return ev


def check_state(db: Session, owner: Owner, type_: str, p: dict[str, Any], now: dt.datetime) -> None:
    """Validation against live state. Runs at proposal time and again at confirmation time."""
    if type_ in ("move_event", "decline_event"):
        ev = _event(db, owner, p["event_id"])
        if ev.end <= now:
            raise ActionError("event_past", "That event has already ended.")
        if type_ == "move_event" and parse_iso(p["new_start"]) <= now:
            raise ActionError("in_past", "The new time is in the past.")
    if type_ in SENDERS and p.get("from_account") and sending_connection(db, owner, type_, p) is None:
        raise ActionError("not_connected", "The account this would be sent from is no longer connected.")
    if type_ == "create_event" and parse_iso(p["end"]) <= now:
        raise ActionError("in_past", "That time is in the past.")
    if type_ == "send_whatsapp" and not p.get("template"):
        from .connectors.whatsapp import window_open

        last = db.execute(
            select(Item.received_at).where(
                Item.owner_id == owner.id, Item.source == "whatsapp", Item.direction == "in", Item.sender == p["to"]
            ).order_by(Item.received_at.desc()).limit(1)
        ).scalar()
        if not window_open(last, now):
            raise ActionError(
                "wa_window_closed",
                "WhatsApp's 24-hour customer-service window is closed for this contact. "
                "Edit the action to use an approved message template.",
            )


def _from(db: Session, owner: Owner, type_: str, p: dict[str, Any]) -> dict[str, Any]:
    """Which account a message leaves from, shown only when the owner has more than one that could send it."""
    if len(connections_for(db, owner, *SENDERS[type_])) < 2:
        return {}
    conn = sending_connection(db, owner, type_, p)
    return {"from": conn.account_label, "from_account": conn.id} if conn else {}


def build_preview(db: Session, owner: Owner, type_: str, p: dict[str, Any]) -> dict[str, Any]:
    if type_ == "send_email":
        return {"channel": "email", "title": "Send email", "to": p["to"] + p.get("cc", []),
                "subject": p["subject"], "body": p["body"], **_from(db, owner, type_, p)}
    if type_ == "send_whatsapp":
        t = p.get("template") or {}
        body = p.get("body") or f"[template: {t.get('name', '')}] " + ", ".join(t.get("params", []))
        return {"channel": "whatsapp", "title": "Send WhatsApp message", "to": [p["to"]], "body": body,
                **_from(db, owner, type_, p)}
    if type_ == "send_sms":
        return {"channel": "sms", "title": "Send SMS", "to": [p["to"]], "body": p["body"]}
    if type_ == "create_event":
        s, e = parse_iso(p["start"]), parse_iso(p["end"])
        return {"channel": "calendar", "title": "Create calendar event", "to": p.get("attendees", []),
                "subject": p["title"], "body": f"{fmt_local(owner, s)}–{fmt_local(owner, e)} on {_local_date(owner, s)}",
                "start": iso(s), "end": iso(e)}
    ev = db.get(CalendarEvent, p["event_id"])
    title = ev.title if ev else "(event)"
    others = [a["email"] for a in (ev.attendees if ev else []) if a.get("email") and a["email"] != owner.email]
    if type_ == "move_event":
        s, e = parse_iso(p["new_start"]), parse_iso(p["new_end"])
        was = f"{fmt_local(owner, ev.start)}–{fmt_local(owner, ev.end)}" if ev else "?"
        return {"channel": "calendar", "title": "Move calendar event", "to": others, "subject": title,
                "body": f"From {was} to {fmt_local(owner, s)}–{fmt_local(owner, e)} on {_local_date(owner, s)}",
                "start": iso(s), "end": iso(e)}
    return {"channel": "calendar", "title": "Decline invitation", "to": [ev.organizer] if ev and ev.organizer else others,
            "subject": title, "body": p.get("message") or "Decline without a note."}


def _local_date(owner: Owner, d: dt.datetime) -> str:
    from .timeutil import tz_of

    return d.astimezone(tz_of(owner)).strftime("%a %d %b")


def action_dict(a: PendingAction) -> dict[str, Any]:
    return {
        "id": a.id, "type": a.type, "payload": a.payload, "preview": a.preview, "status": a.status,
        "channel": CHANNEL[a.type], "created_by": a.created_by, "derived_from_external": a.derived_from_external,
        "needs_extra_ack": a.needs_extra_ack,
        "reason": a.reason, "created_at": iso(a.created_at), "decided_at": iso(a.decided_at),
        "executed_at": iso(a.executed_at), "result": a.result, "error": a.error,
    }


def propose(
    db: Session, owner: Owner, type_: str, payload: dict[str, Any], *, created_by: str = "jarvis",
    derived_from_external: bool = False, reason: str = "", conversation_id: str | None = None,
    now: dt.datetime | None = None,
) -> PendingAction:
    now = now or utcnow()
    clean = validate_payload(type_, payload)
    if type_ != "send_whatsapp":  # the WhatsApp 24h window is checked at confirmation time
        check_state(db, owner, type_, clean, now)
    key = hashlib.sha256(json.dumps([type_, clean], sort_keys=True).encode()).hexdigest()
    dup = db.execute(
        select(PendingAction).where(
            PendingAction.owner_id == owner.id, PendingAction.dedupe_key == key, PendingAction.status == "pending"
        )
    ).scalar()
    if dup:
        return dup
    a = PendingAction(
        owner_id=owner.id, type=type_, payload=clean, preview=build_preview(db, owner, type_, clean),
        created_by=created_by, derived_from_external=derived_from_external,
        needs_extra_ack=derived_from_external and _new_recipient(db, owner, type_, clean), reason=reason[:500],
        dedupe_key=key, conversation_id=conversation_id, created_at=now,
    )
    db.add(a)
    db.flush()
    audit.record(db, owner.id, created_by if created_by == "jarvis" else "system", "action_proposed", type_,
                 {"payload": clean, "derived_from_external": derived_from_external}, a.id)
    return a


def _new_recipient(db: Session, owner: Owner, type_: str, p: dict[str, Any]) -> bool:
    """Prompt-injection tripwire: an outbound message proposed after Argus read third-party content, addressed
    to anyone other than the person being replied to, needs an explicit extra acknowledgement."""
    if type_ not in ("send_email", "send_whatsapp", "send_sms"):
        return False
    to = p["to"] if isinstance(p["to"], list) else [p["to"]]
    recipients = {r.lower() for r in [*to, *p.get("cc", [])]}
    src = db.get(Item, p["in_reply_to_item_id"]) if p.get("in_reply_to_item_id") else None
    if src is None or src.owner_id != owner.id:
        return True
    return recipients != {src.sender.lower()}


def _rowcount(result: Any) -> int:
    return int(getattr(result, "rowcount", 0) or 0)


def _get(db: Session, owner: Owner, action_id: str) -> PendingAction:
    a = db.get(PendingAction, action_id)
    if a is None or a.owner_id != owner.id:
        raise ActionError("not_found", "Action not found", 404)
    return a


def edit(db: Session, owner: Owner, action_id: str, payload: dict[str, Any]) -> PendingAction:
    a = _get(db, owner, action_id)
    if a.status != "pending":
        raise ActionError("not_pending", f"Action is already {a.status}.")
    clean = validate_payload(a.type, payload)
    a.payload, a.preview = clean, build_preview(db, owner, a.type, clean)
    a.needs_extra_ack = a.derived_from_external and _new_recipient(db, owner, a.type, clean)
    a.dedupe_key = hashlib.sha256(json.dumps([a.type, clean], sort_keys=True).encode()).hexdigest()
    audit.record(db, owner.id, "owner", "action_edited", a.type, {"payload": clean}, a.id)
    return a


def withdraw_replaced(db: Session, owner: Owner, keep: PendingAction, event_ids: list[str], now: dt.datetime) -> None:
    """A newer planner fix for a calendar clash replaces the planner's older ones for the same events, so the
    owner is never offered two different moves of one meeting. Proposals from Argus or the owner are untouched."""
    older = db.execute(select(PendingAction).where(
        PendingAction.owner_id == owner.id, PendingAction.status == "pending", PendingAction.created_by == "planner",
        PendingAction.type.in_(("move_event", "decline_event")), PendingAction.id != keep.id)).scalars().all()
    for old in older:
        if old.payload.get("event_id") in event_ids:
            old.status, old.decided_at = "cancelled", now
            audit.record(db, owner.id, "system", "action_cancelled", old.type, {"reason": "replaced by a newer fix", "by": keep.id}, old.id)


def cancel(db: Session, owner: Owner, action_id: str) -> PendingAction:
    a = _get(db, owner, action_id)
    if a.status != "pending":
        raise ActionError("not_pending", f"Action is already {a.status}.")
    a.status, a.decided_at = "cancelled", utcnow()
    audit.record(db, owner.id, "owner", "action_cancelled", a.type, {}, a.id)
    return a


def confirm(
    db: Session, owner: Owner, action_id: str, *, first_use_ack: bool = False, external_ack: bool = False,
    now: dt.datetime | None = None,
) -> PendingAction:
    from .executors import execute

    now = now or utcnow()
    a = _get(db, owner, action_id)
    if a.status != "pending":
        raise ActionError("not_pending", f"Action is already {a.status}.")
    channel = CHANNEL[a.type]
    if channel not in (owner.pref("confirmed_channels") or []) and not first_use_ack:
        raise ActionError("first_use_required", f"First time using {channel}: please confirm once more.", 428,
                          {"channel": channel})
    if a.needs_extra_ack and not external_ack:
        raise ActionError("external_ack_required",
                          "This message goes to someone other than the person you are replying to, and it was "
                          "proposed after Argus read third-party content. Check the recipients, then confirm.", 428)

    # Server-side re-validation at confirmation time.
    clean = validate_payload(a.type, a.payload)
    check_state(db, owner, a.type, clean, now)

    # Claim atomically so a double click (or two tabs) cannot execute twice.
    claimed = _rowcount(db.execute(
        update(PendingAction).where(PendingAction.id == a.id, PendingAction.status == "pending")
        .values(status="executing", decided_at=now)
    ))
    if not claimed:
        raise ActionError("not_pending", "Action was already handled.")
    db.refresh(a)
    audit.record(db, owner.id, "owner", "action_confirmed", a.type,
                 {"payload": clean, "first_use_ack": first_use_ack, "external_ack": external_ack}, a.id)
    db.commit()  # the confirmation record is durable before anything is sent

    try:
        result = execute(db, owner, a, clean, now)
    except Exception as e:  # noqa: BLE001 - every executor failure becomes a visible, audited failure
        db.rollback()  # drop partial writes; the committed confirmation record stays
        a = _get(db, owner, action_id)
        a.status, a.error = "failed", _safe_error(e)
        audit.record(db, owner.id, "system", "action_failed", a.type, {"error": a.error}, a.id)
        db.commit()
        return a
    a.status, a.result, a.executed_at = "executed", result, utcnow()
    prefs = dict(owner.prefs or {})
    if channel not in prefs.get("confirmed_channels", []):
        prefs["confirmed_channels"] = [*prefs.get("confirmed_channels", []), channel]
        owner.prefs = prefs
    audit.record(db, owner.id, "system", "action_executed", a.type, {"result": result}, a.id)
    db.commit()
    return a


def _safe_error(e: Exception) -> str:
    return re.sub(r"(?i)(bearer|token|key)\s+\S+", r"\1 [redacted]", str(e))[:500] or e.__class__.__name__


# Which providers can carry each kind of outgoing message. "imap" mailboxes send through their own SMTP server.
SENDERS: dict[str, tuple[str, ...]] = {"send_email": ("google", "imap"), "send_whatsapp": ("whatsapp",), "send_sms": ("twilio_sms", "telnyx_sms")}


def connections_for(db: Session, owner: Owner, *providers: str) -> list[Connection]:
    """The owner's live connections of these kinds, the first one connected first."""
    return list(db.execute(
        select(Connection).where(
            Connection.owner_id == owner.id, Connection.provider.in_(providers), Connection.status == "connected"
        ).order_by(Connection.created_at, Connection.id)
    ).scalars())


def connection_for(db: Session, owner: Owner, provider: str) -> Connection | None:
    """The owner's first live connection of this kind: the account used when nothing says which."""
    found = connections_for(db, owner, provider)
    return found[0] if found else None


def sending_connection(db: Session, owner: Owner, type_: str, p: dict[str, Any]) -> Connection | None:
    """The account a message leaves from: the one the owner chose, else the one the message being answered came
    to, else the first one connected. None when the chosen account is gone or nothing can send it."""
    kinds = SENDERS[type_]
    if p.get("from_account"):
        conn = db.get(Connection, p["from_account"])
        ok = conn is not None and conn.owner_id == owner.id and conn.status == "connected" and conn.provider in kinds
        return conn if ok else None
    src = db.get(Item, p["in_reply_to_item_id"]) if p.get("in_reply_to_item_id") else None
    if src is not None and src.owner_id == owner.id and src.connection_id:
        conn = db.get(Connection, src.connection_id)
        if conn is not None and conn.status == "connected" and conn.provider in kinds:
            return conn
    found = connections_for(db, owner, *kinds)
    return found[0] if found else None
