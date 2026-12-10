"""Activity learning: metadata events -> daily features -> candidate facts -> owner review.

Only CONFIRMED facts influence planning. Nothing here reads message content, and facts that
touch sensitive categories are discarded before they are stored.
"""
from __future__ import annotations

import datetime as dt
import re
import statistics
from collections import defaultdict
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from .db import lock_owner
from .models import (
    ActivityEvent,
    CalendarEvent,
    DailyFeature,
    FocusSession,
    LearnedFact,
    Owner,
    PlanItem,
    utcnow,
)
from .timeutil import at, day_bounds, local_now, parse_hm, tz_of

# Whitelisted event kinds and property names. Anything else is dropped at the door.
ALLOWED_PROPS: dict[str, set[str]] = {
    "reply_sent": {"source", "tier", "latency_s"},
    "triage": {"action", "source", "tier"},
    "plan_item_done": {"kind", "est_minutes", "actual_minutes", "rank"},
    "plan_item_slipped": {"kind", "reason", "rank"},
    "focus_start": set(),
    "focus_stop": {"duration_min"},
    "energy": {"level"},
    "contact_important": {"tier"},
}
SLIP_REASONS = ("underestimated", "interrupted", "meetings", "low_energy", "blocked", "deprioritized", "other")

_SENSITIVE = re.compile(
    r"(?i)\b(health|medical|illness|diagnos\w*|therap\w*|medication|pregnan\w*|disab\w*|depress\w*|anxiety|"
    r"religio\w*|church|mosque|temple|pray\w*|politic\w*|election|party member|vot(e|ing)|"
    r"sexual\w*|gay|lesbian|orientation|gender identity|"
    r"salary|debt|loan|bank balance|financ\w*|income|credit score|"
    r"girlfriend|boyfriend|spouse|wife|husband|divorce|dating|affair|relationship)\b"
)


def is_sensitive(text: str) -> bool:
    return bool(_SENSITIVE.search(text or ""))


def record_event(db: Session, owner: Owner, kind: str, props: dict[str, Any] | None = None,
                 ts: dt.datetime | None = None) -> ActivityEvent | None:
    if kind not in ALLOWED_PROPS:
        return None
    clean: dict[str, Any] = {}
    for k, v in (props or {}).items():
        if k not in ALLOWED_PROPS[kind]:
            continue
        if isinstance(v, bool) or v is None:
            continue
        if isinstance(v, int | float):
            clean[k] = v
        elif isinstance(v, str) and len(v) <= 24 and re.fullmatch(r"[a-z0-9_.-]+", v):
            clean[k] = v  # short enum-like tokens only; free text can never be stored here
    ev = ActivityEvent(owner_id=owner.id, ts=ts or utcnow(), kind=kind, props=clean)
    db.add(ev)
    db.flush()
    return ev


# ------------------------------------------------------------------ daily features
def _put(db: Session, owner: Owner, day: dt.date, name: str, value: float, n: int = 1) -> None:
    db.add(DailyFeature(owner_id=owner.id, day=day, name=name, value=float(value), n=n))


