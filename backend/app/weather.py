"""The day's weather for the place the owner chose in Settings.

Two sources: Open-Meteo (no account or key; only the place's coordinates and the owner's time zone are
sent) and a made-up forecast for DEMO mode, so the demo stays offline. Forecasts are kept for half an
hour per place and day; a failed request is remembered for a few minutes, so a service that is down is
not asked again on every turn.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import logging
import math
import re
import threading
import time
from collections import Counter
from dataclasses import asdict, dataclass, field
from typing import Any

import httpx

from .config import get_settings
from .models import Owner
from .timeutil import local_now

log = logging.getLogger(__name__)

FRESH_FOR = 30 * 60  # seconds a forecast is reused
FAILED_FOR = 3 * 60  # seconds a failure is remembered
TIMEOUT = 4.0

# WMO weather interpretation codes, as Open-Meteo reports them: (by day, by night, how it feels)
CODES: dict[int, tuple[str, str, str]] = {
    0: ("sunny", "clear", "bright"),
    1: ("mostly sunny", "mostly clear", "bright"),
    2: ("partly cloudy", "partly cloudy", "mixed"),
    3: ("overcast", "overcast", "gloomy"),
    45: ("foggy", "foggy", "gloomy"), 48: ("foggy", "foggy", "gloomy"),
    51: ("light drizzle", "light drizzle", "gloomy"), 53: ("drizzle", "drizzle", "gloomy"),
    55: ("heavy drizzle", "heavy drizzle", "wet"), 56: ("freezing drizzle", "freezing drizzle", "wet"),
    57: ("freezing drizzle", "freezing drizzle", "wet"),
    61: ("light rain", "light rain", "wet"), 63: ("rain", "rain", "wet"), 65: ("heavy rain", "heavy rain", "wet"),
    66: ("freezing rain", "freezing rain", "wet"), 67: ("freezing rain", "freezing rain", "wet"),
    71: ("light snow", "light snow", "wintry"), 73: ("snow", "snow", "wintry"), 75: ("heavy snow", "heavy snow", "wintry"),
    77: ("snow grains", "snow grains", "wintry"),
    80: ("light showers", "light showers", "wet"), 81: ("showers", "showers", "wet"), 82: ("heavy showers", "heavy showers", "wet"),
    85: ("snow showers", "snow showers", "wintry"), 86: ("heavy snow showers", "heavy snow showers", "wintry"),
    95: ("thunderstorms", "thunderstorms", "stormy"), 96: ("thunderstorms with hail", "thunderstorms with hail", "stormy"),
    99: ("thunderstorms with hail", "thunderstorms with hail", "stormy"),
}
FEEL_WORDS = {"bright": "bright", "mixed": "a mix of sun and cloud", "gloomy": "gloomy", "wet": "wet", "stormy": "stormy",
              "wintry": "wintry"}
PARTS = (("morning", 6, 12), ("afternoon", 12, 18), ("evening", 18, 22))

# Places the demo knows without a network, and where the demo starts from the owner's time zone.
# (name, region, country, latitude, longitude, time zone, unit)
KNOWN_PLACES: tuple[tuple[str, str, str, float, float, str, str], ...] = (
    ("Manila", "Metro Manila", "Philippines", 14.60, 120.98, "Asia/Manila", "celsius"),
    ("Cebu City", "Central Visayas", "Philippines", 10.32, 123.89, "", "celsius"),
    ("Singapore", "", "Singapore", 1.29, 103.85, "Asia/Singapore", "celsius"),
    ("Kuala Lumpur", "", "Malaysia", 3.14, 101.69, "Asia/Kuala_Lumpur", "celsius"),
    ("Jakarta", "", "Indonesia", -6.21, 106.85, "Asia/Jakarta", "celsius"),
    ("Bangkok", "", "Thailand", 13.75, 100.50, "Asia/Bangkok", "celsius"),
    ("Ho Chi Minh City", "", "Vietnam", 10.82, 106.63, "Asia/Ho_Chi_Minh", "celsius"),
    ("Hong Kong", "", "Hong Kong", 22.32, 114.17, "Asia/Hong_Kong", "celsius"),
    ("Shanghai", "", "China", 31.23, 121.47, "Asia/Shanghai", "celsius"),
    ("Taipei", "", "Taiwan", 25.03, 121.57, "Asia/Taipei", "celsius"),
    ("Seoul", "", "South Korea", 37.57, 126.98, "Asia/Seoul", "celsius"),
    ("Tokyo", "", "Japan", 35.68, 139.69, "Asia/Tokyo", "celsius"),
    ("Bengaluru", "Karnataka", "India", 12.97, 77.59, "", "celsius"),
    ("Mumbai", "Maharashtra", "India", 19.08, 72.88, "", "celsius"),
    ("Delhi", "", "India", 28.61, 77.21, "", "celsius"),
    ("Kolkata", "West Bengal", "India", 22.57, 88.36, "Asia/Kolkata", "celsius"),
    ("Dubai", "", "United Arab Emirates", 25.20, 55.27, "Asia/Dubai", "celsius"),
    ("Sydney", "New South Wales", "Australia", -33.87, 151.21, "Australia/Sydney", "celsius"),
    ("Melbourne", "Victoria", "Australia", -37.81, 144.96, "Australia/Melbourne", "celsius"),
    ("Auckland", "", "New Zealand", -36.85, 174.76, "Pacific/Auckland", "celsius"),
    ("London", "England", "United Kingdom", 51.51, -0.13, "Europe/London", "celsius"),
    ("Dublin", "", "Ireland", 53.35, -6.26, "Europe/Dublin", "celsius"),
    ("Paris", "", "France", 48.86, 2.35, "Europe/Paris", "celsius"),
    ("Berlin", "", "Germany", 52.52, 13.40, "Europe/Berlin", "celsius"),
    ("Amsterdam", "", "Netherlands", 52.37, 4.90, "Europe/Amsterdam", "celsius"),
    ("Madrid", "", "Spain", 40.42, -3.70, "Europe/Madrid", "celsius"),
    ("Rome", "", "Italy", 41.90, 12.50, "Europe/Rome", "celsius"),
    ("Johannesburg", "Gauteng", "South Africa", -26.20, 28.05, "Africa/Johannesburg", "celsius"),
    ("Lagos", "", "Nigeria", 6.52, 3.38, "Africa/Lagos", "celsius"),
    ("Nairobi", "", "Kenya", -1.29, 36.82, "Africa/Nairobi", "celsius"),
    ("New York", "New York", "United States", 40.71, -74.01, "America/New_York", "fahrenheit"),
    ("Chicago", "Illinois", "United States", 41.88, -87.63, "America/Chicago", "fahrenheit"),
    ("Denver", "Colorado", "United States", 39.74, -104.99, "America/Denver", "fahrenheit"),
    ("Phoenix", "Arizona", "United States", 33.45, -112.07, "America/Phoenix", "fahrenheit"),
    ("Los Angeles", "California", "United States", 34.05, -118.24, "America/Los_Angeles", "fahrenheit"),
    ("San Francisco", "California", "United States", 37.77, -122.42, "", "fahrenheit"),
    ("Toronto", "Ontario", "Canada", 43.65, -79.38, "America/Toronto", "celsius"),
    ("Vancouver", "British Columbia", "Canada", 49.28, -123.12, "America/Vancouver", "celsius"),
    ("Mexico City", "", "Mexico", 19.43, -99.13, "America/Mexico_City", "celsius"),
    ("São Paulo", "", "Brazil", -23.55, -46.63, "America/Sao_Paulo", "celsius"),
)


class WeatherUnavailable(Exception):
    """The weather source did not answer, or answered with something unusable."""


@dataclass
class Part:
    name: str  # morning | afternoon | evening
    code: int
    label: str
    feel: str
    temp: int
    rain_chance: int | None


@dataclass
class Forecast:
    place: str
    day: str  # ISO date, in the owner's time zone
    unit: str  # celsius | fahrenheit
    source: str  # open-meteo | demo
    code: int
    label: str
    feel: str
    high: int
    low: int
    rain_chance: int | None
    sunrise: str | None  # local "HH:MM"
    sunset: str | None
    current: dict[str, Any] | None  # {temp, code, label, feel, is_day}, today only
    parts: list[Part] = field(default_factory=list)
    summary: str = ""

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


# ------------------------------------------------------------------ settings and words
def place_of(owner: Owner) -> dict[str, Any] | None:
    """The owner's chosen place, or None when the weather is off."""
    w = owner.pref("weather") or {}
    if not w.get("place") or w.get("latitude") is None or w.get("longitude") is None:
        return None
    return {"place": str(w["place"]), "latitude": float(w["latitude"]), "longitude": float(w["longitude"]),
            "unit": "fahrenheit" if w.get("unit") == "fahrenheit" else "celsius"}


