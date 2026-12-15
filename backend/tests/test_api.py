"""HTTP surface: sign-in, CSRF, headers, rate limits, settings, connections, webhooks, actions, data rights."""
import base64
import datetime as dt
import hashlib
import hmac
import json
import logging
import re
from pathlib import Path

from sqlalchemy import select

from app import actions, security
from app.config import get_settings
from app.connectors.base import secrets_of, store_secrets
from app.models import (
    ActivityEvent,
    AuditLog,
    AuthSession,
    CalendarEvent,
    Connection,
    Item,
    ItemBody,
    LearnedFact,
    Notification,
    Owner,
    PendingAction,
    Task,
)
from app.routes import chat as chat_routes

WA = json.loads((Path(__file__).parent / "fixtures" / "whatsapp_webhook.json").read_text())
WA_CALLS = json.loads((Path(__file__).parent / "fixtures" / "whatsapp_calls_webhook.json").read_text())


def sse(resp):
    return [json.loads(line[6:]) for line in resp.text.splitlines() if line.startswith("data: ")]


# ---------------------------------------------------------------------------- sign-in
def test_magic_link_sign_in_is_single_use_and_does_not_reveal_the_owner(anon, db, owner, caplog):
    assert anon.get("/auth/me").json()["authenticated"] is False
    assert anon.get("/plan/today").status_code == 401
    with caplog.at_level(logging.WARNING, logger="jarvis.security"):
        wrong = anon.post("/auth/magic-link", json={"email": "someone.else@example.com"})
        assert "token=" not in caplog.text  # no link is produced for an address that is not the owner's
        right = anon.post("/auth/magic-link", json={"email": "Alex@Acme.example"})
    assert wrong.status_code == right.status_code == 200 and wrong.json() == right.json() == {"sent": True}
    token = re.search(r"token=([\w-]+)", caplog.text).group(1)
    assert anon.post("/auth/verify", json={"token": "x" * 43}).status_code == 400
    ok = anon.post("/auth/verify", json={"token": token})
    assert ok.status_code == 200 and ok.json()["owner"]["email"] == "alex@acme.example"
    cookie = ok.headers["set-cookie"].lower()
    assert "jarvis_session=" in cookie and "httponly" in cookie and "samesite=lax" in cookie
    assert anon.post("/auth/verify", json={"token": token}).status_code == 400  # one use only
    me = anon.get("/auth/me").json()
    assert me["authenticated"] and me["csrf_token"] == ok.json()["csrf_token"] and me["llm"] == "scripted"
    anon.csrf = me["csrf_token"]
    assert anon.post("/auth/logout").json() == {"authenticated": False}
    assert anon.get("/plan/today").status_code == 401


def test_expired_link_and_expired_or_revoked_session_are_refused(anon, api, db, owner, caplog):
    with caplog.at_level(logging.WARNING, logger="jarvis.security"):
        anon.post("/auth/magic-link", json={"email": owner.email})
    token = re.search(r"token=([\w-]+)", caplog.text).group(1)
    from app import models
    models.set_clock_offset(dt.timedelta(minutes=get_settings().magic_link_minutes + 1))
    assert anon.post("/auth/verify", json={"token": token}).status_code == 400
    models.set_clock_offset(dt.timedelta(0))
    assert api.get("/settings").status_code == 200
    other = type(api)(api.app).login(db, owner)
    sessions = api.get("/auth/sessions").json()["sessions"]
    assert len(sessions) == 2 and sum(s["current"] for s in sessions) == 1
    victim = next(s for s in sessions if not s["current"])
    assert api.delete(f"/auth/sessions/{victim['id']}").status_code == 200
    assert other.get("/settings").status_code == 401 and api.get("/settings").status_code == 200
    models.set_clock_offset(dt.timedelta(days=get_settings().session_days + 1))
    assert api.get("/settings").status_code == 401


def test_demo_login_exists_only_in_demo_mode(anon, db, monkeypatch):
    assert anon.post("/auth/demo").status_code == 404
    monkeypatch.setattr(get_settings(), "demo_mode", True)
    r = anon.post("/auth/demo")
    assert r.status_code == 200 and r.json()["owner"]["name"] == "Alex Rivera"
    anon.csrf = r.json()["csrf_token"]
    assert len(anon.get("/tasks").json()["tasks"]) == 6  # the synthetic owner arrives with a task list
    assert anon.post("/demo/seed").json()["seeded"]["items"] == 22
    assert len(anon.get("/insights/facts").json()["facts"]) >= 3
    assert anon.post("/demo/reset").json() == {"reset": True}
    assert len(anon.get("/tasks").json()["tasks"]) == 6 and anon.get("/items").json()["items"] == []
    log = anon.get("/audit").json()  # the old log went with the wipe; the new one begins by saying so
    assert log["chain_ok"] and [(r["actor"], r["kind"], r["name"]) for r in log["rows"]] == [("owner", "data", "demo_reset")]


def test_csrf_and_origin_are_enforced_on_every_unsafe_request(api, db, owner):
    assert api.patch("/settings", json={"name": "A"}).status_code == 200
    assert api.patch("/settings", json={"name": "B"}, headers={"X-CSRF-Token": ""}).status_code == 403
    assert api.patch("/settings", json={"name": "B"}, headers={"X-CSRF-Token": "0" * 64}).status_code == 403
    assert api.patch("/settings", json={"name": "B"}, headers={"Origin": "https://evil.example"}).status_code == 403
    assert api.post("/auth/magic-link", json={"email": "a@b.co"}, headers={"Origin": "https://evil.example"}).status_code == 403
    other = type(api)(api.app).login(db, owner)  # a token from another session is not accepted either
    assert api.patch("/settings", json={"name": "B"}, headers={"X-CSRF-Token": other.csrf}).status_code == 403
    assert api.get("/settings").json()["owner"]["name"] == "A"
    for method, path in (("post", "/plan/generate"), ("post", "/actions/x/confirm"), ("post", "/chat/stream"),
                         ("delete", "/settings/account"), ("post", "/connections/whatsapp"), ("post", "/voice/tts")):
        assert getattr(api, method)(path, headers={"X-CSRF-Token": "bad"}).status_code == 403, path


