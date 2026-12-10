"""The weather at the owner's chosen place, and the place search behind the setting."""
from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Query

from .. import security, weather
from ..models import Owner, utcnow

router = APIRouter()


@router.get("/weather")
def get_weather(day: Literal["today", "tomorrow"] = "today", owner: Owner = Depends(security.require_owner)) -> dict[str, Any]:
    where = weather.place_of(owner)
    src = weather.source()
    if where is None or src == "off":
        return {"set": False, "available": src != "off", "source": src, "forecast": None}
    try:
        f = weather.forecast(owner, day, now=utcnow())
    except weather.WeatherUnavailable:
        return {"set": True, "available": True, "source": src, "place": where["place"], "forecast": None,
                "error": "The weather service did not answer. Jarvis will try again in a few minutes."}
    return {"set": True, "available": True, "source": src, "place": where["place"], "forecast": f.as_dict() if f else None}


@router.get("/weather/places")
def find_places(q: str = Query(default="", max_length=80), owner: Owner = Depends(security.require_owner)) -> dict[str, Any]:
    try:
        return {"places": weather.search_places(q), "source": weather.source()}
    except weather.WeatherUnavailable:
        return {"places": [], "source": weather.source(), "error": "The place search did not answer. Try again in a moment."}
