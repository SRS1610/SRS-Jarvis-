"""Database schema. Works on PostgreSQL 16 (+pgvector) in production and SQLite for demo/tests."""
from __future__ import annotations

import datetime as dt
import json
import uuid
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column
from sqlalchemy.types import TypeDecorator, UserDefinedType

EMBED_DIM = 256


def uid() -> str:
    return uuid.uuid4().hex


_clock_offset = dt.timedelta(0)


def utcnow() -> dt.datetime:
    """The application clock. Everything that needs "now" calls this (DEMO mode can shift it)."""
    return dt.datetime.now(dt.UTC) + _clock_offset


def set_clock_offset(delta: dt.timedelta) -> None:
    global _clock_offset
    _clock_offset = delta


class UTCDateTime(TypeDecorator):
    """Always timezone-aware UTC, including on SQLite (which drops tzinfo)."""

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        if value.tzinfo is None:
            value = value.replace(tzinfo=dt.UTC)
        return value.astimezone(dt.UTC)

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        return value.replace(tzinfo=dt.UTC) if value.tzinfo is None else value.astimezone(dt.UTC)


class _PgVector(UserDefinedType):
    cache_ok = True

    def get_col_spec(self, **kw):
        return f"vector({EMBED_DIM})"


class Embedding(TypeDecorator):
    """pgvector column on PostgreSQL, JSON text elsewhere."""

    impl = Text
    cache_ok = True

    def load_dialect_impl(self, dialect):
        return dialect.type_descriptor(_PgVector() if dialect.name == "postgresql" else Text())

    def process_bind_param(self, value, dialect):
        return None if value is None else "[" + ",".join(f"{x:.6f}" for x in value) + "]"

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        return json.loads(value) if isinstance(value, str) else list(value)


class Base(DeclarativeBase):
    type_annotation_map = {dict[str, Any]: JSON, list[Any]: JSON, list[str]: JSON}


def _pk() -> Mapped[str]:
    return mapped_column(String(32), primary_key=True, default=uid)


def _owner() -> Mapped[str]:
    return mapped_column(ForeignKey("owner.id", ondelete="CASCADE"), index=True)


DEFAULT_PREFS: dict[str, Any] = {
    "working_hours": {"start": "09:00", "end": "18:00"},
    "working_days": [0, 1, 2, 3, 4],
    "focus_preference": "morning",  # morning | afternoon | evening
    "quiet_hours": {"start": "21:00", "end": "07:00"},
    "brief_time": "07:00",  # generation time; ready well before 07:30
    "voice": {"provider": "auto", "voice_id": "", "muted": False, "hands_free": False},  # auto = best engine with a key
    "avatar_style": "hologram",
    "theme": "dark",
    "energy_checkin_times": [],
    "importance_weights": {"vip": 1.0, "team": 0.7, "other": 0.4},
    "weather": {"place": "", "latitude": None, "longitude": None, "unit": "celsius"},  # no place: no weather
    "confirmed_channels": [],
    "onboarding_step": 0,
    "onboarded": False,
    "face": "builtin",  # builtin | photo
    "evening_review": True,  # a reminder at the end of the working day to review it
    "weekly_email": True,  # the Monday summary, only when a mail server is set
}


class Owner(Base):
    __tablename__ = "owner"
    id: Mapped[str] = _pk()
    email: Mapped[str] = mapped_column(String(320), unique=True)
    name: Mapped[str] = mapped_column(String(200), default="Owner")
    timezone: Mapped[str] = mapped_column(String(64), default="UTC")
    prefs: Mapped[dict[str, Any]] = mapped_column(default=lambda: json.loads(json.dumps(DEFAULT_PREFS)))
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=utcnow)
    password_hash: Mapped[str] = mapped_column(String(200), default="")  # scrypt; empty: sign in by email link only
    email_verified_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime, nullable=True)  # None: not confirmed yet

    def pref(self, key: str) -> Any:
        return (self.prefs or {}).get(key, DEFAULT_PREFS.get(key))


class AuthSession(Base):
    __tablename__ = "auth_session"
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    user_agent: Mapped[str] = mapped_column(String(300), default="")
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=utcnow)
    last_seen_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=utcnow)
    expires_at: Mapped[dt.datetime] = mapped_column(UTCDateTime)
    revoked_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime, nullable=True)


