"""Daily planning algorithm (spec §6). Deterministic, so it is explainable and testable.

1 collect -> 2 score -> 3 top-3 + time-blocking (focus windows, two reply batches, ~15% buffer)
-> 4 conflicts become PENDING actions (never applied) -> 5 brief in three forms -> 6 end-of-day review.
"""
from __future__ import annotations

import copy
import datetime as dt
import math
import re
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from . import actions, improvements, learning
from .db import lock_owner
from .models import ActivityEvent, CalendarEvent, Item, Owner, Plan, PlanItem, Task, utcnow
from .timeutil import at, day_bounds, fmt_local, iso, local_now

BUFFER_SHARE = 0.15
MAX_BLOCK = 120
W_URGENCY, W_IMPORTANCE, W_EFFORT, W_ENERGY = 0.40, 0.35, 0.10, 0.15


@dataclass
class Candidate:
    title: str
    kind: str  # deep | admin | comms
    est_minutes: int
    effort_minutes: int
    due_at: dt.datetime | None
    importance: float
    task_id: str | None = None
    item_id: str | None = None
    scores: dict[str, float] = field(default_factory=dict)

    @property
    def score(self) -> float:
        return self.scores.get("total", 0.0)


class Free:
    """Free intervals within the working day."""

    def __init__(self, windows: list[tuple[dt.datetime, dt.datetime]]):
        self.w = [(s, e) for s, e in windows if e > s]

    def total(self) -> float:
        return sum((e - s).total_seconds() / 60 for s, e in self.w)

    def take(self, start: dt.datetime, end: dt.datetime) -> None:
        out = []
        for s, e in self.w:
            if end <= s or start >= e:
                out.append((s, e))
                continue
            if start > s:
                out.append((s, start))
            if end < e:
                out.append((end, e))
        self.w = out

    def fit(self, minutes: float, within: tuple[dt.datetime, dt.datetime] | None = None,
            near: dt.datetime | None = None, min_minutes: float | None = None) -> tuple[dt.datetime, dt.datetime] | None:
        """A slot of `minutes`, or a shorter one down to `min_minutes`.

        With `near`: the slot closest to that time. Otherwise: the earliest slot that fits fully, and
        failing that the longest partial one."""
        best: tuple[tuple[float, float], dt.datetime, dt.datetime] | None = None
        need = dt.timedelta(minutes=minutes)
        floor = dt.timedelta(minutes=min_minutes if min_minutes is not None else minutes)
        for s, e in self.w:
            if within:
                s, e = max(s, within[0]), min(e, within[1])
            if e - s < floor or e <= s:
                continue
            length = min(need, e - s)
            start = s if near is None else min(max(near, s), e - length)
            key = ((abs((start - near).total_seconds()), -length.total_seconds()) if near
                   else (-length.total_seconds(), start.timestamp()))
            if best is None or key < best[0]:
                best = (key, start, start + length)
        return (best[1], best[2]) if best else None


def _urgency(due: dt.datetime | None, now: dt.datetime, day_end: dt.datetime) -> float:
    if due is None:
        return 0.1
    hours = (due - now).total_seconds() / 3600
    if hours < 0:
        return 1.0
    if hours <= 4:
        return 0.95
    if due <= day_end:
        return 0.85
    for limit, val in ((24, 0.7), (48, 0.6), (72, 0.45), (168, 0.3)):
        if hours <= limit:
            return val
    return 0.1


def _round5(d: dt.datetime) -> dt.datetime:
    extra = (5 - d.minute % 5) % 5
    return (d + dt.timedelta(minutes=extra)).replace(second=0, microsecond=0)


def count(n: int, one: str, many: str) -> str:
    """"1 conflict", "3 conflicts"."""
    return f"{n} {one if n == 1 else many}"


def _short(s: str, n: int = 60) -> str:
    s = " ".join(s.split())
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


def _todays_events(db: Session, owner: Owner, day: dt.date) -> list[CalendarEvent]:
    start, end = day_bounds(owner, day)
    rows = db.execute(select(CalendarEvent).where(
        CalendarEvent.owner_id == owner.id, CalendarEvent.start < end, CalendarEvent.end > start,
        CalendarEvent.status != "cancelled").order_by(CalendarEvent.start)).scalars().all()
    return [e for e in rows if not e.all_day and e.response_status != "declined"]


def waiting_count(db: Session, owner: Owner) -> int:
    """Every message still waiting for a reply. The plan lists only the most urgent ten."""
    return db.execute(select(func.count(Item.id)).where(
        Item.owner_id == owner.id, Item.direction == "in", Item.needs_reply.is_(True), Item.status.in_(["new", "read"]),
    )).scalar_one()


