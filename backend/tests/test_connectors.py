import base64
import datetime as dt
import hashlib
import hmac
import json
import time
from pathlib import Path

import httpx
from sqlalchemy import select

from app.connectors import google, telnyx_sms, twilio_sms, whatsapp
from app.connectors.base import secrets_of, store_secrets
from app.items import ingest_items, read_body, upsert_events
from app.models import ActivityEvent, CalendarEvent, Connection, Contact, Item, ItemBody

FIX = Path(__file__).parent / "fixtures"
GMAIL = json.loads((FIX / "gmail_messages.json").read_text())
CAL = json.loads((FIX / "calendar_events.json").read_text())
WA = json.loads((FIX / "whatsapp_webhook.json").read_text())
WA_CALLS = json.loads((FIX / "whatsapp_calls_webhook.json").read_text())


# ------------------------------------------------------------------ parsers
def test_gmail_message_is_normalized():
    it = google.parse_gmail_message(GMAIL["inbound"])
    assert (it.source, it.external_id, it.thread_id, it.direction) == ("gmail", "18c9f0aa01", "18c9f0aa00", "in")
    assert it.sender == "Maria.Santos@northwind.example" and it.sender_name == "Maria Santos"
    assert it.recipients == ["alex@acme.example", "legal@northwind.example", "priya.nair@acme.example"]
    assert it.subject.startswith("Contract renewal") and "sign-off by today 5pm" in it.body
    assert "<p>" not in it.body and "alert(1)" not in it.body  # text/plain wins over HTML
    assert it.received_at == dt.datetime(2026, 12, 8, 23, 55, tzinfo=dt.UTC)
    assert "unread" in it.labels and "mid:<CAF123@mail.northwind.example>" in it.labels


def test_gmail_html_only_bulk_and_sent():
    bulk = google.parse_gmail_message(GMAIL["html_only"])
    assert bulk.body == "Your invoice #4821 is available.\nThanks & regards" and "bulk" in bulk.labels
    assert bulk.received_at.tzinfo is not None  # falls back to internalDate when there is no Date header
    assert google.parse_gmail_message(GMAIL["sent"]).direction == "out"


def test_calendar_events_are_normalized():
    timed, mine, allday, gone = (google.parse_calendar_event(e, "alex@acme.example") for e in CAL["items"])
    assert timed.start == dt.datetime(2026, 12, 9, 3, 0, tzinfo=dt.UTC) and timed.end - timed.start == dt.timedelta(hours=1)
    assert timed.response_status == "needsAction" and not timed.is_organizer and timed.organizer == "maria.santos@northwind.example"
    assert [a["email"] for a in timed.attendees] == ["maria.santos@northwind.example", "alex@acme.example"]  # rooms dropped
    assert mine.is_organizer and allday.all_day and gone.status == "cancelled"
    assert google.parse_calendar_event({"id": "x"}) is None


def test_whatsapp_webhook_parsing_and_signature():
    pairs = whatsapp.parse_webhook(WA)
    assert [p[0] for p in pairs] == ["106540352242922"] * 3
    text, image, button = (p[1] for p in pairs)
    assert (text.source, text.sender, text.sender_name, text.thread_id) == ("whatsapp", "+15550100123", "Miguel Torres", "wa:+15550100123")
    assert text.body.startswith("Can you confirm") and image.body == "[image message]" and button.body == "Yes, Thursday works"
    assert whatsapp.parse_webhook({"object": "page"}) == []

    raw = json.dumps(WA).encode()
    good = "sha256=" + hmac.new(b"app-secret", raw, hashlib.sha256).hexdigest()
    assert whatsapp.verify_signature("app-secret", raw, good)
    assert not whatsapp.verify_signature("app-secret", raw + b" ", good)
    assert not whatsapp.verify_signature("other", raw, good)
    assert not whatsapp.verify_signature("app-secret", raw, None) and not whatsapp.verify_signature("", raw, good)


def test_whatsapp_calls_become_items_once_they_end():
    """Only calls the owner received and that have ended are kept: ringing, outgoing and malformed calls are not."""
    pairs = whatsapp.parse_webhook(WA_CALLS)
    assert [p[0] for p in pairs] == ["106540352242922"] * 2
    missed, answered = (p[1] for p in pairs)
    assert (missed.external_id, missed.sender, missed.sender_name, missed.thread_id) == (
        "wacid.ringing-1", "+15550100123", "Miguel Torres", "wa:+15550100123")
    assert missed.body == "Missed WhatsApp call" and missed.labels == ["call", "missed"]
    assert missed.received_at == dt.datetime(2026, 12, 9, 0, 55, 30, tzinfo=dt.UTC)  # no start time: when it ended
    assert (answered.sender_name, answered.body, answered.labels) == ("Dana Lee", "WhatsApp call, 2 min 5 s", ["call"])
    assert answered.received_at == dt.datetime(2026, 12, 9, 1, 16, 40, tzinfo=dt.UTC)  # when it started
    assert whatsapp.call_length(59) == "59 s" and whatsapp.call_length(-3) == "0 s"


