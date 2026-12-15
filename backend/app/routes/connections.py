"""Connections page (opt-in, visible scopes, revoke) and inbound webhooks."""
from __future__ import annotations

import base64
import binascii
import hmac
import json
import logging
import secrets
import time
import urllib.parse
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import PlainTextResponse, RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import audit, demo, jobs, security, sync, vault
from ..actions import connection_for, connections_for
from ..config import get_settings
from ..connectors import google, imap, telnyx_sms, twilio_sms, whatsapp
from ..connectors.base import ConnectorError, secrets_of, store_secrets
from ..db import get_db
from ..items import ingest_items
from ..models import Connection, Owner, utcnow
from ..timeutil import iso

router = APIRouter()
log = logging.getLogger("jarvis.connections")
OAUTH_COOKIE = "jarvis_oauth"
RETURN_PATHS = {"/connections", "/onboarding"}
PROVIDERS = {
    "google": {"name": "Google", "description": "Gmail and Google Calendar. Read-only by default; sending and calendar changes are separate permissions, used only after you confirm an action."},
    "imap": {"name": "Other mailbox (IMAP)", "description": "Any other mailbox: Outlook.com, Yahoo, iCloud, Fastmail, Zoho or your company's mail server. Signs in with the address and an app password; replies you confirm are sent from it."},
    "whatsapp": {"name": "WhatsApp Business", "description": "Official WhatsApp Business Cloud API for your business numbers. Personal WhatsApp accounts are not supported."},
    "twilio_sms": {"name": "SMS (Twilio)", "description": "Receive and send text messages through your Twilio number."},
    "telnyx_sms": {"name": "SMS (Telnyx)", "description": "Receive and send text messages through your Telnyx number."},
}
SCOPE_LABELS = {**google.SCOPE_LABELS, "whatsapp_business_messaging": "Receive messages and send messages you have confirmed",
                "sms:send": "Send SMS you have confirmed", "sms:receive": "Receive SMS",
                "mail:read": "Read your inbox, without marking anything as read", "mail:send": "Send email you have confirmed"}
MULTIPLE = {"google", "imap", "whatsapp"}  # kinds the owner can connect more than one account of


def _configured(provider: str) -> bool:
    s = get_settings()
    if s.demo_mode:
        return True
    if provider == "google":
        return bool(s.google_client_id and s.google_client_secret)
    if provider == "whatsapp":
        return bool(s.whatsapp_app_secret and s.whatsapp_verify_token)
    return True


def _upgrades(c: Connection) -> list[dict[str, str]]:
    if c.provider != "google" or c.status != "connected":
        return []
    return [{"key": k, "scope": sc, "label": SCOPE_LABELS[sc]} for k, sc in google.WRITE_SCOPES.items() if sc not in (c.scopes or [])]


def _conn_dict(c: Connection) -> dict[str, Any]:
    return {
        "id": c.id, "provider": c.provider, "status": c.status, "account_label": c.account_label,
        "scopes": [{"scope": s, "label": SCOPE_LABELS.get(s, s)} for s in (c.scopes or [])],
        "last_sync_at": iso(c.last_sync_at), "last_error": c.last_error, "created_at": iso(c.created_at),
        "revoked_at": iso(c.revoked_at), "purge_deadline": iso(c.purge_after), "purged_at": iso(c.purged_at),
        "demo": bool((c.sync_state or {}).get("demo")), "upgrades": _upgrades(c),
    }


