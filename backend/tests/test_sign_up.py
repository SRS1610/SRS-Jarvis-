"""Accounts: sign up with an email and a password, confirm the address, sign in, reset the password, and keep
each account's data to itself."""
import base64
import hashlib
import hmac
import logging
import re
from urllib.parse import quote_plus

from sqlalchemy import select

from app import jobs
from app.config import get_settings
from app.connectors.base import store_secrets
from app.models import Connection, Item, Owner

PASSWORD = "correct horse battery"


def _mail_token(caplog, kind: str) -> str:
    """Dev mode logs account email; the link carries the one-time token."""
    text = "\n".join(r.getMessage() for r in caplog.records)
    return re.search(rf"{kind}=([A-Za-z0-9_-]+)", text).group(1)


def _sign_up(anon, caplog, email="ana@example.com", password=PASSWORD, name="Ana"):
    with caplog.at_level(logging.WARNING, logger="jarvis.security"):
        r = anon.post("/auth/signup", json={"email": email, "name": name, "password": password, "timezone": "Europe/Lisbon"})
    assert r.status_code == 200 and r.json() == {"sent": True}
    return _mail_token(caplog, "verify")


def _confirmed(anon, db, caplog, **kw):
    token = _sign_up(anon, caplog, **kw)
    assert anon.post("/auth/confirm-email", json={"token": token}).status_code == 200
    db.expire_all()
    return db.execute(select(Owner).where(Owner.email == kw.get("email", "ana@example.com"))).scalar()


def test_sign_up_then_confirm_then_sign_in_with_the_password(anon, db, owner, caplog):
    token = _sign_up(anon, caplog)
    ana = db.execute(select(Owner).where(Owner.email == "ana@example.com")).scalar()
    assert ana is not None and ana.email_verified_at is None and ana.password_hash.startswith("scrypt$")
    assert ana.password_hash != PASSWORD and ana.timezone == "Europe/Lisbon"
    # not confirmed yet: the right password is not enough
    assert anon.post("/auth/login", json={"email": "ana@example.com", "password": PASSWORD}).status_code == 400
    assert anon.post("/auth/confirm-email", json={"token": "not-the-real-token-0000"}).status_code == 400
    assert anon.post("/auth/confirm-email", json={"token": token}).status_code == 200
    assert anon.post("/auth/confirm-email", json={"token": token}).status_code == 400  # one use only
    ok = anon.post("/auth/login", json={"email": "ANA@example.com", "password": PASSWORD})
    assert ok.status_code == 200 and ok.json()["owner"]["email"] == "ana@example.com"
    assert "jarvis_session=" in ok.headers["set-cookie"].lower()
    assert anon.post("/auth/login", json={"email": "ana@example.com", "password": "wrong password here"}).status_code == 400


def test_sign_up_checks_the_form_and_gives_the_same_reply_for_a_taken_address(anon, db, owner, caplog):
    assert anon.post("/auth/signup", json={"email": "ana@example.com", "password": "short"}).status_code == 422
    assert anon.post("/auth/signup", json={"email": "not-an-email", "password": PASSWORD}).status_code == 422
    assert anon.post("/auth/signup", json={"email": "a@b.co", "password": PASSWORD, "timezone": "Mars/Base"}).status_code == 422
    _confirmed(anon, db, caplog)
    caplog.clear()
    with caplog.at_level(logging.WARNING, logger="jarvis.security"):
        again = anon.post("/auth/signup", json={"email": "ana@example.com", "password": "another password 1", "name": "x"})
    assert again.json() == {"sent": True}  # the same reply as a new address
    assert "verify=" not in caplog.text  # no second account to confirm: a link to choose a password instead
    assert "reset=" in caplog.text and "Finish signing in to Argus" in caplog.text
    assert len(db.execute(select(Owner).where(Owner.email == "ana@example.com")).scalars().all()) == 1
    # signing up again changed nothing by itself: the old password still works, the new one does not
    assert anon.post("/auth/login", json={"email": "ana@example.com", "password": PASSWORD}).status_code == 200
    assert anon.post("/auth/login", json={"email": "ana@example.com", "password": "another password 1"}).status_code == 400