def test_whatsapp_24h_window(now):
    assert whatsapp.window_open(now - dt.timedelta(hours=23, minutes=59), now)
    assert not whatsapp.window_open(now - dt.timedelta(hours=24), now) and not whatsapp.window_open(None, now)


def test_twilio_signature_and_parse(now):
    url, params = "https://api.example.test/webhooks/twilio/sms", {"From": "+15550100789", "To": "+15550100142", "Body": "Hi", "MessageSid": "SM1"}
    data = url + "".join(k + params[k] for k in sorted(params))
    sig = base64.b64encode(hmac.new(b"tok", data.encode(), hashlib.sha1).digest()).decode()
    assert twilio_sms.verify_signature("tok", url, params, sig)
    assert not twilio_sms.verify_signature("tok", url, {**params, "Body": "Hi!"}, sig)
    assert not twilio_sms.verify_signature("tok", url.replace("https", "http"), params, sig)
    it = twilio_sms.parse_inbound(params, now)
    assert (it.source, it.sender, it.thread_id, it.body) == ("sms", "+15550100789", "sms:+15550100789", "Hi")


def _telnyx_key():
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    key = Ed25519PrivateKey.generate()
    pub = key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return key, base64.b64encode(pub).decode()


def test_telnyx_signature_covers_timestamp_and_body():
    import time

    key, pub = _telnyx_key()
    body, ts = b'{"data": {"event_type": "message.received"}}', str(int(time.time()))
    sig = base64.b64encode(key.sign(ts.encode() + b"|" + body)).decode()
    assert telnyx_sms.verify_signature(pub, body, sig, ts)
    assert not telnyx_sms.verify_signature(pub, body.replace(b"received", b"sent"), sig, ts)  # body changed
    stale = str(int(time.time()) - 600)  # a valid signature replayed outside the window
    old_sig = base64.b64encode(key.sign(stale.encode() + b"|" + body)).decode()
    assert not telnyx_sms.verify_signature(pub, body, old_sig, stale)
    other_pub = _telnyx_key()[1]
    assert not telnyx_sms.verify_signature(other_pub, body, sig, ts)  # signed by another account
    assert not telnyx_sms.verify_signature(pub, body, None, ts) and not telnyx_sms.verify_signature("", body, sig, ts)


def test_telnyx_public_key_must_be_an_ed25519_key():
    assert telnyx_sms.valid_public_key(_telnyx_key()[1])
    assert not telnyx_sms.valid_public_key("not base64!") and not telnyx_sms.valid_public_key(base64.b64encode(b"short").decode())


def test_telnyx_parses_inbound_texts_and_ignores_other_events(now):
    event = {"data": {"event_type": "message.received", "id": "evt-1", "payload": {
        "id": "msg-9", "direction": "inbound", "text": "Yes, confirmed", "from": {"phone_number": "+15550100789"},
        "to": [{"phone_number": "+15550100177"}]}}}
    it = telnyx_sms.parse_inbound(event, now)
    assert (it.source, it.external_id, it.sender, it.thread_id, it.body) == ("sms", "msg-9", "+15550100789", "sms:+15550100789", "Yes, confirmed")
    assert it.recipients == ["+15550100177"]
    assert telnyx_sms.parse_inbound({"data": {"event_type": "message.finalized", "payload": {}}}, now) is None


# ---------------------------------------------------------------- ingestion
def test_unified_item_model_and_encryption_at_rest(db, owner, now):
    db.add(Contact(owner_id=owner.id, address="maria.santos@northwind.example", display="Maria Santos", tier="vip"))
    db.flush()
    items = ingest_items(db, owner, None, [google.parse_gmail_message(GMAIL["inbound"]), whatsapp.parse_webhook(WA)[0][1]], now=now)
    db.commit()
    mail = next(i for i in items if i.source == "gmail")
    for field in ("id", "source", "thread_id", "sender", "received_at", "subject", "preview", "body_ref", "urgency_score",
                  "needs_reply", "suggested_action", "status"):
        assert getattr(mail, field) is not None, field
    assert mail.contact_tier == "vip" and mail.needs_reply and mail.suggested_action == "reply" and mail.urgency_score >= 0.8
    assert mail.deadline_at == dt.datetime(2026, 12, 9, 9, 0, tzinfo=dt.UTC)  # "by today 5pm" in Manila
    body = db.get(ItemBody, mail.body_ref)
    assert b"sign-off" not in body.ciphertext and "sign-off" in read_body(db, mail)
    assert body.expires_at > now + dt.timedelta(days=29)  # default retention: 30 days
    again = ingest_items(db, owner, None, [google.parse_gmail_message(GMAIL["inbound"])], now=now)
    assert again[0].id == mail.id and len(db.execute(select(Item)).all()) == 2  # idempotent


