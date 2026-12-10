"""WhatsApp Business Cloud API (official). No unofficial/personal-account access — by design."""
from __future__ import annotations

import datetime as dt
import hashlib
import hmac
from typing import Any

import httpx

from ..config import get_settings
from ..items import NormalizedItem
from .base import ConnectorError

WINDOW = dt.timedelta(hours=24)


def verify_signature(app_secret: str, body: bytes, header: str | None) -> bool:
    """Validate X-Hub-Signature-256 ("sha256=<hex>") over the raw request body."""
    if not app_secret or not header or not header.startswith("sha256="):
        return False
    expected = hmac.new(app_secret.encode(), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header[7:])


def call_length(seconds: int) -> str:
    minutes, secs = divmod(max(0, seconds), 60)
    return f"{minutes} min {secs} s" if minutes else f"{secs} s"


def _call_item(call: dict[str, Any], names: dict[Any, str]) -> NormalizedItem | None:
    """A call to the business number, once it has ended (the `terminate` event of the Calling API).

    Calls the business placed itself, and calls still ringing (`connect`), are not recorded. A call
    with no talking time was not answered: it is a missed call, and it waits in the reply queue."""
    if call.get("event") != "terminate" or not call.get("id"):
        return None
    if str(call.get("direction", "USER_INITIATED")).upper() == "BUSINESS_INITIATED":
        return None
    try:
        seconds = int(call.get("duration") or 0)
        when = int(call.get("start_time") or call.get("timestamp") or 0)
    except (TypeError, ValueError):
        return None
    caller = str(call.get("from", "")).lstrip("+")
    if not caller or not when:
        return None
    missed = seconds <= 0
    return NormalizedItem(
        source="whatsapp", external_id=str(call["id"]), thread_id=f"wa:+{caller}", sender=f"+{caller}",
        sender_name=names.get(call.get("from"), "") or names.get(caller, ""),
        received_at=dt.datetime.fromtimestamp(when, dt.UTC),
        body="Missed WhatsApp call" if missed else f"WhatsApp call, {call_length(seconds)}",
        labels=["call", "missed"] if missed else ["call"],
    )


def parse_webhook(payload: dict[str, Any]) -> list[tuple[str, NormalizedItem]]:
    """Returns (phone_number_id, item) pairs for inbound messages and for calls that have ended."""
    out: list[tuple[str, NormalizedItem]] = []
    if payload.get("object") != "whatsapp_business_account":
        return out
    for entry in payload.get("entry", []):
        for change in entry.get("changes", []):
            value = change.get("value", {})
            field = change.get("field")
            if field not in ("messages", "calls"):
                continue
            phone_id = (value.get("metadata") or {}).get("phone_number_id", "")
            names = {c.get("wa_id"): (c.get("profile") or {}).get("name", "") for c in value.get("contacts", [])}
            if field == "calls":
                for call in value.get("calls", []):
                    item = _call_item(call, names) if isinstance(call, dict) else None
                    if item:
                        out.append((phone_id, item))
                continue
            for m in value.get("messages", []):
                kind = m.get("type")
                if kind == "text":
                    body = (m.get("text") or {}).get("body", "")
                elif kind == "button":
                    body = (m.get("button") or {}).get("text", "")
                elif kind == "interactive":
                    inter = m.get("interactive") or {}
                    body = (inter.get("button_reply") or inter.get("list_reply") or {}).get("title", "")
                else:
                    body = f"[{kind} message]"
                sender = "+" + m.get("from", "").lstrip("+")
                out.append((phone_id, NormalizedItem(
                    source="whatsapp", external_id=m["id"], thread_id=f"wa:{sender}", sender=sender,
                    sender_name=names.get(m.get("from"), ""),
                    received_at=dt.datetime.fromtimestamp(int(m.get("timestamp", "0")), dt.UTC), body=body,
                )))
    return out


def window_open(last_inbound_at: dt.datetime | None, now: dt.datetime) -> bool:
    """Free-form replies are only allowed within 24h of the customer's last message."""
    return last_inbound_at is not None and now - last_inbound_at < WINDOW


class WhatsAppClient:
    def __init__(self, secrets: dict[str, Any], http: httpx.Client | None = None):
        self.token, self.phone_id = secrets.get("access_token", ""), secrets.get("phone_number_id", "")
        self.templates: list[str] = secrets.get("approved_templates", [])
        self.http = http or httpx.Client(timeout=20)

    def _post(self, body: dict[str, Any]) -> dict[str, Any]:
        url = f"https://graph.facebook.com/{get_settings().whatsapp_graph_version}/{self.phone_id}/messages"
        r = self.http.post(url, headers={"Authorization": f"Bearer {self.token}"}, json=body)
        if r.status_code >= 400:
            raise ConnectorError(f"WhatsApp API -> {r.status_code}")
        return r.json()

    def send_text(self, to: str, body: str) -> dict[str, Any]:
        return self._post({"messaging_product": "whatsapp", "to": to.lstrip("+"), "type": "text", "text": {"body": body}})

    def send_template(self, to: str, name: str, language: str, params: list[str]) -> dict[str, Any]:
        if self.templates and name not in self.templates:
            raise ConnectorError(f"Template '{name}' is not in the approved list")
        components = [{"type": "body", "parameters": [{"type": "text", "text": p} for p in params]}] if params else []
        return self._post({"messaging_product": "whatsapp", "to": to.lstrip("+"), "type": "template",
                           "template": {"name": name, "language": {"code": language}, "components": components}})
