"""Suggestions for working better, from the daily figures Argus already keeps.

Each rule reads only the nightly DailyFeature numbers and the slip reasons the owner gave in the
evening review: no message content, nothing about health, money, beliefs or relationships. A rule
speaks only when it has enough days behind it, and says what it saw, so the owner can judge it.
The owner can put a suggestion aside for 30 days.
"""
from __future__ import annotations

import datetime as dt
import statistics
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass, field
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import learning
from .models import ActivityEvent, DailyFeature, Owner, utcnow
from .timeutil import at, local_now, parse_hm

WINDOW_DAYS = 14
MIN_DAYS = 5  # fewer days than this is not a pattern
DISMISS_DAYS = 30


@dataclass
class Improvement:
    key: str
    area: str  # meetings | focus | replies | planning | balance
    title: str  # what Argus saw, in one line
    advice: str  # what to try
    evidence: str  # the numbers behind it
    link: dict[str, str] | None = None
    score: float = 0.0  # how strongly the numbers say it; the list is sorted by it
    days: int = field(default=0)

    def as_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d.pop("score")
        return d


def _pct(x: float) -> str:
    return f"{round(x * 100)}%"


def _hours(minutes: float) -> str:
    h = minutes / 60
    return f"{h:.1f} hours".replace(".0 hours", " hours") if h >= 1 else f"{round(minutes)} minutes"


KIND_NAMES = {"deep": "Deep work", "admin": "Admin", "comms": "Replying", "meeting_prep": "Meeting preparation"}


def dismissed(owner: Owner, today: dt.date) -> dict[str, str]:
    """Suggestions put aside, with the day each may come back. Expired entries are left out."""
    raw = (owner.prefs or {}).get("dismissed_improvements") or {}
    return {k: v for k, v in raw.items() if isinstance(v, str) and v > today.isoformat()}


def dismiss(owner: Owner, key: str, today: dt.date) -> str:
    until = (today + dt.timedelta(days=DISMISS_DAYS)).isoformat()
    kept = dismissed(owner, today)
    kept[key] = until
    owner.prefs = {**(owner.prefs or {}), "dismissed_improvements": kept}
    return until


def suggestions(db: Session, owner: Owner, now: dt.datetime | None = None, *, include_dismissed: bool = False) -> dict[str, Any]:
    now = now or utcnow()
    today = local_now(owner, now).date()
    since = today - dt.timedelta(days=WINDOW_DAYS)
    rows = db.execute(select(DailyFeature).where(
        DailyFeature.owner_id == owner.id, DailyFeature.day >= since, DailyFeature.day < today)).scalars().all()
    by_day: dict[dt.date, dict[str, tuple[float, int]]] = defaultdict(dict)
    for r in rows:
        by_day[r.day][r.name] = (r.value, r.n)
    # A day counts when the nightly job saw it as a working day the owner used Argus on.
    days = sorted(d for d, f in by_day.items() if "plan_adherence" in f or f.get("meeting_count", (0, 0))[0] > 0)
    out: list[Improvement] = []
    if len(days) >= MIN_DAYS:
        out = _rules(db, owner, {d: by_day[d] for d in days}, since, now)
    hidden = dismissed(owner, today)
    shown = [i for i in out if include_dismissed or i.key not in hidden]
    shown.sort(key=lambda i: -i.score)
    return {"days_observed": len(days), "needed_days": MIN_DAYS, "window_days": WINDOW_DAYS,
            "improvements": [i.as_dict() | ({"dismissed_until": hidden[i.key]} if i.key in hidden else {}) for i in shown],
            "dismissed": len([i for i in out if i.key in hidden])}


def _vals(days: dict[dt.date, dict[str, tuple[float, int]]], name: str) -> list[float]:
    return [f[name][0] for f in days.values() if name in f]


