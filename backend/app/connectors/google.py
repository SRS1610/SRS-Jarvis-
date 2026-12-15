"""Google connector: OAuth 2.0 (least privilege), Gmail read/send, Calendar read/write.

Read scopes are requested by default. Write scopes (gmail.send, calendar.events) are a separate,
explicit upgrade and are only *used* when the owner confirms a pending action.
"""
from __future__ import annotations

import base64
import datetime as dt
import hashlib
import hmac
import html
import json
import re
import secrets
import time
import urllib.parse
from email.message import EmailMessage
from email.utils import getaddresses, parseaddr, parsedate_to_datetime
from typing import Any

import httpx
from sqlalchemy.orm import Session

from ..config import get_settings
from ..items import NormalizedEvent, NormalizedItem
from ..models import Connection, utcnow
from .base import ConnectorError, secrets_of, store_secrets

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me"
CAL = "https://www.googleapis.com/calendar/v3"

SCOPE_GMAIL_READ = "https://www.googleapis.com/auth/gmail.readonly"
SCOPE_CAL_READ = "https://www.googleapis.com/auth/calendar.readonly"
SCOPE_GMAIL_SEND = "https://www.googleapis.com/auth/gmail.send"
SCOPE_CAL_WRITE = "https://www.googleapis.com/auth/calendar.events"
READ_SCOPES = ["openid", "email", SCOPE_GMAIL_READ, SCOPE_CAL_READ]
WRITE_SCOPES = {"email": SCOPE_GMAIL_SEND, "calendar": SCOPE_CAL_WRITE}
SCOPE_LABELS = {
    SCOPE_GMAIL_READ: "Read Gmail messages (read-only)",
    SCOPE_CAL_READ: "Read Google Calendar (read-only)",
    SCOPE_GMAIL_SEND: "Send email you have confirmed",
    SCOPE_CAL_WRITE: "Create and change calendar events you have confirmed",
    "openid": "Sign-in identity",
    "email": "Your email address",
}


# ---------------------------------------------------------------- OAuth
def pkce_pair() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return verifier, challenge


def connect_redirect() -> str:
    return f"{get_settings().base_url}/connections/google/callback"


def sign_in_redirect() -> str:
    return f"{get_settings().base_url}/auth/google/callback"