def reply_queue(db: Session, owner: Owner, facts: dict[str, dict], now: dt.datetime, limit: int = 10) -> list[dict[str, Any]]:
    rows = db.execute(select(Item).where(
        Item.owner_id == owner.id, Item.direction == "in", Item.needs_reply.is_(True), Item.status.in_(["new", "read"]),
    ).order_by(Item.urgency_score.desc(), Item.received_at).limit(limit)).scalars().all()
    out = []
    for it in rows:
        exp = facts.get(f"reply_expectation.{it.contact_tier}", {}).get("median_minutes")
        waiting = (now - it.received_at).total_seconds() / 60
        out.append({
            "item_id": it.id, "source": it.source, "sender": it.sender, "sender_name": it.sender_name or it.sender,
            "contact_tier": it.contact_tier, "subject": it.subject, "preview": it.preview, "received_at": iso(it.received_at),
            "urgency_score": it.urgency_score, "suggested_action": it.suggested_action, "deadline_at": iso(it.deadline_at),
            "waiting_minutes": int(waiting), "typical_reply_minutes": exp,
            "labels": [x for x in (it.labels or []) if x in ("call", "missed")],
            "overdue": bool(exp and waiting > 2 * exp),
        })
    return out


def _prep_notes(db: Session, owner: Owner, events: list[CalendarEvent], now: dt.datetime) -> list[dict[str, Any]]:
    out = []
    tasks = db.execute(select(Task).where(Task.owner_id == owner.id, Task.status == "open")).scalars().all()
    for ev in events:
        others = [a for a in ev.attendees if a.get("email") and a["email"] != owner.email.lower()]
        if ev.end <= now or not others:
            continue
        emails = [a["email"] for a in others]
        notes: list[dict[str, Any]] = []
        recent = db.execute(select(Item).where(
            Item.owner_id == owner.id, Item.sender.in_(emails), Item.received_at >= now - dt.timedelta(days=14),
        ).order_by(Item.received_at.desc()).limit(3)).scalars().all()
        for it in recent:
            waiting = " (awaiting your reply)" if it.needs_reply and it.status in ("new", "read") else ""
            notes.append({"text": f"{it.sender_name or it.sender} wrote “{_short(it.subject or it.preview, 70)}”{waiting}.",
                          "item_id": it.id, "source": it.source})
        words = {w for w in re.findall(r"[a-z]{4,}", ev.title.lower())} - {"meeting", "sync", "call", "with", "weekly", "review"}
        for t in tasks:
            if words & set(re.findall(r"[a-z]{4,}", t.title.lower())):
                notes.append({"text": f"Open task: {_short(t.title, 70)}.", "task_id": t.id})
        pending = [a.get("name") or a["email"] for a in others if a.get("response") == "needsAction"]
        if pending:
            notes.append({"text": f"Not yet responded: {', '.join(pending[:3])}."})
        if not notes:
            notes.append({"text": "No recent threads or open tasks linked to the attendees."})
        out.append({"event_id": ev.id, "title": ev.title, "start": iso(ev.start), "end": iso(ev.end),
                    "attendees": [a.get("name") or a["email"] for a in others], "notes": notes[:5]})
    return out


def _conflicts(db: Session, owner: Owner, events: list[CalendarEvent], free: Free, now: dt.datetime,
               day: dt.date, buf: dt.timedelta = dt.timedelta(0)) -> list[dict[str, Any]]:
    weights = owner.pref("importance_weights")
    out = []

    def weight(ev: CalendarEvent) -> float:
        from .items import tier_for

        people = [a["email"] for a in ev.attendees if a.get("email") and a["email"] != owner.email.lower()]
        tiers = [weights.get(tier_for(db, owner, p), 0.4) for p in people] or [0.3]
        return max(tiers) + 0.05 * min(len(people), 5)

    upcoming = [e for e in events if e.end > now]
    for i, a in enumerate(upcoming):
        for b in upcoming[i + 1:]:
            overlap = (min(a.end, b.end) - max(a.start, b.start)).total_seconds() / 60
            if overlap < 5:
                continue
            # Prefer moving an event the owner organises; otherwise decline the less important invite.
            movable = [e for e in (a, b) if e.is_organizer]
            entry: dict[str, Any] = {
                "event_ids": [a.id, b.id], "titles": [a.title, b.title], "overlap_minutes": int(overlap),
                "start": iso(max(a.start, b.start)), "proposed_action_id": None, "suggestion": "",
            }
            try:
                if movable:
                    target = min(movable, key=weight)
                    other = b if target is a else a
                    length = (target.end - target.start).total_seconds() / 60
                    probe = Free(list(free.w))
                    probe.take(other.start, other.end)
                    slot = probe.fit(length, near=max(target.end, other.end, now))
                    if slot is None:
                        slot = (target.start + dt.timedelta(days=1), target.end + dt.timedelta(days=1))
                    else:
                        # Keep the proposed slot clear, so the plan and the pending fix never collide.
                        free.take(slot[0], slot[1] + buf)
                    act = actions.propose(db, owner, "move_event", {
                        "event_id": target.id, "new_start": iso(slot[0]), "new_end": iso(slot[1])},
                        created_by="planner", reason=f"“{target.title}” overlaps “{other.title}” by {int(overlap)} min.", now=now)
                    entry["suggestion"] = f"Move “{_short(target.title, 40)}” to {fmt_local(owner, slot[0])}."
                else:
                    target = min((a, b), key=lambda e: (weight(e), -e.start.timestamp()))
                    other = b if target is a else a
                    act = actions.propose(db, owner, "decline_event", {
                        "event_id": target.id,
                        "message": f"I have a conflict at that time ({_short(other.title, 60)}). Could we find another slot?"},
                        created_by="planner", reason=f"“{target.title}” overlaps “{other.title}” by {int(overlap)} min.", now=now)
                    entry["suggestion"] = f"Decline “{_short(target.title, 40)}” and ask for another time."
                entry["proposed_action_id"] = act.id
                actions.withdraw_replaced(db, owner, act, [a.id, b.id], now)
            except actions.ActionError as e:
                entry["suggestion"] = f"Needs a manual fix ({e.message})"
            out.append(entry)
    return out