def compute_daily_features(db: Session, owner: Owner, day: dt.date) -> dict[str, float]:
    """Nightly job body. Idempotent: recomputes all features for `day`."""
    lock_owner(db, owner.id)  # the worker and the API can both get here for the same day
    db.execute(delete(DailyFeature).where(DailyFeature.owner_id == owner.id, DailyFeature.day == day))
    tz = tz_of(owner)
    start, end = day_bounds(owner, day)
    wh = owner.pref("working_hours")
    ws, we = at(owner, day, wh["start"]), at(owner, day, wh["end"])

    # Calendar density, meeting lengths, meeting-free blocks.
    meetings = sorted(
        (e for e in db.execute(select(CalendarEvent).where(
            CalendarEvent.owner_id == owner.id, CalendarEvent.start < end, CalendarEvent.end > start,
            CalendarEvent.status != "cancelled")).scalars()
         if not e.all_day and e.response_status != "declined"),
        key=lambda e: e.start,
    )
    mins = [(e.end - e.start).total_seconds() / 60 for e in meetings]
    _put(db, owner, day, "meeting_minutes", sum(mins), len(mins))
    _put(db, owner, day, "meeting_count", len(mins), len(mins))
    if mins:
        _put(db, owner, day, "meeting_longest_min", max(mins), len(mins))
    cursor, longest_free = ws, 0.0
    for e in meetings:
        if e.start > cursor:
            longest_free = max(longest_free, (min(e.start, we) - cursor).total_seconds() / 60)
        cursor = max(cursor, e.end)
    longest_free = max(longest_free, (we - cursor).total_seconds() / 60) if we > cursor else longest_free
    _put(db, owner, day, "free_block_longest_min", max(longest_free, 0))

    events = db.execute(select(ActivityEvent).where(
        ActivityEvent.owner_id == owner.id, ActivityEvent.ts >= start, ActivityEvent.ts < end)).scalars().all()

    lat: dict[str, list[float]] = defaultdict(list)
    reply_hours: dict[int, int] = defaultdict(int)
    done_hours: dict[int, int] = defaultdict(int)
    ratios: dict[str, list[float]] = defaultdict(list)
    energy: dict[int, list[float]] = defaultdict(list)
    triage_counts: dict[str, int] = defaultdict(int)
    for ev in events:
        hour = ev.ts.astimezone(tz).hour
        p = ev.props or {}
        if ev.kind == "reply_sent" and "latency_s" in p:
            lat["all"].append(p["latency_s"])
            lat[str(p.get("tier", "other"))].append(p["latency_s"])
            lat[f"src.{p.get('source', 'gmail')}"].append(p["latency_s"])
            reply_hours[hour] += 1
        elif ev.kind == "plan_item_done":
            if p.get("kind") == "deep":
                done_hours[hour] += 1
            if p.get("est_minutes") and p.get("actual_minutes"):
                ratios[str(p.get("kind", "admin"))].append(p["actual_minutes"] / p["est_minutes"])
        elif ev.kind == "energy" and "level" in p:
            energy[hour].append(float(p["level"]))
        elif ev.kind == "triage":
            triage_counts[str(p.get("action", ""))] += 1
    for key, vals in lat.items():
        _put(db, owner, day, f"reply_latency.{key}", statistics.median(vals), len(vals))
    for h, c in reply_hours.items():
        _put(db, owner, day, f"reply_hour.{h:02d}", c, c)
    for h, c in done_hours.items():
        _put(db, owner, day, f"done_hour.{h:02d}", c, c)
    for kind, vals in ratios.items():
        _put(db, owner, day, f"duration_ratio.{kind}", statistics.median(vals), len(vals))
    for h, vals in energy.items():
        _put(db, owner, day, f"energy_hour.{h:02d}", statistics.mean(vals), len(vals))
    total_triage = sum(triage_counts.values())
    if total_triage:
        _put(db, owner, day, "triage_archived_ratio", triage_counts["archived"] / total_triage, total_triage)

    # Focus sessions -> deep-work hours, by local hour.
    focus_hours: dict[int, float] = defaultdict(float)
    deep_minutes = 0.0
    for fs in db.execute(select(FocusSession).where(
            FocusSession.owner_id == owner.id, FocusSession.started_at >= start, FocusSession.started_at < end,
            FocusSession.ended_at.is_not(None))).scalars():
        assert fs.ended_at is not None
        m = (fs.ended_at - fs.started_at).total_seconds() / 60
        deep_minutes += m
        focus_hours[fs.started_at.astimezone(tz).hour] += m
    _put(db, owner, day, "deep_work_minutes", deep_minutes)
    for h, m in focus_hours.items():
        _put(db, owner, day, f"focus_hour.{h:02d}", m, 1)

    # Plan adherence.
    items = [i for i in db.execute(select(PlanItem).where(PlanItem.owner_id == owner.id, PlanItem.day == day)).scalars()
             if i.kind != "buffer"]
    if items:
        done = [i for i in items if i.status == "done"]
        _put(db, owner, day, "plan_adherence", len(done) / len(items), len(items))
        ranked = {i.priority_rank for i in items if i.priority_rank}
        _put(db, owner, day, "priorities_completed", len({i.priority_rank for i in done if i.priority_rank}), len(ranked))
    db.flush()
    return {f.name: f.value for f in db.execute(select(DailyFeature).where(
        DailyFeature.owner_id == owner.id, DailyFeature.day == day)).scalars()}


