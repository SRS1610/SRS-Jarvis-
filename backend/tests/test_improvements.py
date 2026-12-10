"""Suggestions from the daily figures, the evening review reminder and the weekly summary email."""
import datetime as dt

from sqlalchemy import select

from app import improvements, jobs, learning
from app.models import AuditLog, DailyFeature, LearnedFact, Notification, Plan
from tests.conftest import TZ
from tests.test_mail import mailbox  # noqa: F401 - the stand-in mail server fixture


def local(h, m=0, day=9):
    return dt.datetime(2026, 12, day, h, m, tzinfo=TZ).astimezone(dt.UTC)


def test_the_demo_weeks_give_suggestions_with_the_numbers_behind_them(db, seeded, now):
    out = improvements.suggestions(db, seeded, now)
    assert out["days_observed"] >= improvements.MIN_DAYS
    keys = [i["key"] for i in out["improvements"]]
    # Deep work runs over, meeting-heavy days sink the plan, and the owner said so in the reviews.
    assert {"underestimate.deep", "heavy_days", "interruptions"} <= set(keys)
    for i in out["improvements"]:
        assert i["title"] and i["advice"] and any(ch.isdigit() for ch in i["evidence"])
        assert not learning.is_sensitive(i["title"] + i["advice"] + i["evidence"])
    heavy = next(i for i in out["improvements"] if i["key"] == "heavy_days")
    assert "%" in heavy["title"] and "meeting-heavy days" in heavy["evidence"]


def test_too_few_days_say_nothing(db, owner, now):
    for back in range(1, 4):
        db.add(DailyFeature(owner_id=owner.id, day=dt.date(2026, 12, 9) - dt.timedelta(days=back), name="plan_adherence", value=0.2, n=5))
    db.commit()
    out = improvements.suggestions(db, owner, now)
    assert out["improvements"] == [] and out["days_observed"] == 3 and out["needed_days"] == 5


def test_rules_read_the_figures(db, owner, now):
    for back in range(1, 8):
        day = dt.date(2026, 12, 9) - dt.timedelta(days=back)
        for name, value, n in (("plan_adherence", 0.4, 6), ("meeting_minutes", 300, 6), ("free_block_longest_min", 45, 1),
                               ("deep_work_minutes", 20, 1), ("reply_latency.vip", 6 * 3600, 2),
                               ("reply_hour.21", 3, 3), ("reply_hour.10", 2, 2)):
            db.add(DailyFeature(owner_id=owner.id, day=day, name=name, value=value, n=n))
    db.commit()
    by_key = {i["key"]: i for i in improvements.suggestions(db, owner, now)["improvements"]}
    assert {"meeting_heavy", "no_long_block", "low_deep_work", "overcommitted", "slow_vip_replies", "after_hours"} <= set(by_key)
    assert by_key["meeting_heavy"]["title"] == "Meetings take 56% of your working day"  # 300 of 540 minutes
    assert by_key["overcommitted"]["title"] == "You finish 40% of what is planned"
    assert by_key["after_hours"]["evidence"] == "21 of 35 replies were sent before 09:00 or after 18:00."
    assert by_key["slow_vip_replies"]["title"] == "Your most important people wait 6 hours for an answer"


def test_a_confirmed_duration_pattern_silences_the_overrun_suggestion(db, seeded, now):
    assert "underestimate.deep" in [i["key"] for i in improvements.suggestions(db, seeded, now)["improvements"]]
    fact = db.execute(select(LearnedFact).where(LearnedFact.key == "duration_multiplier.deep")).scalar_one()
    fact.status = "confirmed"
    db.commit()
    assert "underestimate.deep" not in [i["key"] for i in improvements.suggestions(db, seeded, now)["improvements"]]


def test_a_suggestion_put_aside_comes_back_after_30_days(api, db, seeded):
    got = api.get("/insights/improvements").json()
    key = got["improvements"][0]["key"]
    r = api.post(f"/insights/improvements/{key}/dismiss")
    assert r.status_code == 200 and r.json()["dismissed_until"] == "2027-01-08"
    after = api.get("/insights/improvements").json()
    assert key not in [i["key"] for i in after["improvements"]] and after["dismissed"] == 1
    shown = api.get("/insights/improvements?all=true").json()["improvements"]
    assert next(i for i in shown if i["key"] == key)["dismissed_until"] == "2027-01-08"
    assert api.post("/insights/improvements/Not a key!/dismiss").status_code == 422
    db.expire_all()
    assert key in improvements.dismissed(seeded, dt.date(2027, 1, 7))
    assert improvements.dismissed(seeded, dt.date(2027, 1, 8)) == {}  # on the 30th day it is back
    assert api.post(f"/insights/improvements/{key}/restore").status_code == 200
    assert key in [i["key"] for i in api.get("/insights/improvements").json()["improvements"]]