def generate_plan(db: Session, owner: Owner, *, now: dt.datetime | None = None, trigger: str = "on_demand",
                  from_time: dt.datetime | None = None) -> Plan:
    lock_owner(db, owner.id)  # the morning brief in the worker and a plan asked for in the app take turns
    now = now or utcnow()
    day = local_now(owner, now).date()
    facts = learning.confirmed_params(db, owner)
    wh = owner.pref("working_hours")
    work_start, work_end = at(owner, day, wh["start"]), at(owner, day, wh["end"])
    _, day_end = day_bounds(owner, day)
    plan_start = _round5(max(from_time or now, work_start))
    events = _todays_events(db, owner, day)
    meeting_minutes = sum((min(e.end, work_end) - max(e.start, work_start)).total_seconds() / 60
                          for e in events if e.end > work_start and e.start < work_end)

    # Free time = working window minus meetings (each followed by a buffer).
    buf_fact = facts.get("meeting_buffer", {})
    buf = dt.timedelta(minutes=buf_fact.get("buffer_minutes", 10))
    free = Free([(plan_start, work_end)])
    for e in events:
        free.take(e.start, e.end + buf)
    conflicts = _conflicts(db, owner, events, free, now, day, buf)
    free_total = free.total()
    heavy = meeting_minutes >= buf_fact.get("heavy_day_minutes", 10**6)
    budget = free_total * (1 - BUFFER_SHARE) * (buf_fact.get("heavy_day_load_factor", 1.0) if heavy else 1.0)
    replies = reply_queue(db, owner, facts, now)

    # ---- 1. collect candidates
    cands: list[Candidate] = []

    def mult(kind: str) -> float:
        return facts.get(f"duration_multiplier.{kind}", {}).get("multiplier", 1.0)

    open_tasks = db.execute(select(Task).where(Task.owner_id == owner.id, Task.status == "open")).scalars().all()
    linked = {t.source_item_id for t in open_tasks if t.source_item_id}
    for t in open_tasks:
        cands.append(Candidate(t.title, t.kind, t.est_minutes, math.ceil(t.est_minutes * mult(t.kind) / 5) * 5,
                               t.due_at, t.importance / 5, task_id=t.id))
    weights = owner.pref("importance_weights")
    for it in db.execute(select(Item).where(
            Item.owner_id == owner.id, Item.direction == "in", Item.status.in_(["new", "read"]),
            Item.deadline_at.is_not(None), Item.deadline_at <= now + dt.timedelta(hours=72),
            Item.needs_reply.is_(False))).scalars():
        if it.id in linked or it.suggested_action == "archive":
            continue
        cands.append(Candidate(f"Handle: {_short(it.subject or it.preview, 70)}", "admin", 30,
                               math.ceil(30 * mult("admin") / 5) * 5, it.deadline_at,
                               min(1.0, weights.get(it.contact_tier, 0.4) + (0.15 if it.important else 0)), item_id=it.id))

    # ---- 2. score
    fw = facts.get("focus_window")
    if fw:
        focus = (at(owner, day, fw["start"]), at(owner, day, fw["end"]))
    else:
        pref = owner.pref("focus_preference")
        if pref == "afternoon":
            focus = (work_start + (work_end - work_start) / 2, work_start + (work_end - work_start) / 2 + dt.timedelta(hours=2.5))
        elif pref == "evening":
            focus = (work_end - dt.timedelta(hours=2.5), work_end)
        else:
            focus = (work_start, work_start + dt.timedelta(hours=2.5))
    focus_free = sum((min(e, focus[1]) - max(s, focus[0])).total_seconds() / 60 for s, e in free.w
                     if min(e, focus[1]) > max(s, focus[0]))
    # A confirmed "lightest meeting day" makes the whole day a good fit for deep work.
    light = facts.get("light_meeting_day", {}).get("weekday")
    light_day = light is not None and day.weekday() == int(light)
    for c in cands:
        u = _urgency(c.due_at, now, day_end)
        eff = 1 - min(c.effort_minutes, 240) / 240
        fit = (1.0 if light_day or focus_free >= min(c.effort_minutes, 45) else 0.4) if c.kind == "deep" else 0.8
        total = W_URGENCY * u + W_IMPORTANCE * c.importance + W_EFFORT * eff + W_ENERGY * fit
        c.scores = {"urgency": round(u, 2), "importance": round(c.importance, 2), "effort": round(eff, 2),
                    "energy_fit": round(fit, 2), "total": round(total, 3)}
    cands.sort(key=lambda c: -c.score)
    top = cands[:3]

    # ---- 3. time-blocking
    blocks: list[dict[str, Any]] = []
    used = 0.0

    def place(c: Candidate | None, slot: tuple[dt.datetime, dt.datetime], kind: str, title: str, rank: int | None) -> None:
        nonlocal used
        free.take(*slot)
        minutes = (slot[1] - slot[0]).total_seconds() / 60
        used += minutes
        blocks.append({"kind": kind, "title": title, "start": slot[0], "end": slot[1], "rank": rank,
                       "cand": c, "minutes": minutes})

    # While there is deep work to place, everything else stays out of the focus window if it can.
    keep_focus_clear = any(c.kind == "deep" for c in cands)

    def slot_for(c: Candidate, want: float) -> tuple[dt.datetime, dt.datetime] | None:
        """Preference order: before the deadline when it is due today; inside the focus window for deep
        work and outside it for everything else; then anywhere. A full-length slot beats a partial one."""
        floor = min(want, 30 if c.kind == "deep" else 15)
        due = (plan_start, c.due_at) if c.due_at is not None and plan_start < c.due_at <= work_end else None
        tries: list[tuple[Free, tuple[dt.datetime, dt.datetime] | None]] = []
        if c.kind == "deep":
            if due:
                tries.append((free, (max(focus[0], due[0]), min(focus[1], due[1]))))
            tries.append((free, focus))
            if due:
                tries.append((free, due))
        else:
            outside = Free(list(free.w))
            outside.take(*focus)
            if due:
                if keep_focus_clear:
                    tries.append((outside, due))
                tries.append((free, due))
            if keep_focus_clear:
                tries.append((outside, None))
        tries.append((free, None))
        for need in (want, floor):
            for pool, w in tries:
                slot = pool.fit(want, within=w, min_minutes=need)
                if slot:
                    return slot
        return None

    def try_place(c: Candidate, reserve: float = 0.0) -> bool:
        """`reserve` keeps room in the day's budget for things that still have to be placed."""
        remaining = float(min(c.effort_minutes, MAX_BLOCK))
        rank = top.index(c) + 1 if c in top else None
        smallest = 15 if c.kind == "deep" else 10  # never a sliver of a longer task
        placed = False
        for _part in range(2):  # a long task may be split into at most two blocks
            room = math.floor(max(budget - reserve - used, 0) / 5) * 5
            want = min(remaining, room)
            if want < 5 or want < min(remaining, 25 if placed else smallest):
                break
            slot = slot_for(c, want)
            if slot is None:
                break
            place(c, slot, c.kind, c.title, rank)
            remaining -= (slot[1] - slot[0]).total_seconds() / 60
            placed = True
        return placed

    # Order: the reply batches are anchored first, near the owner's usual times and outside the focus
    # window; then the top priorities (deep ones get the focus window); then everything else by score.
    deferred: list[Candidate] = []
    per = min(30, max(15, math.ceil(len(replies) * 4 / 2 / 5) * 5)) if replies else 0
    batches = 2 if free_total >= 180 else 1  # a short day gets one reply batch
    if replies:
        slots = facts.get("admin_batch", {}).get("slots") or ["11:30", "16:00"]
        starts: list[dt.datetime] = []
        for hm in slots[:batches] if batches == 2 else slots[-1:]:
            target = max(at(owner, day, hm), plan_start)
            for keep_focus in (True, False):
                probe = Free(list(free.w))
                if keep_focus:
                    probe.take(*focus)
                for prev in starts:  # batches at least an hour apart
                    probe.take(prev - dt.timedelta(minutes=60), prev + dt.timedelta(minutes=60))
                slot = probe.fit(per, near=target, min_minutes=10)
                if slot:
                    starts.append(slot[0])
                    place(None, slot, "replies", "Reply batch", None)
                    break
        for n, blk in enumerate(sorted((x for x in blocks if x["kind"] == "replies"), key=lambda x: x["start"]), 1):
            blk["title"] = f"Reply batch {n}"
    # Short tasks that are due today go in next, earliest deadline first: they are cheap to fit before
    # their deadline now, and easy to push past it once the long blocks have taken the day. One that
    # is not a top priority only gets room the top priorities will not need.
    placed: set[int] = set()
    quick_due = sorted((c for c in cands if c.kind != "deep" and c.effort_minutes <= 30
                        and c.due_at is not None and plan_start < c.due_at <= work_end),
                       key=lambda c: (c.due_at or work_end, -c.score))
    for c in quick_due:
        reserve = 0.0 if c in top else float(sum(min(x.effort_minutes, MAX_BLOCK) for x in top if id(x) not in placed))
        if try_place(c, reserve=reserve):
            placed.add(id(c))
    top_deep = [c for c in top if c.kind == "deep"]
    top_other = [c for c in top if c.kind != "deep" and id(c) not in placed]
    short_reserve = float(sum(min(c.effort_minutes, 30) for c in top_other))
    for c in top_deep:
        if not try_place(c, reserve=short_reserve):
            deferred.append(c)
    for c in top_other:
        if not try_place(c):
            deferred.append(c)
    for c in cands[3:]:
        if id(c) not in placed and not try_place(c):
            deferred.append(c)

    def late(c: Candidate | None, end: dt.datetime) -> bool:
        """Planned to finish after a deadline that falls inside today's plan."""
        return bool(c and c.due_at is not None and plan_start < c.due_at < end)

    # ---- persist plan items (replace earlier un-done items for today)
    done_tasks = {i.task_id for i in db.execute(select(PlanItem).where(
        PlanItem.owner_id == owner.id, PlanItem.day == day, PlanItem.status == "done")).scalars() if i.task_id}
    db.execute(delete(PlanItem).where(PlanItem.owner_id == owner.id, PlanItem.day == day, PlanItem.status == "planned"))
    plan = Plan(owner_id=owner.id, day=day, trigger=trigger, created_at=now)
    db.add(plan)
    db.flush()
    schedule: list[dict[str, Any]] = [
        {"kind": "meeting", "title": e.title, "start": iso(e.start), "end": iso(e.end), "event_id": e.id,
         "location": e.location, "conflict": any(e.id in c["event_ids"] for c in conflicts)}
        for e in events
    ]
    priorities: list[dict[str, Any]] = []
    for b in sorted(blocks, key=lambda b: b["start"]):
        bc: Candidate | None = b["cand"]
        if bc and bc.task_id and bc.task_id in done_tasks:
            continue
        pi = PlanItem(owner_id=owner.id, plan_id=plan.id, day=day, task_id=bc.task_id if bc else None, title=b["title"],
                      kind="comms" if b["kind"] == "replies" else b["kind"], start=b["start"], end=b["end"],
                      priority_rank=b["rank"], est_minutes=bc.est_minutes if bc else int(b["minutes"]))
        db.add(pi)
        db.flush()
        b["plan_item_id"] = pi.id
        schedule.append({"kind": b["kind"], "title": b["title"], "start": iso(b["start"]), "end": iso(b["end"]),
                         "plan_item_id": pi.id, "priority_rank": b["rank"], "task_id": bc.task_id if bc else None,
                         "item_id": bc.item_id if bc else None, "status": "planned",
                         "due_at": iso(bc.due_at) if bc else None, "late": late(bc, b["end"])})
    schedule.sort(key=lambda s: s["start"])
    for rank, c in enumerate(top, 1):
        mine = sorted((b for b in blocks if b["cand"] is c), key=lambda b: b["start"])
        first = mine[0] if mine else None
        priorities.append({
            "rank": rank, "title": c.title, "kind": c.kind, "est_minutes": c.est_minutes,
            "planned_minutes": c.effort_minutes, "scheduled_minutes": int(sum(b["minutes"] for b in mine)),
            "due_at": iso(c.due_at), "scores": c.scores,
            "task_id": c.task_id, "item_id": c.item_id, "plan_item_id": first.get("plan_item_id") if first else None,
            "scheduled_start": iso(first["start"]) if first else None,
            "late": any(late(c, b["end"]) for b in mine),
            "why": _why(c, light_day),
        })

    prep = _prep_notes(db, owner, events, now)
    first = _first_action(owner, conflicts, replies, blocks, events, now)
    data = {
        "day": day.isoformat(), "generated_at": iso(now), "trigger": trigger,
        "priorities": priorities, "schedule": schedule, "reply_queue": replies, "reply_waiting": waiting_count(db, owner),
        "prep": prep, "conflicts": conflicts, "first_action": first,
        "deferred": [{"title": c.title, "task_id": c.task_id, "reason": "No room today within the 85% load limit."} for c in deferred],
        "stats": {
            "meeting_minutes": int(meeting_minutes), "free_minutes": int(free_total), "scheduled_minutes": int(used),
            "buffer_minutes": int(max(free_total - used, 0)),
            "buffer_pct": round(max(free_total - used, 0) / free_total, 2) if free_total else 0,
            "focus_window": [iso(focus[0]), iso(focus[1])],
        },
        "used_facts": sorted(facts.keys()),
    }
    data["spoken_summary"] = spoken_summary(owner, data, now)
    plan.data = data
    db.flush()
    return plan