# ------------------------------------------------------------------- candidate facts
def _hm(h: int) -> str:
    return f"{h:02d}:00"


def _candidates(db: Session, owner: Owner, today: dt.date, window_days: int) -> list[dict[str, Any]]:
    since = today - dt.timedelta(days=window_days)
    feats = db.execute(select(DailyFeature).where(
        DailyFeature.owner_id == owner.id, DailyFeature.day >= since, DailyFeature.day < today)).scalars().all()
    by_name: dict[str, list[DailyFeature]] = defaultdict(list)
    for f in feats:
        by_name[f.name].append(f)
    n_days = len({f.day for f in feats})
    out: list[dict[str, Any]] = []
    if n_days < 5:
        return out

    def hourly(prefix: str, use_n: bool = True) -> dict[int, float]:
        acc: dict[int, float] = defaultdict(float)
        for name, rows in by_name.items():
            if name.startswith(prefix):
                acc[int(name.rsplit(".", 1)[1])] += sum((r.n if use_n else r.value) for r in rows)
        return acc

    # 1. Best focus window (deep-work completions + focus-session minutes + energy check-ins).
    done_h, focus_h = hourly("done_hour."), hourly("focus_hour.", use_n=False)
    energy_h: dict[int, float] = {}
    for name, rows in by_name.items():
        if name.startswith("energy_hour."):
            energy_h[int(name.rsplit(".", 1)[1])] = sum(r.value * r.n for r in rows) / max(sum(r.n for r in rows), 1)
    score = {h: done_h.get(h, 0) + focus_h.get(h, 0) / 45 + max(energy_h.get(h, 3) - 3, 0) * 0.5 for h in range(5, 23)}
    total = sum(score.values())
    if total > 0:
        best = max(range(5, 21), key=lambda h: score[h] + score[h + 1])
        end_h = best + 2
        block_avg = (score[best] + score[best + 1]) / 2
        if end_h < 22 and score[end_h] >= 0.6 * block_avg:
            end_h += 1
        elif best > 5 and score[best - 1] >= 0.6 * block_avg:
            best -= 1
        evid = int(sum(done_h.get(h, 0) for h in range(best, end_h)))
        sessions = sum(len(by_name.get(f"focus_hour.{h:02d}", [])) for h in range(best, end_h))
        share = sum(score[h] for h in range(best, end_h)) / total
        if evid + sessions >= 5:
            all_done = int(sum(done_h.values()))
            out.append({
                "key": "focus_window",
                "statement": f"Your deep work lands best between {_hm(best)} and {_hm(end_h)}: {sessions} focus sessions started "
                             f"and {evid} of {all_done} deep-work completions happened in that window over the last {n_days} days.",
                "params": {"start": _hm(best), "end": _hm(end_h)},
                "confidence": round(min(0.95, 0.35 + 0.4 * share + 0.2 * min((evid + sessions) / 20, 1)), 2),
                "evidence_count": evid + sessions,
                "evidence": [f"{evid} deep-work tasks completed {_hm(best)}–{_hm(end_h)}",
                             f"{sessions} focus sessions started in that window",
                             *([f"Average energy check-in {statistics.mean([energy_h[h] for h in range(best, end_h) if h in energy_h]):.1f}/5 there"]
                               if any(h in energy_h for h in range(best, end_h)) else [])],
            })

    # 2. Realistic task durations (observed vs estimated).
    for kind, label in (("deep", "Deep-work"), ("admin", "Admin"), ("comms", "Communication")):
        rows = by_name.get(f"duration_ratio.{kind}", [])
        n = sum(r.n for r in rows)
        if n >= 5:
            ratio = sum(r.value * r.n for r in rows) / n
            if abs(ratio - 1) >= 0.15:
                mult = round(ratio, 2)
                out.append({
                    "key": f"duration_multiplier.{kind}",
                    "statement": f"{label} tasks take about {mult:g}× your estimates (observed across {n} completed tasks).",
                    "params": {"kind": kind, "multiplier": mult},
                    "confidence": round(min(0.95, 0.45 + n / 50), 2),
                    "evidence_count": n,
                    "evidence": [f"{n} completed {kind} tasks with both an estimate and an actual duration",
                                 f"Average actual/estimate ratio {ratio:.2f}"],
                })

    # 3. Reply-time expectations per contact tier.
    for tier, label in (("vip", "VIP contacts"), ("team", "your team"), ("other", "other contacts")):
        rows = by_name.get(f"reply_latency.{tier}", [])
        n = sum(r.n for r in rows)
        if n >= 5:
            med = statistics.median([r.value for r in rows]) / 60
            nice = f"{round(med)} minutes" if med < 90 else f"{med / 60:.1f} hours"
            out.append({
                "key": f"reply_expectation.{tier}",
                "statement": f"You usually reply to {label} within {nice} (median across {n} replies).",
                "params": {"tier": tier, "median_minutes": round(med)},
                "confidence": round(min(0.95, 0.4 + n / 60), 2),
                "evidence_count": n,
                "evidence": [f"{n} replies to {label} measured over {len(rows)} days"],
            })

    # 4. Batched admin time: when replies actually go out.
    reply_h = hourly("reply_hour.")
    if sum(reply_h.values()) >= 10:
        ranked = sorted(reply_h, key=lambda h: -reply_h[h])
        first = ranked[0]
        second = next((h for h in ranked[1:] if abs(h - first) >= 3), None)
        if second is not None:
            a, b = sorted((first, second))
            n = int(reply_h[a] + reply_h[b])
            out.append({
                "key": "admin_batch",
                "statement": f"Most of your replies go out around {_hm(a)} and {_hm(b)} "
                             f"({n} of {int(sum(reply_h.values()))}). Batching replies into those two slots matches how you already work.",
                "params": {"slots": [_hm(a), _hm(b)]},
                "confidence": round(min(0.9, 0.4 + n / max(sum(reply_h.values()), 1) * 0.5), 2),
                "evidence_count": n,
                "evidence": [f"{int(reply_h[a])} replies sent in the {_hm(a)} hour", f"{int(reply_h[b])} replies sent in the {_hm(b)} hour"],
            })

    # 5. Buffers between meetings: does plan completion drop on heavy-meeting days?
    adher = {f.day: f.value for f in by_name.get("plan_adherence", [])}
    load = {f.day: f.value for f in by_name.get("meeting_minutes", [])}
    heavy = [adher[d] for d in adher if load.get(d, 0) >= 180]
    light = [adher[d] for d in adher if load.get(d, 0) < 180]
    if len(heavy) >= 3 and len(light) >= 3 and statistics.mean(light) - statistics.mean(heavy) >= 0.1:
        hv, lt = statistics.mean(heavy), statistics.mean(light)
        out.append({
            "key": "meeting_buffer",
            "statement": f"On days with 3+ hours of meetings you complete about {hv:.0%} of your plan, versus {lt:.0%} on lighter days. "
                         "A 15-minute buffer after meetings and a lighter plan on heavy days should be more realistic.",
            "params": {"buffer_minutes": 15, "heavy_day_minutes": 180, "heavy_day_load_factor": round(max(0.75, hv / lt), 2)},
            "confidence": round(min(0.9, 0.4 + (lt - hv) + (len(heavy) + len(light)) / 60), 2),
            "evidence_count": len(heavy) + len(light),
            "evidence": [f"{len(heavy)} heavy-meeting days, average completion {hv:.0%}",
                         f"{len(light)} lighter days, average completion {lt:.0%}"],
        })

    # 6. Lightest meeting day of the week.
    by_wd: dict[int, list[float]] = defaultdict(list)
    for d, v in load.items():
        if d.weekday() in (owner.pref("working_days") or [0, 1, 2, 3, 4]):
            by_wd[d.weekday()].append(v)
    full = {wd: statistics.mean(v) for wd, v in by_wd.items() if len(v) >= 2}
    if len(full) >= 3:
        wd = min(full, key=lambda k: full[k])
        avg_all = statistics.mean(full.values())
        if avg_all - full[wd] >= 30:
            name = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"][wd]
            out.append({
                "key": "light_meeting_day",
                "statement": f"{name}s are your lightest meeting days ({full[wd]:.0f} minutes of meetings on average, "
                             f"versus {avg_all:.0f} across the week). They suit your largest pieces of deep work.",
                "params": {"weekday": wd},
                "confidence": round(min(0.85, 0.4 + (avg_all - full[wd]) / 300 + len(by_wd[wd]) / 20), 2),
                "evidence_count": len(by_wd[wd]),
                "evidence": [f"{len(by_wd[wd])} {name}s observed", f"Weekly average {avg_all:.0f} meeting minutes per day"],
            })
    return out