def test_security_headers_and_no_cors(api):
    r = api.get("/health")
    assert r.json()["ok"] is True
    h = r.headers
    assert h["content-security-policy"] == security.API_CSP and h["x-content-type-options"] == "nosniff"
    assert h["x-frame-options"] == "DENY" and h["referrer-policy"] == "no-referrer" and h["cache-control"] == "no-store"
    assert "access-control-allow-origin" not in h
    pre = api.options("/settings", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "PATCH"})
    assert "access-control-allow-origin" not in pre.headers
    assert api.get("/docs").status_code in (200, 404)


def test_rate_limit_returns_429(anon, owner):
    codes = [anon.post("/auth/magic-link", json={"email": "nobody@example.com"}).status_code for _ in range(22)]
    assert codes[:20] == [200] * 20 and codes[20:] == [429, 429]
    assert anon.get("/health").status_code == 200  # other buckets are unaffected


def test_behind_a_proxy_requests_are_counted_by_the_address_the_proxy_saw(monkeypatch):
    scope = {"client": ("10.0.0.9", 40000), "headers": [(b"x-forwarded-for", b"198.51.100.66, 203.0.113.7")]}
    assert security.client_id(scope) == "10.0.0.9"  # the header means nothing unless a proxy is trusted
    monkeypatch.setattr(get_settings(), "trust_proxy", True)
    # The first entry is whatever the caller sent; the last is what our own proxy added.
    assert security.client_id(scope) == "203.0.113.7"
    assert security.client_id({"client": ("10.0.0.9", 40000), "headers": []}) == "10.0.0.9"


def test_reading_the_session_does_not_use_up_sign_in_attempts(api, anon, owner):
    assert {api.get("/auth/me").status_code for _ in range(30)} == {200}
    assert {api.get("/auth/sessions").status_code for _ in range(30)} == {200}
    assert anon.post("/auth/magic-link", json={"email": "nobody@example.com"}).status_code == 200
    assert security.bucket_for("/auth/verify")[0] == "auth" and security.bucket_for("/auth/anything-new")[0] == "auth"


# --------------------------------------------------------------------------- settings
def test_settings_are_validated_and_persisted(api, db, owner):
    ok = api.patch("/settings", json={"timezone": "Europe/Madrid", "prefs": {
        "working_hours": {"start": "08:30", "end": "17:00"}, "quiet_hours": {"start": "21:00", "end": "07:00"},
        "working_days": [4, 0, 1, 1], "voice": {"provider": "browser", "muted": True}, "theme": "light", "onboarding_step": 3}})
    prefs = ok.json()["owner"]["prefs"]
    assert ok.status_code == 200 and prefs["working_days"] == [0, 1, 4] and prefs["voice"]["muted"] and prefs["theme"] == "light"
    assert prefs["brief_time"] == "07:00" and ok.json()["owner"]["timezone"] == "Europe/Madrid"  # untouched defaults survive
    for bad in ({"timezone": "Mars/Olympus"}, {"prefs": {"working_hours": {"start": "25:00", "end": "17:00"}}},
                {"prefs": {"working_days": [9]}}, {"prefs": {"confirmed_channels": ["email"]}}, {"prefs": {"theme": "neon"}},
                {"prefs": {"voice": {"rate": 9}}}, {"is_admin": True},
                {"prefs": {"working_hours": {"start": "18:00", "end": "09:00"}}},  # the working day cannot wrap past midnight
                {"prefs": {"energy_checkin_times": ["10:30", "noon"]}}, {"prefs": {"energy_checkin_times": ["09:00"] * 5}},
                {"prefs": {"voice": {"provider": "siri"}}}):
        assert api.patch("/settings", json=bad).status_code == 422, bad
    times = api.patch("/settings", json={"prefs": {"energy_checkin_times": ["15:00", "10:30", "15:00"]}}).json()["owner"]["prefs"]
    assert times["energy_checkin_times"] == ["10:30", "15:00"]
    db.expire_all()
    assert db.get(Owner, owner.id).pref("confirmed_channels") == []  # first-use acks cannot be forged via settings


# ------------------------------------------------------------------------ connections
def test_connections_show_scopes_and_revoke_deletes_tokens_and_data(api, db, seeded):
    providers = {p["provider"]: p for p in api.get("/connections").json()["providers"]}
    assert set(providers) == {"google", "imap", "whatsapp", "twilio_sms", "telnyx_sms"} and providers["imap"]["connection"] is None
    g = providers["google"]["connection"]
    assert g["status"] == "connected" and g["last_sync_at"] and all(s["label"] for s in g["scopes"])
    assert {s["scope"] for s in g["scopes"]} == {"openid", "email", "https://www.googleapis.com/auth/gmail.readonly",
                                                 "https://www.googleapis.com/auth/calendar.readonly"}
    assert {u["key"] for u in providers["google"]["upgrades"]} == {"email", "calendar"}  # write access is a separate opt-in
    up = api.post("/connections/google/start", json={"upgrade": ["email"]}).json()["connection"]
    assert "https://www.googleapis.com/auth/gmail.send" in {s["scope"] for s in up["scopes"]} and up["id"] == g["id"]
    conn = db.get(Connection, g["id"])
    store_secrets(db, conn, {"access_token": "ya29.secret", "refresh_token": "1//secret"})
    mail = actions.propose(db, seeded, "send_email", {"to": ["a@b.example"], "subject": "s", "body": "b"})
    sms = actions.propose(db, seeded, "send_sms", {"to": "+15550100789", "body": "ok"})
    db.commit()
    assert db.execute(select(Item).where(Item.source == "gmail")).first() and db.execute(select(CalendarEvent)).first()

    r = api.post(f"/connections/{g['id']}/revoke").json()["connection"]
    db.expire_all()
    conn = db.get(Connection, g["id"])
    assert r["status"] == "revoked" and r["scopes"] == [] and r["purged_at"] and conn.secrets_enc is None and secrets_of(conn) == {}
    deadline = dt.datetime.fromisoformat(r["purge_deadline"]) - dt.datetime.fromisoformat(r["revoked_at"])
    assert deadline == dt.timedelta(hours=24)
    assert db.execute(select(Item).where(Item.source == "gmail")).first() is None
    assert db.execute(select(ItemBody).join(Item, Item.id == ItemBody.item_id).where(Item.source == "gmail")).first() is None
    assert db.execute(select(CalendarEvent)).first() is None
    assert db.execute(select(Item).where(Item.source == "whatsapp")).first() is not None  # other connections are untouched
    assert db.get(PendingAction, mail.id).status == "cancelled" and db.get(PendingAction, sms.id).status == "pending"
    names = [a.name for a in db.execute(select(AuditLog).where(AuditLog.kind.in_(["connection", "data"]))).scalars()]
    assert "revoked" in names and "connection_purged" in names
    assert api.post(f"/connections/{g['id']}/revoke").status_code == 409
    after = {p["provider"]: p for p in api.get("/connections").json()["providers"]}["google"]
    assert after["connection"] is None and after["last_revoked"]["status"] == "revoked"


