"""Scheduled work: morning brief, energy check-ins, evening review, nightly learning, the weekly email, retention, revocation purge, sync and watch renewal.

`tick()` is idempotent and cheap; a scheduler calls it every minute. Each daily job records a JobRun row
so it runs once per day even with several workers, and catches up after downtime.
"""
from __future__ import annotations

import datetime as dt
import logging
import threading
import time
from collections.abc import Callable
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from . import audit, improvements, learning, mail, planner, sync
from .config import get_settings
from .db import session_scope
from .models import Connection, JobRun, Notification, Owner, PlanItem, utcnow
from .notify import notify
from .timeutil import local_now, parse_hm

log = logging.getLogger("jarvis.jobs")
POLL_EVERY = dt.timedelta(minutes=5)
CHECKIN_WINDOW = dt.timedelta(minutes=60)  # a check-in that could not be asked within the hour is skipped, not asked late


def _claim(db: Session, owner: Owner, job: str, day: dt.date) -> bool:
    """True exactly once per (job, day)."""
    if db.execute(select(JobRun.id).where(JobRun.owner_id == owner.id, JobRun.job == job, JobRun.day == day)).scalar():
        return False
    try:
        with db.begin_nested():
            db.add(JobRun(owner_id=owner.id, job=job, day=day))
        return True
    except IntegrityError:
        return False


def working_day(owner: Owner, local: dt.datetime) -> bool:
    """Argus only speaks up on its own (brief, check-ins) on the days the owner works."""
    return local.weekday() in (owner.pref("working_days") or [0, 1, 2, 3, 4])


def morning_brief(db: Session, owner: Owner, now: dt.datetime) -> bool:
    """Generated at `brief_time` (default 07:00) so it is ready well before 07:30 local time, on working days.
    On other days a plan is still made the moment the owner asks for one."""
    local = local_now(owner, now)
    if local.time() < parse_hm(owner.pref("brief_time") or "07:00") or not working_day(owner, local):
        return False
    if not owner.pref("onboarded") or not _claim(db, owner, "morning_brief", local.date()):
        return False
    existing = planner.latest_plan(db, owner, local.date())
    if existing is not None and local_now(owner, existing.created_at).time() >= dt.time(4, 0):
        db.commit()  # the owner already asked for today's plan this morning: nothing to announce
        return False
    plan = planner.generate_plan(db, owner, now=now, trigger="morning")
    d = plan.data
    notify(db, owner, "brief", "Your morning brief is ready",
           f"{planner.count(len(d['priorities']), 'priority', 'priorities')}, {planner.count(len(d['conflicts']), 'conflict', 'conflicts')}, "
           f"{planner.count(len(d['reply_queue']), 'message', 'messages')} to answer.", now=now)
    db.commit()
    return True


def energy_checkins(db: Session, owner: Owner, now: dt.datetime) -> bool:
    """Optional self-reports: at each time the owner chose, on working days, ask for an energy level (1-5).
    Text only, never spoken. One question is open at a time."""
    times = owner.pref("energy_checkin_times") or []
    local = local_now(owner, now)
    if not times or not owner.pref("onboarded") or not working_day(owner, local):
        return False
    asked = False
    for hm in sorted(times):
        due = dt.datetime.combine(local.date(), parse_hm(hm), tzinfo=local.tzinfo)
        if not (due <= local < due + CHECKIN_WINDOW) or not _claim(db, owner, f"energy_checkin:{hm}", local.date()):
            continue
        db.execute(update(Notification).where(Notification.owner_id == owner.id, Notification.kind == "energy",
                                              Notification.read_at.is_(None)).values(read_at=now))
        notify(db, owner, "energy", "Energy check-in", "How is your energy right now?", now=now, speak=False)
        asked = True
    db.commit()
    return asked


def nightly_learning(db: Session, owner: Owner, now: dt.datetime) -> bool:
    local = local_now(owner, now)
    if local.time() < dt.time(0, 15):
        return False
    yesterday = local.date() - dt.timedelta(days=1)
    if not _claim(db, owner, "nightly_learning", yesterday):
        return False
    learning.compute_daily_features(db, owner, yesterday)
    sync.purge_expired_bodies(db, owner, now)
    # Weekly summarisation into candidate facts (Mondays), plus the first time enough data exists.
    monday = local.date() - dt.timedelta(days=local.weekday())
    if _claim(db, owner, "weekly_facts", monday):
        facts = learning.generate_facts(db, owner, now=now)
        fresh = [f for f in facts if f.status == "suggested"]
        if fresh:
            notify(db, owner, "insights", "I noticed some patterns in how you work",
                   f"{planner.count(len(fresh), 'suggestion is', 'suggestions are')} waiting for your review on the Insights page.",
                   now=now, speak=False)
    db.commit()
    return True