def _rules(db: Session, owner: Owner, days: dict[dt.date, dict[str, tuple[float, int]]], since: dt.date,
           now: dt.datetime) -> list[Improvement]:
    out: list[Improvement] = []
    n = len(days)
    wh = owner.pref("working_hours")
    work_min = (dt.datetime.combine(dt.date.min, parse_hm(wh["end"])) - dt.datetime.combine(dt.date.min, parse_hm(wh["start"]))).total_seconds() / 60

    # Meetings take most of the day.
    meetings = _vals(days, "meeting_minutes")
    if meetings and work_min > 0:
        share = statistics.mean(meetings) / work_min
        if share >= 0.45:
            out.append(Improvement(
                "meeting_heavy", "meetings", f"Meetings take {_pct(share)} of your working day",
                "Look at your recurring meetings: shorten the ones that can be 25 minutes, and decline or send someone "
                "to those where you only listen. Keep one morning a week free of them.",
                f"On average {_hours(statistics.mean(meetings))} of meetings a day over {len(meetings)} days, "
                f"against a working day of {_hours(work_min)}.", score=share, days=len(meetings)))

    # Meeting-heavy days sink the plan.
    heavy = [f["plan_adherence"][0] for f in days.values() if "plan_adherence" in f and f.get("meeting_minutes", (0, 0))[0] >= 180]
    light = [f["plan_adherence"][0] for f in days.values() if "plan_adherence" in f and f.get("meeting_minutes", (0, 0))[0] < 180]
    if len(heavy) >= 2 and len(light) >= 2 and statistics.mean(light) - statistics.mean(heavy) >= 0.2:
        h, lo = statistics.mean(heavy), statistics.mean(light)
        out.append(Improvement(
            "heavy_days", "planning", f"On days with 3 hours of meetings or more you finish {_pct(h)} of your plan",
            "Plan less on those days: one priority, not three, and leave replies for the gaps between meetings. "
            "Where you can, group meetings on the same days so the others stay clear.",
            f"{_pct(h)} of planned items done on {len(heavy)} meeting-heavy days, against {_pct(lo)} on {len(light)} other days.",
            link={"href": "/plan", "label": "Open the plan"}, score=lo - h + 0.3, days=len(heavy) + len(light)))

    # No long stretch without a meeting.
    free = _vals(days, "free_block_longest_min")
    if len(free) >= MIN_DAYS:
        short = [m for m in free if m < 90]
        if len(short) / len(free) >= 0.5:
            out.append(Improvement(
                "no_long_block", "focus", f"On {len(short)} of {len(free)} days you had no 90 minutes without a meeting",
                "Book a 90-minute focus block in your calendar on two mornings a week, before others fill them.",
                f"The longest meeting-free stretch was under 90 minutes on {len(short)} of {len(free)} days "
                f"(median {round(statistics.median(free))} minutes).",
                link={"href": "/calendar", "label": "Open the calendar"}, score=len(short) / len(free), days=len(free)))

    # Little deep work.
    deep = _vals(days, "deep_work_minutes")
    if len(deep) >= MIN_DAYS and statistics.mean(deep) < 60:
        out.append(Improvement(
            "low_deep_work", "focus", "Less than an hour of focused work a day",
            "Start a focus session when you begin your most important task, and stop it when you are done. "
            "Argus learns from them when your focus works best and, once you confirm it, plans deep work there.",
            f"{round(statistics.mean(deep))} minutes of focus sessions a day on average, over {len(deep)} days.",
            score=0.5 + (60 - statistics.mean(deep)) / 120, days=len(deep)))

    # The plan asks too much.
    adherence = _vals(days, "plan_adherence")
    if len(adherence) >= MIN_DAYS and statistics.mean(adherence) < 0.6:
        out.append(Improvement(
            "overcommitted", "planning", f"You finish {_pct(statistics.mean(adherence))} of what is planned",
            "A plan you finish is worth more than a long one. Keep to three priorities and let Argus leave "
            "the rest for tomorrow.",
            f"{_pct(statistics.mean(adherence))} of planned items done on average, over {len(adherence)} days.",
            link={"href": "/plan", "label": "Open the plan"}, score=1 - statistics.mean(adherence), days=len(adherence)))

    # Tasks take longer than planned, unless the owner already confirmed it and the planner allows for it.
    confirmed = learning.confirmed_params(db, owner)
    for kind in KIND_NAMES:
        if f"duration_multiplier.{kind}" in confirmed:
            continue
        ratios = [(f[f"duration_ratio.{kind}"]) for f in days.values() if f"duration_ratio.{kind}" in f]
        samples = sum(c for _, c in ratios)
        if len(ratios) >= 3 and samples >= 4:
            r = statistics.median(v for v, _ in ratios)
            if r >= 1.2:
                out.append(Improvement(
                    f"underestimate.{kind}", "planning", f"{KIND_NAMES[kind]} takes {round((r - 1) * 100)}% longer than planned",
                    f"Plan {KIND_NAMES[kind].lower()} blocks {round((r - 1) * 100)}% longer. If Argus has suggested "
                    "this as a pattern on Insights, confirm it and the planner will do it for you.",
                    f"Median {r:.2f} times the estimate, from {samples} finished items on {len(ratios)} days.",
                    link={"href": "/insights#facts-suggested", "label": "See the patterns"}, score=r - 0.5, days=len(ratios)))

    # VIPs wait.
    vip = [f["reply_latency.vip"][0] for f in days.values() if "reply_latency.vip" in f]
    if len(vip) >= 3 and statistics.median(vip) >= 4 * 3600:
        m = statistics.median(vip) / 60
        out.append(Improvement(
            "slow_vip_replies", "replies", f"Your most important people wait {_hours(m)} for an answer",
            "Answer the people who matter most first, in the reply batch Argus plans each day. A short reply "
            "now beats a full one tomorrow.",
            f"Median time to reply to important contacts: {_hours(m)}, on {len(vip)} days.",
            link={"href": "/inbox", "label": "Open the inbox"}, score=0.6 + min(m / 1440, 0.4), days=len(vip)))

    # Replies outside working hours.
    start_h, end_h = parse_hm(wh["start"]).hour, parse_hm(wh["end"]).hour
    by_hour: Counter[int] = Counter()
    for f in days.values():
        for name, (v, _) in f.items():
            if name.startswith("reply_hour."):
                by_hour[int(name[-2:])] += int(v)
    total = sum(by_hour.values())
    late = sum(c for h, c in by_hour.items() if not (start_h <= h < end_h))
    if total >= 10 and late / total >= 0.25:
        out.append(Improvement(
            "after_hours", "balance", f"{_pct(late / total)} of your replies go out outside working hours",
            "Keep a reply batch before the end of the day, and leave what comes later for the morning. Most "
            "messages can wait until then.",
            f"{late} of {total} replies were sent before {wh['start']} or after {wh['end']}.",
            score=late / total, days=n))

    # The reasons the owner gave for slips.
    start = at(owner, since, "00:00")
    reasons = Counter(str((e.props or {}).get("reason", "other")) for e in db.execute(select(ActivityEvent).where(
        ActivityEvent.owner_id == owner.id, ActivityEvent.kind == "plan_item_slipped",
        ActivityEvent.ts >= start, ActivityEvent.ts < now)).scalars())
    interruptions = reasons["interrupted"] + reasons["meetings"]
    if interruptions >= 3:
        out.append(Improvement(
            "interruptions", "focus", "Meetings and interruptions are the main reason plans slip",
            "Do the most important task first thing, before messages and meetings start, and say no to "
            "meetings that land on a focus block.",
            f"In your evening reviews, {interruptions} items slipped because of meetings or interruptions in the last {WINDOW_DAYS} days.",
            score=0.4 + interruptions / 20, days=n))
    if reasons["low_energy"] >= 3:
        out.append(Improvement(
            "low_energy", "focus", "Low energy keeps coming up when plans slip",
            "Put demanding work in the hours you report the most energy, and lighter work after lunch. The "
            "energy check-ins in Settings help Argus find those hours.",
            f"{reasons['low_energy']} items slipped for low energy in the last {WINDOW_DAYS} days.",
            link={"href": "/settings#checkins", "label": "Set check-ins"}, score=0.4 + reasons["low_energy"] / 20, days=n))
    if reasons["blocked"] >= 3:
        out.append(Improvement(
            "blocked", "planning", "Work keeps waiting on someone else",
            "When something is blocked, send the follow-up first thing in the morning, before the rest of the plan.",
            f"{reasons['blocked']} items slipped because they were blocked in the last {WINDOW_DAYS} days.",
            score=0.4 + reasons["blocked"] / 20, days=n))
    return out