class MagicLink(Base):
    __tablename__ = "magic_link"
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    # The same sign-in as a six-digit code, for an app on a phone's home screen, which does not share
    # the browser's cookies and so cannot use the link. Keyed hash only; five wrong tries end it.
    code_hash: Mapped[str] = mapped_column(String(64), default="")
    code_tries: Mapped[int] = mapped_column(Integer, default=0)
    expires_at: Mapped[dt.datetime] = mapped_column(UTCDateTime)
    used_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime, nullable=True)


class EmailToken(Base):
    """A one-time link sent by email: confirm a new address ("verify") or choose a new password ("reset")."""

    __tablename__ = "email_token"
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    purpose: Mapped[str] = mapped_column(String(12))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    expires_at: Mapped[dt.datetime] = mapped_column(UTCDateTime)
    used_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime, nullable=True)


class Connection(Base):
    __tablename__ = "connection"
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    provider: Mapped[str] = mapped_column(String(24))  # google | whatsapp | twilio_sms | demo
    status: Mapped[str] = mapped_column(String(16), default="connected")  # connected | error | revoked
    account_label: Mapped[str] = mapped_column(String(320), default="")
    scopes: Mapped[list[str]] = mapped_column(default=list)
    secrets_enc: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)  # vault blob
    sync_state: Mapped[dict[str, Any]] = mapped_column(default=dict)
    last_sync_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime, nullable=True)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=utcnow)
    revoked_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime, nullable=True)
    purge_after: Mapped[dt.datetime | None] = mapped_column(UTCDateTime, nullable=True)
    purged_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime, nullable=True)


class Contact(Base):
    __tablename__ = "contact"
    __table_args__ = (UniqueConstraint("owner_id", "address"),)
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    address: Mapped[str] = mapped_column(String(320))  # lower-cased email or E.164 number
    display: Mapped[str] = mapped_column(String(200), default="")
    tier: Mapped[str] = mapped_column(String(8), default="other")  # vip | team | other


class Item(Base):
    """One normalized inbound/outbound message from any source."""

    __tablename__ = "item"
    __table_args__ = (
        UniqueConstraint("owner_id", "source", "external_id"),
        Index("ix_item_owner_received", "owner_id", "received_at"),
    )
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    connection_id: Mapped[str | None] = mapped_column(ForeignKey("connection.id", ondelete="CASCADE"), index=True)
    source: Mapped[str] = mapped_column(String(16))  # gmail | whatsapp | sms
    external_id: Mapped[str] = mapped_column(String(200))
    thread_id: Mapped[str] = mapped_column(String(200), index=True)
    direction: Mapped[str] = mapped_column(String(3), default="in")  # in | out
    sender: Mapped[str] = mapped_column(String(320))  # address
    sender_name: Mapped[str] = mapped_column(String(200), default="")
    recipients: Mapped[list[str]] = mapped_column(default=list)
    contact_tier: Mapped[str] = mapped_column(String(8), default="other")
    received_at: Mapped[dt.datetime] = mapped_column(UTCDateTime)
    subject: Mapped[str] = mapped_column(String(500), default="")
    preview: Mapped[str] = mapped_column(String(300), default="")
    body_ref: Mapped[str | None] = mapped_column(String(32), nullable=True)  # ItemBody.id
    urgency_score: Mapped[float] = mapped_column(Float, default=0.0)
    needs_reply: Mapped[bool] = mapped_column(Boolean, default=False)
    suggested_action: Mapped[str] = mapped_column(String(16), default="none")  # reply|schedule|read|archive|none
    status: Mapped[str] = mapped_column(String(12), default="new")  # new|read|replied|archived|snoozed|done
    important: Mapped[bool] = mapped_column(Boolean, default=False)
    deadline_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime, nullable=True)
    replied_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime, nullable=True)
    labels: Mapped[list[str]] = mapped_column(default=list)
    embedding: Mapped[list[float] | None] = mapped_column(Embedding, nullable=True)


class ItemBody(Base):
    """Message body, encrypted at rest, deleted after the retention period."""

    __tablename__ = "item_body"
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    item_id: Mapped[str] = mapped_column(ForeignKey("item.id", ondelete="CASCADE"), index=True)
    ciphertext: Mapped[bytes] = mapped_column(LargeBinary)
    expires_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, index=True)