def _why(c: Candidate, light_day: bool = False) -> str:
    bits = []
    s = c.scores
    if s["urgency"] >= 0.85:
        bits.append("due today" if s["urgency"] < 1 else "overdue")
    elif s["urgency"] >= 0.6:
        bits.append("due within two days")
    if s["importance"] >= 0.8:
        bits.append("high importance")
    if c.effort_minutes != c.est_minutes:
        bits.append(f"planned at {c.effort_minutes} min from observed durations (estimate {c.est_minutes})")
    if light_day and c.kind == "deep":
        bits.append("suits your lightest meeting day")
    return ", ".join(bits) or "best overall score"


def _first_action(owner: Owner, conflicts: list[dict], replies: list[dict], blocks: list[dict],
                  events: list[CalendarEvent], now: dt.datetime) -> dict[str, Any]:
    fixable = next((c for c in conflicts if c["proposed_action_id"]), None)
    if fixable:
        return {"kind": "resolve_conflict", "label": f"Review my proposed fix for the {fmt_local(owner, _p(fixable['start']))} conflict",
                "action_id": fixable["proposed_action_id"]}
    hot = next((r for r in replies if r["urgency_score"] >= 0.75), None)
    if hot:
        return {"kind": "reply", "label": f"Reply to {hot['sender_name']} about “{_short(hot['subject'] or hot['preview'], 50)}”",
                "item_id": hot["item_id"]}
    nxt = min(blocks, key=lambda b: b["start"], default=None)
    if nxt:
        return {"kind": "start_block", "label": f"Start “{_short(nxt['title'], 50)}” at {fmt_local(owner, nxt['start'])}",
                "plan_item_id": nxt.get("plan_item_id")}
    return {"kind": "none", "label": "Nothing pressing. Use the time for something that matters to you."}