def test_live_connect_validates_credentials_before_storing(api, db, owner, monkeypatch):
    import httpx

    assert api.post("/connections/google/start", json={}).status_code == 400  # OAuth client not configured
    assert api.post("/connections/whatsapp", json={"access_token": "", "phone_number_id": "abc"}).status_code == 422
    assert api.post("/connections/twilio", json={"account_sid": "XX", "auth_token": "t", "from_number": "555"}).status_code == 422
    calls = []

    def fake_get(url, **kw):
        calls.append((url, kw))
        return httpx.Response(200 if "good" in json.dumps(kw, default=str) else 401, json={"display_phone_number": "+1 555 010 0199"})

    monkeypatch.setattr(httpx, "get", fake_get)
    assert api.post("/connections/whatsapp", json={"access_token": "bad-token", "phone_number_id": "106540352242922"}).status_code == 400
    assert db.execute(select(Connection)).first() is None
    r = api.post("/connections/whatsapp", json={"access_token": "good-token", "phone_number_id": "106540352242922"})
    c = r.json()["connection"]
    assert r.status_code == 200 and c["account_label"] == "+1 555 010 0199" and "good-token" not in r.text
    row = db.get(Connection, c["id"])
    assert b"good-token" not in row.secrets_enc and secrets_of(row)["access_token"] == "good-token"
    r = api.post("/connections/twilio", json={"account_sid": "ACgood", "auth_token": "tok", "from_number": "+15550100142"})
    assert r.status_code == 200 and "tok" not in json.dumps(api.get("/connections").json())


def test_google_oauth_start_requests_read_only_scopes_with_pkce_and_state(api, db, owner, monkeypatch):
    from urllib.parse import parse_qs, urlsplit

    s = get_settings()
    monkeypatch.setattr(s, "google_client_id", "cid.apps.googleusercontent.com")
    monkeypatch.setattr(s, "google_client_secret", "csecret")
    r = api.post("/connections/google/start", json={"return_to": "https://evil.example/x"})
    q = parse_qs(urlsplit(r.json()["url"]).query)
    assert set(q["scope"][0].split()) == {"openid", "email", "https://www.googleapis.com/auth/gmail.readonly",
                                          "https://www.googleapis.com/auth/calendar.readonly"}
    assert q["code_challenge_method"] == ["S256"] and q["access_type"] == ["offline"] and len(q["state"][0]) >= 24
    assert "jarvis_oauth=" in r.headers["set-cookie"] and "httponly" in r.headers["set-cookie"].lower()
    bad = api.get("/connections/google/callback", params={"code": "c", "state": "forged"}, follow_redirects=False)
    assert bad.status_code == 303 and bad.headers["location"] == "http://localhost:3000/connections?error=oauth_state"
    assert db.execute(select(Connection)).first() is None
    up = api.post("/connections/google/start", json={"upgrade": ["email"]})
    assert "https://www.googleapis.com/auth/gmail.send" in parse_qs(urlsplit(up.json()["url"]).query)["scope"][0]


# --------------------------------------------------------------------------- webhooks
def _wa_sig(raw: bytes, secret: str = "wa-test-secret") -> dict:
    return {"X-Hub-Signature-256": "sha256=" + hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest(),
            "Content-Type": "application/json"}


def test_whatsapp_webhook_verifies_signature_and_feeds_the_inbox(anon, api, db, owner, monkeypatch):
    assert anon.get("/webhooks/whatsapp", params={"hub.mode": "subscribe", "hub.verify_token": "wa-verify", "hub.challenge": "42"}).text == "42"
    assert anon.get("/webhooks/whatsapp", params={"hub.mode": "subscribe", "hub.verify_token": "nope", "hub.challenge": "42"}).status_code == 403
    raw = json.dumps(WA).encode()
    assert anon.post("/webhooks/whatsapp", content=raw, headers={"Content-Type": "application/json"}).status_code == 403
    assert anon.post("/webhooks/whatsapp", content=raw, headers=_wa_sig(raw, "wrong")).status_code == 403
    assert anon.post("/webhooks/whatsapp", content=raw + b" ", headers=_wa_sig(raw)).status_code == 403
    assert anon.post("/webhooks/whatsapp", content=raw, headers=_wa_sig(raw)).json() == {"received": True, "stored": 0}  # not connected
    conn = Connection(owner_id=owner.id, provider="whatsapp", status="connected", sync_state={"phone_number_id": "106540352242922"})
    db.add(conn)
    db.commit()
    assert anon.post("/webhooks/whatsapp", content=raw, headers=_wa_sig(raw)).json()["stored"] == 3
    assert anon.post("/webhooks/whatsapp", content=raw, headers=_wa_sig(raw)).json()["stored"] == 0  # redelivery is idempotent
    other = json.dumps(WA).replace("106540352242922", "999999").encode()
    assert anon.post("/webhooks/whatsapp", content=other, headers=_wa_sig(other)).json()["stored"] == 0  # someone else's number
    items = api.get("/items", params={"source": "whatsapp", "filter": "all"}).json()["items"]
    assert len(items) == 3 and {i["sender"] for i in items} == {"+15550100123"} and items[0]["thread_id"] == "wa:+15550100123"
    row = db.execute(select(Item).where(Item.source == "whatsapp").order_by(Item.received_at)).scalars().first()
    assert row.needs_reply and row.body_ref and b"delivery window" not in db.get(ItemBody, row.body_ref).ciphertext
    assert db.execute(select(PendingAction)).first() is None  # an inbound message never creates an action by itself


