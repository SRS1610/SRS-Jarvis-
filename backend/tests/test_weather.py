"""The weather: words for the codes, Open-Meteo's answers, the cache, the setting, the tool and the stand-in."""
from __future__ import annotations

import datetime as dt
import json
from pathlib import Path

import httpx
import pytest

from app import models, weather
from app.config import get_settings
from app.jarvis.tools import ToolContext, dispatch
from tests.test_loop import of, run

FIXTURES = Path(__file__).parent / "fixtures"
FORECAST = json.loads((FIXTURES / "open_meteo_forecast.json").read_text())
PLACES = json.loads((FIXTURES / "open_meteo_places.json").read_text())
MANILA = {"place": "Manila, Philippines", "latitude": 14.6, "longitude": 120.98, "unit": "celsius"}


class Service:
    """Stands in for Open-Meteo: answers with the recorded payloads and keeps every request."""

    def __init__(self, status: int = 200):
        self.status, self.seen = status, []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.seen.append(request)
        if self.status != 200:
            return httpx.Response(self.status)
        body = PLACES if request.url.path.endswith("/search") else FORECAST
        return httpx.Response(200, json=body)


@pytest.fixture
def service(monkeypatch):
    svc = Service()
    monkeypatch.setattr(weather, "_client", lambda: httpx.Client(transport=httpx.MockTransport(svc)))
    monkeypatch.setattr(get_settings(), "weather_provider", "open-meteo")
    return svc


def _place(db, owner, **where):
    owner.prefs = {**(owner.prefs or {}), "weather": {**MANILA, **where}}
    db.commit()


def test_codes_become_the_words_people_use():
    assert weather.describe(0) == ("sunny", "bright") and weather.describe(0, is_day=False) == ("clear", "bright")
    assert weather.describe(1) == ("mostly sunny", "bright") and weather.describe(2) == ("partly cloudy", "mixed")
    assert weather.describe(3) == ("overcast", "gloomy") and weather.describe(45) == ("foggy", "gloomy")
    assert weather.describe(63) == ("rain", "wet") and weather.describe(95) == ("thunderstorms", "stormy")
    assert weather.describe(71) == ("light snow", "wintry") and weather.describe(1234) == ("unsettled", "mixed")
    assert weather.degrees(23.6, "celsius") == "24°C" and weather.degrees(71.2, "fahrenheit") == "71°F"


def test_an_open_meteo_answer_becomes_the_day_in_words(db, owner, now, service):
    _place(db, owner)
    f = weather.forecast(owner, "today", now=now)
    assert f is not None and f.source == "open-meteo" and f.day == "today"
    assert (f.high, f.low, f.rain_chance, f.sunrise, f.sunset) == (31, 24, 80, "06:13", "17:28")
    assert [(p.name, p.label, p.feel, p.rain_chance) for p in f.parts] == [
        ("morning", "mostly sunny", "bright", 3), ("afternoon", "overcast", "gloomy", 20), ("evening", "light rain", "wet", 80)]
    assert f.current == {"temp": 27, "code": 1, "label": "mostly sunny", "feel": "bright", "is_day": True}
    assert f.summary == ("Today in Manila, Philippines: mostly sunny and bright, 24°C to 31°C. Right now it is 27°C. "
                         "The afternoon turns overcast and gloomy. Expect light rain in the evening (80% chance). Take an umbrella.")
    tomorrow = weather.forecast(owner, "tomorrow", now=now)
    # Tomorrow's morning is half mostly sunny, half partly cloudy: the cloudier one is named. Bright is for the sun.
    assert tomorrow is not None and tomorrow.current is None and tomorrow.summary == (
        "Tomorrow in Manila, Philippines: partly cloudy, 24°C to 30°C. The evening turns mostly clear.")
    # Only the coordinates (to about a kilometre), the time zone and what to report are sent: no name, no address.
    (req,) = service.seen  # tomorrow came from the same answer
    params = dict(req.url.params)
    assert (params["latitude"], params["longitude"], params["timezone"]) == ("14.60", "120.98", "Asia/Manila")
    assert set(params) == {"latitude", "longitude", "timezone", "forecast_days", "temperature_unit", "current", "hourly", "daily"}


def test_answers_are_kept_and_a_failure_is_not_asked_again_at_once(db, owner, now, service):
    _place(db, owner)
    weather.forecast(owner, now=now)
    weather.forecast(owner, now=now)
    assert len(service.seen) == 1
    weather.forget()
    service.status = 503
    with pytest.raises(weather.WeatherUnavailable):
        weather.forecast(owner, now=now)
    with pytest.raises(weather.WeatherUnavailable):
        weather.forecast(owner, now=now)
    assert len(service.seen) == 2  # the second failure came from memory


def test_unexpected_data_is_a_failure_not_a_crash(db, owner, now, monkeypatch):
    monkeypatch.setattr(get_settings(), "weather_provider", "open-meteo")
    monkeypatch.setattr(weather, "_client", lambda: httpx.Client(transport=httpx.MockTransport(
        lambda r: httpx.Response(200, json={"daily": {"time": ["2026-12-09"]}}))))
    _place(db, owner)
    with pytest.raises(weather.WeatherUnavailable):
        weather.forecast(owner, now=now)