def generate_facts(db: Session, owner: Owner, now: dt.datetime | None = None, window_days: int = 28,
                   use_llm: bool = True) -> list[LearnedFact]:
    """Weekly job body: features -> candidate facts (status 'suggested'). Never auto-confirms."""
    today = local_now(owner, now).date()
    cands = [c for c in _candidates(db, owner, today, window_days) if not is_sensitive(c["statement"])]
    if use_llm and cands:
        from .jarvis.llm import rephrase_facts

        cands = [c for c in rephrase_facts(cands) if not is_sensitive(c["statement"])]
    out = []
    for c in cands:
        rows = db.execute(select(LearnedFact).where(LearnedFact.owner_id == owner.id, LearnedFact.key == c["key"])
                          .order_by(LearnedFact.created_at.desc())).scalars().all()
        same = next((r for r in rows if r.params == c["params"]), None)
        if same:  # same conclusion: refresh evidence, keep the owner's decision
            same.evidence_count, same.evidence, same.confidence = c["evidence_count"], c["evidence"], c["confidence"]
            if same.status != "confirmed":
                same.statement = c["statement"]
            same.updated_at = utcnow()
            out.append(same)
            continue
        for r in rows:  # a newer conclusion replaces an undecided older one
            if r.status == "suggested":
                db.delete(r)
        fact = LearnedFact(owner_id=owner.id, status="suggested", **c)
        db.add(fact)
        out.append(fact)
    db.flush()
    return out