def test_the_review_shows_two_suggestions(api, seeded):
    review = api.get("/plan/review").json()["review"]
    assert 1 <= len(review["improvements"]) <= 2 and review["improvements"][0]["advice"]


def _plan_today(db, owner, at):
    from app import planner

    planner.generate_plan(db, owner, now=at)
    db.commit()


def test_the_evening_review_reminder_comes_at_the_end_of_the_working_day_once(db, seeded):
    seeded.prefs = {**seeded.prefs, "onboarded": True}
    db.commit()
    _plan_today(db, seeded, local(8))
    assert jobs.evening_review(db, seeded, local(17, 59)) is False
    assert jobs.evening_review(db, seeded, local(18, 0)) is True
    (note,) = db.execute(select(Notification).where(Notification.kind == "review")).scalars().all()
    assert note.title == "Time for your evening review" and note.speak is False
    assert note.body.startswith("You finished 0 of ") and "One thing to try:" in note.body
    assert jobs.evening_review(db, seeded, local(19, 0)) is False  # once a day


def test_no_evening_reminder_when_turned_off_reviewed_or_nothing_planned(db, seeded):
    seeded.prefs = {**seeded.prefs, "onboarded": True}
    db.commit()
    assert jobs.evening_review(db, seeded, local(18, 30)) is False  # nothing planned today
    _plan_today(db, seeded, local(8))
    seeded.prefs = {**seeded.prefs, "evening_review": False}
    db.commit()
    assert jobs.evening_review(db, seeded, local(18, 30)) is False
    seeded.prefs = {**seeded.prefs, "evening_review": True}
    plan = db.execute(select(Plan).where(Plan.day == dt.date(2026, 12, 9))).scalar_one()
    plan.review = {"submitted_at": "x", "slip_counts": {}, "adjustments": []}
    db.commit()
    assert jobs.evening_review(db, seeded, local(18, 30)) is False  # already reviewed
    assert db.execute(select(Notification).where(Notification.kind == "review")).first() is None


def test_the_weekly_email_goes_on_monday_with_figures_and_nothing_from_messages(db, seeded, mailbox, monkeypatch):  # noqa: F811
    from app.config import get_settings

    seeded.prefs = {**seeded.prefs, "onboarded": True}
    db.commit()
    monday = dt.datetime(2026, 12, 14, 7, 5, tzinfo=TZ).astimezone(dt.UTC)
    assert jobs.weekly_summary(db, seeded, monday) is False  # never in demo mode
    monkeypatch.setattr(get_settings(), "demo_mode", False)
    assert jobs.weekly_summary(db, seeded, local(7, 5)) is False  # Wednesday
    assert jobs.weekly_summary(db, seeded, monday - dt.timedelta(minutes=10)) is False  # before the brief's time
    assert jobs.weekly_summary(db, seeded, monday) is True
    ((_, _, msg),) = mailbox.sent
    assert msg["To"] == seeded.email and msg["Subject"].startswith("Your week with Argus: ")
    text = msg.get_content()
    assert "Plan finished:" in text and "What to try next week:" in text and "/insights" in text
    for word in ("Priya", "headcount", "invoice", "Q1", "@"):  # no names, subjects or addresses from the demo inbox
        assert word not in text
    assert jobs.weekly_summary(db, seeded, monday + dt.timedelta(hours=2)) is False  # once a week
    assert db.execute(select(AuditLog).where(AuditLog.name == "weekly_summary_sent")).first()
    seeded.prefs = {**seeded.prefs, "weekly_email": False}
    db.commit()
    assert jobs.weekly_summary(db, seeded, monday + dt.timedelta(days=7)) is False


def test_the_weekly_email_can_be_previewed_and_sent_now(api, db, owner, mailbox, now):  # noqa: F811
    prev = api.get("/insights/weekly-email").json()
    assert prev["subject"].startswith("Your week with Argus") and prev["mail_configured"] is True and prev["enabled"] is True
    assert "Nothing stands out this week" in prev["body"]
    r = api.post("/insights/weekly-email/send")
    assert r.status_code == 200 and r.json()["to"] == owner.email and len(mailbox.sent) == 1
    for _ in range(2):
        api.post("/insights/weekly-email/send")
    assert api.post("/insights/weekly-email/send").status_code == 429


def test_no_mail_server_no_weekly_email(api):
    assert api.get("/insights/weekly-email").json()["mail_configured"] is False
    assert api.post("/insights/weekly-email/send").status_code == 409


def test_the_two_settings_can_be_turned_off(api):
    me = api.patch("/settings", json={"prefs": {"evening_review": False, "weekly_email": False}}).json()["owner"]
    assert me["prefs"]["evening_review"] is False and me["prefs"]["weekly_email"] is False