def source() -> str:
    """Which source answers: open-meteo, demo or off."""
    s = get_settings()
    chosen = (s.weather_provider or "auto").strip().lower()
    if chosen == "auto":
        return "demo" if s.demo_mode else "open-meteo"
    return chosen if chosen in ("open-meteo", "demo", "off") else "off"


def describe(code: int, is_day: bool = True) -> tuple[str, str]:
    day, night, feel = CODES.get(int(code), ("unsettled", "unsettled", "mixed"))
    return (day if is_day else night), feel


def degrees(value: float, unit: str) -> str:
    return f"{round(value)}°{'F' if unit == 'fahrenheit' else 'C'}"


def _phrase(label: str, feel: str) -> str:
    """'sunny and bright', 'overcast and gloomy', 'partly cloudy': the feeling only where it reads naturally."""
    if label in ("sunny", "mostly sunny") or (feel == "gloomy" and label in ("overcast", "foggy")):
        return f"{label} and {FEEL_WORDS[feel]}"
    return label


def say(f: Forecast) -> str:
    """The forecast in a few spoken sentences: how the day starts, how it changes, and whether to take an umbrella."""
    when = "Today" if f.day == "today" else "Tomorrow"
    first = f.parts[0] if f.parts else None
    opening = _phrase(first.label, first.feel) if first else _phrase(f.label, f.feel)
    out = [f"{when} in {f.place}: {opening}, {degrees(f.low, f.unit)} to {degrees(f.high, f.unit)}."]
    if f.current:
        now_is = "" if first and f.current["label"] == first.label else f" and {f.current['label']}"
        out.append(f"Right now it is {degrees(f.current['temp'], f.unit)}{now_is}.")
    wet = bool(first and first.feel in ("wet", "stormy", "wintry"))
    changes = 0
    for before, p in zip(f.parts, f.parts[1:], strict=False):
        if p.feel == before.feel or changes == 2:
            continue
        changes += 1
        if p.feel in ("wet", "stormy", "wintry"):
            wet = True
            out.append(f"Expect {p.label} in the {p.name}" + (f" ({p.rain_chance}% chance)." if p.rain_chance else "."))
        else:
            out.append(f"The {p.name} turns {_phrase(p.label, p.feel)}.")
    if not wet and (f.rain_chance or 0) >= 50:
        out.append(f"The chance of rain is {f.rain_chance}%.")
    if wet or (f.rain_chance or 0) >= 60:
        out.append("Take an umbrella.")
    return " ".join(out)