def test_choosing_a_place_in_settings(api, db, owner):
    r = api.patch("/settings", json={"prefs": {"weather": {"place": "Bengaluru\x07, India", "latitude": 12.97194,
                                                           "longitude": 77.59369, "unit": "celsius"}}})
    assert r.status_code == 200
    saved = r.json()["owner"]["prefs"]["weather"]
    assert saved == {"place": "Bengaluru, India", "latitude": 12.97, "longitude": 77.59, "unit": "celsius"}
    assert api.patch("/settings", json={"prefs": {"weather": {"place": "Bengaluru"}}}).status_code == 422
    assert api.patch("/settings", json={"prefs": {"weather": {"place": "X", "latitude": 91, "longitude": 0}}}).status_code == 422
    off = api.patch("/settings", json={"prefs": {"weather": {"place": "", "latitude": 1, "longitude": 2}}}).json()
    assert off["owner"]["prefs"]["weather"] == {"place": "", "latitude": None, "longitude": None, "unit": "celsius"}
    assert api.get("/weather").json() == {"set": False, "available": True, "source": "open-meteo", "forecast": None}


def test_the_weather_endpoints(api, db, owner, now, service):
    models.set_clock_offset(now - dt.datetime.now(dt.UTC))  # the recorded answer is for 9 and 10 December
    _place(db, owner)
    body = api.get("/weather").json()
    assert body["set"] and body["place"] == "Manila, Philippines" and body["forecast"]["high"] == 31
    assert api.get("/weather?day=tomorrow").json()["forecast"]["day"] == "tomorrow"
    assert api.get("/weather?day=yesterday").status_code == 422
    found = api.get("/weather/places", params={"q": "Bengaluru"}).json()
    assert found["places"] == [
        {"name": "Bengaluru", "region": "Karnataka", "country": "India", "latitude": 12.97, "longitude": 77.59, "unit": "celsius"},
        {"name": "Chicago", "region": "Illinois", "country": "United States", "latitude": 41.85, "longitude": -87.65,
         "unit": "fahrenheit"},
    ]  # the entry without coordinates was left out
    assert service.seen[-1].url.params["name"] == "Bengaluru"
    assert api.get("/weather/places", params={"q": "B"}).json()["places"] == []  # too short to search
    weather.forget()
    service.status = 500
    failed = api.get("/weather").json()
    assert failed["set"] and failed["forecast"] is None and "did not answer" in failed["error"]
    assert "did not answer" in api.get("/weather/places", params={"q": "Paris"}).json()["error"]


def test_weather_can_be_switched_off(api, db, owner, monkeypatch):
    monkeypatch.setattr(get_settings(), "weather_provider", "off")
    _place(db, owner)
    assert api.get("/weather").json() == {"set": False, "available": False, "source": "off", "forecast": None}
    assert api.get("/weather/places", params={"q": "Paris"}).json()["places"] == []


def test_the_demo_starts_with_its_time_zone_city_and_stays_offline(api, db, seeded, now):
    assert weather.place_of(seeded) == MANILA and weather.source() == "demo"
    body = api.get("/weather").json()
    assert body["forecast"]["source"] == "demo" and body["forecast"]["summary"].startswith("Today in Manila, Philippines:")
    assert weather.forecast(seeded, now=now).summary == weather.forecast(seeded, now=now).summary  # same day, same weather
    assert [p["name"] for p in api.get("/weather/places", params={"q": "ben"}).json()["places"]] == ["Bengaluru"]
    assert weather.default_place("Europe/London") == {"place": "London, United Kingdom", "latitude": 51.51,
                                                      "longitude": -0.13, "unit": "celsius"}
    assert weather.default_place("Asia/Singapore")["place"] == "Singapore" and weather.default_place("UTC") is None


def test_get_weather_tool_and_the_day_update(db, seeded, now):
    ctx = ToolContext(db=db, owner=seeded, now=now)
    out = dispatch(ctx, "get_weather", {"day": "tomorrow"})
    assert out.ok and out.data["set"] and out.data["day"] == "tomorrow" and out.cards["type"] == "weather"
    assert out.summary.startswith("Tomorrow in Manila, Philippines:")
    assert not dispatch(ctx, "get_weather", {"day": "next week"}).ok
    brief = dispatch(ctx, "get_today_brief", {})
    assert brief.data["weather"].startswith("Today in Manila, Philippines:")
    # Said aloud, the weather follows the greeting, and asking for it again in the same breath does not repeat it.
    events = run(db, seeded, "What is my update for the day? How is the weather like?", now=now)
    assert [e["name"] for e in of(events, "tool_result")] == ["get_today_brief", "get_weather"]
    said = events[-1]["text"]
    assert said.startswith("Good ") and said.index("Today in Manila") < said.index("I suggest")
    assert said.count("Today in Manila") == 1


def test_without_a_place_jarvis_says_where_to_set_one(db, owner, now):
    ctx = ToolContext(db=db, owner=owner, now=now)
    out = dispatch(ctx, "get_weather", {})
    assert out.ok and out.data["set"] is False and "Settings" in out.data["note"]
    assert dispatch(ctx, "get_today_brief", {}).data["weather"] is None
    events = run(db, owner, "What's the weather like?", now=now)
    assert "Choose your town in Settings, under Weather" in events[-1]["text"]


def test_a_weather_service_that_is_down_does_not_spoil_the_brief(db, owner, now, service):
    _place(db, owner)
    service.status = 502
    ctx = ToolContext(db=db, owner=owner, now=now)
    brief = dispatch(ctx, "get_today_brief", {})
    assert brief.ok and brief.data["weather"] is None
    asked = dispatch(ctx, "get_weather", {})
    assert not asked.ok and "did not answer" in asked.data["error"]