def test_a_password_reset_sets_a_new_password_and_ends_old_sessions(anon, db, owner, caplog):
    _confirmed(anon, db, caplog)
    old = anon.post("/auth/login", json={"email": "ana@example.com", "password": PASSWORD})
    old_cookie = old.headers["set-cookie"].split(";")[0]
    with caplog.at_level(logging.WARNING, logger="jarvis.security"):
        assert anon.post("/auth/password/forgot", json={"email": "ana@example.com"}).json() == {"sent": True}
        assert anon.post("/auth/password/forgot", json={"email": "nobody@example.com"}).json() == {"sent": True}
    token = _mail_token(caplog, "reset")
    new = "a brand new password"
    assert anon.post("/auth/password/reset", json={"token": token, "password": new}).status_code == 200
    assert anon.post("/auth/password/reset", json={"token": token, "password": "another new password"}).status_code == 400
    assert anon.post("/auth/login", json={"email": "ana@example.com", "password": PASSWORD}).status_code == 400
    assert anon.post("/auth/login", json={"email": "ana@example.com", "password": new}).status_code == 200
    # the session opened with the old password has been ended
    db.expire_all()
    assert anon.get("/auth/me", headers={"cookie": old_cookie}).json().get("authenticated") is not True


def test_each_account_sees_only_its_own_data(anon, api, db, owner, caplog):
    from datetime import UTC, datetime

    _confirmed(anon, db, caplog)
    owners_note = Item(owner_id=owner.id, source="gmail", external_id="owner-mail-1", thread_id="t1", sender="boss@example.com",
                       received_at=datetime(2026, 12, 14, 9, tzinfo=UTC), subject="Owner's private note")
    db.add(owners_note)
    db.commit()
    assert owners_note.id in api.get("/items").text  # the owner sees their own mail
    ana = anon.post("/auth/login", json={"email": "ana@example.com", "password": PASSWORD})
    assert ana.status_code == 200
    assert owners_note.id not in anon.get("/items").text  # Ana does not see the owner's mail
    assert "Owner's private note" not in anon.get("/items").text


def test_a_text_to_an_accounts_number_lands_in_that_account(anon, db, owner, caplog):
    import httpx  # noqa: F401 - imported for parity with the other webhook tests

    ana = _confirmed(anon, db, caplog)
    twilio_owner = Connection(owner_id=owner.id, provider="twilio_sms", status="connected", account_label="+15550100142")
    twilio_ana = Connection(owner_id=ana.id, provider="twilio_sms", status="connected", account_label="+15550100999")
    db.add_all([twilio_owner, twilio_ana])
    db.flush()
    store_secrets(db, twilio_owner, {"account_sid": "AC1", "auth_token": "owner-token", "from_number": "+15550100142"})
    store_secrets(db, twilio_ana, {"account_sid": "AC2", "auth_token": "ana-token", "from_number": "+15550100999"})
    db.commit()

    form = {"From": "+15550100789", "To": "+15550100999", "Body": "Ana, the courier is here", "MessageSid": "SM-ana-1"}
    body = "&".join(f"{k}={quote_plus(v)}" for k, v in form.items())
    url = f"{get_settings().base_url}/webhooks/twilio/sms"
    data = url + "".join(k + form[k] for k in sorted(form))
    sig = base64.b64encode(hmac.new(b"ana-token", data.encode(), hashlib.sha1).digest()).decode()
    ok = anon.post("/webhooks/twilio/sms", content=body, headers={"Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": sig})
    assert ok.status_code == 200
    (item,) = db.execute(select(Item).where(Item.source == "sms", Item.external_id == "SM-ana-1")).scalars().all()
    assert item.owner_id == ana.id and item.connection_id == twilio_ana.id


def test_the_daily_jobs_run_for_every_confirmed_account_and_skip_unconfirmed_ones(anon, db, owner, caplog, monkeypatch):
    ana = _confirmed(anon, db, caplog)
    _sign_up(anon, caplog, email="pending@example.com")  # never confirmed
    ran = []
    monkeypatch.setattr(jobs, "_tick_owner", lambda db, o, now: ran.append(o.email) or {})
    jobs.tick()
    assert sorted(ran) == sorted([owner.email, ana.email])  # each confirmed account, and only those