def confirmed_params(db: Session, owner: Owner) -> dict[str, dict[str, Any]]:
    """The only learned data the planner may use."""
    rows = db.execute(select(LearnedFact).where(LearnedFact.owner_id == owner.id, LearnedFact.status == "confirmed")
                      .order_by(LearnedFact.decided_at)).scalars()
    return {r.key: r.params for r in rows}


def fact_dict(f: LearnedFact) -> dict[str, Any]:
    from .timeutil import iso

    return {"id": f.id, "key": f.key, "statement": f.statement, "params": f.params, "confidence": f.confidence,
            "evidence_count": f.evidence_count, "evidence": f.evidence, "status": f.status,
            "updated_at": iso(f.updated_at), "decided_at": iso(f.decided_at)}


def validate_fact_params(key: str, params: dict[str, Any]) -> dict[str, Any]:
    """Owner edits must stay machine-usable."""
    if key == "focus_window":
        s, e = parse_hm(params["start"]), parse_hm(params["end"])
        if e <= s:
            raise ValueError("end must be after start")
        return {"start": params["start"], "end": params["end"]}
    if key.startswith("duration_multiplier."):
        m = float(params["multiplier"])
        if not 0.3 <= m <= 5:
            raise ValueError("multiplier out of range")
        return {"kind": key.split(".")[1], "multiplier": round(m, 2)}
    if key.startswith("reply_expectation."):
        return {"tier": key.split(".")[1], "median_minutes": max(1, int(params["median_minutes"]))}
    if key == "admin_batch":
        slots = [str(s) for s in params["slots"]][:2]
        [parse_hm(s) for s in slots]
        return {"slots": slots}
    if key == "meeting_buffer":
        return {"buffer_minutes": min(60, max(0, int(params["buffer_minutes"]))),
                "heavy_day_minutes": int(params.get("heavy_day_minutes", 180)),
                "heavy_day_load_factor": min(1.0, max(0.5, float(params.get("heavy_day_load_factor", 0.8))))}
    if key == "light_meeting_day":
        weekday = int(params["weekday"])
        if not 0 <= weekday <= 6:
            raise ValueError("weekday must be 0 (Monday) to 6 (Sunday)")
        return {"weekday": weekday}
    return params


_WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
_KIND_LABELS = {"deep": "Deep-work", "admin": "Admin", "comms": "Communication"}
_TIER_LABELS = {"vip": "VIP contacts", "team": "your team", "other": "other contacts"}


def edited_statement(key: str, params: dict[str, Any]) -> str | None:
    """The sentence for a fact whose values the owner set by hand, so the text always matches what the planner uses."""
    if key == "focus_window":
        return f"Your deep work goes best between {params['start']} and {params['end']} (set by you)."
    if key.startswith("duration_multiplier."):
        label = _KIND_LABELS.get(params["kind"], str(params["kind"]).capitalize())
        return f"{label} tasks take about {params['multiplier']:g}× your estimates (set by you)."
    if key.startswith("reply_expectation."):
        minutes = params["median_minutes"]
        nice = f"{minutes} minutes" if minutes < 90 else f"{minutes / 60:.1f} hours"
        return f"You usually reply to {_TIER_LABELS.get(params['tier'], params['tier'])} within {nice} (set by you)."
    if key == "admin_batch":
        return f"Replies are batched around {' and '.join(params['slots'])} (set by you)."
    if key == "meeting_buffer":
        return f"Keep {params['buffer_minutes']} minutes free after each meeting (set by you)."
    if key == "light_meeting_day":
        return f"{_WEEKDAYS[params['weekday']]}s are your lightest meeting days and suit your largest pieces of deep work (set by you)."
    return None


def metrics(db: Session, owner: Owner, days: int = 14, now: dt.datetime | None = None) -> list[dict[str, Any]]:
    """Evaluation trends for the Insights page."""
    today = local_now(owner, now).date()
    since = today - dt.timedelta(days=days)
    rows = db.execute(select(DailyFeature).where(
        DailyFeature.owner_id == owner.id, DailyFeature.day >= since,
        DailyFeature.name.in_(["plan_adherence", "priorities_completed", "reply_latency.all", "deep_work_minutes", "meeting_minutes"]),
    )).scalars().all()
    by_day: dict[dt.date, dict[str, float]] = defaultdict(dict)
    for r in rows:
        by_day[r.day][r.name] = r.value
    out = []
    for i in range(days, -1, -1):
        d = today - dt.timedelta(days=i)
        f = by_day.get(d, {})
        if not f:
            continue
        out.append({
            "day": d.isoformat(),
            "plan_adherence": f.get("plan_adherence"),
            "priorities_completed": f.get("priorities_completed"),
            "reply_latency_minutes": round(f["reply_latency.all"] / 60, 1) if "reply_latency.all" in f else None,
            "deep_work_minutes": f.get("deep_work_minutes"),
            "meeting_minutes": f.get("meeting_minutes"),
        })
    return out