def test_outbound_reply_marks_thread_and_records_metadata_only(db, owner, now):
    ingest_items(db, owner, None, [google.parse_gmail_message(GMAIL["inbound"])], now=now)
    ingest_items(db, owner, None, [google.parse_gmail_message(GMAIL["sent"])], now=now)
    db.commit()
    inbound = db.execute(select(Item).where(Item.external_id == "18c9f0aa01")).scalar_one()
    assert inbound.status == "replied" and not inbound.needs_reply
    ev = db.execute(select(ActivityEvent).where(ActivityEvent.kind == "reply_sent")).scalar_one()
    assert ev.props == {"source": "gmail", "tier": "other", "latency_s": 1800}  # numbers and enums only


def test_calendar_upsert_updates_in_place(db, owner):
    evs = [google.parse_calendar_event(e, owner.email) for e in CAL["items"][:2]]
    upsert_events(db, owner, None, evs)
    evs[0].title = "Renamed"
    upsert_events(db, owner, None, evs)
    rows = db.execute(select(CalendarEvent)).scalars().all()
    assert len(rows) == 2 and {r.title for r in rows} == {"Renamed", "Design critique"}


# ------------------------------------------------------- Google client (mocked HTTP)
def _conn(db, owner, tokens) -> Connection:
    conn = Connection(owner_id=owner.id, provider="google", account_label=owner.email, scopes=list(google.READ_SCOPES))
    db.add(conn)
    db.flush()
    store_secrets(db, conn, tokens)
    return conn


def test_tokens_live_only_in_the_vault(db, owner):
    conn = _conn(db, owner, {"access_token": "ya29.secret", "refresh_token": "1//refresh"})
    assert b"ya29" not in conn.secrets_enc and b"refresh" not in conn.secrets_enc
    assert secrets_of(conn)["refresh_token"] == "1//refresh"


def test_gmail_and_calendar_sync_with_token_refresh(db, owner):
    calls = []

    def handler(req: httpx.Request) -> httpx.Response:
        calls.append((req.method, req.url.path, dict(req.url.params)))
        if req.url.host == "oauth2.googleapis.com":
            return httpx.Response(200, json={"access_token": "fresh", "expires_in": 3600})
        assert req.headers["authorization"] == "Bearer fresh"
        path = req.url.path
        if path.endswith("/messages"):
            return httpx.Response(200, json={"messages": [{"id": "18c9f0aa01"}, {"id": "missing"}]})
        if path.endswith("/profile"):
            return httpx.Response(200, json={"historyId": "777"})
        if path.endswith("/messages/18c9f0aa01"):
            return httpx.Response(200, json=GMAIL["inbound"])
        if path.endswith("/messages/missing"):
            return httpx.Response(404)
        if path.endswith("/history"):
            return httpx.Response(200, json={"historyId": "778", "history": [{"messagesAdded": [{"message": {"id": "18c9f0aa01"}}]}]})
        if path.endswith("/events"):
            if req.url.params.get("syncToken") == "stale":
                return httpx.Response(410)
            return httpx.Response(200, json=CAL)
        return httpx.Response(500)

    conn = _conn(db, owner, {"access_token": "old", "expires_at": time.time() - 10, "refresh_token": "1//refresh"})
    client = google.GoogleClient(db, conn, http=httpx.Client(transport=httpx.MockTransport(handler)))
    items = client.sync_gmail()
    assert [i.external_id for i in items] == ["18c9f0aa01"] and conn.sync_state["gmail_history_id"] == "777"
    assert secrets_of(conn)["access_token"] == "fresh"  # refreshed token is persisted, encrypted
    assert [i.external_id for i in client.sync_gmail()] == ["18c9f0aa01"] and conn.sync_state["gmail_history_id"] == "778"
    assert any(c[1].endswith("/history") and c[2]["startHistoryId"] == "777" for c in calls)

    conn.sync_state = {**conn.sync_state, "cal_sync_token": "stale"}  # 410 Gone -> full resync
    events = client.sync_calendar()
    assert len(events) == 4 and conn.sync_state["cal_sync_token"] == "sync-token-1"


def test_writes_need_the_separate_write_scope(db, owner):
    conn = _conn(db, owner, {"access_token": "t", "expires_at": time.time() + 600})
    client = google.GoogleClient(db, conn, http=httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(500))))
    for call in (lambda: client.send_email(["a@b.example"], "s", "b"), lambda: client.create_event({}),
                 lambda: client.move_event("x", "a", "b"), lambda: client.decline_event("x")):
        try:
            call()
        except google.ConnectorError as e:
            assert "Missing Google permission" in str(e)
        else:
            raise AssertionError("write went through with read-only scopes")


def test_default_oauth_request_is_read_only(monkeypatch):
    url = google.auth_url("state", "challenge")
    assert "gmail.readonly" in url and "calendar.readonly" in url and "code_challenge_method=S256" in url
    assert "gmail.send" not in url and "calendar.events" not in url
    assert "gmail.send" in google.auth_url("s", "c", [google.SCOPE_GMAIL_SEND])