def test_without_a_mail_server_a_production_server_writes_account_email_to_its_log(anon, db, owner, caplog, monkeypatch):
    """Until SMTP_URL is set, whoever runs the server finds the confirmation and sign-in links in its log (D57),
    and the sign-in page is told so. Production behaves like development here."""
    s = get_settings()
    monkeypatch.setattr(s, "env", "prod")
    monkeypatch.setattr(s, "master_key", base64.b64encode(b"\x07" * 32).decode())  # the test key, as production needs one
    monkeypatch.setattr(s, "smtp_url", None)
    assert anon.get("/health").json()["email"] is False
    assert anon.get("/auth/me").json()["email"] is False
    caplog.clear()
    ana = _confirmed(anon, db, caplog)  # the link came from the log
    assert ana.email_verified_at is not None
    assert "SMTP_URL is not set" in caplog.text and "ana@example.com" in caplog.text
    caplog.clear()
    with caplog.at_level(logging.WARNING, logger="jarvis.security"):
        anon.post("/auth/magic-link", json={"email": "ana@example.com"})
    assert re.search(r"code: \d{6}", caplog.text) and "token=" in caplog.text

    sent: list[str] = []
    monkeypatch.setattr(s, "smtp_url", "smtp://user:pw@mail.example.com:587")
    monkeypatch.setattr("app.mail.send", lambda to, subject, body: sent.append(to))
    assert anon.get("/health").json()["email"] is True
    caplog.clear()
    with caplog.at_level(logging.WARNING, logger="jarvis.security"):
        anon.post("/auth/magic-link", json={"email": "ana@example.com"})
    assert sent == ["ana@example.com"] and "token=" not in caplog.text  # with a mail server, nothing goes to the log


def test_an_account_whose_confirmation_link_was_lost_is_never_stuck(anon, db, owner, caplog):
    """Signed up, never confirmed (the link expired, or went to the log before there was a mail server).
    Signing up again, asking for a sign-in link and "forgot your password" each email a link that sets a
    password and confirms the address, so whoever holds the mailbox gets in and nobody else's password survives."""
    _sign_up(anon, caplog, password="a password someone else chose")  # never confirmed
    for path, body in (("/auth/signup", {"email": "ana@example.com", "name": "Ana", "password": PASSWORD}),
                       ("/auth/magic-link", {"email": "ana@example.com"}),
                       ("/auth/password/forgot", {"email": "ana@example.com"})):
        caplog.clear()
        with caplog.at_level(logging.WARNING, logger="jarvis.security"):
            assert anon.post(path, json=body).json() == {"sent": True}
        assert "reset=" in caplog.text, path
    token = _mail_token(caplog, "reset")
    assert anon.post("/auth/password/reset", json={"token": token, "password": PASSWORD}).status_code == 200
    assert anon.post("/auth/login", json={"email": "ana@example.com", "password": PASSWORD}).status_code == 200
    assert anon.post("/auth/login", json={"email": "ana@example.com", "password": "a password someone else chose"}).status_code == 400
    assert len(db.execute(select(Owner).where(Owner.email == "ana@example.com")).scalars().all()) == 1


def test_a_sent_email_is_logged_without_its_link(anon, db, owner, caplog, monkeypatch):
    """With a mail server, the log says that an email went out and to whom, so delivery can be checked,
    but never carries the link itself."""
    monkeypatch.setattr(get_settings(), "smtp_url", "smtp://user:pw@mail.example.com:587")
    sent: list[tuple[str, str]] = []
    monkeypatch.setattr("app.mail.send", lambda to, subject, body: sent.append((to, subject)))
    with caplog.at_level(logging.INFO, logger="jarvis.security"):
        anon.post("/auth/signup", json={"email": "ana@example.com", "name": "Ana", "password": PASSWORD, "timezone": "UTC"})
    assert sent == [("ana@example.com", "Confirm your Argus email address")]
    assert "Argus email sent to ana@example.com: Confirm your Argus email address" in caplog.text
    assert "verify=" not in caplog.text