def test_whatsapp_calls_reach_the_inbox_and_a_missed_call_waits_for_a_reply(anon, api, db, owner):
    db.add(Connection(owner_id=owner.id, provider="whatsapp", status="connected", sync_state={"phone_number_id": "106540352242922"}))
    db.commit()
    raw = json.dumps(WA_CALLS).encode()
    assert anon.post("/webhooks/whatsapp", content=raw, headers=_wa_sig(raw, "wrong")).status_code == 403
    assert anon.post("/webhooks/whatsapp", content=raw, headers=_wa_sig(raw)).json()["stored"] == 2
    assert anon.post("/webhooks/whatsapp", content=raw, headers=_wa_sig(raw)).json()["stored"] == 0  # redelivery is idempotent
    items = {i["sender_name"]: i for i in api.get("/items", params={"source": "whatsapp", "filter": "all"}).json()["items"]}
    assert set(items) == {"Miguel Torres", "Dana Lee"}
    assert items["Miguel Torres"]["labels"] == ["call", "missed"] and items["Miguel Torres"]["needs_reply"]
    assert items["Dana Lee"]["labels"] == ["call"] and not items["Dana Lee"]["needs_reply"]
    assert db.execute(select(PendingAction)).first() is None  # a call never creates an action by itself


def test_twilio_webhook_checks_the_signature(anon, db, owner):
    form = {"From": "+15550100789", "To": "+15550100142", "Body": "Your parcel arrives at 3pm. Reply YES to confirm.", "MessageSid": "SM123"}
    body = "&".join(f"{k}={__import__('urllib.parse').parse.quote_plus(v)}" for k, v in form.items())
    hdr = {"Content-Type": "application/x-www-form-urlencoded"}
    assert anon.post("/webhooks/twilio/sms", content=body, headers=hdr).status_code == 404  # not connected
    conn = Connection(owner_id=owner.id, provider="twilio_sms", status="connected")
    db.add(conn)
    db.flush()
    store_secrets(db, conn, {"account_sid": "AC1", "auth_token": "tw-secret", "from_number": "+15550100142"})
    db.commit()
    data = "http://localhost:8000/webhooks/twilio/sms" + "".join(k + form[k] for k in sorted(form))
    sig = base64.b64encode(hmac.new(b"tw-secret", data.encode(), hashlib.sha1).digest()).decode()
    assert anon.post("/webhooks/twilio/sms", content=body, headers=hdr).status_code == 403
    assert anon.post("/webhooks/twilio/sms", content=body.replace("3pm", "4pm"), headers={**hdr, "X-Twilio-Signature": sig}).status_code == 403
    ok = anon.post("/webhooks/twilio/sms", content=body, headers={**hdr, "X-Twilio-Signature": sig})
    assert ok.status_code == 200 and ok.headers["content-type"].startswith("text/xml")
    (it,) = db.execute(select(Item).where(Item.source == "sms")).scalars().all()
    assert it.sender == "+15550100789" and it.thread_id == "sms:+15550100789"


def _telnyx_keypair():
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    key = Ed25519PrivateKey.generate()
    pub = key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return key, base64.b64encode(pub).decode()


def test_telnyx_connect_checks_the_key_before_storing(api, db, owner, monkeypatch):
    from app.connectors import telnyx_sms

    _, pub = _telnyx_keypair()
    body = {"api_key": "KEYgood", "public_key": pub, "from_number": "+15550100177"}
    assert api.post("/connections/telnyx", json={**body, "public_key": "junk"}).status_code == 422
    assert api.post("/connections/telnyx", json={**body, "from_number": "555"}).status_code == 422
    monkeypatch.setattr(telnyx_sms, "check_api_key", lambda key, http=None: key == "KEYgood")
    assert api.post("/connections/telnyx", json={**body, "api_key": "KEYbad"}).status_code == 400
    assert db.execute(select(Connection)).first() is None
    r = api.post("/connections/telnyx", json=body)
    assert r.status_code == 200 and r.json()["connection"]["account_label"] == "+15550100177" and "KEYgood" not in r.text
    row = db.get(Connection, r.json()["connection"]["id"])
    assert b"KEYgood" not in row.secrets_enc and secrets_of(row)["api_key"] == "KEYgood"


def test_telnyx_webhook_needs_a_valid_signature(anon, db, owner):
    import time

    key, pub = _telnyx_keypair()
    url = "/webhooks/telnyx/sms"
    body = json.dumps({"data": {"event_type": "message.received", "id": "evt-7", "payload": {
        "id": "msg-7", "text": "Yes, confirmed", "from": {"phone_number": "+15550100789"},
        "to": [{"phone_number": "+15550100177"}]}}}).encode()
    hdr = {"Content-Type": "application/json"}
    assert anon.post(url, content=body, headers=hdr).status_code == 404  # not connected
    conn = Connection(owner_id=owner.id, provider="telnyx_sms", status="connected")
    db.add(conn)
    db.flush()
    store_secrets(db, conn, {"api_key": "KEYx", "public_key": pub, "from_number": "+15550100177"})
    db.commit()
    ts = str(int(time.time()))
    sig = base64.b64encode(key.sign(ts.encode() + b"|" + body)).decode()
    signed = {**hdr, "telnyx-timestamp": ts, "telnyx-signature-ed25519": sig}
    assert anon.post(url, content=body, headers={**hdr, "telnyx-timestamp": ts}).status_code == 403  # no signature
    assert anon.post(url, content=body.replace(b"Yes", b"No"), headers=signed).status_code == 403  # body changed
    ok = anon.post(url, content=body, headers=signed)
    assert ok.status_code == 200
    (it,) = db.execute(select(Item).where(Item.source == "sms")).scalars().all()
    from app.items import read_body
    assert it.sender == "+15550100789" and it.thread_id == "sms:+15550100789" and read_body(db, it) == "Yes, confirmed"
    assert anon.post(url, content=body, headers=signed).status_code == 200  # a redelivery is not stored twice
    assert len(db.execute(select(Item).where(Item.source == "sms")).scalars().all()) == 1