def evening_review(db: Session, owner: Owner, now: dt.datetime) -> bool:
    """At the end of the working day, on working days, a reminder to review it: what got done, why the
    rest slipped. Only when something was planned and the review is not done yet. Never spoken."""
    local = local_now(owner, now)
    end = parse_hm((owner.pref("working_hours") or {}).get("end") or "18:00")
    if not owner.pref("evening_review") or not owner.pref("onboarded") or not working_day(owner, local):
        return False
    if local.time() < end or local.time() >= dt.time(23, 30):
        return False
    items = [i for i in db.execute(select(PlanItem).where(PlanItem.owner_id == owner.id, PlanItem.day == local.date())).scalars()
             if i.kind != "buffer"]
    plan = planner.latest_plan(db, owner, local.date())
    if not items or (plan is not None and plan.review) or not _claim(db, owner, "evening_review", local.date()):
        return False
    done = sum(1 for i in items if i.status == "done")
    if done == len(items):
        body = f"You finished all {planner.count(len(items), 'planned item', 'planned items')}. Have a look at what to keep for tomorrow."
    else:
        body = (f"You finished {done} of {planner.count(len(items), 'planned item', 'planned items')}. "
                "Say why the others slipped and tomorrow's plan takes it into account.")
    tips = improvements.suggestions(db, owner, now)["improvements"]
    if tips:
        body += f" One thing to try: {tips[0]['title'][0].lower()}{tips[0]['title'][1:]}."
    notify(db, owner, "review", "Time for your evening review", body, now=now, speak=False)
    db.commit()
    return True


def weekly_summary(db: Session, owner: Owner, now: dt.datetime) -> bool:
    """On Monday morning, after the brief's time, email the owner last week's figures and what to try.
    Only with a mail server, never in demo mode, once a week; a failure is logged, not retried."""
    local = local_now(owner, now)
    if local.weekday() != 0 or local.time() < parse_hm(owner.pref("brief_time") or "07:00"):
        return False
    if get_settings().demo_mode or not mail.configured() or not owner.pref("weekly_email") or not owner.pref("onboarded"):
        return False
    if not _claim(db, owner, "weekly_summary", local.date()):
        return False
    db.commit()
    try:
        mail.send(owner.email, *improvements.weekly_email(db, owner, get_settings().frontend_url, now))
    except mail.MailError as e:
        log.warning("weekly summary not sent: %s", e)
        audit.record(db, owner.id, "system", "mail", "weekly_summary_failed", {"reason": str(e)})
        db.commit()
        return False
    audit.record(db, owner.id, "system", "mail", "weekly_summary_sent", {})
    db.commit()
    return True


WELCOME_WITHIN = dt.timedelta(days=7)


def welcome_email(db: Session, owner: Owner, now: dt.datetime) -> bool:
    """Welcome the owner by email once, soon after the account is created, through their mail server.

    At most one attempt a day, for the first week: a mail server set up later still gets the welcome
    out, and one that keeps failing is not hammered. Never in demo mode."""
    if get_settings().demo_mode or not mail.configured() or now - owner.created_at > WELCOME_WITHIN:
        return False
    if db.execute(select(JobRun.id).where(JobRun.owner_id == owner.id, JobRun.job == "welcome_sent")).first():
        return False
    if not _claim(db, owner, "welcome_try", local_now(owner, now).date()):
        return False
    db.commit()
    try:
        mail.send(owner.email, *mail.welcome(owner.name, owner.email))
    except mail.MailError as e:
        log.warning("welcome email not sent, will try again tomorrow: %s", e)
        audit.record(db, owner.id, "system", "mail", "welcome_failed", {"reason": str(e)})
        db.commit()
        return False
    db.add(JobRun(owner_id=owner.id, job="welcome_sent", day=owner.created_at.date()))
    audit.record(db, owner.id, "system", "mail", "welcome_sent", {})
    db.commit()
    return True


