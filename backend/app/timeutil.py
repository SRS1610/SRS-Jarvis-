from __future__ import annotations

import datetime as dt
from zoneinfo import ZoneInfo

from .models import Owner, utcnow


def tz_of(owner: Owner) -> ZoneInfo:
    try:
        return ZoneInfo(owner.timezone or "UTC")
    except Exception:
        return ZoneInfo("UTC")


def now_utc() -> dt.datetime:
    return utcnow()


def local_now(owner: Owner, now: dt.datetime | None = None) -> dt.datetime:
    return (now or now_utc()).astimezone(tz_of(owner))


def parse_hm(s: str) -> dt.time:
    h, m = s.split(":")
    return dt.time(int(h), int(m))


def at(owner: Owner, day: dt.date, hm: str | dt.time) -> dt.datetime:
    """Local wall-clock time on `day`, returned as aware UTC."""
    t = parse_hm(hm) if isinstance(hm, str) else hm
    return dt.datetime.combine(day, t, tzinfo=tz_of(owner)).astimezone(dt.UTC)


def day_bounds(owner: Owner, day: dt.date) -> tuple[dt.datetime, dt.datetime]:
    start = at(owner, day, dt.time(0, 0))
    return start, at(owner, day + dt.timedelta(days=1), dt.time(0, 0))


def in_quiet_hours(owner: Owner, now: dt.datetime | None = None) -> bool:
    q = owner.pref("quiet_hours") or {}
    if not q.get("start") or not q.get("end"):
        return False
    t = local_now(owner, now).time()
    s, e = parse_hm(q["start"]), parse_hm(q["end"])
    return (s <= t < e) if s <= e else (t >= s or t < e)


def iso(d: dt.datetime | None) -> str | None:
    return d.astimezone(dt.UTC).isoformat().replace("+00:00", "Z") if d else None


def parse_iso(s: str) -> dt.datetime:
    d = dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
    return d if d.tzinfo else d.replace(tzinfo=dt.UTC)


def fmt_local(owner: Owner, d: dt.datetime) -> str:
    return d.astimezone(tz_of(owner)).strftime("%H:%M")