def test_sms_can_be_sent_from_telnyx(db, owner, now, monkeypatch):
    from app import executors
    from app.connectors import telnyx_sms

    _, pub = _telnyx_keypair()
    conn = Connection(owner_id=owner.id, provider="telnyx_sms", status="connected")
    db.add(conn)
    db.flush()
    store_secrets(db, conn, {"api_key": "KEYx", "public_key": pub, "from_number": "+15550100177"})
    db.commit()
    sent = {}

    def fake_send(self, to, body):
        sent.update(to=to, body=body, from_number=self.from_number)
        return {"data": {"id": "tx-msg-1"}}

    monkeypatch.setattr(telnyx_sms.TelnyxClient, "send_sms", fake_send)
    out = executors._send_sms(db, owner, {"to": "+15550100789", "body": "On my way"}, now)
    assert out == {"message_id": "tx-msg-1", "delivered_to": ["+15550100789"]}
    assert sent == {"to": "+15550100789", "body": "On my way", "from_number": "+15550100177"}


def test_google_push_endpoints_need_the_shared_token(anon, owner):
    assert anon.post("/webhooks/gmail", json={}).status_code == 403
    assert anon.post("/webhooks/gmail?token=wrong", json={}).status_code == 403
    assert anon.post("/webhooks/gmail?token=goog-token", json={}).status_code == 204
    assert anon.post("/webhooks/gcal", headers={"X-Goog-Resource-State": "exists"}).status_code == 403
    assert anon.post("/webhooks/gcal", headers={"X-Goog-Channel-Token": "goog-token", "X-Goog-Resource-State": "sync"}).status_code == 204


# ------------------------------------------------------------------ plan, inbox, chat
def test_today_inbox_calendar_and_plan_endpoints(api, db, seeded):
    plan = api.get("/plan/today").json()["plan"]
    assert len(plan["priorities"]) == 3 and plan["conflicts"] and plan["first_action"]["label"]
    brief = api.get("/brief").json()
    assert brief["spoken_summary"] and brief["plan"]["id"] == plan["id"]
    inbox = api.get("/items", params={"filter": "needs_reply"}).json()
    assert inbox["counts"]["needs_reply"] == len(inbox["items"]) >= 5
    keys = {"id", "source", "thread_id", "sender", "received_at", "subject", "preview", "body_ref", "urgency_score",
            "needs_reply", "suggested_action", "status"}
    assert keys <= set(inbox["items"][0])  # the unified Item model from the spec
    scores = [i["urgency_score"] for i in inbox["items"]]
    assert scores == sorted(scores, reverse=True)
    one = api.get(f"/items/{inbox['items'][0]['id']}").json()
    assert one["item"]["body"] and one["thread"]
    done = api.post(f"/items/{inbox['items'][-1]['id']}/triage", json={"action": "archive"}).json()["item"]
    assert done["status"] == "archived"
    assert api.get("/items", params={"filter": "needs_reply"}).json()["counts"]["needs_reply"] == len(inbox["items"]) - 1
    cal = api.get("/calendar", params={"start": "2026-12-09", "end": "2026-12-09"}).json()["events"]
    assert len(cal) == 5 and sum(e["conflict"] for e in cal) == 2
    first = next(s for s in plan["schedule"] if s.get("plan_item_id") and s["kind"] != "meeting")
    after = api.post(f"/plan/items/{first['plan_item_id']}/complete", json={"actual_minutes": 20}).json()["plan"]
    assert next(s for s in after["schedule"] if s.get("plan_item_id") == first["plan_item_id"])["status"] == "done"
    assert api.post("/plan/items/nope/complete").status_code == 404
    rv = api.get("/plan/review").json()["review"]
    assert rv["done"] and rv["slipped"]
    out = api.post("/plan/review", json={"slips": {rv["slipped"][0]["plan_item_id"]: "meetings"}}).json()
    assert out["result"]["adjustments"] and out["review"]["submitted"]
    assert api.post("/plan/review", json={"slips": {"x": "laziness"}}).status_code == 422
    t = api.post("/tasks", json={"title": "Call the bank", "estimate_minutes": 15, "kind": "admin"}).json()["task"]
    assert api.patch(f"/tasks/{t['id']}", json={"status": "done"}).json()["task"]["status"] == "done"
    assert db.get(Task, t["id"]).completed_at is not None


