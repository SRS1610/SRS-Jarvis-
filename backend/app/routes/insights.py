"""What I've learned (facts with consent), trends, activity signals, notifications, audit log, demo tools."""
from __future__ import annotations

import datetime as dt
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Path
from pydantic import BaseModel, Field
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from .. import audit, demo, improvements, learning, mail, security
from ..config import get_settings
from ..db import get_db
from ..models import AuditLog, FocusSession, LearnedFact, Notification, Owner, utcnow
from ..notify import notification_dict
from ..timeutil import iso, local_now

router = APIRouter()


@router.get("/insights/facts")
def facts(owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    rows = db.execute(select(LearnedFact).where(LearnedFact.owner_id == owner.id)
                      .order_by(LearnedFact.status.desc(), LearnedFact.confidence.desc())).scalars().all()
    return {"facts": [learning.fact_dict(f) for f in rows],
            "note": "Only confirmed facts influence planning. Nothing here is inferred from message content."}


class FactPatch(BaseModel):
    model_config = {"extra": "forbid"}
    status: Literal["suggested", "confirmed", "rejected"] | None = None
    statement: str | None = Field(default=None, min_length=3, max_length=400)
    params: dict[str, Any] | None = None


def _fact(db: Session, owner: Owner, fact_id: str) -> LearnedFact:
    f = db.get(LearnedFact, fact_id)
    if f is None or f.owner_id != owner.id:
        raise HTTPException(404, "Fact not found")
    return f


@router.patch("/insights/facts/{fact_id}")
def patch_fact(fact_id: str, body: FactPatch, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    f = _fact(db, owner, fact_id)
    if body.statement is not None:
        if learning.is_sensitive(body.statement):
            raise HTTPException(422, "Argus does not store facts about health, religion, politics, sexuality, finances or relationships.")
        f.statement = body.statement.strip()
    if body.params is not None:
        try:
            f.params = learning.validate_fact_params(f.key, body.params)
        except (KeyError, ValueError, TypeError) as e:
            raise HTTPException(422, f"Invalid values: {e}") from e
        if body.statement is None:  # keep the sentence in step with the values the planner will use
            f.statement = learning.edited_statement(f.key, f.params) or f.statement
    if body.status is not None and body.status != f.status:
        f.status = body.status
        f.decided_at = utcnow() if body.status != "suggested" else None
    f.updated_at = utcnow()
    audit.record(db, owner.id, "owner", "data", f"fact_{f.status}", {"key": f.key, "edited": body.statement is not None or body.params is not None})
    db.commit()
    return {"fact": learning.fact_dict(f)}


@router.delete("/insights/facts/{fact_id}")
def delete_fact(fact_id: str, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    f = _fact(db, owner, fact_id)
    audit.record(db, owner.id, "owner", "data", "fact_deleted", {"key": f.key})
    db.delete(f)
    db.commit()
    return {"ok": True}


@router.get("/insights/metrics")
def metrics(days: int = 14, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    days = max(7, min(days, 90))
    rows = learning.metrics(db, owner, days=days)

    def avg(key: str) -> float | None:
        vals = [r[key] for r in rows if r.get(key) is not None]
        return round(sum(vals) / len(vals), 2) if vals else None

    return {"days": days, "trend": rows,
            "summary": {"plan_adherence": avg("plan_adherence"), "priorities_completed": avg("priorities_completed"),
                        "reply_latency_minutes": avg("reply_latency_minutes"), "deep_work_minutes": avg("deep_work_minutes"),
                        "days_observed": len(rows)}}


@router.post("/insights/run")
def run_learning(owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    """Run the nightly feature job for yesterday and the fact summarisation now, instead of waiting."""
    today = local_now(owner).date()
    learning.compute_daily_features(db, owner, today - dt.timedelta(days=1))
    out = learning.generate_facts(db, owner)
    db.commit()
    return {"facts": [learning.fact_dict(f) for f in out]}


# ---------------------------------------------------------------- improvements
@router.get("/insights/improvements")
def get_improvements(all: bool = False, owner: Owner = Depends(security.require_owner),  # noqa: A002 - the query name
                     db: Session = Depends(get_db)) -> dict[str, Any]:
    """What to try, from the last two weeks of daily figures. Put-aside suggestions only with all=true."""
    return improvements.suggestions(db, owner, include_dismissed=all)


IMPROVEMENT_KEY = r"^[a-z_]{2,32}(\.[a-z_]{2,32})?$"


@router.post("/insights/improvements/{key}/dismiss")
def dismiss_improvement(key: str = Path(pattern=IMPROVEMENT_KEY), owner: Owner = Depends(security.require_owner),
                        db: Session = Depends(get_db)) -> dict[str, Any]:
    until = improvements.dismiss(owner, key, local_now(owner).date())
    audit.record(db, owner.id, "owner", "data", "improvement_dismissed", {"key": key})
    db.commit()
    return {"key": key, "dismissed_until": until}


@router.post("/insights/improvements/{key}/restore")
def restore_improvement(key: str = Path(pattern=IMPROVEMENT_KEY), owner: Owner = Depends(security.require_owner),
                        db: Session = Depends(get_db)) -> dict[str, Any]:
    kept = improvements.dismissed(owner, local_now(owner).date())
    kept.pop(key, None)
    owner.prefs = {**(owner.prefs or {}), "dismissed_improvements": kept}
    db.commit()
    return {"key": key, "dismissed_until": None}


@router.get("/insights/weekly-email")
def weekly_email_preview(owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    """The Monday email as it would be sent now, and whether it will be."""
    subject, body = improvements.weekly_email(db, owner, get_settings().frontend_url)
    return {"subject": subject, "body": body, "to": owner.email, "enabled": bool(owner.pref("weekly_email")),
            "mail_configured": mail.configured(), "demo": get_settings().demo_mode}


@router.post("/insights/weekly-email/send")
def weekly_email_send(owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    """Send this week's summary to the owner now. Only ever to the owner's own address."""
    if not mail.configured():
        raise HTTPException(409, "No mail server is set. Set SMTP_URL, then restart Argus.")
    if not security.limiter.allow(f"owner:{owner.id}", "weekly-email", 3, window=3600):
        raise HTTPException(429, "Three summaries in an hour is enough. Try again later.")
    try:
        mail.send(owner.email, *improvements.weekly_email(db, owner, get_settings().frontend_url))
    except mail.MailError as e:
        audit.record(db, owner.id, "owner", "mail", "weekly_summary_failed", {"reason": str(e)})
        db.commit()
        raise HTTPException(502, str(e)) from e
    audit.record(db, owner.id, "owner", "mail", "weekly_summary_sent", {"asked": True})
    db.commit()
    return {"sent": True, "to": owner.email}


# -------------------------------------------------------------------- activity
def _open_focus(db: Session, owner: Owner) -> FocusSession | None:
    return db.execute(select(FocusSession).where(FocusSession.owner_id == owner.id, FocusSession.ended_at.is_(None))
                      .order_by(FocusSession.started_at.desc()).limit(1)).scalar()


@router.get("/activity/focus")
def focus_state(owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    fs = _open_focus(db, owner)
    return {"active": fs is not None, "started_at": iso(fs.started_at) if fs else None, "now": iso(utcnow())}


class FocusIn(BaseModel):
    action: Literal["start", "stop"]


@router.post("/activity/focus")
def focus(body: FocusIn, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    now = utcnow()
    fs = _open_focus(db, owner)
    if body.action == "start" and fs is None:
        fs = FocusSession(owner_id=owner.id, started_at=now)
        db.add(fs)
        learning.record_event(db, owner, "focus_start", {}, ts=now)
    elif body.action == "stop" and fs is not None:
        fs.ended_at = now
        learning.record_event(db, owner, "focus_stop", {"duration_min": int((now - fs.started_at).total_seconds() // 60)}, ts=now)
        fs = None
    db.commit()
    return {"active": fs is not None, "started_at": iso(fs.started_at) if fs else None, "now": iso(now)}


class EnergyIn(BaseModel):
    level: int = Field(ge=1, le=5)


@router.post("/activity/energy")
def energy(body: EnergyIn, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    learning.record_event(db, owner, "energy", {"level": body.level})
    # Whichever way the level was given, an open check-in question is answered by it.
    db.execute(update(Notification).where(Notification.owner_id == owner.id, Notification.kind == "energy",
                                          Notification.read_at.is_(None)).values(read_at=utcnow()))
    db.commit()
    return {"ok": True}


# --------------------------------------------------------------- notifications
@router.get("/notifications")
def notifications(unread: bool = False, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    stmt = select(Notification).where(Notification.owner_id == owner.id)
    if unread:
        stmt = stmt.where(Notification.read_at.is_(None))
    rows = db.execute(stmt.order_by(Notification.ts.desc()).limit(50)).scalars().all()
    return {"notifications": [notification_dict(n) for n in rows]}


@router.post("/notifications/read")
def read_notifications(owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    db.execute(update(Notification).where(Notification.owner_id == owner.id, Notification.read_at.is_(None)).values(read_at=utcnow()))
    db.commit()
    return {"ok": True}


@router.post("/notifications/{notification_id}/read")
def read_notification(notification_id: str, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    n = db.get(Notification, notification_id)
    if n is None or n.owner_id != owner.id:
        raise HTTPException(404, "Notification not found")
    n.read_at = n.read_at or utcnow()
    db.commit()
    return {"notification": notification_dict(n)}


# ----------------------------------------------------------------------- audit
@router.get("/audit")
def audit_log(limit: int = 100, kind: str = "", owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    stmt = select(AuditLog).where(AuditLog.owner_id == owner.id)
    if kind:
        stmt = stmt.where(AuditLog.kind == kind)
    rows = db.execute(stmt.order_by(AuditLog.id.desc()).limit(max(1, min(limit, 500)))).scalars().all()
    return {"chain_ok": audit.verify_chain(db, owner.id),
            "rows": [{"id": r.id, "ts": iso(r.ts), "actor": r.actor, "kind": r.kind, "name": r.name, "detail": r.detail,
                      "action_id": r.action_id} for r in rows]}


# ------------------------------------------------------------------------ demo
def _demo_only() -> None:
    if not get_settings().demo_mode:
        raise HTTPException(404, "Not found")


@router.post("/demo/seed")
def demo_seed(owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    """DEMO mode: connect every synthetic account at once and skip onboarding."""
    _demo_only()
    out = demo.seed_all(db, owner)
    owner.prefs = {**(owner.prefs or {}), "onboarded": True, "onboarding_step": 5}
    db.commit()
    return {"seeded": out}


@router.post("/demo/reset")
def demo_reset(owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    """DEMO mode: wipe the synthetic world and start again at onboarding."""
    _demo_only()
    from ..models import DEFAULT_PREFS

    demo.wipe(db, owner)
    # The wipe takes the audit log with it. The new log starts by saying so, instead of looking as if nothing had happened.
    audit.record(db, owner.id, "owner", "data", "demo_reset", {})
    owner.prefs = {**DEFAULT_PREFS, "confirmed_channels": [], "working_days": [0, 1, 2, 3, 4, 5, 6]}  # as at first sign-in
    demo.seed_tasks(db, owner, utcnow())
    demo.seed_history(db, owner)
    db.commit()
    return {"reset": True}
