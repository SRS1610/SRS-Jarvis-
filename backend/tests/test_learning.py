import datetime as dt

from sqlalchemy import select

from app import learning
from app.models import ActivityEvent, DailyFeature, LearnedFact


def test_fourteen_days_of_data_yield_at_least_three_facts_with_evidence(db, seeded):
    facts = db.execute(select(LearnedFact)).scalars().all()
    assert len(facts) >= 3
    keys = {f.key for f in facts}
    assert {"focus_window", "duration_multiplier.deep", "reply_expectation.vip", "admin_batch", "meeting_buffer"} <= keys
    for f in facts:
        assert f.status == "suggested"  # nothing is confirmed on the owner's behalf
        assert f.evidence_count > 0 and f.evidence and 0 < f.confidence <= 0.95 and f.statement and f.params
    fw = next(f for f in facts if f.key == "focus_window")
    assert fw.params["start"] == "09:00" and fw.params["end"] in ("11:00", "12:00")
    assert 1.2 <= next(f for f in facts if f.key == "duration_multiplier.deep").params["multiplier"] <= 1.5
    vip, other = (next(f for f in facts if f.key == f"reply_expectation.{t}").params["median_minutes"] for t in ("vip", "other"))
    assert vip < 60 < other


def test_activity_events_are_metadata_only(db, owner):
    ev = learning.record_event(db, owner, "reply_sent", {
        "source": "gmail", "tier": "vip", "latency_s": 120, "subject": "Contract renewal", "body": "free text never stored",
        "tier2": "x", "nested": {"a": 1}})
    assert ev.props == {"source": "gmail", "tier": "vip", "latency_s": 120}
    assert learning.record_event(db, owner, "triage", {"action": "This is a sentence, not a token"}).props == {}
    assert learning.record_event(db, owner, "keystrokes", {"keys": "abc"}) is None  # unknown signal kinds are dropped
    assert db.execute(select(ActivityEvent)).scalars().all().__len__() == 2


def test_sensitive_categories_are_never_stored(db, seeded, monkeypatch):
    for text in ("You seem to have a medical appointment every Tuesday", "Your salary review is coming up", "You pray at noon",
                 "Messages from your girlfriend get the fastest replies", "You follow the election closely"):
        assert learning.is_sensitive(text)
    assert not learning.is_sensitive("Your deep work lands best between 09:00 and 11:00.")
    real = learning._candidates
    monkeypatch.setattr(learning, "_candidates", lambda *a, **k: [
        *real(*a, **k), {"key": "x.bad", "statement": "You reply slowly on days with therapy sessions.", "params": {"a": 1},
                         "confidence": 0.9, "evidence_count": 9, "evidence": ["9 days"]}])
    out = learning.generate_facts(db, seeded, use_llm=False)
    assert out and all(f.key != "x.bad" for f in out)
    assert db.execute(select(LearnedFact).where(LearnedFact.key == "x.bad")).first() is None


def test_owner_decisions_survive_the_weekly_refresh(db, seeded, now):
    facts = {f.key: f for f in db.execute(select(LearnedFact)).scalars()}
    facts["focus_window"].status = "confirmed"
    facts["focus_window"].statement = "Mornings are for deep work."  # owner's own wording
    facts["admin_batch"].status = "rejected"
    db.commit()
    n = len(facts)
    learning.generate_facts(db, seeded, now=now, use_llm=False)
    db.commit()
    again = {f.key: f for f in db.execute(select(LearnedFact)).scalars()}
    assert len(again) == n
    assert again["focus_window"].status == "confirmed" and again["focus_window"].statement == "Mornings are for deep work."
    assert again["admin_batch"].status == "rejected"
    assert learning.confirmed_params(db, seeded) == {"focus_window": again["focus_window"].params}


def test_daily_features_are_idempotent_and_need_five_days(db, seeded, now):
    day = dt.date(2026, 12, 8)
    a = learning.compute_daily_features(db, seeded, day)
    b = learning.compute_daily_features(db, seeded, day)
    assert a == b and a["meeting_minutes"] > 0 and "plan_adherence" in a and "reply_latency.all" in a
    assert len(db.execute(select(DailyFeature).where(DailyFeature.day == day, DailyFeature.name == "meeting_minutes")).all()) == 1


def test_too_little_data_produces_no_facts(db, owner, now):
    for back in (1, 2, 3):
        learning.compute_daily_features(db, owner, dt.date(2026, 12, 9) - dt.timedelta(days=back))
    assert learning.generate_facts(db, owner, now=now, use_llm=False) == []


def test_metrics_trend(db, seeded, now):
    rows = learning.metrics(db, seeded, days=14, now=now)
    assert len(rows) == 10 and rows == sorted(rows, key=lambda r: r["day"])
    assert all(0 <= r["plan_adherence"] <= 1 and r["priorities_completed"] <= 3 and r["reply_latency_minutes"] > 0 for r in rows)


def test_fact_params_edits_are_validated():
    assert learning.validate_fact_params("focus_window", {"start": "08:00", "end": "10:30", "x": 1}) == {"start": "08:00", "end": "10:30"}
    for key, bad in (("focus_window", {"start": "11:00", "end": "09:00"}), ("duration_multiplier.deep", {"multiplier": 40}),
                     ("admin_batch", {"slots": ["25:99"]})):
        try:
            learning.validate_fact_params(key, bad)
        except (ValueError, KeyError):
            continue
        raise AssertionError(f"{key} accepted {bad}")
