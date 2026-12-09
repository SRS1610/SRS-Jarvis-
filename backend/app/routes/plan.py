"""Daily plan / brief, end-of-day review, and the pending-actions API."""
from __future__ import annotations

import datetime as dt
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import actions, planner, security
from ..db import get_db
from ..models import Owner, PendingAction, utcnow
from ..timeutil import iso, local_now

router = APIRouter()


def _today(owner: Owner) -> dt.date:
    return local_now(owner).date()


def _view(db: Session, owner: Owner, generate: bool = True) -> dict[str, Any] | None:
    plan = planner.latest_plan(db, owner, _today(owner))
    if plan is None and generate:
        plan = planner.generate_plan(db, owner)
        db.commit()
    return planner.plan_view(db, owner, plan) if plan else None


@router.get("/plan/today")
def plan_today(owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    return {"plan": _view(db, owner), "now": iso(utcnow()), "timezone": owner.timezone}


@router.get("/brief")
def brief(owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    """The brief in its three forms: a spoken summary, the visual plan, and one suggested first action."""
    view = _view(db, owner)
    assert view is not None
    return {"spoken_summary": view["spoken_summary"], "first_action": view["first_action"], "plan": view, "now": iso(utcnow())}


class GenerateIn(BaseModel):
    from_time: str | None = None  # "Plan my afternoon": ISO datetime to plan from


@router.post("/plan/generate")
def plan_generate(body: GenerateIn | None = None, owner: Owner = Depends(security.require_owner),
                  db: Session = Depends(get_db)) -> dict[str, Any]:
    from ..timeutil import parse_iso

    from_time = None
    if body and body.from_time:
        try:
            from_time = parse_iso(body.from_time)
        except ValueError as e:
            raise HTTPException(422, "from_time must be an ISO datetime") from e
    plan = planner.generate_plan(db, owner, from_time=from_time)
    db.commit()
    return {"plan": planner.plan_view(db, owner, plan), "now": iso(utcnow()), "timezone": owner.timezone}


class CompleteIn(BaseModel):
    actual_minutes: int | None = Field(default=None, ge=1, le=1440)


@router.post("/plan/items/{plan_item_id}/complete")
def complete(plan_item_id: str, body: CompleteIn | None = None, owner: Owner = Depends(security.require_owner),
             db: Session = Depends(get_db)) -> dict[str, Any]:
    try:
        planner.complete_item(db, owner, plan_item_id, body.actual_minutes if body else None)
    except LookupError as e:
        raise HTTPException(404, "Plan item not found") from e
    db.commit()
    return {"plan": _view(db, owner, generate=False)}


def _day(owner: Owner, day: str | None) -> dt.date:
    if not day:
        return _today(owner)
    try:
        return dt.date.fromisoformat(day)
    except ValueError as e:
        raise HTTPException(422, "day must be YYYY-MM-DD") from e


@router.get("/plan/review")
def get_review(day: str | None = None, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    return {"review": planner.review(db, owner, _day(owner, day))}


class ReviewIn(BaseModel):
    day: str | None = None
    slips: dict[str, Literal["underestimated", "interrupted", "meetings", "low_energy", "blocked", "deprioritized", "other"]] = Field(default_factory=dict)


@router.post("/plan/review")
def post_review(body: ReviewIn, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    day = _day(owner, body.day)
    result = planner.submit_review(db, owner, day, dict(body.slips))
    db.commit()
    return {"result": result, "review": planner.review(db, owner, day)}


# --------------------------------------------------------------------- actions
@router.get("/actions")
def list_actions(status: Literal["pending", "all"] = "pending", owner: Owner = Depends(security.require_owner),
                 db: Session = Depends(get_db)) -> dict[str, Any]:
    stmt = select(PendingAction).where(PendingAction.owner_id == owner.id)
    if status == "pending":
        stmt = stmt.where(PendingAction.status == "pending")
    rows = db.execute(stmt.order_by(PendingAction.created_at.desc()).limit(100)).scalars()
    return {"actions": [actions.action_dict(a) for a in rows], "confirmed_channels": owner.pref("confirmed_channels") or []}


@router.get("/actions/{action_id}")
def get_action(action_id: str, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    a = db.get(PendingAction, action_id)
    if a is None or a.owner_id != owner.id:
        raise HTTPException(404, "Action not found")
    return {"action": actions.action_dict(a)}


class EditIn(BaseModel):
    payload: dict[str, Any]


@router.patch("/actions/{action_id}")
def edit_action(action_id: str, body: EditIn, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    a = actions.edit(db, owner, action_id, body.payload)
    db.commit()
    return {"action": actions.action_dict(a)}


class ConfirmIn(BaseModel):
    first_use_ack: bool = False
    external_ack: bool = False


@router.post("/actions/{action_id}/confirm")
def confirm_action(action_id: str, body: ConfirmIn | None = None, owner: Owner = Depends(security.require_owner),
                   db: Session = Depends(get_db)) -> dict[str, Any]:
    """The ONLY place where a side effect can be executed. The payload is re-validated here."""
    body = body or ConfirmIn()
    a = actions.confirm(db, owner, action_id, first_use_ack=body.first_use_ack, external_ack=body.external_ack)
    return {"action": actions.action_dict(a), "confirmed_channels": owner.pref("confirmed_channels") or []}


@router.post("/actions/{action_id}/cancel")
def cancel_action(action_id: str, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    a = actions.cancel(db, owner, action_id)
    db.commit()
    return {"action": actions.action_dict(a)}
