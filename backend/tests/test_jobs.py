"""Scheduled jobs: the morning brief, nightly learning, retention and the revocation safety net."""
import datetime as dt

from sqlalchemy import select

from app import jobs, planner, sync
from app.models import DailyFeature, Item, ItemBody, JobRun, LearnedFact, Notification, Plan, utcnow
from tests.conftest import TZ


def local(h, m=0, day=9):
    return dt.datetime(2026, 12, day, h, m, tzinfo=TZ).astimezone(dt.UTC)


def test_morning_brief_is_ready_by_0730_and_runs_once(db, seeded):
    seeded.prefs = {**seeded.prefs, "onboarded": True, "quiet_hours": {"start": "22:00", "end": "06:30"}}
    db.commit()
    assert jobs.morning_brief(db, seeded, local(6, 59)) is False and db.execute(select(Plan).where(Plan.day == dt.date(2026, 12, 9))).first() is None
    assert jobs.morning_brief(db, seeded, local(7, 0)) is True
    plan = db.execute(select(Plan).where(Plan.day == dt.date(2026, 12, 9))).scalar_one()
    assert plan.trigger == "morning" and len(plan.data["priorities"]) == 3 and plan.data["conflicts"]
    assert plan.created_at <= local(7, 30)
    (note,) = db.execute(select(Notification)).scalars().all()
    assert note.kind == "brief" and note.speak is True and "3 priorities" in note.body and "(s)" not in note.body
    assert planner.count(1, "conflict", "conflicts") == "1 conflict" and planner.count(0, "message", "messages") == "0 messages"
    assert jobs.morning_brief(db, seeded, local(7, 1)) is False and jobs.morning_brief(db, seeded, local(12)) is False
    assert len(db.execute(select(Plan).where(Plan.day == dt.date(2026, 12, 9))).all()) == 1
    assert jobs.morning_brief(db, seeded, local(7, 5, day=10)) is True  # and again the next morning


def test_brief_during_quiet_hours_is_a_silent_text_notification(db, seeded):
    seeded.prefs = {**seeded.prefs, "onboarded": True, "brief_time": "06:00", "quiet_hours": {"start": "22:00", "end": "07:00"}}
    db.commit()
    assert jobs.morning_brief(db, seeded, local(6, 0)) is True
    assert db.execute(select(Notification)).scalar_one().speak is False  # Jarvis does not speak unprompted in quiet hours


def test_no_brief_before_onboarding_or_when_the_owner_already_planned_today(db, seeded):
    assert jobs.morning_brief(db, seeded, local(7, 0)) is False  # not onboarded yet
    seeded.prefs = {**seeded.prefs, "onboarded": True}
    db.commit()
    from app import planner
    planner.generate_plan(db, seeded, now=local(6, 40))
    db.commit()
    assert jobs.morning_brief(db, seeded, local(7, 0)) is False
    assert db.execute(select(Notification)).first() is None


def test_no_unprompted_brief_on_a_day_off(db, seeded):
    seeded.prefs = {**seeded.prefs, "onboarded": True, "working_days": [0, 1, 3, 4]}  # 9 Dec 2026 is a Wednesday
    db.commit()
    assert jobs.morning_brief(db, seeded, local(7, 0)) is False
    assert db.execute(select(Notification)).first() is None and db.execute(select(JobRun)).first() is None
    assert jobs.morning_brief(db, seeded, local(7, 0, day=10)) is True  # Thursday is a working day


def test_energy_checkins_ask_once_at_each_chosen_time_on_working_days(db, seeded):
    assert jobs.energy_checkins(db, seeded, local(10, 30)) is False  # none chosen: the owner is never asked
    seeded.prefs = {**seeded.prefs, "onboarded": True, "energy_checkin_times": ["15:00", "10:30"]}
    db.commit()
    assert jobs.energy_checkins(db, seeded, local(10, 29)) is False
    assert jobs.energy_checkins(db, seeded, local(10, 30)) is True
    assert jobs.energy_checkins(db, seeded, local(10, 31)) is False  # once per time and day
    (first,) = db.execute(select(Notification)).scalars().all()
    assert first.kind == "energy" and first.speak is False and first.read_at is None  # a quiet text question
    assert jobs.energy_checkins(db, seeded, local(15, 20)) is True
    notes = db.execute(select(Notification).order_by(Notification.ts)).scalars().all()
    assert len(notes) == 2 and notes[0].read_at is not None and notes[1].read_at is None  # one open question at a time
    assert jobs.energy_checkins(db, seeded, local(11, 45, day=10)) is False  # missed by over an hour: skipped, not asked late
    seeded.prefs = {**seeded.prefs, "working_days": [0, 1, 2, 3]}  # 11 Dec 2026 is a Friday
    db.commit()
    assert jobs.energy_checkins(db, seeded, local(10, 30, day=11)) is False  # a day off
    assert len(db.execute(select(Notification)).all()) == 2