def auth_url(state: str, challenge: str, extra_scopes: list[str] | None = None) -> str:
    s = get_settings()
    params = {
        "client_id": s.google_client_id,
        "redirect_uri": connect_redirect(),
        "response_type": "code",
        "scope": " ".join(READ_SCOPES + (extra_scopes or [])),
        "access_type": "offline",
        "include_granted_scopes": "true",
        "prompt": "select_account consent",  # lets the owner pick which account, for a second one too
        "state": state,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    return f"{AUTH_URL}?{urllib.parse.urlencode(params)}"


def sign_in_url(state: str, challenge: str, nonce: str) -> str:
    """Google's page for signing in to Argus: the account's identity and address only. No mailbox or
    calendar access is asked for, and no lasting (offline) access."""
    params = {
        "client_id": get_settings().google_client_id,
        "redirect_uri": sign_in_redirect(),
        "response_type": "code",
        "scope": "openid email",
        "prompt": "select_account",
        "state": state,
        "nonce": nonce,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    return f"{AUTH_URL}?{urllib.parse.urlencode(params)}"


ISSUERS = {"https://accounts.google.com", "accounts.google.com"}


def id_token_claims(id_token: str, nonce: str) -> dict[str, Any]:
    """The identity in an ID token that Argus received itself, from Google's token endpoint over HTTPS in
    exchange for a code and the client secret. OpenID Connect Core 3.1.3.7 lets such a token be trusted
    without checking its signature; the issuer, audience, expiry and nonce are still checked."""
    try:
        payload = id_token.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    except (IndexError, ValueError):
        raise ConnectorError("Google sent no usable identity") from None
    if not isinstance(claims, dict):
        raise ConnectorError("Google sent no usable identity")
    aud = claims.get("aud")
    audiences = aud if isinstance(aud, list) else [aud]
    if claims.get("iss") not in ISSUERS or get_settings().google_client_id not in audiences:
        raise ConnectorError("The identity was not issued for this server")
    if not isinstance(claims.get("exp"), (int, float)) or claims["exp"] < time.time():
        raise ConnectorError("The identity has expired")
    if not nonce or not hmac.compare_digest(str(claims.get("nonce", "")), nonce):
        raise ConnectorError("The identity belongs to another sign-in")
    return claims


def verified_email(claims: dict[str, Any]) -> str:
    """The account's address, when Google has verified it; "" otherwise."""
    if claims.get("email_verified") not in (True, "true"):
        return ""
    return str(claims.get("email") or "").strip().lower()


def profile_email(access_token: str, http: httpx.Client | None = None) -> str:
    """The address of the account a token belongs to, or "" when it cannot be read."""
    if not access_token:
        return ""
    try:
        r = (http or httpx).get(f"{GMAIL}/profile", headers={"Authorization": f"Bearer {access_token}"}, timeout=15)
        return str(r.json().get("emailAddress", "")) if r.status_code == 200 else ""
    except (httpx.HTTPError, ValueError):
        return ""


def exchange_code(code: str, verifier: str, http: httpx.Client | None = None, redirect_uri: str | None = None) -> dict[str, Any]:
    s = get_settings()
    r = (http or httpx).post(
        TOKEN_URL,
        data={
            "code": code, "client_id": s.google_client_id, "client_secret": s.google_client_secret,
            "redirect_uri": redirect_uri or connect_redirect(),
            "grant_type": "authorization_code", "code_verifier": verifier,
        },
        timeout=20,
    )
    if r.status_code != 200:
        raise ConnectorError(f"Google token exchange failed ({r.status_code})")
    tok = r.json()
    tok["expires_at"] = time.time() + int(tok.get("expires_in", 3600)) - 60
    return tok


class GoogleClient:
    def __init__(self, db: Session, conn: Connection, http: httpx.Client | None = None):
        self.db, self.conn = db, conn
        self.http = http or httpx.Client(timeout=30)
        self._tok = secrets_of(conn)

    def _access_token(self) -> str:
        if self._tok.get("expires_at", 0) > time.time() and self._tok.get("access_token"):
            return self._tok["access_token"]
        s = get_settings()
        if not self._tok.get("refresh_token"):
            raise ConnectorError("Google connection has no refresh token; reconnect.")
        r = self.http.post(TOKEN_URL, data={
            "client_id": s.google_client_id, "client_secret": s.google_client_secret,
            "refresh_token": self._tok["refresh_token"], "grant_type": "refresh_token",
        })
        if r.status_code != 200:
            raise ConnectorError(f"Google token refresh failed ({r.status_code}); reconnect.")
        fresh = r.json()
        self._tok.update(access_token=fresh["access_token"], expires_at=time.time() + int(fresh.get("expires_in", 3600)) - 60)
        store_secrets(self.db, self.conn, self._tok)
        return self._tok["access_token"]

    def request(self, method: str, url: str, **kw: Any) -> httpx.Response:
        r = self.http.request(method, url, headers={"Authorization": f"Bearer {self._access_token()}"}, **kw)
        return r

    def json(self, method: str, url: str, **kw: Any) -> dict[str, Any]:
        r = self.request(method, url, **kw)
        if r.status_code >= 400:
            raise ConnectorError(f"Google API {method} {url.split('?')[0]} -> {r.status_code}")
        return r.json() if r.content else {}

    def require_scope(self, scope: str) -> None:
        if scope not in (self.conn.scopes or []):
            raise ConnectorError(f"Missing Google permission: {SCOPE_LABELS.get(scope, scope)}. Grant it on the Connections page.")

    def revoke(self) -> None:
        tok = self._tok.get("refresh_token") or self._tok.get("access_token")
        if tok:
            try:
                self.http.post(REVOKE_URL, data={"token": tok})
            except httpx.HTTPError:
                pass  # tokens are deleted locally regardless

    # ------------------------------------------------------------ Gmail read
    def sync_gmail(self, max_messages: int = 200) -> list[NormalizedItem]:
        state = dict(self.conn.sync_state or {})
        ids: list[str] = []
        history_id = state.get("gmail_history_id")
        if history_id:
            r = self.request("GET", f"{GMAIL}/history", params={"startHistoryId": history_id, "historyTypes": "messageAdded"})
            if r.status_code == 404:  # history expired -> full resync
                history_id = None
            elif r.status_code >= 400:
                raise ConnectorError(f"Gmail history -> {r.status_code}")
            else:
                data = r.json()
                for h in data.get("history", []):
                    ids += [m["message"]["id"] for m in h.get("messagesAdded", [])]
                state["gmail_history_id"] = data.get("historyId", history_id)
        if not history_id:
            data = self.json("GET", f"{GMAIL}/messages", params={"q": "newer_than:14d -category:promotions", "maxResults": max_messages})
            ids = [m["id"] for m in data.get("messages", [])]
            profile = self.json("GET", f"{GMAIL}/profile")
            state["gmail_history_id"] = profile.get("historyId")
        out = []
        for mid in dict.fromkeys(ids):
            r = self.request("GET", f"{GMAIL}/messages/{mid}", params={"format": "full"})
            if r.status_code == 404:
                continue
            if r.status_code >= 400:
                raise ConnectorError(f"Gmail message -> {r.status_code}")
            out.append(parse_gmail_message(r.json()))
        self.conn.sync_state = state
        return out

    def watch_gmail(self) -> dict[str, Any]:
        """Register Gmail push notifications (Pub/Sub). Expires after ~7 days; the worker renews it daily."""
        topic = get_settings().google_pubsub_topic
        if not topic:
            raise ConnectorError("GOOGLE_PUBSUB_TOPIC is not configured")
        data = self.json("POST", f"{GMAIL}/watch", json={"topicName": topic, "labelIds": ["INBOX", "SENT"]})
        self.conn.sync_state = {**(self.conn.sync_state or {}), "gmail_watch_expiry": data.get("expiration")}
        return data

    # --------------------------------------------------------- Calendar read
    def sync_calendar(self) -> list[NormalizedEvent]:
        state = dict(self.conn.sync_state or {})
        params: dict[str, Any] = {"singleEvents": "true", "maxResults": 250}
        if state.get("cal_sync_token"):
            params["syncToken"] = state["cal_sync_token"]
        else:
            now = utcnow()
            params["timeMin"] = (now - dt.timedelta(days=14)).isoformat()
            params["timeMax"] = (now + dt.timedelta(days=30)).isoformat()
        events: list[NormalizedEvent] = []
        while True:
            r = self.request("GET", f"{CAL}/calendars/primary/events", params=params)
            if r.status_code == 410:  # sync token invalidated -> full resync
                state.pop("cal_sync_token", None)
                self.conn.sync_state = state
                return self.sync_calendar()
            if r.status_code >= 400:
                raise ConnectorError(f"Calendar events -> {r.status_code}")
            data = r.json()
            for raw in data.get("items", []):
                ev = parse_calendar_event(raw, self.conn.account_label)
                if ev:
                    events.append(ev)
            if data.get("nextPageToken"):
                params["pageToken"] = data["nextPageToken"]
                continue
            if data.get("nextSyncToken"):
                state["cal_sync_token"] = data["nextSyncToken"]
            break
        self.conn.sync_state = state
        return events

    def watch_calendar(self, channel_id: str) -> dict[str, Any]:
        s = get_settings()
        data = self.json("POST", f"{CAL}/calendars/primary/events/watch", json={
            "id": channel_id, "type": "web_hook", "address": f"{s.base_url}/webhooks/gcal",
            "token": s.google_webhook_token or "",
        })
        self.conn.sync_state = {**(self.conn.sync_state or {}), "cal_channel": {
            "id": channel_id, "resource_id": data.get("resourceId"), "expiration": data.get("expiration")}}
        return data

    # ------------------------------------------------- writes (post-confirm only)
    def send_email(self, to: list[str], subject: str, body: str, cc: list[str] | None = None,
                   thread_id: str | None = None, in_reply_to: str | None = None) -> dict[str, Any]:
        self.require_scope(SCOPE_GMAIL_SEND)
        msg = EmailMessage()
        msg["To"] = ", ".join(to)
        if cc:
            msg["Cc"] = ", ".join(cc)
        msg["Subject"] = subject
        if in_reply_to:
            msg["In-Reply-To"] = in_reply_to
            msg["References"] = in_reply_to
        msg.set_content(body)
        payload: dict[str, Any] = {"raw": base64.urlsafe_b64encode(msg.as_bytes()).decode()}
        if thread_id:
            payload["threadId"] = thread_id
        return self.json("POST", f"{GMAIL}/messages/send", json=payload)

    def create_event(self, p: dict[str, Any]) -> dict[str, Any]:
        self.require_scope(SCOPE_CAL_WRITE)
        body = {
            "summary": p["title"], "location": p.get("location") or "", "description": p.get("description") or "",
            "start": {"dateTime": p["start"]}, "end": {"dateTime": p["end"]},
            "attendees": [{"email": a} for a in p.get("attendees", [])],
        }
        return self.json("POST", f"{CAL}/calendars/primary/events", params={"sendUpdates": "all"}, json=body)

    def move_event(self, external_id: str, start: str, end: str) -> dict[str, Any]:
        self.require_scope(SCOPE_CAL_WRITE)
        return self.json("PATCH", f"{CAL}/calendars/primary/events/{external_id}", params={"sendUpdates": "all"},
                         json={"start": {"dateTime": start}, "end": {"dateTime": end}})

    def decline_event(self, external_id: str, message: str | None = None) -> dict[str, Any]:
        self.require_scope(SCOPE_CAL_WRITE)
        ev = self.json("GET", f"{CAL}/calendars/primary/events/{external_id}")
        attendees = ev.get("attendees", [])
        for a in attendees:
            if a.get("self"):
                a["responseStatus"] = "declined"
                if message:
                    a["comment"] = message
        return self.json("PATCH", f"{CAL}/calendars/primary/events/{external_id}", params={"sendUpdates": "all"},
                         json={"attendees": attendees})


# ---------------------------------------------------------------- parsers (pure)
def _b64(data: str) -> str:
    return base64.urlsafe_b64decode(data + "=" * (-len(data) % 4)).decode("utf-8", "replace")


def _strip_html(s: str) -> str:
    s = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", s)
    s = re.sub(r"(?i)<br\s*/?>|</p>|</div>", "\n", s)
    return html.unescape(re.sub(r"<[^>]+>", " ", s))


def _body_text(payload: dict[str, Any]) -> str:
    plain: list[str] = []
    rich: list[str] = []

    def walk(part: dict[str, Any]) -> None:
        mime = part.get("mimeType", "")
        data = (part.get("body") or {}).get("data")
        if data and mime == "text/plain":
            plain.append(_b64(data))
        elif data and mime == "text/html":
            rich.append(_strip_html(_b64(data)))
        for sub in part.get("parts", []) or []:
            walk(sub)

    walk(payload)
    text = "\n".join(plain) if plain else "\n".join(rich)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def parse_gmail_message(raw: dict[str, Any]) -> NormalizedItem:
    payload = raw.get("payload", {})
    headers = {h["name"].lower(): h["value"] for h in payload.get("headers", [])}
    name, addr = parseaddr(headers.get("from", ""))
    labels = raw.get("labelIds", [])
    try:
        received = parsedate_to_datetime(headers["date"])
        if received.tzinfo is None:
            received = received.replace(tzinfo=dt.UTC)
    except Exception:
        received = dt.datetime.fromtimestamp(int(raw.get("internalDate", "0")) / 1000, dt.UTC)
    tags = []
    if "list-unsubscribe" in headers or headers.get("precedence", "").lower() == "bulk":
        tags.append("bulk")
    if "UNREAD" in labels:
        tags.append("unread")
    if headers.get("message-id"):
        tags.append(f"mid:{headers['message-id']}")
    recipients = [a for _, a in getaddresses([headers.get("to", ""), headers.get("cc", "")]) if a]
    return NormalizedItem(
        source="gmail", external_id=raw["id"], thread_id=raw.get("threadId", raw["id"]),
        sender=addr or "unknown", sender_name=name, recipients=recipients,
        received_at=received.astimezone(dt.UTC), subject=headers.get("subject", "(no subject)"),
        body=_body_text(payload) or raw.get("snippet", ""),
        direction="out" if "SENT" in labels else "in", labels=tags,
    )


def _when(node: dict[str, Any]) -> tuple[dt.datetime, bool]:
    if "dateTime" in node:
        d = dt.datetime.fromisoformat(node["dateTime"].replace("Z", "+00:00"))
        return (d if d.tzinfo else d.replace(tzinfo=dt.UTC)).astimezone(dt.UTC), False
    return dt.datetime.fromisoformat(node["date"]).replace(tzinfo=dt.UTC), True


def parse_calendar_event(raw: dict[str, Any], owner_email: str = "") -> NormalizedEvent | None:
    if "start" not in raw or "end" not in raw:
        if raw.get("status") == "cancelled" and raw.get("id"):
            epoch = dt.datetime(1970, 1, 1, tzinfo=dt.UTC)
            return NormalizedEvent(external_id=raw["id"], title="", start=epoch, end=epoch, status="cancelled")
        return None
    start, all_day = _when(raw["start"])
    end, _ = _when(raw["end"])
    attendees = [
        {"email": a.get("email", "").lower(), "name": a.get("displayName", ""), "response": a.get("responseStatus", "needsAction")}
        for a in raw.get("attendees", []) if not a.get("resource")
    ]
    mine = next((a for a in raw.get("attendees", []) if a.get("self")), None)
    organizer = (raw.get("organizer") or {}).get("email", "").lower()
    return NormalizedEvent(
        external_id=raw["id"], title=raw.get("summary", "(no title)"), start=start, end=end, all_day=all_day,
        location=raw.get("location", ""), organizer=organizer, attendees=attendees,
        is_organizer=bool((raw.get("organizer") or {}).get("self")) or (bool(owner_email) and organizer == owner_email.lower()),
        response_status=(mine or {}).get("responseStatus", "accepted"), status=raw.get("status", "confirmed"),
    )
