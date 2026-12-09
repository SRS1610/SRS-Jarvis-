"""SMS via Twilio: inbound webhook validation + outbound send."""
from __future__ import annotations

import base64
import datetime as dt
import hashlib
import hmac
from typing import Any

import httpx

from ..items import NormalizedItem
from .base import ConnectorError


def verify_signature(auth_token: str, url: str, params: dict[str, str], header: str | None) -> bool:
    """X-Twilio-Signature = base64(HMAC-SHA1(url + sorted(k+v)))."""
    if not auth_token or not header:
        return False
    data = url + "".join(k + params[k] for k in sorted(params))
    expected = base64.b64encode(hmac.new(auth_token.encode(), data.encode(), hashlib.sha1).digest()).decode()
    return hmac.compare_digest(expected, header)


def parse_inbound(form: dict[str, str], now: dt.datetime) -> NormalizedItem:
    sender = form.get("From", "")
    return NormalizedItem(
        source="sms", external_id=form.get("MessageSid", ""), thread_id=f"sms:{sender}", sender=sender,
        recipients=[form.get("To", "")], received_at=now, body=form.get("Body", ""),
    )


class TwilioClient:
    def __init__(self, secrets: dict[str, Any], http: httpx.Client | None = None):
        self.sid, self.token, self.from_number = secrets.get("account_sid", ""), secrets.get("auth_token", ""), secrets.get("from_number", "")
        self.http = http or httpx.Client(timeout=20)

    def send_sms(self, to: str, body: str) -> dict[str, Any]:
        r = self.http.post(
            f"https://api.twilio.com/2010-04-01/Accounts/{self.sid}/Messages.json",
            auth=(self.sid, self.token), data={"To": to, "From": self.from_number, "Body": body},
        )
        if r.status_code >= 400:
            raise ConnectorError(f"Twilio API -> {r.status_code}")
        return r.json()