def _clean_name(s: Any, most: int = 80) -> str:
    return re.sub(r"[\x00-\x1f\x7f]", "", str(s or "")).strip()[:most]


# ------------------------------------------------------------------ the two sources
def _hour_part(times: list[str], values: list[Any], day: str, start: int, end: int) -> list[Any]:
    return [v for t, v in zip(times, values, strict=False) if t[:10] == day and start <= int(t[11:13]) < end and v is not None]


def _common(codes: list[int]) -> int:
    """The code seen most often; between equals, the more severe (WMO codes rise with severity)."""
    counts = Counter(codes)
    return max(counts, key=lambda c: (counts[c], c))


def _from_open_meteo(data: dict[str, Any], place: str, unit: str, day: dt.date, today: dt.date) -> Forecast:
    try:
        daily = data["daily"]
        i = daily["time"].index(day.isoformat())
        hourly = data.get("hourly") or {}
        times = hourly.get("time") or []
        code = int(daily["weather_code"][i])
        label, feel = describe(code)
        parts = []
        for name, start, end in PARTS:
            codes = [int(c) for c in _hour_part(times, hourly.get("weather_code") or [], day.isoformat(), start, end)]
            temps = _hour_part(times, hourly.get("temperature_2m") or [], day.isoformat(), start, end)
            rain = _hour_part(times, hourly.get("precipitation_probability") or [], day.isoformat(), start, end)
            if codes and temps:
                c = _common(codes)
                plabel, pfeel = describe(c, is_day=name != "evening" or c > 2)
                parts.append(Part(name, c, plabel, pfeel, round(sum(temps) / len(temps)), round(max(rain)) if rain else None))
        current = None
        cur = data.get("current") or {}
        if day == today and cur.get("temperature_2m") is not None and cur.get("weather_code") is not None:
            is_day = bool(cur.get("is_day", 1))
            clabel, cfeel = describe(int(cur["weather_code"]), is_day)
            current = {"temp": round(float(cur["temperature_2m"])), "code": int(cur["weather_code"]), "label": clabel,
                       "feel": cfeel, "is_day": is_day}
        rain_max = (daily.get("precipitation_probability_max") or [None] * (i + 1))[i]
        sunrise = (daily.get("sunrise") or [None] * (i + 1))[i]
        sunset = (daily.get("sunset") or [None] * (i + 1))[i]
        return Forecast(place=place, day="today" if day == today else "tomorrow", unit=unit, source="open-meteo",
                        code=code, label=label, feel=feel, high=round(float(daily["temperature_2m_max"][i])),
                        low=round(float(daily["temperature_2m_min"][i])),
                        rain_chance=round(rain_max) if rain_max is not None else None,
                        sunrise=sunrise[11:16] if sunrise else None, sunset=sunset[11:16] if sunset else None,
                        current=current, parts=parts)
    except (KeyError, ValueError, TypeError, IndexError) as e:
        raise WeatherUnavailable(f"unexpected forecast data: {e}") from e


