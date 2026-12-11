"""Several accounts of one kind: more Gmail accounts, any other mailbox over IMAP, more WhatsApp numbers."""
import json
from urllib.parse import parse_qs, urlsplit

import pytest
from sqlalchemy import select

from app import actions, jobs
from app.config import get_settings
from app.connectors import google, imap
from app.connectors.base import ConnectorError, secrets_of
from app.models import Connection, Item

from .test_api import WA, _wa_sig


def _providers(api) -> dict:
    return {p["provider"]: p for p in api.get("/connections").json()["providers"]}


def test_a_second_google_account_has_its_own_inbox_permissions_and_sender(api, db, seeded):
    first = _providers(api)["google"]["connection"]
    added = api.post("/connections/google/start", json={"add_account": True}).json()["connection"]
    assert added["id"] != first["id"] and added["account_label"] == "work.2@acme.example (demo)"
    google_card = _providers(api)["google"]
    assert google_card["multiple"] and [c["id"] for c in google_card["connections"]] == [first["id"], added["id"]]
    assert google_card["connection"]["id"] == first["id"]  # the first stays the default
    assert all(c["upgrades"] for c in google_card["connections"])

    # A permission goes to the account it was asked for, and to no other.
    api.post("/connections/google/start", json={"upgrade": ["email"], "connection_id": added["id"]})
    db.expire_all()
    assert google.WRITE_SCOPES["email"] in db.get(Connection, added["id"]).scopes
    assert google.WRITE_SCOPES["email"] not in db.get(Connection, first["id"]).scopes

    # A reply leaves from the account the message came to; a new message from the first, unless told otherwise.
    theirs = db.execute(select(Item).where(Item.connection_id == added["id"])).scalars().first()
    reply = actions.propose(db, seeded, "send_email", {"to": [theirs.sender], "subject": "Re", "body": "Yes.",
                                                        "in_reply_to_item_id": theirs.id})
    fresh = actions.propose(db, seeded, "send_email", {"to": ["a@b.example"], "subject": "Hi", "body": "Hello."})
    chosen = actions.propose(db, seeded, "send_email", {"to": ["c@d.example"], "subject": "Hi", "body": "Hello.",
                                                         "from_account": added["id"]})
    assert reply.preview["from"] == added["account_label"] and fresh.preview["from"] == first["account_label"]
    assert chosen.preview["from_account"] == added["id"]
    db.commit()  # the API has its own connection: on PostgreSQL it sees only committed proposals

    # Revoking one account removes its messages and its waiting drafts, and leaves the other alone.
    mine = db.execute(select(Item).where(Item.connection_id == first["id"])).scalars().all()
    api.post(f"/connections/{added['id']}/revoke")
    db.expire_all()
    assert db.execute(select(Item).where(Item.connection_id == added["id"])).first() is None
    assert len(db.execute(select(Item).where(Item.connection_id == first["id"])).scalars().all()) == len(mine)
    assert db.get(actions.PendingAction, reply.id).status == "cancelled"
    assert db.get(actions.PendingAction, fresh.id).status == "pending"
    assert [c["id"] for c in _providers(api)["google"]["connections"]] == [first["id"]]


def test_another_mailbox_in_demo_mode_brings_its_own_messages(api, db, seeded):
    assert api.post("/connections/imap", json={"address": "not an address"}).status_code == 422
    c = api.post("/connections/imap", json={"address": "me@fastmail.example"}).json()["connection"]
    assert c["account_label"] == "me@fastmail.example (demo)" and c["demo"]
    assert {s["scope"] for s in c["scopes"]} == {"mail:read", "mail:send"}
    got = db.execute(select(Item).where(Item.connection_id == c["id"])).scalars().all()
    assert len(got) == 2 and {i.source for i in got} == {"gmail"} and all(i.needs_reply for i in got)
    again = api.post("/connections/imap", json={"address": "ME@fastmail.example"}).json()["connection"]
    assert again["id"] == c["id"] and len(_providers(api)["imap"]["connections"]) == 1
    second = api.post("/connections/imap", json={"address": "work@zoho.example"}).json()["connection"]
    assert second["id"] != c["id"] and len(_providers(api)["imap"]["connections"]) == 2


def test_another_mailbox_is_checked_before_anything_is_stored(api, db, owner, monkeypatch):
    assert api.get("/connections/imap/servers", params={"address": "me@outlook.com"}).json() == {
        "imap_host": "outlook.office365.com", "imap_port": 993, "smtp_host": "smtp.office365.com", "smtp_port": 587, "known": True}
    monkeypatch.setattr(jobs, "enqueue", lambda *a, **k: None)
    tried = []

    def check(self):
        tried.append(dict(self.s))
        if self.s["password"] != "app-password":
            raise ConnectorError("imap.example.org refused the address or app password.")

    monkeypatch.setattr(imap.ImapClient, "check", check)
    body = {"address": "me@example.org", "password": "wrong"}
    r = api.post("/connections/imap", json=body)
    assert r.status_code == 400 and "refused" in r.json()["detail"]
    assert db.execute(select(Connection)).first() is None
    assert tried[0]["imap_host"] == "imap.example.org" and tried[0]["smtp_host"] == "smtp.example.org"  # filled in
    assert api.post("/connections/imap", json={**body, "imap_host": "bad host/../x"}).status_code == 422
    r = api.post("/connections/imap", json={**body, "password": "app-password", "smtp_port": 465})
    c = r.json()["connection"]
    assert r.status_code == 200 and c["account_label"] == "me@example.org" and "app-password" not in r.text
    row = db.get(Connection, c["id"])
    assert b"app-password" not in row.secrets_enc and secrets_of(row)["password"] == "app-password"
    assert secrets_of(row)["smtp_port"] == 465 and "app-password" not in json.dumps(api.get("/connections").json())