def test_task_list_drives_the_plan(api, db, seeded):
    """Ticking a task off closes today's blocks for it, reopening undoes exactly that, and a deleted task
    leaves the plan without waiting for a re-plan."""
    plan = api.get("/plan/today").json()["plan"]
    deck = next(t for t in api.get("/tasks").json()["tasks"] if "board deck" in t["title"])
    blocks = [s for s in plan["schedule"] if s.get("task_id") == deck["id"]]
    assert len(blocks) == 2
    events = lambda: db.execute(select(ActivityEvent).where(ActivityEvent.kind == "plan_item_done")).scalars().all()  # noqa: E731
    before = len(events())

    done = api.patch(f"/tasks/{deck['id']}", json={"status": "done", "actual_minutes": 140}).json()["task"]
    assert done["status"] == "done" and done["completed_at"] and done["actual_minutes"] == 140
    view = api.get("/plan/today").json()["plan"]
    assert [s["status"] for s in view["schedule"] if s.get("task_id") == deck["id"]] == ["done", "done"]
    assert next(p for p in view["priorities"] if p["task_id"] == deck["id"])["status"] == "done"
    db.expire_all()
    assert len(events()) == before + 1 and events()[-1].props["actual_minutes"] == 140
    assert api.get("/tasks", params={"status": "done"}).json()["tasks"][0]["id"] == deck["id"]

    again = api.patch(f"/tasks/{deck['id']}", json={"status": "open"}).json()["task"]
    assert again["status"] == "open" and again["completed_at"] is None and again["actual_minutes"] is None
    view = api.get("/plan/today").json()["plan"]
    assert [s["status"] for s in view["schedule"] if s.get("task_id") == deck["id"]] == ["planned", "planned"]
    db.expire_all()
    assert len(events()) == before  # nothing is learned from a completion that was taken back

    assert api.delete(f"/tasks/{deck['id']}").json() == {"ok": True}
    view = api.get("/plan/today").json()["plan"]
    assert not [s for s in view["schedule"] if s.get("task_id") == deck["id"]]
    assert not [p for p in view["priorities"] if p["task_id"] == deck["id"]]
    assert all(e["title"] != deck["title"] for e in api.get("/plan/review").json()["review"]["slipped"])

    # A task that is not on today's schedule can still be finished and taken back.
    extra = api.post("/tasks", json={"title": "Call the bank", "est_minutes": 15, "due_at": "2026-12-11T09:00:00+08:00"}).json()["task"]
    assert extra["kind"] == "admin" and extra["importance"] == 3 and extra["due_at"].startswith("2026-12-11T01:00")
    assert api.patch(f"/tasks/{extra['id']}", json={"status": "done"}).json()["task"]["status"] == "done"
    assert api.patch(f"/tasks/{extra['id']}", json={"status": "open", "importance": 5, "clear_due": True}).json()["task"] == {
        **extra, "importance": 5, "due_at": None}
    assert api.patch(f"/tasks/{extra['id']}", json={"status": "dropped"}).json()["task"]["status"] == "dropped"
    assert extra["id"] not in [t["id"] for t in api.get("/tasks").json()["tasks"]]
    assert api.patch("/tasks/nope", json={"title": "x"}).status_code == 404
    assert api.post("/tasks", json={"title": "  "}).status_code == 422


def test_a_note_becomes_a_task(api, db, seeded):
    r = api.post("/chat/stream", json={"text": "Note that the venue deposit is due on Friday"})
    assert r.status_code == 200 and "Plan page" in r.text
    notes = api.get("/notes").json()["notes"]
    assert [n["text"] for n in notes] == ["the venue deposit is due on Friday"]
    made = api.post(f"/notes/{notes[0]['id']}/task")
    assert made.status_code == 201 and made.json()["task"]["title"] == "The venue deposit is due on Friday"
    assert api.get("/notes").json()["notes"] == []
    assert made.json()["task"]["id"] in [t["id"] for t in api.get("/tasks").json()["tasks"]]
    assert api.post(f"/notes/{notes[0]['id']}/task").status_code == 404


def test_chat_stream_actions_confirm_flow_and_transcript(api, db, seeded):
    r = api.post("/chat/stream", json={"text": "Draft a reply to Maria saying the contract is approved"})
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/event-stream")
    assert r.headers["cache-control"] == "no-cache, no-transform"
    events = sse(r)
    assert events[0]["type"] == "start" and events[-1]["type"] == "done"
    card = [e for e in events if e["type"] == "tool_result"][-1]["cards"]["action"]
    pending = api.get("/actions").json()
    assert card["id"] in [a["id"] for a in pending["actions"]] and pending["confirmed_channels"] == []
    assert card["preview"]["to"] == ["maria.santos@northwind.example"] and card["status"] == "pending"

    first = api.post(f"/actions/{card['id']}/confirm")
    assert first.status_code == 428 and first.json()["code"] == "first_use_required" and first.json()["channel"] == "email"
    assert api.patch(f"/actions/{card['id']}", json={"payload": {**card["payload"], "to": ["nobody"]}}).status_code == 422
    edited = api.patch(f"/actions/{card['id']}", json={"payload": {**card["payload"], "body": "Approved. Thanks, Maria."}}).json()["action"]
    assert edited["preview"]["body"] == "Approved. Thanks, Maria." and edited["status"] == "pending"
    done = api.post(f"/actions/{card['id']}/confirm", json={"first_use_ack": True}).json()
    assert done["action"]["status"] == "executed" and done["confirmed_channels"] == ["email"]
    assert api.post(f"/actions/{card['id']}/confirm", json={"first_use_ack": True}).status_code == 409
    assert api.post(f"/actions/{card['id']}/cancel").status_code == 409
    assert api.post("/actions/nope/confirm").status_code == 404
    trail = [a["kind"] for a in api.get("/audit", params={"limit": 200}).json()["rows"] if a["action_id"] == card["id"]][::-1]
    assert trail == ["action_proposed", "tool_call", "action_edited", "action_confirmed", "action_executed"]
    assert api.get("/audit").json()["chain_ok"] is True
    sent = api.get("/items", params={"filter": "sent"}).json()["items"]
    assert sent and sent[0]["direction"] == "out" and "Approved. Thanks, Maria." in api.get(f"/items/{sent[0]['id']}").json()["item"]["body"]

    msgs = api.get("/chat/messages").json()
    assert [m["role"] for m in msgs["messages"]] == ["user", "assistant"] and msgs["messages"][1]["timeline"]
    txt = api.get("/chat/transcript").text
    assert "You: Draft a reply to Maria" in txt and "Argus: " in txt and "[tool] propose_action" in txt
    assert api.get("/chat/transcript", params={"format": "json"}).json()["messages"][1]["tools"][0]["name"] == "search_inbox"
    assert api.post("/chat/stream", json={"text": ""}).status_code == 422


