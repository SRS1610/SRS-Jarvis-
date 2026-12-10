"""Heuristic triage: urgency, needs-reply, suggested action, deadline extraction.

Deterministic and offline so it is testable and free. When an Anthropic key is configured the
fast model can refine the result (see jarvis/llm.py::classify_item); content is redacted first.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import math
import re
from zoneinfo import ZoneInfo

from .models import EMBED_DIM

_URGENT = re.compile(r"(?i)\b(urgent|asap|immediately|right away|time[- ]sensitive|today|eod|end of day|overdue|final notice|blocker|blocked)\b")
_SOON = re.compile(r"(?i)\b(tomorrow|this week|by (mon|tue|wed|thu|fri|sat|sun)\w*|deadline|due)\b")
_ASK = re.compile(r"(?i)(\?|\b(can you|could you|would you|please (confirm|review|send|advise|let me know|reply|share|approve|sign)|let me know|are you (free|available)|what do you think|your thoughts|need your|waiting (on|for) you|rsvp)\b)")
_BULK = re.compile(r"(?i)(no-?reply|do-?not-?reply|newsletter|notifications?@|mailer-daemon|digest|unsubscribe|receipt|invoice #)")
_SCHEDULE = re.compile(r"(?i)\b(meet|meeting|call|schedule|reschedule|calendar|availability|catch up|sync)\b")
_WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
_BY = re.compile(
    r"(?i)\b(?:by|before|due|until|no later than)\s+(?:the\s+)?(?:end of (?:the )?day\s+)?"
    r"(today|tonight|eod|end of day|tomorrow|mon\w*|tue\w*|wed\w*|thu\w*|fri\w*|sat\w*|sun\w*|\d{4}-\d{2}-\d{2})"
    r"(?:\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?)?"
)
TIER_WEIGHT = {"vip": 1.0, "team": 0.7, "other": 0.4}


def extract_deadline(text: str, received_at: dt.datetime, tz: ZoneInfo) -> dt.datetime | None:
    m = _BY.search(text or "")
    if not m:
        return None
    word = m.group(1).lower()
    base = received_at.astimezone(tz)
    day = base.date()
    hour, minute = 17, 0
    if word in ("today", "tonight", "eod", "end of day"):
        pass
    elif word == "tomorrow":
        day += dt.timedelta(days=1)
    elif word[:3] in _WEEKDAYS:
        delta = (_WEEKDAYS.index(word[:3]) - day.weekday()) % 7
        day += dt.timedelta(days=delta or 7)
    else:
        try:
            day = dt.date.fromisoformat(word)
        except ValueError:
            return None
    if m.group(2) and (m.group(4) or m.group(3)):
        h = int(m.group(2))
        if m.group(4):
            h = h % 12 + (12 if m.group(4).lower() == "pm" else 0)
        if h <= 23:
            hour, minute = h, min(int(m.group(3) or 0), 59)
    return dt.datetime.combine(day, dt.time(hour, minute), tzinfo=tz).astimezone(dt.UTC)


def triage(
    *,
    subject: str,
    body: str,
    sender: str,
    tier: str,
    direction: str,
    labels: list[str],
    received_at: dt.datetime,
    now: dt.datetime,
    tz: ZoneInfo,
) -> dict:
    text = f"{subject}\n{body}"
    bulk = bool(_BULK.search(sender) or "bulk" in labels or _BULK.search(subject))
    deadline = extract_deadline(text, received_at, tz)
    if direction == "out":
        return {"urgency_score": 0.0, "needs_reply": False, "suggested_action": "none", "deadline_at": None}
    if "call" in labels:  # a call has no text to read: a missed one asks for a call or a message back
        missed = "missed" in labels
        score = 0.15 + 0.3 * TIER_WEIGHT.get(tier, 0.4) + (0.2 if missed else 0.0)
        return {"urgency_score": round(score, 3), "needs_reply": missed, "suggested_action": "reply" if missed else "none",
                "deadline_at": None}

    score = 0.15 + 0.3 * TIER_WEIGHT.get(tier, 0.4)
    if _URGENT.search(text):
        score += 0.3
    elif _SOON.search(text):
        score += 0.15
    if deadline:
        hours = (deadline - now).total_seconds() / 3600
        score += 0.25 if hours <= 24 else 0.15 if hours <= 72 else 0.05
    asks = bool(_ASK.search(text))
    if asks:
        score += 0.1
    if bulk:
        score *= 0.25
    needs_reply = asks and not bulk
    if bulk:
        action = "archive"
    elif needs_reply and _SCHEDULE.search(text):
        action = "schedule"
    elif needs_reply:
        action = "reply"
    else:
        action = "read"
    return {
        "urgency_score": round(min(score, 1.0), 3),
        "needs_reply": needs_reply,
        "suggested_action": action,
        "deadline_at": deadline,
    }


def embed(text: str) -> list[float]:
    """Dependency-free hashed bag-of-words embedding (signed feature hashing, L2-normalised).

    Good enough for recall-oriented inbox search; swap for a provider embedding by replacing this function.
    """
    vec = [0.0] * EMBED_DIM
    for tok in re.findall(r"[a-z0-9]{2,}", (text or "").lower()):
        h = int.from_bytes(hashlib.blake2b(tok.encode(), digest_size=8).digest(), "big")
        vec[h % EMBED_DIM] += 1.0 if (h >> 63) else -1.0
    norm = math.sqrt(sum(x * x for x in vec)) or 1.0
    return [x / norm for x in vec]


def cosine(a: list[float], b: list[float]) -> float:
    return sum(x * y for x, y in zip(a, b, strict=False))