# --------------------------------------------------------------------- the weekly email
def _avg(vals: list[float | None]) -> float | None:
    got = [v for v in vals if v is not None]
    return sum(got) / len(got) if got else None


def week_figures(db: Session, owner: Owner, now: dt.datetime | None = None) -> dict[str, Any]:
    """The last seven days against the seven before, from the same daily figures as the Insights page."""
    now = now or utcnow()
    today = local_now(owner, now).date()
    rows = learning.metrics(db, owner, days=14, now=now)
    week_start = today - dt.timedelta(days=7)
    this = [r for r in rows if week_start.isoformat() <= r["day"] < today.isoformat()]
    before = [r for r in rows if r["day"] < week_start.isoformat()]
    keys = ("plan_adherence", "priorities_completed", "reply_latency_minutes", "deep_work_minutes", "meeting_minutes")
    return {"from": week_start.isoformat(), "to": (today - dt.timedelta(days=1)).isoformat(), "days": len(this),
            "this_week": {k: _avg([r[k] for r in this]) for k in keys},
            "week_before": {k: _avg([r[k] for r in before]) for k in keys}}


def _line(label: str, now: float | None, before: float | None, fmt: Any, better: str) -> str:
    if now is None:
        return f"- {label}: no figures this week"
    text = f"- {label}: {fmt(now)}"
    if before is not None and fmt(before) != fmt(now):
        up = now > before
        good = up if better == "up" else not up
        text += f" ({'up' if up else 'down'} from {fmt(before)}{', better' if good else ''})"
    return text