def test_nightly_learning_computes_features_and_weekly_facts_once(db, seeded):
    db.query(LearnedFact).delete()
    db.query(DailyFeature).filter(DailyFeature.day == dt.date(2026, 12, 8)).delete()
    db.commit()
    assert jobs.nightly_learning(db, seeded, local(0, 5)) is False  # too early
    assert jobs.nightly_learning(db, seeded, local(0, 20)) is True
    assert db.execute(select(DailyFeature).where(DailyFeature.day == dt.date(2026, 12, 8))).first() is not None
    facts = db.execute(select(LearnedFact)).scalars().all()
    assert len(facts) >= 3 and {f.status for f in facts} == {"suggested"}
    note = db.execute(select(Notification).where(Notification.kind == "insights")).scalar_one()
    assert note.speak is False and f"{len(facts)} suggestions are waiting for your review" in note.body
    assert jobs.nightly_learning(db, seeded, local(0, 30)) is False
    assert jobs.nightly_learning(db, seeded, local(0, 20, day=10)) is True  # next night: features again, facts not until Monday
    assert len(db.execute(select(Notification).where(Notification.kind == "insights")).all()) == 1
    assert {r.job for r in db.execute(select(JobRun)).scalars()} == {"nightly_learning", "weekly_facts"}


def test_retention_deletes_bodies_and_keeps_metadata(db, seeded, now):
    total = len(db.execute(select(ItemBody)).all())
    assert total and sync.purge_expired_bodies(db, seeded, now + dt.timedelta(days=20)) == 0  # default retention: 30 days from receipt
    assert sync.purge_expired_bodies(db, seeded, now + dt.timedelta(days=31)) == total
    assert db.execute(select(ItemBody)).first() is None
    items = db.execute(select(Item)).scalars().all()
    assert len(items) == 22 and all(i.body_ref is None and i.preview == "(expired)" and i.sender for i in items)


def test_changing_retention_applies_to_stored_text_at_once(api, db, seeded):
    bodies = db.execute(select(ItemBody)).scalars().all()
    before = {b.id: b.expires_at for b in bodies}
    assert api.patch("/settings", json={"prefs": {"retention_days": 40}}).status_code == 200  # longer: nothing is lost
    db.expire_all()
    assert {b.id: b.expires_at for b in db.execute(select(ItemBody)).scalars()} == {i: e + dt.timedelta(days=10) for i, e in before.items()}
    assert api.patch("/settings", json={"prefs": {"retention_days": 1}}).status_code == 200  # shorter: older text goes now
    db.expire_all()
    left = db.execute(select(ItemBody)).scalars().all()
    assert len(left) < len(before) and all(b.expires_at > utcnow() for b in left)
    gone = db.execute(select(Item).where(Item.body_ref.is_(None))).scalars().all()
    assert gone and all(i.preview == "(expired)" and i.sender for i in gone)  # who and when stay; the text does not


def test_tick_finishes_an_interrupted_revocation_purge(db, seeded, now, monkeypatch):
    from app.models import Connection

    conn = db.execute(select(Connection).where(Connection.provider == "whatsapp")).scalar_one()
    monkeypatch.setattr(sync, "purge_connection_data", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("db down")))
    sync.revoke_connection(db, seeded, conn, now)
    db.expire_all()
    assert conn.status == "revoked" and conn.secrets_enc is None and conn.purged_at is None  # tokens gone at once
    assert db.execute(select(Item).where(Item.source == "whatsapp")).first() is not None
    monkeypatch.undo()
    out = jobs.tick(now + dt.timedelta(minutes=1))
    db.expire_all()
    assert out["purged"] == 1 and db.execute(select(Item).where(Item.source == "whatsapp")).first() is None
    assert db.get(Connection, conn.id).purged_at <= conn.purge_after  # well inside the 24-hour deadline
    assert jobs.tick(now + dt.timedelta(minutes=2))["purged"] == 0
