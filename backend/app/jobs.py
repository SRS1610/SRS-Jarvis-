"""Scheduled work: morning brief, nightly learning, retention, revocation purge, sync and watch renewal.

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

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from . import learning, planner, sync
from .config import get_settings
from .db import session_scope
from .models import Connection, JobRun, Owner, utcnow
from .notify import notify
from .timeutil import local_now, parse_hm

log = logging.getLogger("jarvis.jobs")
POLL_EVERY = dt.timedelta(minutes=5)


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


def morning_brief(db: Session, owner: Owner, now: dt.datetime) -> bool:
    """Generated at `brief_time` (default 07:00) so it is ready well before 07:30 local time."""
    local = local_now(owner, now)
    if local.time() < parse_hm(owner.pref("brief_time") or "07:00"):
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
           f"{len(d['priorities'])} priorities, {len(d['conflicts'])} conflict(s), {len(d['reply_queue'])} message(s) to answer.", now=now)
    db.commit()
    return True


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
                   f"{len(fresh)} suggestion(s) are waiting for your review on the Insights page.", now=now, speak=False)
    db.commit()
    return True


def poll_connections(db: Session, owner: Owner, now: dt.datetime) -> int:
    n = 0
    for conn in db.execute(select(Connection).where(Connection.owner_id == owner.id, Connection.status == "connected")).scalars():
        if (conn.sync_state or {}).get("demo") or conn.provider != "google":
            continue
        if conn.last_sync_at is None or now - conn.last_sync_at >= POLL_EVERY:
            sync.sync_connection(db, owner, conn, now)
            n += 1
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
    now = now or utcnow()
    out: dict[str, Any] = {}
    with session_scope() as db:
        owner = db.execute(select(Owner).limit(1)).scalar()
        if owner is None:
            return out
        for name, fn in (("morning_brief", morning_brief), ("nightly_learning", nightly_learning)):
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