def _p(s: str) -> dt.datetime:
    from .timeutil import parse_iso

    return parse_iso(s)


def spoken_summary(owner: Owner, d: dict[str, Any], now: dt.datetime) -> str:
    """Under 60 seconds at a calm pace (~150 words/min): hard-capped at 130 words."""
    hour = local_now(owner, now).hour
    hello = "Good morning" if hour < 12 else "Good afternoon" if hour < 18 else "Good evening"
    meetings = [s for s in d["schedule"] if s["kind"] == "meeting" and _p(s["end"]) > now]
    parts = [f"{hello}."]
    if meetings:
        parts.append(f"You have {len(meetings)} meeting{'s' if len(meetings) != 1 else ''} ahead, the next is "
                     f"{_short(meetings[0]['title'], 40)} at {fmt_local(owner, _p(meetings[0]['start']))}.")
    else:
        parts.append("Your calendar is clear for the rest of the day.")
    pr = [_short(p["title"], 45) for p in d["priorities"]]
    if pr:
        listed = pr[0] if len(pr) == 1 else ", ".join(pr[:-1]) + " and " + pr[-1]
        parts.append(f"Your top {'priority is' if len(pr) == 1 else 'priorities are'}: {listed}.")
    else:
        parts.append("Nothing is on your task list yet, so I have no priorities to rank.")
    rq = d["reply_queue"]
    if rq:
        n = max(d.get("reply_waiting", 0), len(rq))
        parts.append(f"{n} message{'s' if n != 1 else ''} need{'s' if n == 1 else ''} a reply; "
                     f"the most urgent is from {rq[0]['sender_name']}.")
    if d["conflicts"]:
        n = len(d["conflicts"])
        parts.append(f"I found {n} calendar conflict{'s' if n != 1 else ''} and prepared a fix for you to confirm.")
    behind = next((p for p in d["priorities"] if p.get("late") and p.get("due_at")), None)
    if behind:
        parts.append(f"I could not fit {_short(behind['title'], 45)} in before it is due at {fmt_local(owner, _p(behind['due_at']))}.")
    parts.append(f"I suggest you start here: {d['first_action']['label']}.")
    words = " ".join(parts).split()
    return " ".join(words[:130])


