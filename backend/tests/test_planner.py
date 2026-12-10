import datetime as dt

from sqlalchemy import select

from app import planner
from app.models import ActivityEvent, CalendarEvent, Item, LearnedFact, PendingAction, PlanItem, Task
from app.timeutil import at, parse_iso


def _blocks(plan, kind=None):
    return [s for s in plan.data["schedule"] if s["kind"] != "meeting" and (kind is None or s["kind"] == kind)]


def test_morning_brief_has_three_priorities_schedule_and_reply_queue(db, seeded, now):
    plan = planner.generate_plan(db, seeded, now=now, trigger="morning")
    d = plan.data
    assert [p["rank"] for p in d["priorities"]] == [1, 2, 3]
    assert d["priorities"][0]["title"] == "Finish the Q3 board deck" and "due today" in d["priorities"][0]["why"]
    scores = [p["scores"]["total"] for p in d["priorities"]]
    assert scores == sorted(scores, reverse=True)
    assert all(set(p["scores"]) == {"urgency", "importance", "effort", "energy_fit", "total"} for p in d["priorities"])
    assert d["reply_queue"][0]["sender_name"] == "Maria Santos" and len(d["reply_queue"]) >= 5
    assert len(_blocks(plan, "replies")) == 2  # replies are batched into two slots
    assert d["first_action"]["kind"] == "resolve_conflict"
    assert {p["title"] for p in d["prep"]} >= {"Northwind contract review", "Investor update prep"}
    assert any("awaiting your reply" in n["text"] for p in d["prep"] for n in p["notes"])


def test_the_queue_lists_the_most_urgent_ten_but_the_count_is_every_message_waiting(db, seeded, now):
    plan = planner.generate_plan(db, seeded, now=now)
    view = planner.plan_view(db, seeded, plan)
    waiting = planner.waiting_count(db, seeded)
    assert len(view["reply_queue"]) == 10 and waiting > 10 and view["reply_waiting"] == waiting
    assert f"{waiting} messages need a reply" in view["spoken_summary"]
    # Answering the most urgent one lowers both the list and the count, and the next one takes its place in the count.
    first = db.get(Item, view["reply_queue"][0]["item_id"])
    first.needs_reply = False
    db.commit()
    again = planner.plan_view(db, seeded, plan)
    assert again["reply_waiting"] == waiting - 1 and len(again["reply_queue"]) == 9


def test_blocks_never_overlap_meetings_or_each_other_and_keep_a_buffer(db, seeded, now):
    plan = planner.generate_plan(db, seeded, now=now)
    spans = sorted((parse_iso(s["start"]), parse_iso(s["end"]), s["kind"]) for s in plan.data["schedule"])
    work = [s for s in spans if s[2] != "meeting"]
    meetings = [s for s in spans if s[2] == "meeting"]
    for a_start, a_end, _ in work:
        assert a_end > a_start
        assert all(a_end <= m_start or a_start >= m_end for m_start, m_end, _ in meetings)
    assert all(work[i][1] <= work[i + 1][0] for i in range(len(work) - 1))
    stats = plan.data["stats"]
    assert stats["buffer_pct"] >= 0.15 and stats["scheduled_minutes"] <= 0.85 * stats["free_minutes"] + 1
    wh_start, wh_end = at(seeded, dt.date(2026, 12, 9), "09:00"), at(seeded, dt.date(2026, 12, 9), "18:00")
    assert all(wh_start <= s[0] and s[1] <= wh_end for s in work)  # inside working hours


def test_deadline_due_today_is_scheduled_before_it(db, seeded, now):
    plan = planner.generate_plan(db, seeded, now=now)
    approve = next(s for s in plan.data["schedule"] if s["title"].startswith("Approve Tom"))
    task = db.get(Task, approve["task_id"])
    assert parse_iso(approve["end"]) <= task.due_at


def test_a_short_task_due_today_keeps_its_slot_when_long_work_fills_the_day(db, seeded, now):
    # An earlier start changes how the long blocks split; the ten-minute approval still has to land
    # before 15:00 (it used to be pushed to 15:50, after the second half of the deck).
    seeded.prefs = {**seeded.prefs, "working_hours": {"start": "08:30", "end": "18:00"}}
    plan = planner.generate_plan(db, seeded, now=now + dt.timedelta(minutes=5))
    approve = next(s for s in plan.data["schedule"] if s["title"].startswith("Approve Tom"))
    task = db.get(Task, approve["task_id"])
    assert parse_iso(approve["end"]) <= task.due_at
    assert not any(s.get("late") for s in plan.data["schedule"])
    assert not any(p["late"] for p in plan.data["priorities"])
    assert "could not fit" not in plan.data["spoken_summary"]
    # short work stays out of the focus window while there is deep work to put there
    focus_start, focus_end = (parse_iso(x) for x in plan.data["stats"]["focus_window"])
    assert not (focus_start <= parse_iso(approve["start"]) < focus_end)