def poll_connections(db: Session, owner: Owner, now: dt.datetime) -> int:
    n = 0
    for conn in db.execute(select(Connection).where(Connection.owner_id == owner.id, Connection.status == "connected")).scalars():
        if (conn.sync_state or {}).get("demo") or conn.provider not in ("google", "imap"):
            continue  # WhatsApp and SMS arrive by webhook
        if conn.last_sync_at is None or now - conn.last_sync_at >= POLL_EVERY:
            sync.sync_connection(db, owner, conn, now)
            n += 1
        if conn.provider == "google":
            _renew_watches(db, conn, now)
    return n


def _renew_watches(db: Session, conn: Connection, now: dt.datetime) -> None:
    """Gmail watch lasts ~7 days and Calendar channels ~1 week: renew a day ahead. Push needs a public HTTPS URL."""
    from .connectors.base import ConnectorError
    from .connectors.google import GoogleClient
    from .models import uid

    s = get_settings()
    state = conn.sync_state or {}
    soon = (now + dt.timedelta(days=1)).timestamp() * 1000
    try:
        if s.google_pubsub_topic and float(state.get("gmail_watch_expiry") or 0) < soon:
            GoogleClient(db, conn).watch_gmail()
        if s.base_url.startswith("https://") and float((state.get("cal_channel") or {}).get("expiration") or 0) < soon:
            GoogleClient(db, conn).watch_calendar(uid())
        db.commit()
    except ConnectorError as e:
        db.rollback()
        log.warning("watch renewal failed: %s", e)


def tick(now: dt.datetime | None = None) -> dict[str, Any]:
    """Run the daily jobs for every confirmed account, each in its own time zone and on its own data."""
    now = now or utcnow()
    out: dict[str, Any] = {}
    with session_scope() as db:
        owners = db.execute(select(Owner).where(Owner.email_verified_at.is_not(None)).order_by(Owner.created_at)).scalars().all()
        for owner in owners:
            out.update(_tick_owner(db, owner, now))
    return out


def _tick_owner(db: Session, owner: Owner, now: dt.datetime) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for name, fn in (("welcome_email", welcome_email), ("morning_brief", morning_brief),
                     ("energy_checkins", energy_checkins), ("nightly_learning", nightly_learning),
                     ("evening_review", evening_review), ("weekly_summary", weekly_summary)):
        try:
            out[name] = fn(db, owner, now)
        except Exception:  # noqa: BLE001 - one failing job must not stop the others
            db.rollback()
            log.exception("job %s failed", name)
    try:
        out["purged"] = sync.purge_pending(db, owner, now)
        out["synced"] = poll_connections(db, owner, now)
    except Exception:  # noqa: BLE001
        db.rollback()
        log.exception("maintenance failed")
    return out


def sync_connection_job(connection_id: str) -> None:
    with session_scope() as db:
        conn = db.get(Connection, connection_id)
        owner = db.get(Owner, conn.owner_id) if conn else None
        if conn and owner:
            sync.sync_connection(db, owner, conn)


# ------------------------------------------------------------------ dispatch
def enqueue(fn: Callable[..., Any], *args: Any) -> None:
    """Redis/RQ when configured; otherwise a background thread (dev and DEMO); inline in tests."""
    s = get_settings()
    if s.env == "test":
        fn(*args)
    elif s.redis_url:
        from redis import Redis
        from rq import Queue

        Queue("jarvis", connection=Redis.from_url(s.redis_url)).enqueue(fn, *args, job_timeout=300)
    else:
        threading.Thread(target=_safely, args=(fn, args), daemon=True).start()


def _safely(fn: Callable[..., Any], args: tuple[Any, ...]) -> None:
    try:
        fn(*args)
    except Exception:  # noqa: BLE001
        log.exception("background job failed")


def run_scheduler(stop: threading.Event | None = None, interval: float = 60.0) -> None:
    """Minute loop. With Redis it only enqueues the tick; the RQ worker does the work."""
    stop = stop or threading.Event()
    while not stop.is_set():
        started = time.monotonic()
        if get_settings().redis_url:
            enqueue(tick)
        else:
            _safely(tick, ())
        stop.wait(max(1.0, interval - (time.monotonic() - started)))