def test_each_whatsapp_number_gets_its_own_messages(anon, api, db, owner):
    a = Connection(owner_id=owner.id, provider="whatsapp", status="connected", account_label="+1 555 010 0199",
                   sync_state={"phone_number_id": "106540352242922"})
    b = Connection(owner_id=owner.id, provider="whatsapp", status="connected", account_label="+1 555 010 0200",
                   sync_state={"phone_number_id": "999999"})
    db.add_all([a, b])
    db.commit()
    raw = json.dumps(WA).encode()
    assert anon.post("/webhooks/whatsapp", content=raw, headers=_wa_sig(raw)).json()["stored"] == 3
    other = json.dumps(WA).replace("106540352242922", "999999").replace("wamid.", "wamid.b-").encode()
    assert anon.post("/webhooks/whatsapp", content=other, headers=_wa_sig(other)).json()["stored"] == 3
    stranger = json.dumps(WA).replace("106540352242922", "123").replace("wamid.", "wamid.c-").encode()
    assert anon.post("/webhooks/whatsapp", content=stranger, headers=_wa_sig(stranger)).json()["stored"] == 0
    rows = db.execute(select(Item).where(Item.source == "whatsapp")).scalars().all()
    assert sorted(i.connection_id for i in rows) == sorted([a.id] * 3 + [b.id] * 3)
    assert len(_providers(api)["whatsapp"]["connections"]) == 2


def test_live_whatsapp_numbers_are_told_apart_by_their_id(api, db, owner, monkeypatch):
    import httpx

    monkeypatch.setattr(httpx, "get", lambda url, **kw: httpx.Response(200, json={"display_phone_number": url.rsplit("/", 1)[-1]}))
    one = api.post("/connections/whatsapp", json={"access_token": "t1", "phone_number_id": "111"}).json()["connection"]
    two = api.post("/connections/whatsapp", json={"access_token": "t2", "phone_number_id": "222"}).json()["connection"]
    again = api.post("/connections/whatsapp", json={"access_token": "t3", "phone_number_id": "111"}).json()["connection"]
    assert one["id"] != two["id"] and again["id"] == one["id"]
    assert secrets_of(db.get(Connection, one["id"]))["access_token"] == "t3"


@pytest.fixture
def google_client(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "google_client_id", "cid.apps.googleusercontent.com")
    monkeypatch.setattr(s, "google_client_secret", "csecret")
    monkeypatch.setattr(jobs, "enqueue", lambda *a, **k: None)
    who = {"address": ""}
    monkeypatch.setattr(google, "exchange_code", lambda code, verifier: {
        "access_token": f"tok-{who['address']}", "refresh_token": "r", "expires_at": 9e9,
        "scope": " ".join(google.READ_SCOPES + ([google.WRITE_SCOPES["email"]] if code == "send" else []))})
    monkeypatch.setattr(google, "profile_email", lambda token, http=None: who["address"])
    return who


def _consent(api, body: dict, code: str = "c") -> str:
    url = api.post("/connections/google/start", json=body).json()["url"]
    assert parse_qs(urlsplit(url).query)["prompt"] == ["select_account consent"]  # Google asks which account
    state = parse_qs(urlsplit(url).query)["state"][0]
    r = api.get("/connections/google/callback", params={"code": code, "state": state}, follow_redirects=False)
    assert r.status_code == 303 and "connected=google" in r.headers["location"]
    return r.headers["location"]


def test_google_consent_goes_to_the_account_the_owner_picked(api, db, owner, google_client):
    google_client["address"] = "me@gmail.example"
    _consent(api, {})
    google_client["address"] = "me@work.example"
    _consent(api, {"add_account": True})
    live = _providers(api)["google"]["connections"]
    assert [c["account_label"] for c in live] == ["me@gmail.example", "me@work.example"]

    # Allowing sending for the work account updates that account, not the first and not a new one.
    google_client["address"] = "me@work.example"
    _consent(api, {"upgrade": ["email"], "connection_id": live[1]["id"]}, code="send")
    db.expire_all()
    assert google.WRITE_SCOPES["email"] in db.get(Connection, live[1]["id"]).scopes
    assert google.WRITE_SCOPES["email"] not in db.get(Connection, live[0]["id"]).scopes
    # Adding an account that is already there updates it instead of making a twin.
    google_client["address"] = "ME@gmail.example"
    _consent(api, {"add_account": True})
    assert len(_providers(api)["google"]["connections"]) == 2
    assert api.post("/connections/google/start", json={"connection_id": "nope"}).status_code == 404