def test_a_task_that_cannot_make_its_deadline_is_flagged_and_said(db, seeded, now):
    db.add(Task(owner_id=seeded.id, title="File the quarterly return", kind="admin", est_minutes=60,
                importance=5, due_at=now + dt.timedelta(minutes=30)))
    db.flush()
    plan = planner.generate_plan(db, seeded, now=now)
    top = plan.data["priorities"][0]
    assert top["title"] == "File the quarterly return" and top["late"] is True
    # It starts in the quarter of an hour there is, and the rest is marked as running past the deadline.
    first, last = (s for s in plan.data["schedule"] if s["title"] == "File the quarterly return")
    assert first["late"] is False and parse_iso(first["end"]) <= parse_iso(first["due_at"])
    assert last["late"] is True and parse_iso(last["end"]) > parse_iso(last["due_at"])
    assert "I could not fit File the quarterly return in before it is due at 09:15." in plan.data["spoken_summary"]
    assert len(plan.data["spoken_summary"].split()) <= 130


def test_conflict_becomes_a_pending_action_and_is_not_applied(db, seeded, now):
    critique = db.execute(select(CalendarEvent).where(CalendarEvent.title.like("Design critique%"))).scalar_one()
    before = (critique.start, critique.end)
    plan = planner.generate_plan(db, seeded, now=now)
    db.commit()
    (conflict,) = plan.data["conflicts"]
    assert conflict["overlap_minutes"] == 30 and set(conflict["titles"]) == {"Northwind contract review", "Design critique: onboarding"}
    act = db.get(PendingAction, conflict["proposed_action_id"])
    assert (act.type, act.status, act.created_by) == ("move_event", "pending", "planner")  # the owner's own meeting is the one moved
    assert act.payload["event_id"] == critique.id and "overlaps" in act.reason
    db.refresh(critique)
    assert (critique.start, critique.end) == before  # proposed, never applied
    new_start, new_end = parse_iso(act.payload["new_start"]), parse_iso(act.payload["new_end"])
    others = db.execute(select(CalendarEvent).where(CalendarEvent.id != critique.id)).scalars().all()
    assert all(new_end <= e.start or new_start >= e.end for e in others)  # the proposed slot is actually free
    again = planner.generate_plan(db, seeded, now=now)
    assert again.data["conflicts"][0]["proposed_action_id"] == act.id  # regenerating does not pile up duplicates


def test_declining_is_proposed_when_the_owner_organises_neither(db, seeded, now):
    critique = db.execute(select(CalendarEvent).where(CalendarEvent.title.like("Design critique%"))).scalar_one()
    critique.is_organizer, critique.organizer = False, "priya.nair@acme.example"
    db.commit()
    plan = planner.generate_plan(db, seeded, now=now)
    act = db.get(PendingAction, plan.data["conflicts"][0]["proposed_action_id"])
    assert act.type == "decline_event" and act.payload["event_id"] == critique.id  # team invite yields to the VIP meeting


def test_spoken_summary_fits_in_sixty_seconds(db, seeded, now):
    text = planner.generate_plan(db, seeded, now=now).data["spoken_summary"]
    assert len(text.split()) <= 130 and text.startswith("Good morning.")
    assert "conflict" in text and "Maria Santos" in text and "I suggest you start here" in text


def test_only_confirmed_facts_change_the_plan(db, seeded, now):
    base = planner.generate_plan(db, seeded, now=now)
    assert base.data["used_facts"] == [] and db.execute(select(LearnedFact).where(LearnedFact.status == "confirmed")).first() is None
    deck = next(p for p in base.data["priorities"] if "board deck" in p["title"])
    assert deck["planned_minutes"] == 120
    for key, status in (("duration_multiplier.deep", "confirmed"), ("focus_window", "confirmed"), ("admin_batch", "rejected")):
        f = db.execute(select(LearnedFact).where(LearnedFact.key == key)).scalar_one()
        f.status, f.decided_at = status, now
    db.commit()
    plan = planner.generate_plan(db, seeded, now=now)
    assert plan.data["used_facts"] == ["duration_multiplier.deep", "focus_window"]  # rejected and suggested facts are ignored
    deck = next(p for p in plan.data["priorities"] if "board deck" in p["title"])
    assert deck["planned_minutes"] > 120 and "observed durations" in deck["why"]
    fw = [parse_iso(x) for x in plan.data["stats"]["focus_window"]]
    first_deep = min(_blocks(plan, "deep"), key=lambda s: s["start"])
    assert fw[0] <= parse_iso(first_deep["start"]) < fw[1]  # deep work goes into the learned focus window