def test_conflict_fix_from_the_plan_changes_the_calendar_only_after_confirm(api, db, seeded):
    plan = api.get("/plan/today").json()["plan"]
    action_id = plan["conflicts"][0]["proposed_action_id"]
    act = api.get(f"/actions/{action_id}").json()["action"]
    ev = db.get(CalendarEvent, act["payload"]["event_id"])
    start = ev.start
    assert api.post(f"/actions/{action_id}/confirm").status_code == 428
    db.expire_all()
    assert db.get(CalendarEvent, ev.id).start == start
    assert api.post(f"/actions/{action_id}/confirm", json={"first_use_ack": True}).json()["action"]["status"] == "executed"
    db.expire_all()
    assert db.get(CalendarEvent, ev.id).start != start
    assert api.post("/plan/generate", json={}).json()["plan"]["conflicts"] == []
    assert api.post("/plan/generate", json={"from_time": "not a time"}).status_code == 422


def test_insights_review_controls(api, db, seeded):
    facts = api.get("/insights/facts").json()["facts"]
    assert len(facts) >= 3 and all(f["status"] == "suggested" and f["evidence"] and f["evidence_count"] for f in facts)
    f = next(x for x in facts if x["key"] == "focus_window")
    ok = api.patch(f"/insights/facts/{f['id']}", json={"status": "confirmed", "params": {"start": "08:00", "end": "10:00"}}).json()["fact"]
    assert ok["status"] == "confirmed" and ok["params"] == {"start": "08:00", "end": "10:00"}
    assert ok["statement"] == "Your deep work goes best between 08:00 and 10:00 (set by you)."  # the text follows the edited values
    w = next(x for x in facts if x["key"] == "light_meeting_day")
    assert api.patch(f"/insights/facts/{w['id']}", json={"params": {"weekday": 9}}).status_code == 422
    assert "Fridays" in api.patch(f"/insights/facts/{w['id']}", json={"params": {"weekday": 4}}).json()["fact"]["statement"]
    assert api.post("/plan/generate", json={}).json()["plan"]["used_facts"] == ["focus_window"]
    assert api.patch(f"/insights/facts/{f['id']}", json={"params": {"start": "12:00", "end": "09:00"}}).status_code == 422
    assert api.patch(f"/insights/facts/{f['id']}", json={"statement": "You are slower after medical appointments."}).status_code == 422
    g = next(x for x in facts if x["key"] == "admin_batch")
    assert api.patch(f"/insights/facts/{g['id']}", json={"status": "rejected"}).json()["fact"]["status"] == "rejected"
    assert api.delete(f"/insights/facts/{facts[-1]['id']}").json() == {"ok": True}
    m = api.get("/insights/metrics").json()
    assert m["summary"]["days_observed"] == len(m["trend"]) >= 7 and 0 < m["summary"]["plan_adherence"] <= 1
    assert api.post("/activity/focus", json={"action": "start"}).json()["active"] is True
    assert api.post("/activity/focus", json={"action": "stop"}).json()["active"] is False
    assert api.post("/activity/energy", json={"level": 4}).status_code == 200
    assert api.post("/activity/energy", json={"level": 9}).status_code == 422
    db.expire_all()
    assert db.execute(select(LearnedFact).where(LearnedFact.status == "confirmed")).scalar_one().key == "focus_window"


# ------------------------------------------------------------------------- data rights
def test_export_contains_everything_but_no_secrets(api, db, seeded):
    conn = db.execute(select(Connection).where(Connection.provider == "google")).scalar_one()
    store_secrets(db, conn, {"access_token": "ya29.SECRET-TOKEN", "refresh_token": "1//REFRESH"})
    db.commit()
    r = api.get("/settings/export")
    assert r.headers["content-disposition"].startswith("attachment") and "SECRET-TOKEN" not in r.text and "REFRESH" not in r.text
    data = r.json()
    assert data["format"] == "jarvis-export-v1" and len(data["items"]) == 22 and data["items"][0]["body"]
    for key in ("connections", "contacts", "calendar_events", "tasks", "plans", "learned_facts", "activity_events", "audit_log"):
        assert data[key], key
    assert "secrets_enc" not in data["connections"][0] and "token_hash" not in r.text


def test_account_deletion_removes_every_row(api, db, seeded):
    assert api.request("DELETE", "/settings/account", json={"confirm": "yes"}).status_code == 422
    assert api.request("DELETE", "/settings/account", json={"confirm": "DELETE"}).json() == {"deleted": True}
    from app.models import Base
    db.expire_all()
    for table in Base.metadata.sorted_tables:
        assert db.execute(select(table)).first() is None, table.name
    assert api.get("/settings").status_code == 401


# ------------------------------------------------------------------------------ voice
def test_voice_provider_resolution_and_ticket(api, db, owner, monkeypatch):
    s = get_settings()
    assert api.get("/voice/config").json() == {"tts": "browser", "stt": "browser", "tts_pinned": False, "available_tts": ["browser"]}
    assert api.post("/voice/tts", json={"text": "Hello"}).json() == {"provider": "browser"}
    assert api.post("/voice/stt-ticket").status_code == 400 and api.post("/voice/transcribe", content=b"x").status_code == 400
    monkeypatch.setattr(s, "elevenlabs_api_key", "el-key")
    monkeypatch.setattr(s, "openai_api_key", "oa-key")
    monkeypatch.setattr(s, "deepgram_api_key", "dg-key")
    assert api.get("/voice/config").json() == {"tts": "elevenlabs", "stt": "deepgram", "tts_pinned": False,
                                               "available_tts": ["browser", "elevenlabs", "openai"]}
    # The owner's choice wins over "best available": another engine, or this device's own voice.
    assert owner.pref("voice")["provider"] == "auto"
    for choice in ("openai", "browser", "elevenlabs"):
        assert api.patch("/settings", json={"prefs": {"voice": {"provider": choice}}}).status_code == 200
        assert api.get("/voice/config").json()["tts"] == choice
    # A deployment can pin the engine; then the owner's choice is not used.
    monkeypatch.setattr(s, "tts_provider", "browser")
    assert chat_routes.tts_provider(owner) == "browser" and api.get("/voice/config").json()["tts_pinned"] is True
    ticket = api.post("/voice/stt-ticket").json()["ticket"]
    sid = chat_routes.check_ticket(ticket)
    assert sid and db.get(AuthSession, sid) is not None
    assert chat_routes.check_ticket(ticket[:-1] + ("0" if ticket[-1] != "0" else "1")) is None
    assert chat_routes.check_ticket(chat_routes.make_ticket(sid, ttl=-5)) is None