@router.get("/connections")
def list_connections(owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    rows = db.execute(select(Connection).where(Connection.owner_id == owner.id).order_by(Connection.created_at.desc())).scalars().all()
    out = []
    for provider, meta in PROVIDERS.items():
        mine = [c for c in rows if c.provider == provider]
        live = sorted((c for c in mine if c.status == "connected"), key=lambda c: (c.created_at, c.id))
        active = live[0] if live else None  # the account used when nothing says which
        last_revoked = next((c for c in mine if c.status == "revoked"), None)
        out.append({"provider": provider, **meta, "configured": _configured(provider), "multiple": provider in MULTIPLE,
                    "connection": _conn_dict(active) if active else None, "connections": [_conn_dict(c) for c in live],
                    "last_revoked": _conn_dict(last_revoked) if last_revoked and not active else None,
                    "upgrades": _upgrades(active) if active else []})
    s = get_settings()
    return {"providers": out, "demo_mode": s.demo_mode,
            "webhooks": {"whatsapp": f"{s.base_url}/webhooks/whatsapp", "twilio_sms": f"{s.base_url}/webhooks/twilio/sms", "telnyx_sms": f"{s.base_url}/webhooks/telnyx/sms"}}


def _get_conn(db: Session, owner: Owner, connection_id: str) -> Connection:
    conn = db.get(Connection, connection_id)
    if conn is None or conn.owner_id != owner.id:
        raise HTTPException(404, "Connection not found")
    return conn


# --------------------------------------------------------------------- Google
class GoogleStart(BaseModel):
    upgrade: list[str] = Field(default_factory=list, max_length=2)
    return_to: str = "/connections"
    connection_id: str | None = Field(default=None, max_length=32)  # which account a permission is for
    add_account: bool = False  # connect another Google account next to the ones there are


@router.post("/connections/google/start")
def google_start(body: GoogleStart, response: Response, owner: Owner = Depends(security.require_owner),
                 db: Session = Depends(get_db)) -> dict[str, Any]:
    s = get_settings()
    target = None
    if body.connection_id:
        target = _get_conn(db, owner, body.connection_id)
        if target.provider != "google" or target.status != "connected":
            raise HTTPException(409, "That Google account is no longer connected.")
    elif not body.add_account:
        target = connection_for(db, owner, "google")
    if s.demo_mode:
        conn = demo.connect(db, owner, "google", extra_scopes=[google.WRITE_SCOPES[k] for k in body.upgrade if k in google.WRITE_SCOPES],
                            connection_id=target.id if target else None, add=body.add_account)
        audit.record(db, owner.id, "owner", "connection", "connected", {"provider": "google", "demo": True, "scopes": conn.scopes})
        db.commit()
        return {"connected": True, "connection": _conn_dict(conn)}
    if not _configured("google"):
        raise HTTPException(400, "Google OAuth is not configured on the server (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).")
    extra = [google.WRITE_SCOPES[k] for k in body.upgrade if k in google.WRITE_SCOPES]
    if target:  # keep previously granted write scopes when re-consenting
        extra = sorted(set(extra) | (set(target.scopes or []) & set(google.WRITE_SCOPES.values())))
    state = secrets.token_urlsafe(24)
    verifier, challenge = google.pkce_pair()
    blob = vault.seal_json({"state": state, "verifier": verifier, "exp": time.time() + 600,
                            "connection_id": target.id if target else None, "add": body.add_account,
                            "return_to": body.return_to if body.return_to in RETURN_PATHS else "/connections"}, aad=owner.id.encode())
    response.set_cookie(OAUTH_COOKIE, base64.urlsafe_b64encode(blob).decode(), max_age=600, httponly=True, secure=s.is_prod,
                        samesite="lax", path="/")
    return {"url": google.auth_url(state, challenge, extra)}


@router.get("/connections/google/callback")
def google_callback(request: Request, code: str = "", state: str = "", error: str = "", db: Session = Depends(get_db)) -> Response:
    s = get_settings()
    sess = security.current_session(request, db)
    owner = db.get(Owner, sess.owner_id) if sess else None
    back = f"{s.frontend_url}/connections"
    if owner is None:
        return RedirectResponse(f"{s.frontend_url}/login", status_code=303)
    try:
        ctx = vault.unseal_json(base64.urlsafe_b64decode(request.cookies.get(OAUTH_COOKIE, "")), aad=owner.id.encode())
    except (ValueError, binascii.Error, Exception):  # noqa: BLE001 - any failure means "no valid OAuth attempt"
        return RedirectResponse(f"{back}?error=oauth_state", status_code=303)
    back = f"{s.frontend_url}{ctx.get('return_to', '/connections')}"
    if error or not code or ctx.get("exp", 0) < time.time() or not hmac.compare_digest(str(ctx.get("state", "")), state):
        return RedirectResponse(f"{back}?error={'denied' if error else 'oauth_state'}", status_code=303)
    try:
        tok = google.exchange_code(code, ctx["verifier"])
    except (ConnectorError, httpx.HTTPError):
        return RedirectResponse(f"{back}?error=oauth_exchange", status_code=303)
    address = google.profile_email(str(tok.get("access_token") or ""))
    conn = _google_account(db, owner, address, ctx)
    if conn is None:
        conn = Connection(owner_id=owner.id, provider="google")
        db.add(conn)
        db.flush()
    old = secrets_of(conn)
    store_secrets(db, conn, {"access_token": tok.get("access_token"), "expires_at": tok.get("expires_at"),
                             "refresh_token": tok.get("refresh_token") or old.get("refresh_token")})
    conn.scopes = sorted(tok.get("scope", "").split())
    conn.status, conn.last_error = "connected", None
    conn.account_label = address or conn.account_label or "Google account"
    audit.record(db, owner.id, "owner", "connection", "connected", {"provider": "google", "scopes": conn.scopes})
    db.commit()
    jobs.enqueue(jobs.sync_connection_job, conn.id)
    out = RedirectResponse(f"{back}?connected=google", status_code=303)
    out.delete_cookie(OAUTH_COOKIE, path="/")
    return out


def _google_account(db: Session, owner: Owner, address: str, ctx: dict[str, Any]) -> Connection | None:
    """The connection this consent belongs to. The account the owner picked on Google's page decides: the same
    address updates that account (its permissions, its token), another address is another account."""
    live = connections_for(db, owner, "google")
    if address:
        same = next((c for c in live if c.account_label.lower() == address.lower()), None)
        if same or ctx.get("add"):
            return same
        # Not known yet: an account whose address could not be read before takes it, else it is a new one.
        return next((c for c in live if c.id == ctx.get("connection_id") and "@" not in c.account_label), None)
    if ctx.get("add"):
        return None
    return next((c for c in live if c.id == ctx.get("connection_id")), None) or (live[0] if live else None)


# ----------------------------------------------------------------------- IMAP
class ImapIn(BaseModel):
    address: str = Field(default="", max_length=254)
    password: str = Field(default="", max_length=200)
    username: str = Field(default="", max_length=254)  # when the server wants something other than the address
    imap_host: str = Field(default="", max_length=253)
    imap_port: int = Field(default=993, ge=1, le=65535)
    smtp_host: str = Field(default="", max_length=253)
    smtp_port: int = Field(default=587, ge=1, le=65535)


@router.get("/connections/imap/servers")
def imap_servers(address: str = "", owner: Owner = Depends(security.require_owner)) -> dict[str, Any]:
    """The usual servers for an address, so the form can fill them in."""
    return imap.guess_servers(address[:254])


@router.post("/connections/imap")
def connect_imap(body: ImapIn, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    import re

    address = body.address.strip()
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", address):
        raise HTTPException(422, "Enter the mailbox's email address.")
    live = connections_for(db, owner, "imap")
    same = next((c for c in live if c.account_label.split(" ")[0].lower() == address.lower()), None)
    if get_settings().demo_mode:
        conn = same or demo.connect(db, owner, "imap", add=bool(live), label=f"{address} (demo)")
    else:
        guess = imap.guess_servers(address)
        secret = {"address": address, "password": body.password, "username": body.username.strip(),
                  "imap_host": body.imap_host.strip() or guess["imap_host"], "imap_port": body.imap_port,
                  "smtp_host": body.smtp_host.strip() or guess["smtp_host"], "smtp_port": body.smtp_port}
        if not body.password:
            raise HTTPException(422, "Enter the mailbox's app password.")
        for key in ("imap_host", "smtp_host"):
            if not re.fullmatch(r"[A-Za-z0-9.-]+", str(secret[key])):
                raise HTTPException(422, "The server names can contain only letters, digits, dots and hyphens.")
        try:  # proves the address and password work before anything is stored
            imap.ImapClient(secret).check()
        except ConnectorError as e:
            raise HTTPException(400, str(e)) from e
        conn = same or Connection(owner_id=owner.id, provider="imap")
        if same is None:
            db.add(conn)
            db.flush()
        store_secrets(db, conn, secret)
        conn.account_label, conn.scopes = address, ["mail:read", "mail:send"]
        conn.status, conn.last_error = "connected", None
        conn.sync_state = conn.sync_state if same else {}
    audit.record(db, owner.id, "owner", "connection", "connected", {"provider": "imap"})
    db.commit()
    if not get_settings().demo_mode:
        jobs.enqueue(jobs.sync_connection_job, conn.id)
    return {"connected": True, "connection": _conn_dict(conn)}


# ------------------------------------------------------------------- WhatsApp
class WhatsAppIn(BaseModel):
    access_token: str = Field(default="", max_length=600)
    phone_number_id: str = Field(default="", max_length=40)
    display_number: str = Field(default="", max_length=40)
    approved_templates: list[str] = Field(default_factory=list, max_length=50)
    add_account: bool = False  # demo mode: connect another made-up number


@router.post("/connections/whatsapp")
def connect_whatsapp(body: WhatsAppIn, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    s = get_settings()
    if s.demo_mode:
        conn = demo.connect(db, owner, "whatsapp", add=body.add_account)
    else:
        if not body.access_token or not body.phone_number_id.isdigit():
            raise HTTPException(422, "A WhatsApp Business access token and the numeric phone number ID are required.")
        label = body.display_number
        try:  # proves the token can see this business number before anything is stored
            r = httpx.get(f"https://graph.facebook.com/{s.whatsapp_graph_version}/{body.phone_number_id}",
                          params={"fields": "display_phone_number,verified_name"},
                          headers={"Authorization": f"Bearer {body.access_token}"}, timeout=15)
        except httpx.HTTPError as e:
            raise HTTPException(502, "Could not reach the WhatsApp Business API.") from e
        if r.status_code != 200:
            raise HTTPException(400, "WhatsApp rejected these credentials. Check the token and phone number ID.")
        label = label or r.json().get("display_phone_number", "")
        # The same number again updates it (a new token, other templates); any other number is another account.
        conn = next((c for c in connections_for(db, owner, "whatsapp")
                     if (c.sync_state or {}).get("phone_number_id") == body.phone_number_id), None) \
            or Connection(owner_id=owner.id, provider="whatsapp")
        db.add(conn)
        db.flush()
        store_secrets(db, conn, {"access_token": body.access_token, "phone_number_id": body.phone_number_id,
                                 "approved_templates": body.approved_templates})
        conn.account_label, conn.scopes = label or body.phone_number_id, ["whatsapp_business_messaging"]
        conn.sync_state = {"phone_number_id": body.phone_number_id}
        conn.status, conn.last_error, conn.last_sync_at = "connected", None, utcnow()
    audit.record(db, owner.id, "owner", "connection", "connected", {"provider": "whatsapp"})
    db.commit()
    return {"connected": True, "connection": _conn_dict(conn)}


class TwilioIn(BaseModel):
    account_sid: str = Field(default="", max_length=64)
    auth_token: str = Field(default="", max_length=64)
    from_number: str = Field(default="", max_length=20)


@router.post("/connections/twilio")
def connect_twilio(body: TwilioIn, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    import re

    if get_settings().demo_mode:
        conn = demo.connect(db, owner, "twilio_sms")
    else:
        if not body.account_sid.startswith("AC") or not body.auth_token or not re.fullmatch(r"\+[1-9]\d{6,14}", body.from_number):
            raise HTTPException(422, "Account SID, auth token and a sending number in E.164 form (+15551234567) are required.")
        try:
            r = httpx.get(f"https://api.twilio.com/2010-04-01/Accounts/{body.account_sid}.json",
                          auth=(body.account_sid, body.auth_token), timeout=15)
        except httpx.HTTPError as e:
            raise HTTPException(502, "Could not reach Twilio.") from e
        if r.status_code != 200:
            raise HTTPException(400, "Twilio rejected these credentials.")
        conn = connection_for(db, owner, "twilio_sms") or Connection(owner_id=owner.id, provider="twilio_sms")
        db.add(conn)
        db.flush()
        store_secrets(db, conn, body.model_dump())
        conn.account_label, conn.scopes = body.from_number, ["sms:send", "sms:receive"]
        conn.status, conn.last_error, conn.last_sync_at = "connected", None, utcnow()
    audit.record(db, owner.id, "owner", "connection", "connected", {"provider": "twilio_sms"})
    db.commit()
    return {"connected": True, "connection": _conn_dict(conn)}


class TelnyxIn(BaseModel):
    api_key: str = Field(default="", max_length=256)
    public_key: str = Field(default="", max_length=64)  # Ed25519 public key, base64, from the Telnyx portal
    from_number: str = Field(default="", max_length=20)


@router.post("/connections/telnyx")
def connect_telnyx(body: TelnyxIn, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    import re

    if get_settings().demo_mode:
        conn = demo.connect(db, owner, "telnyx_sms")
    else:
        if not body.api_key or not telnyx_sms.valid_public_key(body.public_key) or not re.fullmatch(r"\+[1-9]\d{6,14}", body.from_number):
            raise HTTPException(422, "An API key, the account's public key and a sending number in E.164 form (+15551234567) are required.")
        try:
            ok = telnyx_sms.check_api_key(body.api_key)
        except httpx.HTTPError as e:
            raise HTTPException(502, "Could not reach Telnyx.") from e
        if not ok:
            raise HTTPException(400, "Telnyx rejected this API key.")
        conn = connection_for(db, owner, "telnyx_sms") or Connection(owner_id=owner.id, provider="telnyx_sms")
        db.add(conn)
        db.flush()
        store_secrets(db, conn, body.model_dump())
        conn.account_label, conn.scopes = body.from_number, ["sms:send", "sms:receive"]
        conn.status, conn.last_error, conn.last_sync_at = "connected", None, utcnow()
    audit.record(db, owner.id, "owner", "connection", "connected", {"provider": "telnyx_sms"})
    db.commit()
    return {"connected": True, "connection": _conn_dict(conn)}


@router.post("/connections/{connection_id}/sync")
def sync_now(connection_id: str, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    conn = _get_conn(db, owner, connection_id)
    result = sync.sync_connection(db, owner, conn)
    return {"result": result, "connection": _conn_dict(conn)}


@router.post("/connections/{connection_id}/revoke")
def revoke(connection_id: str, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    conn = _get_conn(db, owner, connection_id)
    if conn.status == "revoked":
        raise HTTPException(409, "Already revoked")
    conn = sync.revoke_connection(db, owner, conn)
    return {"connection": _conn_dict(conn)}


# ------------------------------------------------------------------- webhooks
def _single_owner(db: Session) -> Owner | None:
    return db.execute(select(Owner).limit(1)).scalar()


@router.get("/webhooks/whatsapp")
def whatsapp_verify(request: Request) -> Response:
    """Meta's subscription handshake."""
    q = request.query_params
    expected = get_settings().whatsapp_verify_token or ""
    if q.get("hub.mode") == "subscribe" and expected and hmac.compare_digest(q.get("hub.verify_token", ""), expected):
        return PlainTextResponse(q.get("hub.challenge", ""))
    raise HTTPException(403, "Verification failed")


@router.post("/webhooks/whatsapp")
async def whatsapp_inbound(request: Request, db: Session = Depends(get_db)) -> dict[str, Any]:
    raw = await request.body()
    if not whatsapp.verify_signature(get_settings().whatsapp_app_secret or "", raw, request.headers.get("x-hub-signature-256")):
        raise HTTPException(403, "Bad signature")
    try:
        payload = json.loads(raw)
    except ValueError as e:
        raise HTTPException(400, "Bad JSON") from e
    owner = _single_owner(db)
    numbers = connections_for(db, owner, "whatsapp") if owner else []
    stored = 0
    if owner and numbers:
        # Each message goes to the number it was sent to. A connection without a number ID (made before
        # numbers were told apart) takes what no other number claims.
        by_id = {(c.sync_state or {}).get("phone_number_id"): c for c in numbers}
        fallback = by_id.get(None) or by_id.get("")
        grouped: dict[str, tuple[Connection, list[Any]]] = {}
        for phone_id, it in whatsapp.parse_webhook(payload):
            conn = by_id.get(phone_id) or fallback
            if conn is not None:
                grouped.setdefault(conn.id, (conn, []))[1].append(it)
        fresh_ids: list[str] = []
        for conn, items in grouped.values():
            fresh = ingest_items(db, owner, conn, items, new_only=True)
            conn.last_sync_at = utcnow()
            fresh_ids += [i.id for i in fresh]
        db.commit()
        stored = len(fresh_ids)
        if fresh_ids:
            jobs.enqueue(_refine_job, fresh_ids)
    return {"received": True, "stored": stored}  # always 200 for a valid signature, or Meta retries


@router.post("/webhooks/twilio/sms")
async def twilio_inbound(request: Request, db: Session = Depends(get_db)) -> Response:
    form = dict(urllib.parse.parse_qsl((await request.body()).decode("utf-8", "replace"), keep_blank_values=True))
    owner = _single_owner(db)
    conn = connection_for(db, owner, "twilio_sms") if owner else None
    if not owner or not conn:
        raise HTTPException(404, "SMS is not connected")
    token = secrets_of(conn).get("auth_token", "")
    url = f"{get_settings().base_url}/webhooks/twilio/sms"
    if not twilio_sms.verify_signature(token, url, form, request.headers.get("x-twilio-signature")):
        raise HTTPException(403, "Bad signature")
    item = twilio_sms.parse_inbound(form, utcnow())
    if item.external_id and item.sender:
        fresh = ingest_items(db, owner, conn, [item], new_only=True)
        conn.last_sync_at = utcnow()
        db.commit()
        jobs.enqueue(_refine_job, [i.id for i in fresh])
    return Response('<?xml version="1.0" encoding="UTF-8"?><Response></Response>', media_type="text/xml")


@router.post("/webhooks/telnyx/sms")
async def telnyx_inbound(request: Request, db: Session = Depends(get_db)) -> Response:
    raw = await request.body()
    owner = _single_owner(db)
    conn = connection_for(db, owner, "telnyx_sms") if owner else None
    if not owner or not conn:
        raise HTTPException(404, "SMS (Telnyx) is not connected")
    public_key = secrets_of(conn).get("public_key", "")
    if not telnyx_sms.verify_signature(public_key, raw, request.headers.get("telnyx-signature-ed25519"),
                                       request.headers.get("telnyx-timestamp")):
        raise HTTPException(403, "Bad signature")
    try:
        event = json.loads(raw)
    except ValueError as e:
        raise HTTPException(400, "Not JSON") from e
    item = telnyx_sms.parse_inbound(event, utcnow()) if isinstance(event, dict) else None
    if item and item.external_id and item.sender:
        fresh = ingest_items(db, owner, conn, [item], new_only=True)
        conn.last_sync_at = utcnow()
        db.commit()
        jobs.enqueue(_refine_job, [i.id for i in fresh])
    return Response(status_code=200)


def _refine_job(item_ids: list[str]) -> None:
    from ..db import session_scope
    from ..models import Item

    with session_scope() as db:
        owner = _single_owner(db)
        if owner:
            sync.refine_triage(db, owner, [i for i in (db.get(Item, x) for x in item_ids) if i is not None])


def _google_push(db: Session) -> None:
    owner = _single_owner(db)
    for conn in connections_for(db, owner, "google") if owner else []:  # cheap: a sync asks only for what changed
        jobs.enqueue(jobs.sync_connection_job, conn.id)


@router.post("/webhooks/gmail", status_code=204)
async def gmail_push(request: Request, token: str = "", db: Session = Depends(get_db)) -> Response:
    """Pub/Sub push subscription endpoint: .../webhooks/gmail?token=<GOOGLE_WEBHOOK_TOKEN>."""
    expected = get_settings().google_webhook_token or ""
    if not expected or not hmac.compare_digest(token, expected):
        raise HTTPException(403, "Bad token")
    _google_push(db)
    return Response(status_code=204)


@router.post("/webhooks/gcal", status_code=204)
async def gcal_push(request: Request, db: Session = Depends(get_db)) -> Response:
    expected = get_settings().google_webhook_token or ""
    if not expected or not hmac.compare_digest(request.headers.get("x-goog-channel-token", ""), expected):
        raise HTTPException(403, "Bad token")
    if request.headers.get("x-goog-resource-state") != "sync":
        _google_push(db)
    return Response(status_code=204)