def weekly_email(db: Session, owner: Owner, frontend_url: str, now: dt.datetime | None = None) -> tuple[str, str]:
    """Subject and plain text of the Monday summary. Figures and suggestions only: no message, no name
    of anyone the owner wrote to, nothing from a calendar entry's title."""
    w = week_figures(db, owner, now)
    t, b = w["this_week"], w["week_before"]
    first = dt.date.fromisoformat(w["from"])
    last = dt.date.fromisoformat(w["to"])
    span = f"{first.day} {first:%B} to {last.day} {last:%B}"
    lines = [
        _line("Plan finished", t["plan_adherence"], b["plan_adherence"], lambda v: _pct(v), "up"),
        _line("Priorities completed a day", t["priorities_completed"], b["priorities_completed"], lambda v: f"{v:.1f}", "up"),
        _line("Focused work a day", t["deep_work_minutes"], b["deep_work_minutes"], lambda v: _hours(v), "up"),
        _line("Meetings a day", t["meeting_minutes"], b["meeting_minutes"], lambda v: _hours(v), "down"),
        _line("Time to reply", t["reply_latency_minutes"], b["reply_latency_minutes"], lambda v: _hours(v), "down"),
    ]
    tips = suggestions(db, owner, now)["improvements"][:3]
    if tips:
        tip_text = "\n\n".join(f"{i + 1}. {s['title']}.\n   {s['advice']}\n   ({s['evidence']})" for i, s in enumerate(tips))
    else:
        tip_text = "Nothing stands out this week. Keep going as you are."
    name = owner.name or "there"
    body = f"""Hello {name},

Your week with Argus, {span} ({w['days']} {'day' if w['days'] == 1 else 'days'} with figures):

{chr(10).join(lines)}

What to try next week:

{tip_text}

The details, and the patterns waiting for your decision, are on the Insights page:
{frontend_url.rstrip('/')}/insights

This email holds figures only, never what your messages or meetings say. Turn it off in Settings,
under Reviews and summaries.
"""
    return f"Your week with Argus: {span}", body