def test_tts_proxy_returns_audio_and_alignment_without_leaking_the_key(api, owner, monkeypatch):
    import httpx

    s = get_settings()
    monkeypatch.setattr(s, "elevenlabs_api_key", "el-key")
    seen = {}

    def fake_post(url, **kw):
        seen.update(url=url, **kw)
        return httpx.Response(200, json={"audio_base64": "QUJD", "alignment": {
            "characters": ["H", "i"], "character_start_times_seconds": [0.0, 0.1], "character_end_times_seconds": [0.1, 0.2]}})

    monkeypatch.setattr(httpx, "post", fake_post)
    r = api.post("/voice/tts", json={"text": "Hi"})
    assert r.json() == {"provider": "elevenlabs", "mime": "audio/mpeg", "audio_b64": "QUJD",
                        "alignment": {"chars": ["H", "i"], "starts": [0.0, 0.1], "ends": [0.1, 0.2]}}
    assert seen["headers"] == {"xi-api-key": "el-key"} and "with-timestamps" in seen["url"] and "el-key" not in r.text
    monkeypatch.setattr(httpx, "post", lambda url, **kw: httpx.Response(401, json={"detail": "bad key el-key"}))
    bad = api.post("/voice/tts", json={"text": "Hi"})
    assert bad.status_code == 502 and "el-key" not in bad.text
    assert api.post("/voice/tts", json={"text": "x" * 2000}).status_code == 422


def test_stt_socket_rejects_missing_or_forged_tickets(api, monkeypatch):
    import pytest
    from starlette.websockets import WebSocketDisconnect

    monkeypatch.setattr(get_settings(), "deepgram_api_key", "dg-key")
    for ticket in ("", "abc.def"):
        with pytest.raises(WebSocketDisconnect) as e, api.websocket_connect(f"/voice/stt?ticket={ticket}"):
            pass
        assert e.value.code == 4401


def test_notifications_listing(api, db, seeded, now):
    from app.notify import notify

    notify(db, seeded, "brief", "Your morning brief is ready", "3 priorities", now=now)
    db.commit()
    rows = api.get("/notifications", params={"unread": True}).json()["notifications"]
    assert rows[0]["title"] == "Your morning brief is ready" and rows[0]["speak"] is True and rows[0]["read"] is False
    assert api.post("/notifications/read").status_code == 200
    assert api.get("/notifications", params={"unread": True}).json()["notifications"] == []
    assert db.execute(select(Notification)).scalars().first() is not None
    # One notice can be dismissed on its own, and answering an energy check-in closes the question.
    brief = notify(db, seeded, "brief", "Your morning brief is ready", now=now)
    energy = notify(db, seeded, "energy", "Energy check-in", "How is your energy right now?", now=now, speak=False)
    db.commit()
    assert api.post(f"/notifications/{brief.id}/read").json()["notification"]["read"] is True
    assert [n["kind"] for n in api.get("/notifications", params={"unread": True}).json()["notifications"]] == ["energy"]
    assert api.post("/activity/energy", json={"level": 4}).status_code == 200
    assert api.get("/notifications", params={"unread": True}).json()["notifications"] == []
    db.expire_all()
    assert db.get(Notification, energy.id).read_at is not None
    assert api.post("/notifications/nope/read").status_code == 404


def test_the_code_in_the_sign_in_email_signs_in_an_installed_phone_app_once(anon, db, owner, caplog):
    with caplog.at_level(logging.WARNING, logger="jarvis.security"):
        anon.post("/auth/magic-link", json={"email": owner.email})
    first = re.search(r"code: (\d{6})", caplog.text).group(1)
    caplog.clear()
    with caplog.at_level(logging.WARNING, logger="jarvis.security"):
        anon.post("/auth/magic-link", json={"email": owner.email})
    code = re.search(r"code: (\d{6})", caplog.text).group(1)
    if first != code:
        assert anon.post("/auth/verify-code", json={"code": first}).status_code == 400  # only the latest code works
    assert anon.post("/auth/verify-code", json={"code": "12345"}).status_code == 422
    ok = anon.post("/auth/verify-code", json={"code": f" {code} "})
    assert ok.status_code == 200 and ok.json()["owner"]["email"] == owner.email
    assert "jarvis_session=" in ok.headers["set-cookie"].lower()
    assert anon.post("/auth/verify-code", json={"code": code}).status_code == 400  # one use only


def test_five_wrong_codes_end_the_code_but_not_the_link(anon, db, owner, caplog):
    with caplog.at_level(logging.WARNING, logger="jarvis.security"):
        anon.post("/auth/magic-link", json={"email": owner.email})
    code = re.search(r"code: (\d{6})", caplog.text).group(1)
    token = re.search(r"token=([\w-]+)", caplog.text).group(1)
    wrong = f"{(int(code) + 1) % 1_000_000:06d}"
    for _ in range(5):
        assert anon.post("/auth/verify-code", json={"code": wrong}).status_code == 400
    assert anon.post("/auth/verify-code", json={"code": code}).status_code == 400  # too late, even the right one
    assert anon.post("/auth/verify", json={"token": token}).status_code == 200


def test_the_sign_in_email_carries_the_code():
    from app import mail

    subject, body = mail.sign_in_link("https://argus.example/login/verify?token=abc", "042917")
    assert "042917" in body and "home screen" in body and "token=abc" in body