# ------------------------------------------------------------------ plan lifecycle
def latest_plan(db: Session, owner: Owner, day: dt.date) -> Plan | None:
    return db.execute(select(Plan).where(Plan.owner_id == owner.id, Plan.day == day)
                      .order_by(Plan.created_at.desc()).limit(1)).scalar()


def plan_view(db: Session, owner: Owner, plan: Plan) -> dict[str, Any]:
    """Brief + live status of each plan item."""
    data = copy.deepcopy(plan.data)
    status = {i.id: i for i in db.execute(select(PlanItem).where(PlanItem.owner_id == owner.id, PlanItem.day == plan.day)).scalars()}
    for s in data.get("schedule", []):
        pi = status.get(s.get("plan_item_id", ""))
        if pi:
            s["status"] = pi.status
    # Tasks finished, dropped or deleted since the plan was built: the plan follows the task list.
    refs = {x["task_id"] for key in ("schedule", "priorities", "deferred") for x in data.get(key, []) if x.get("task_id")}
    tasks = {t.id: t.status for t in db.execute(select(Task).where(Task.owner_id == owner.id, Task.id.in_(refs))).scalars()} if refs else {}
    gone = {t for t in refs if tasks.get(t) in (None, "dropped")}
    data["schedule"] = [s for s in data.get("schedule", [])
                        if s.get("task_id") not in gone and (not s.get("plan_item_id") or s["plan_item_id"] in status)]
    data["priorities"] = [p for p in data.get("priorities", []) if p.get("task_id") not in gone]
    data["deferred"] = [d for d in data.get("deferred", []) if not d.get("task_id") or tasks.get(d["task_id"]) == "open"]
    for p in data["priorities"]:
        pi = status.get(p.get("plan_item_id") or "")
        p["status"] = pi.status if pi else "done" if tasks.get(p.get("task_id") or "") == "done" else "unscheduled"
    # Messages answered or archived since the plan was built leave the reply queue.
    noted = {n["item_id"] for p in data.get("prep", []) for n in p.get("notes", []) if n.get("item_id")}
    ids = {r["item_id"] for r in data.get("reply_queue", [])} | noted
    waiting: set[str] = set()
    if ids:
        waiting = set(db.execute(select(Item.id).where(
            Item.owner_id == owner.id, Item.id.in_(ids), Item.needs_reply.is_(True), Item.status.in_(["new", "read"]))).scalars())
    data["reply_queue"] = [r for r in data.get("reply_queue", []) if r["item_id"] in waiting]
    data["reply_waiting"] = waiting_count(db, owner)
    for p in data.get("prep", []):
        for n in p.get("notes", []):
            if n.get("item_id") and n["item_id"] not in waiting:
                n["text"] = n["text"].replace(" (awaiting your reply)", "")
    data["id"] = plan.id
    data["review"] = plan.review
    return data