def _client() -> httpx.Client:
    return httpx.Client(timeout=TIMEOUT)


def _get_json(url: str, params: dict[str, str], http: httpx.Client | None) -> Any:
    client = http or _client()
    try:
        r = client.get(url, params=params)
        r.raise_for_status()
        return r.json()
    finally:
        if http is None:
            client.close()


def _open_meteo(lat: float, lon: float, unit: str, tz: str, http: httpx.Client | None = None) -> dict[str, Any]:
    s = get_settings()
    params = {
        "latitude": f"{lat:.2f}", "longitude": f"{lon:.2f}", "timezone": tz, "forecast_days": "2",
        "temperature_unit": unit,
        "current": "temperature_2m,weather_code,is_day",
        "hourly": "temperature_2m,weather_code,precipitation_probability",
        "daily": "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset",
    }
    try:
        data = _get_json(s.weather_url, params, http)
    except (httpx.HTTPError, ValueError) as e:
        raise WeatherUnavailable(f"the weather service did not answer ({type(e).__name__})") from e
    if not isinstance(data, dict):
        raise WeatherUnavailable("unexpected forecast data")
    return data


def _demo(lat: float, lon: float, place: str, unit: str, day: dt.date, today: dt.date, local_hour: int) -> Forecast:
    """A believable made-up day: the same place and date always get the same weather."""
    seed = int(hashlib.sha256(f"{lat:.2f},{lon:.2f},{day.isoformat()}".encode()).hexdigest()[:8], 16)
    patterns = [(0, 1, 2), (1, 2, 3), (0, 0, 1), (2, 3, 61), (1, 3, 3), (0, 2, 80), (3, 61, 3), (1, 1, 2)]
    morning, afternoon, evening = patterns[seed % len(patterns)]
    # Warm all year in the tropics; further from the equator, cooler on average and with bigger seasons.
    month = day.month if lat >= 0 else (day.month + 6 - 1) % 12 + 1
    season = math.cos((month - 7) / 12 * 2 * math.pi)  # 1 in midsummer, -1 in midwinter
    mean_c = 28 - max(0.0, abs(lat) - 15) * 0.45
    swing = max(0.0, abs(lat) - 10) * 0.22
    high_c = mean_c + swing * season + 3 + (seed >> 8) % 4 - 1.5
    low_c = high_c - 6 - (seed >> 12) % 3

    def conv(c: float) -> int:
        return round(c * 9 / 5 + 32) if unit == "fahrenheit" else round(c)

    def chance(code: int) -> int:
        return 70 + (seed >> 16) % 20 if code >= 51 else 5 + (seed >> 16) % 15 if code <= 2 else 20 + (seed >> 16) % 15

    parts = []
    for (name, _start, _end), code, warmth in zip(PARTS, (morning, afternoon, evening), (0.45, 1.0, 0.3), strict=True):
        label, feel = describe(code, is_day=name != "evening" or code > 2)
        parts.append(Part(name, code, label, feel, conv(low_c + (high_c - low_c) * warmth), chance(code)))
    day_code = max((morning, afternoon, evening), key=lambda c: (c >= 51, (morning, afternoon, evening).count(c), c))
    label, feel = describe(day_code)
    current = None
    if day == today:
        now_part = next((p for (n, s, e), p in zip(PARTS, parts, strict=True) if s <= local_hour < e), parts[0])
        is_day = 6 <= local_hour < 18
        clabel, cfeel = describe(now_part.code, is_day or now_part.code > 2)
        current = {"temp": now_part.temp, "code": now_part.code, "label": clabel, "feel": cfeel, "is_day": is_day}
    return Forecast(place=place, day="today" if day == today else "tomorrow", unit=unit, source="demo", code=day_code,
                    label=label, feel=feel, high=conv(high_c), low=conv(low_c), rain_chance=max(p.rain_chance or 0 for p in parts),
                    sunrise="06:05", sunset="17:55", current=current, parts=parts)