def test_confirmed_light_meeting_day_makes_the_whole_day_fit_deep_work(db, seeded, now):
    afternoon = now + dt.timedelta(hours=5, minutes=30)  # 14:15 on a Wednesday: the morning focus window has passed
    before = planner.generate_plan(db, seeded, now=afternoon)
    deep = [p for p in before.data["priorities"] if p["kind"] == "deep"]
    assert deep and all(p["scores"]["energy_fit"] == 0.4 and "lightest meeting day" not in p["why"] for p in deep)
    f = db.execute(select(LearnedFact).where(LearnedFact.key == "light_meeting_day")).scalar_one()
    assert f.params == {"weekday": 2}
    f.status, f.decided_at = "confirmed", now
    db.commit()
    after = planner.generate_plan(db, seeded, now=afternoon)
    deep = [p for p in after.data["priorities"] if p["kind"] == "deep"]
    assert deep and all(p["scores"]["energy_fit"] == 1.0 and "suits your lightest meeting day" in p["why"] for p in deep)
    thursday = planner.generate_plan(db, seeded, now=afternoon + dt.timedelta(days=1))
    assert all("lightest meeting day" not in p["why"] for p in thursday.data["priorities"])


def test_plan_from_afternoon_only_uses_remaining_time(db, seeded, now):
    later = now + dt.timedelta(hours=5, minutes=30)  # 14:15
    plan = planner.generate_plan(db, seeded, now=later)
    assert all(parse_iso(s["start"]) >= later for s in _blocks(plan))
    assert plan.data["spoken_summary"].startswith("Good afternoon.")
    evening = planner.generate_plan(db, seeded, now=now + dt.timedelta(hours=11))
    assert _blocks(evening) == [] and "clear for the rest of the day" in evening.data["spoken_summary"]


def test_completion_review_and_slip_reasons(db, seeded, now):
    plan = planner.generate_plan(db, seeded, now=now)
    db.commit()
    deck_blocks = [s for s in plan.data["schedule"] if s.get("task_id") and "board deck" in s["title"]]
    assert len(deck_blocks) == 2  # a two-hour task is split around meetings
    planner.complete_item(db, seeded, deck_blocks[0]["plan_item_id"], actual_minutes=150, now=now + dt.timedelta(hours=4))
    db.commit()
    assert db.get(Task, deck_blocks[0]["task_id"]).status == "done"
    assert db.get(PlanItem, deck_blocks[1]["plan_item_id"]).status == "done"  # sibling block closes with it
    ev = db.execute(select(ActivityEvent).where(ActivityEvent.kind == "plan_item_done").order_by(ActivityEvent.ts.desc())).scalars().first()
    assert ev.props == {"kind": "deep", "est_minutes": 120, "actual_minutes": 150, "rank": 1}
    view = planner.plan_view(db, seeded, plan)
    assert view["priorities"][0]["status"] == "done"

    day = dt.date(2026, 12, 9)
    rv = planner.review(db, seeded, day)
    assert len(rv["done"]) == 2 and rv["slipped"] and 0 < rv["adherence"] < 1
    slips = {rv["slipped"][0]["plan_item_id"]: "meetings", rv["slipped"][1]["plan_item_id"]: "interrupted"}
    result = planner.submit_review(db, seeded, day, slips, now=now + dt.timedelta(hours=9))
    assert result["slip_counts"]["meetings"] == 1 and result["slip_counts"]["interrupted"] == 1
    assert any("buffer" in a for a in result["adjustments"]) and any(a.startswith("Carry over") for a in result["adjustments"])
    assert planner.review(db, seeded, day)["submitted"]["slip_counts"] == result["slip_counts"]
    reasons = {e.props["reason"] for e in db.execute(select(ActivityEvent).where(ActivityEvent.kind == "plan_item_slipped", ActivityEvent.ts >= now)).scalars()}
    assert {"meetings", "interrupted", "other"} <= reasons

    regenerated = planner.generate_plan(db, seeded, now=now + dt.timedelta(hours=4))
    assert all("board deck" not in s["title"] for s in _blocks(regenerated))  # finished work is not planned again


def test_review_adjustments_name_each_task_once_and_never_claim_a_clean_day(db, seeded, now):
    plan = planner.generate_plan(db, seeded, now=now)
    db.commit()
    day = dt.date(2026, 12, 9)
    split = [s for s in plan.data["schedule"] if s.get("task_id") and "board deck" in s["title"]]
    assert len(split) == 2
    result = planner.submit_review(db, seeded, day, {}, now=now + dt.timedelta(hours=9))
    carry = next(a for a in result["adjustments"] if a.startswith("Carry over"))
    assert carry.count("board deck") == 1  # two blocks of one task are one thing to carry over
    assert not any("Everything planned was completed" in a for a in result["adjustments"])
