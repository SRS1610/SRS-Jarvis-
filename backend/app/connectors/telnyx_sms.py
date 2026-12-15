"""SMS via Telnyx: inbound webhook signature check and parsing, outbound send, and an API key check."""
from __future__ import annotations

import base64
import binascii
import datetime as dt
import time
from typing import Any

import httpx
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from ..items import NormalizedItem
from .base import ConnectorError

API = "https://api.telnyx.com/v2"
REPLAY_WINDOW_SECONDS = 300


def valid_public_key(public_key_b64: str) -> bool:
    """Telnyx shows the account's Ed25519 public key as base64 of its 32 raw bytes."""
    try:
        Ed25519PublicKey.from_public_bytes(base64.b64decode(public_key_b64, validate=True))
    except (binascii.Error, ValueError):
        return False
    return True


def verify_signature(public_key_b64: str, raw_body: bytes, signature_b64: str | None, timestamp: str | None,
                     now: float | None = None) -> bool:
    """Telnyx signs `{telnyx-timestamp}|{raw body}` with Ed25519. Stale timestamps are refused as replays."""
    if not (public_key_b64 and signature_b64 and timestamp):
        return False
    try:
        sent_at = int(timestamp)
        key = Ed25519PublicKey.from_public_bytes(base64.b64decode(public_key_b64, validate=True))
        signature = base64.b64decode(signature_b64, validate=True)
    except (binascii.Error, ValueError, TypeError):
        return False
    if abs((time.time() if now is None else now) - sent_at) > REPLAY_WINDOW_SECONDS:
        return False
    try:
        key.verify(signature, timestamp.encode() + b"|" + raw_body)
    except InvalidSignature:
        return False
    return True


def parse_inbound(event: dict[str, Any], now: dt.datetime) -> NormalizedItem | None:
    """Only `message.received` becomes an item. Delivery receipts sent to the same address are ignored."""
    data = event.get("data") or {}
    if data.get("event_type") != "message.received":
        return None
    p = data.get("payload") or {}
    sender = (p.get("from") or {}).get("phone_number", "")
    recipients = [t.get("phone_number", "") for t in p.get("to") or [] if isinstance(t, dict)]
    return NormalizedItem(
        source="sms", external_id=str(p.get("id") or data.get("id") or ""), thread_id=f"sms:{sender}", sender=sender,
        recipients=recipients, received_at=now, body=p.get("text") or "",
    )


def check_api_key(api_key: str, http: httpx.Client | None = None) -> bool:
    """True when Telnyx accepts the key. Raises httpx.HTTPError when Telnyx cannot be reached."""
    client = http or httpx.Client(timeout=15)
    r = client.get(f"{API}/phone_numbers", params={"page[size]": "1"}, headers={"Authorization": f"Bearer {api_key}"})
    return r.status_code == 200


class TelnyxClient:
    def __init__(self, secrets: dict[str, Any], http: httpx.Client | None = None):
        self.api_key, self.from_number = secrets.get("api_key", ""), secrets.get("from_number", "")
        self.http = http or httpx.Client(timeout=20)

    def send_sms(self, to: str, body: str) -> dict[str, Any]:
        r = self.http.post(f"{API}/messages", headers={"Authorization": f"Bearer {self.api_key}"},
                           json={"from": self.from_number, "to": to, "text": body})
        if r.status_code >= 400:
            raise ConnectorError(f"Telnyx API -> {r.status_code}")
        return r.json()