# ------------------------------------------------------------------ cache
_lock = threading.Lock()
_cache: dict[tuple[Any, ...], tuple[float, Any]] = {}


def _remembered(key: tuple[Any, ...]) -> Any:
    with _lock:
        hit = _cache.get(key)
    if hit and hit[0] > time.monotonic():
        if isinstance(hit[1], WeatherUnavailable):
            raise hit[1]
        return hit[1]
    return None


def _remember(key: tuple[Any, ...], value: Any, seconds: float) -> None:
    with _lock:
        if len(_cache) > 64:
            now = time.monotonic()
            for k in [k for k, (until, _) in _cache.items() if until <= now] or list(_cache)[:16]:
                _cache.pop(k, None)
        _cache[key] = (time.monotonic() + seconds, value)


def forget() -> None:
    """Drop every remembered forecast (tests, and a change of place)."""
    with _lock:
        _cache.clear()


# ------------------------------------------------------------------ the public calls
def forecast(owner: Owner, day: str = "today", now: dt.datetime | None = None,
             http: httpx.Client | None = None) -> Forecast | None:
    """Today's or tomorrow's forecast at the owner's place. None when no place is set or the weather is off.
    Raises WeatherUnavailable when the source cannot answer."""
    where = place_of(owner)
    src = source()
    if where is None or src == "off":
        return None
    local = local_now(owner, now)
    today = local.date()
    want = today + dt.timedelta(days=1 if day == "tomorrow" else 0)
    lat, lon, unit = round(where["latitude"], 2), round(where["longitude"], 2), where["unit"]
    if src == "demo":
        f = _demo(lat, lon, where["place"], unit, want, today, local.hour)
    else:
        key = ("open-meteo", lat, lon, unit, owner.timezone, today.isoformat())
        data = _remembered(key)
        if data is None:
            try:
                data = _open_meteo(lat, lon, unit, owner.timezone, http)
            except WeatherUnavailable as e:
                log.warning("weather: %s", e)
                _remember(key, e, FAILED_FOR)
                raise
            _remember(key, data, FRESH_FOR)
        f = _from_open_meteo(data, where["place"], unit, want, today)
    f.summary = say(f)
    return f


def _demo_places(q: str) -> list[dict[str, Any]]:
    q = q.strip().lower()
    out = []
    for name, region, country, lat, lon, _tz, unit in KNOWN_PLACES:
        if name.lower().startswith(q) or any(w.startswith(q) for w in name.lower().split()):
            out.append({"name": name, "region": region, "country": country, "latitude": lat, "longitude": lon, "unit": unit})
    return out[:8]


def search_places(q: str, http: httpx.Client | None = None) -> list[dict[str, Any]]:
    """Places matching what the owner typed, for choosing one in Settings."""
    q = _clean_name(q, 80)
    src = source()
    if len(q) < 2 or src == "off":
        return []
    if src == "demo":
        return _demo_places(q)
    key = ("places", q.lower())
    found = _remembered(key)
    if found is not None:
        return list(found)
    try:
        data = _get_json(get_settings().geocoding_url, {"name": q, "count": "8", "language": "en", "format": "json"}, http)
    except (httpx.HTTPError, ValueError) as e:
        log.warning("weather: place search failed (%s)", type(e).__name__)
        raise WeatherUnavailable("the place search did not answer") from e
    out = []
    for p in (data.get("results") or []) if isinstance(data, dict) else []:
        try:
            lat, lon = float(p["latitude"]), float(p["longitude"])
        except (KeyError, TypeError, ValueError):
            continue
        country = _clean_name(p.get("country"))
        out.append({"name": _clean_name(p.get("name")), "region": _clean_name(p.get("admin1")), "country": country,
                     "latitude": round(lat, 2), "longitude": round(lon, 2),
                     "unit": "fahrenheit" if p.get("country_code") in ("US", "LR", "BS", "BZ", "KY", "PW") else "celsius"})
    _remember(key, out, FRESH_FOR)
    return out


def default_place(timezone: str) -> dict[str, Any] | None:
    """The demo's starting place: the city the owner's time zone is named after, when it is one we know."""
    for name, _region, country, lat, lon, tz, unit in KNOWN_PLACES:
        if tz and tz == timezone:
            label = name if country in ("", name) else f"{name}, {country}"
            return {"place": label, "latitude": lat, "longitude": lon, "unit": unit}
    return None