class CalendarEvent(Base):
    __tablename__ = "calendar_event"
    __table_args__ = (UniqueConstraint("owner_id", "external_id"),)
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    connection_id: Mapped[str | None] = mapped_column(ForeignKey("connection.id", ondelete="CASCADE"), index=True)
    external_id: Mapped[str] = mapped_column(String(300))
    title: Mapped[str] = mapped_column(String(500), default="")
    start: Mapped[dt.datetime] = mapped_column(UTCDateTime, index=True)
    end: Mapped[dt.datetime] = mapped_column(UTCDateTime)
    all_day: Mapped[bool] = mapped_column(Boolean, default=False)
    location: Mapped[str] = mapped_column(String(500), default="")
    organizer: Mapped[str] = mapped_column(String(320), default="")
    attendees: Mapped[list[Any]] = mapped_column(default=list)  # [{email, name, response}]
    is_organizer: Mapped[bool] = mapped_column(Boolean, default=False)
    response_status: Mapped[str] = mapped_column(String(16), default="accepted")
    status: Mapped[str] = mapped_column(String(12), default="confirmed")  # confirmed|tentative|cancelled


class Task(Base):
    __tablename__ = "task"
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    title: Mapped[str] = mapped_column(String(500))
    kind: Mapped[str] = mapped_column(String(8), default="admin")  # deep | admin | comms
    est_minutes: Mapped[int] = mapped_column(Integer, default=30)
    importance: Mapped[int] = mapped_column(Integer, default=3)  # 1..5, owner-set
    due_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime, nullable=True)
    status: Mapped[str] = mapped_column(String(8), default="open")  # open | done | dropped
    source_item_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    actual_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    completed_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime, nullable=True)
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=utcnow)


class Plan(Base):
    __tablename__ = "plan"
    __table_args__ = (Index("ix_plan_owner_day", "owner_id", "day"),)
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    day: Mapped[dt.date] = mapped_column(Date)
    trigger: Mapped[str] = mapped_column(String(12), default="on_demand")  # morning | on_demand
    data: Mapped[dict[str, Any]] = mapped_column(default=dict)  # the brief (see planner.py)
    review: Mapped[dict[str, Any] | None] = mapped_column(nullable=True)
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=utcnow)


class PlanItem(Base):
    __tablename__ = "plan_item"
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    plan_id: Mapped[str] = mapped_column(ForeignKey("plan.id", ondelete="CASCADE"), index=True)
    day: Mapped[dt.date] = mapped_column(Date, index=True)
    task_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    title: Mapped[str] = mapped_column(String(500))
    kind: Mapped[str] = mapped_column(String(8))  # deep | admin | comms | buffer
    start: Mapped[dt.datetime] = mapped_column(UTCDateTime)
    end: Mapped[dt.datetime] = mapped_column(UTCDateTime)
    priority_rank: Mapped[int | None] = mapped_column(Integer, nullable=True)  # 1..3 for top priorities
    est_minutes: Mapped[int] = mapped_column(Integer, default=30)
    actual_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    status: Mapped[str] = mapped_column(String(8), default="planned")  # planned | done | slipped
    slip_reason: Mapped[str | None] = mapped_column(String(24), nullable=True)
    completed_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime, nullable=True)


class PendingAction(Base):
    __tablename__ = "pending_action"
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    type: Mapped[str] = mapped_column(String(20))
    payload: Mapped[dict[str, Any]] = mapped_column(default=dict)
    preview: Mapped[dict[str, Any]] = mapped_column(default=dict)
    status: Mapped[str] = mapped_column(String(12), default="pending", index=True)
    # pending | executing | executed | failed | cancelled
    created_by: Mapped[str] = mapped_column(String(12), default="jarvis")  # jarvis | planner
    derived_from_external: Mapped[bool] = mapped_column(Boolean, default=False)  # shown as a label
    needs_extra_ack: Mapped[bool] = mapped_column(Boolean, default=False)  # confirm needs external_ack=true
    reason: Mapped[str] = mapped_column(String(500), default="")
    dedupe_key: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    conversation_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    result: Mapped[dict[str, Any] | None] = mapped_column(nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=utcnow)
    decided_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime, nullable=True)
    executed_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime, nullable=True)