def complete_item(db: Session, owner: Owner, plan_item_id: str, actual_minutes: int | None = None,
                  now: dt.datetime | None = None) -> PlanItem:
    now = now or utcnow()
    pi = db.get(PlanItem, plan_item_id)
    if pi is None or pi.owner_id != owner.id:
        raise LookupError("plan item not found")
    if pi.status == "done":
        return pi
    pi.status, pi.completed_at, pi.actual_minutes, pi.slip_reason = "done", now, actual_minutes, None
    if pi.task_id:
        t = db.get(Task, pi.task_id)
        if t and t.owner_id == owner.id:
            t.status, t.completed_at, t.actual_minutes = "done", now, actual_minutes
        for sib in db.execute(select(PlanItem).where(  # other blocks of the same task are finished too
                PlanItem.owner_id == owner.id, PlanItem.day == pi.day, PlanItem.task_id == pi.task_id,
                PlanItem.id != pi.id, PlanItem.status == "planned")).scalars():
            sib.status, sib.completed_at = "done", now
    props: dict[str, Any] = {"kind": pi.kind, "est_minutes": pi.est_minutes}
    if actual_minutes:
        props["actual_minutes"] = actual_minutes
    if pi.priority_rank:
        props["rank"] = pi.priority_rank
    learning.record_event(db, owner, "plan_item_done", props, ts=now)
    return pi


def complete_task(db: Session, owner: Owner, task: Task, actual_minutes: int | None = None,
                  now: dt.datetime | None = None) -> None:
    """The owner ticked a task off their list: today's blocks for it close with it, and the completion is
    recorded once."""
    now = now or utcnow()
    day = local_now(owner, now).date()
    block = db.execute(select(PlanItem).where(
        PlanItem.owner_id == owner.id, PlanItem.day == day, PlanItem.task_id == task.id,
        PlanItem.status != "done").order_by(PlanItem.start).limit(1)).scalar()
    if block:
        complete_item(db, owner, block.id, actual_minutes, now)
        return
    task.status, task.completed_at, task.actual_minutes = "done", now, actual_minutes
    props: dict[str, Any] = {"kind": task.kind, "est_minutes": task.est_minutes}
    if actual_minutes:
        props["actual_minutes"] = actual_minutes
    learning.record_event(db, owner, "plan_item_done", props, ts=now)


