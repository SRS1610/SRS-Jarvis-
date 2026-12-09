"""Unified inbox, contacts, calendar and tasks."""
from __future__ import annotations

import datetime as dt
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import learning, planner, security
from ..actions import action_dict
from ..db import get_db
from ..items import event_dict, item_dict, read_body
from ..jarvis.tools import search_items
from ..models import CalendarEvent, Contact, Item, Note, Owner, PendingAction, Task, utcnow
from ..timeutil import day_bounds, iso, local_now, parse_iso

router = APIRouter()


@router.get("/items")
def list_items(filter: Literal["needs_reply", "inbox", "important", "archived", "sent", "all"] = "inbox",
               source: Literal["gmail", "whatsapp", "sms", ""] = "", q: str = "", limit: int = 50,
               owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    limit = max(1, min(limit, 200))
    if q.strip():
        query = q.strip() + {"needs_reply": " is:needs_reply", "important": " is:important", "sent": " is:sent"}.get(filter, "")
        rows = search_items(db, owner, query, [source] if source else [], None, limit=limit)
    else:
        stmt = select(Item).where(Item.owner_id == owner.id)
        if source:
            stmt = stmt.where(Item.source == source)
        if filter == "needs_reply":
            stmt = stmt.where(Item.direction == "in", Item.needs_reply.is_(True), Item.status.in_(["new", "read"])).order_by(
                Item.urgency_score.desc(), Item.received_at)
        elif filter == "inbox":
            stmt = stmt.where(Item.direction == "in", Item.status.in_(["new", "read", "replied"])).order_by(Item.received_at.desc())
        elif filter == "important":
            stmt = stmt.where(Item.direction == "in", (Item.important.is_(True)) | (Item.contact_tier == "vip")).order_by(Item.received_at.desc())
        elif filter == "archived":
            stmt = stmt.where(Item.status.in_(["archived", "done"])).order_by(Item.received_at.desc())
        elif filter == "sent":
            stmt = stmt.where(Item.direction == "out").order_by(Item.received_at.desc())
        else:
            stmt = stmt.order_by(Item.received_at.desc())
        rows = list(db.execute(stmt.limit(limit)).scalars())
    counts = {
        "needs_reply": len(db.execute(select(Item.id).where(
            Item.owner_id == owner.id, Item.direction == "in", Item.needs_reply.is_(True), Item.status.in_(["new", "read"]))).all()),
        "unread": len(db.execute(select(Item.id).where(Item.owner_id == owner.id, Item.direction == "in", Item.status == "new")).all()),
    }
    return {"items": [item_dict(r) for r in rows], "counts": counts}


def _item(db: Session, owner: Owner, item_id: str) -> Item:
    it = db.get(Item, item_id)
    if it is None or it.owner_id != owner.id:
        raise HTTPException(404, "Message not found")
    return it


@router.get("/items/{item_id}")
def get_item(item_id: str, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    it = _item(db, owner, item_id)
    thread = db.execute(select(Item).where(Item.owner_id == owner.id, Item.thread_id == it.thread_id, Item.source == it.source)
                        .order_by(Item.received_at).limit(30)).scalars().all()
    if it.status == "new":
        it.status = "read"
        db.commit()
    pending = db.execute(select(PendingAction).where(PendingAction.owner_id == owner.id, PendingAction.status == "pending")).scalars()
    return {
        "item": {**item_dict(it), "recipients": it.recipients, "body": read_body(db, it) or it.preview},
        "thread": [{**item_dict(t), "body": read_body(db, t) or t.preview} for t in thread],
        "pending_actions": [action_dict(a) for a in pending if (a.payload or {}).get("in_reply_to_item_id") == it.id],
    }


class TriageIn(BaseModel):
    action: Literal["archive", "unarchive", "done", "read", "unread", "important", "unimportant", "no_reply_needed"]


@router.post("/items/{item_id}/triage")
def triage_item(item_id: str, body: TriageIn, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    it = _item(db, owner, item_id)
    a = body.action
    if a == "archive":
        it.status, it.needs_reply = "archived", False
    elif a == "unarchive":
        it.status = "read"
    elif a == "done":
        it.status, it.needs_reply = "done", False
    elif a == "read" and it.status == "new":
        it.status = "read"
    elif a == "unread" and it.status == "read":
        it.status = "new"
    elif a == "important":
        it.important = True
    elif a == "unimportant":
        it.important = False
    elif a == "no_reply_needed":
        it.needs_reply = False
    # Triage habits are learned from metadata only: what was done, on which channel, for which tier.
    learning.record_event(db, owner, "triage", {"action": {"archive": "archived"}.get(a, a), "source": it.source, "tier": it.contact_tier})
    db.commit()
    return {"item": item_dict(it)}


@router.get("/contacts")
def contacts(owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    rows = db.execute(select(Contact).where(Contact.owner_id == owner.id).order_by(Contact.tier.desc(), Contact.display)).scalars()
    return {"contacts": [{"id": c.id, "address": c.address, "display": c.display, "tier": c.tier} for c in rows]}


class ContactIn(BaseModel):
    address: str = Field(min_length=3, max_length=320)
    display: str = Field(default="", max_length=200)
    tier: Literal["vip", "team", "other"]


@router.put("/contacts")
def upsert_contact(body: ContactIn, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    address = body.address.strip().lower()
    c = db.execute(select(Contact).where(Contact.owner_id == owner.id, Contact.address == address)).scalar()
    if c is None:
        c = Contact(owner_id=owner.id, address=address)
        db.add(c)
    c.tier, c.display = body.tier, body.display or c.display or ""
    for it in db.execute(select(Item).where(Item.owner_id == owner.id, Item.sender == address)).scalars():
        it.contact_tier = body.tier
    learning.record_event(db, owner, "contact_important", {"tier": body.tier})
    db.commit()
    return {"contact": {"id": c.id, "address": c.address, "display": c.display, "tier": c.tier}}


@router.get("/calendar")
def calendar(start: str = "", end: str = "", owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    today = local_now(owner).date()
    def bound(value: str, default: dt.date, end_of_day: bool) -> dt.datetime:
        if not value:
            return day_bounds(owner, default)[1 if end_of_day else 0]
        if len(value) == 10:  # a plain date means that whole day in the owner's time zone
            return day_bounds(owner, dt.date.fromisoformat(value))[1 if end_of_day else 0]
        return parse_iso(value)

    try:
        s, e = bound(start, today, False), bound(end, today + dt.timedelta(days=6), True)
    except ValueError as exc:
        raise HTTPException(422, "start and end must be ISO dates or datetimes") from exc
    if e <= s or e - s > dt.timedelta(days=93):
        raise HTTPException(422, "Invalid range")
    rows = db.execute(select(CalendarEvent).where(
        CalendarEvent.owner_id == owner.id, CalendarEvent.start < e, CalendarEvent.end > s, CalendarEvent.status != "cancelled")
        .order_by(CalendarEvent.start).limit(500)).scalars().all()
    events = [event_dict(r) for r in rows]
    live = [r for r in rows if not r.all_day and r.response_status != "declined"]
    clash: set[str] = set()
    for i, a in enumerate(live):
        for b in live[i + 1:]:
            if b.start >= a.end:
                break
            if (min(a.end, b.end) - max(a.start, b.start)).total_seconds() >= 300:
                clash |= {a.id, b.id}
    for ev in events:
        ev["conflict"] = ev["id"] in clash
    return {"events": events, "start": iso(s), "end": iso(e), "today": today.isoformat(), "timezone": owner.timezone}


# ----------------------------------------------------------------------- tasks
def task_dict(t: Task) -> dict[str, Any]:
    return {"id": t.id, "title": t.title, "kind": t.kind, "est_minutes": t.est_minutes, "importance": t.importance,
            "due_at": iso(t.due_at), "status": t.status, "source_item_id": t.source_item_id,
            "actual_minutes": t.actual_minutes, "completed_at": iso(t.completed_at), "created_at": iso(t.created_at)}


def _title(value: str | None) -> str | None:
    if value is None:
        return None
    value = " ".join(value.split())
    if not value:
        raise ValueError("A task needs a title.")
    return value


class TaskIn(BaseModel):
    title: str = Field(min_length=1, max_length=500)
    kind: Literal["deep", "admin", "comms"] = "admin"
    est_minutes: int = Field(default=30, ge=5, le=480)
    importance: int = Field(default=3, ge=1, le=5)
    due_at: str | None = None
    source_item_id: str | None = None

    _clean_title = field_validator("title")(_title)


class TaskPatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=500)
    kind: Literal["deep", "admin", "comms"] | None = None
    est_minutes: int | None = Field(default=None, ge=5, le=480)
    importance: int | None = Field(default=None, ge=1, le=5)
    due_at: str | None = None
    clear_due: bool = False
    status: Literal["open", "done", "dropped"] | None = None
    actual_minutes: int | None = Field(default=None, ge=1, le=1440)

    _clean_title = field_validator("title")(_title)


def _due(value: str | None) -> dt.datetime | None:
    if not value:
        return None
    try:
        return parse_iso(value)
    except ValueError as e:
        raise HTTPException(422, "due_at must be an ISO datetime") from e


@router.get("/tasks")
def tasks(status: Literal["open", "done", "all"] = "open", owner: Owner = Depends(security.require_owner),
          db: Session = Depends(get_db)) -> dict[str, Any]:
    stmt = select(Task).where(Task.owner_id == owner.id)
    if status != "all":
        stmt = stmt.where(Task.status == status)
    if status == "done":  # the most recently finished first
        rows = db.execute(stmt.order_by(Task.completed_at.desc()).limit(50)).scalars()
    else:
        rows = db.execute(stmt.order_by(Task.due_at.is_(None), Task.due_at, Task.importance.desc()).limit(300)).scalars()
    return {"tasks": [task_dict(t) for t in rows]}


@router.post("/tasks", status_code=201)
def create_task(body: TaskIn, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    t = Task(owner_id=owner.id, title=body.title, kind=body.kind, est_minutes=body.est_minutes, importance=body.importance,
             due_at=_due(body.due_at), source_item_id=body.source_item_id, created_at=utcnow())
    db.add(t)
    db.commit()
    return {"task": task_dict(t)}


@router.patch("/tasks/{task_id}")
def patch_task(task_id: str, body: TaskPatch, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    t = db.get(Task, task_id)
    if t is None or t.owner_id != owner.id:
        raise HTTPException(404, "Task not found")
    for field in ("title", "kind", "est_minutes", "importance", "actual_minutes"):
        v = getattr(body, field)
        if v is not None:
            setattr(t, field, v)
    if body.due_at is not None:
        t.due_at = _due(body.due_at)
    if body.clear_due:
        t.due_at = None
    if body.status is not None and body.status != t.status:
        if body.status == "done":
            planner.complete_task(db, owner, t, t.actual_minutes)
        elif body.status == "open":
            planner.reopen_task(db, owner, t)
        else:
            t.status, t.completed_at = "dropped", None
            planner.unplan_task(db, owner, t.id)
    db.commit()
    return {"task": task_dict(t)}


@router.delete("/tasks/{task_id}")
def delete_task(task_id: str, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    t = db.get(Task, task_id)
    if t is None or t.owner_id != owner.id:
        raise HTTPException(404, "Task not found")
    planner.unplan_task(db, owner, t.id)
    db.delete(t)
    db.commit()
    return {"ok": True}


@router.get("/notes")
def notes(owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    rows = db.execute(select(Note).where(Note.owner_id == owner.id).order_by(Note.created_at.desc()).limit(100)).scalars()
    return {"notes": [{"id": n.id, "text": n.text, "created_at": iso(n.created_at)} for n in rows]}


@router.post("/notes/{note_id}/task", status_code=201)
def note_to_task(note_id: str, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    """Turn a note into a task. The note has become the task, so it leaves the notes."""
    n = db.get(Note, note_id)
    if n is None or n.owner_id != owner.id:
        raise HTTPException(404, "Note not found")
    title = " ".join(n.text.split())[:500]
    if not title:
        raise HTTPException(422, "This note is empty.")
    t = Task(owner_id=owner.id, title=title[:1].upper() + title[1:], created_at=utcnow())
    db.add(t)
    db.delete(n)
    db.commit()
    return {"task": task_dict(t)}


@router.delete("/notes/{note_id}")
def delete_note(note_id: str, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    n = db.get(Note, note_id)
    if n is None or n.owner_id != owner.id:
        raise HTTPException(404, "Note not found")
    db.delete(n)
    db.commit()
    return {"ok": True}