class AuditLog(Base):
    """Append-only, hash-chained record of every tool call and every confirmed action."""

    __tablename__ = "audit_log"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    owner_id: Mapped[str] = _owner()
    ts: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
    actor: Mapped[str] = mapped_column(String(8))  # jarvis | owner | system
    kind: Mapped[str] = mapped_column(String(24), index=True)
    # tool_call | action_proposed | action_confirmed | action_executed | action_failed |
    # action_cancelled | action_edited | auth | connection | data
    name: Mapped[str] = mapped_column(String(64))
    detail: Mapped[dict[str, Any]] = mapped_column(default=dict)  # redacted
    action_id: Mapped[str | None] = mapped_column(String(32), nullable=True, index=True)
    prev_hash: Mapped[str] = mapped_column(String(64), default="")
    hash: Mapped[str] = mapped_column(String(64), default="")


class ActivityEvent(Base):
    """Metadata-only behavioural signal. Never holds message content."""

    __tablename__ = "activity_event"
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    ts: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
    kind: Mapped[str] = mapped_column(String(24), index=True)
    props: Mapped[dict[str, Any]] = mapped_column(default=dict)


class DailyFeature(Base):
    __tablename__ = "daily_feature"
    __table_args__ = (UniqueConstraint("owner_id", "day", "name"),)
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    day: Mapped[dt.date] = mapped_column(Date, index=True)
    name: Mapped[str] = mapped_column(String(64))
    value: Mapped[float] = mapped_column(Float)
    n: Mapped[int] = mapped_column(Integer, default=1)  # sample count behind the value


class LearnedFact(Base):
    __tablename__ = "learned_fact"
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    key: Mapped[str] = mapped_column(String(48), index=True)  # e.g. focus_window, duration_multiplier.deep
    statement: Mapped[str] = mapped_column(Text)
    params: Mapped[dict[str, Any]] = mapped_column(default=dict)  # machine-usable form for the planner
    confidence: Mapped[float] = mapped_column(Float, default=0.5)
    evidence_count: Mapped[int] = mapped_column(Integer, default=0)
    evidence: Mapped[list[Any]] = mapped_column(default=list)  # human-readable evidence lines
    status: Mapped[str] = mapped_column(String(10), default="suggested")  # suggested | confirmed | rejected
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=utcnow)
    decided_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime, nullable=True)


class Note(Base):
    __tablename__ = "note"
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    text: Mapped[str] = mapped_column(Text)
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=utcnow)


class Conversation(Base):
    __tablename__ = "conversation"
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=utcnow)


class ChatMessage(Base):
    __tablename__ = "chat_message"
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    conversation_id: Mapped[str] = mapped_column(ForeignKey("conversation.id", ondelete="CASCADE"), index=True)
    role: Mapped[str] = mapped_column(String(10))  # user | assistant
    text: Mapped[str] = mapped_column(Text, default="")
    emotion: Mapped[str] = mapped_column(String(14), default="neutral")
    timeline: Mapped[list[Any]] = mapped_column(default=list)  # tool calls shown in the UI
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=utcnow)


class FocusSession(Base):
    __tablename__ = "focus_session"
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    started_at: Mapped[dt.datetime] = mapped_column(UTCDateTime)
    ended_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime, nullable=True)


class Notification(Base):
    __tablename__ = "notification"
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    ts: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=utcnow)
    kind: Mapped[str] = mapped_column(String(24))
    title: Mapped[str] = mapped_column(String(200))
    body: Mapped[str] = mapped_column(Text, default="")
    speak: Mapped[bool] = mapped_column(Boolean, default=False)  # False during quiet hours
    read_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime, nullable=True)


class JobRun(Base):
    """Idempotency ledger for scheduled jobs (one run per owner/job/day)."""

    __tablename__ = "job_run"
    __table_args__ = (UniqueConstraint("owner_id", "job", "day"),)
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    job: Mapped[str] = mapped_column(String(32))
    day: Mapped[dt.date] = mapped_column(Date)
    ran_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=utcnow)


class OwnerFile(Base):
    """A file the owner gave Argus, sealed with the vault. Today one kind: "face", the owner's own picture
    drawn in Argus's style (made in the browser; the original photo never reaches the server)."""

    __tablename__ = "owner_file"
    __table_args__ = (UniqueConstraint("owner_id", "kind"),)
    id: Mapped[str] = _pk()
    owner_id: Mapped[str] = _owner()
    kind: Mapped[str] = mapped_column(String(24))
    content_type: Mapped[str] = mapped_column(String(40))
    size: Mapped[int] = mapped_column(default=0)
    ciphertext: Mapped[bytes] = mapped_column(LargeBinary)
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=utcnow)