def reopen_task(db: Session, owner: Owner, task: Task) -> None:
    """Undo a completion (a slip of the finger, or the work turned out not to be finished): the task is open
    again, the blocks that closed with it are back on the plan, and the recorded completion is withdrawn so
    nothing is learned from it."""
    stamp = task.completed_at
    task.status, task.completed_at, task.actual_minutes = "open", None, None
    if stamp is None:
        return
    for pi in db.execute(select(PlanItem).where(
            PlanItem.owner_id == owner.id, PlanItem.task_id == task.id, PlanItem.status == "done",
            PlanItem.completed_at == stamp)).scalars():
        pi.status, pi.completed_at, pi.actual_minutes = "planned", None, None
    db.execute(delete(ActivityEvent).where(
        ActivityEvent.owner_id == owner.id, ActivityEvent.kind == "plan_item_done", ActivityEvent.ts == stamp))
    db.flush()


def unplan_task(db: Session, owner: Owner, task_id: str) -> None:
    """A task was dropped or deleted: the blocks still planned for it leave the plan. Finished ones stay as
    a record of the work done."""
    db.execute(delete(PlanItem).where(PlanItem.owner_id == owner.id, PlanItem.task_id == task_id,
                                      PlanItem.status != "done"))
    db.flush()


def review(db: Session, owner: Owner, day: dt.date) -> dict[str, Any]:
    items = db.execute(select(PlanItem).where(PlanItem.owner_id == owner.id, PlanItem.day == day)
                       .order_by(PlanItem.start)).scalars().all()

    def row(i: PlanItem) -> dict[str, Any]:
        return {"plan_item_id": i.id, "title": i.title, "kind": i.kind, "priority_rank": i.priority_rank,
                "start": iso(i.start), "end": iso(i.end),
                "status": i.status, "slip_reason": i.slip_reason, "est_minutes": i.est_minutes, "actual_minutes": i.actual_minutes}

    done = [row(i) for i in items if i.status == "done"]
    open_ = [row(i) for i in items if i.status != "done"]
    plan = latest_plan(db, owner, day)
    return {"day": day.isoformat(), "done": done, "slipped": open_, "reasons": list(learning.SLIP_REASONS),
            "adherence": round(len(done) / len(items), 2) if items else None,
            "submitted": plan.review if plan else None,
            "improvements": improvements.suggestions(db, owner)["improvements"][:2]}


def submit_review(db: Session, owner: Owner, day: dt.date, slips: dict[str, str], now: dt.datetime | None = None) -> dict[str, Any]:
    """Owner tags why each unfinished item slipped; Argus proposes adjustments for tomorrow."""
    now = now or utcnow()
    items = db.execute(select(PlanItem).where(PlanItem.owner_id == owner.id, PlanItem.day == day)).scalars().all()
    counts: dict[str, int] = {}
    carried = []
    for i in items:
        if i.status == "done":
            continue
        reason = slips.get(i.id, "other")
        if reason not in learning.SLIP_REASONS:
            reason = "other"
        if i.status != "slipped":
            learning.record_event(db, owner, "plan_item_slipped",
                                  {"kind": i.kind, "reason": reason, **({"rank": i.priority_rank} if i.priority_rank else {})}, ts=now)
        i.status, i.slip_reason = "slipped", reason
        counts[reason] = counts.get(reason, 0) + 1
        if i.task_id and i.title not in carried:  # one task can be planned as several blocks
            carried.append(i.title)
    adjustments = []
    if carried:
        adjustments.append(f"Carry over to tomorrow: {', '.join(_short(c, 40) for c in carried[:4])}.")
    if counts.get("underestimated", 0) >= 2:
        adjustments.append("Two or more items were underestimated: I will plan similar tasks with longer blocks once you confirm a duration fact.")
    if counts.get("meetings", 0) + counts.get("interrupted", 0) >= 2:
        adjustments.append("Meetings and interruptions cost you time: tomorrow I will keep a larger buffer and fewer planned items.")
    if counts.get("low_energy"):
        adjustments.append("Low energy came up: I will place the hardest task in your best focus window tomorrow.")
    if counts.get("blocked"):
        adjustments.append("Something was blocked: consider a follow-up message to unblock it first thing.")
    if not adjustments:
        adjustments.append("Everything planned was completed. Same shape tomorrow." if not counts
                           else "Noted why these slipped. Nothing here calls for a different shape tomorrow.")
    result = {"submitted_at": iso(now), "slip_counts": counts, "adjustments": adjustments}
    plan = latest_plan(db, owner, day)
    if plan:
        plan.review = result
    db.flush()
    return result
