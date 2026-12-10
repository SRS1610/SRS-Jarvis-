"""Two writers rebuilding the same derived data at the same moment.

The worker (nightly job, morning brief) and the API ("Run the analysis now", the demo seed, a plan
asked for in the app) can reach the same code for the same day at once. On PostgreSQL that used to
end in a unique-key error for one of them. These tests need real concurrent transactions, so they
run on PostgreSQL only (CI sets TEST_DATABASE_URL); SQLite lets one writer in at a time anyway.
"""
from __future__ import annotations

import datetime as dt
import threading
from collections.abc import Callable

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import db as dbmod
from app import learning, models, planner

from .conftest import PG_URL

pytestmark = pytest.mark.skipif(not PG_URL, reason="needs PostgreSQL (TEST_DATABASE_URL): SQLite has one writer at a time")

WRITERS = 4


def together(work: Callable[[Session, models.Owner], object]) -> list[BaseException]:
    """Runs `work` in several threads, each in a session of its own, let go at the same moment."""
    gate = threading.Barrier(WRITERS)
    errors: list[BaseException] = []

    def run() -> None:
        try:
            with dbmod.session_scope() as db:
                owner = db.execute(select(models.Owner)).scalar_one()
                gate.wait(timeout=10)
                work(db, owner)
        except BaseException as e:  # noqa: BLE001 - every failure is the finding
            errors.append(e)

    threads = [threading.Thread(target=run) for _ in range(WRITERS)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=60)
    return errors


def test_the_same_day_recomputed_at_once(seeded, now):
    yesterday = (now - dt.timedelta(days=1)).date()
    errors = together(lambda db, owner: learning.compute_daily_features(db, owner, yesterday))
    assert errors == []
    with dbmod.session_scope() as db:
        names = db.execute(select(models.DailyFeature.name, func.count()).where(models.DailyFeature.day == yesterday)
                           .group_by(models.DailyFeature.name)).all()
    assert names and all(count == 1 for _, count in names)


def test_plans_built_at_once_propose_each_fix_once(seeded, now):
    errors = together(lambda db, owner: planner.generate_plan(db, owner, now=now))
    assert errors == []
    with dbmod.session_scope() as db:
        pending = db.execute(select(models.PendingAction.dedupe_key, func.count())
                             .where(models.PendingAction.status == "pending", models.PendingAction.dedupe_key.is_not(None))
                             .group_by(models.PendingAction.dedupe_key)).all()
    assert pending and all(count == 1 for _, count in pending)
