"""Email through the owner's mail server: the welcome, the test message and the sign-in link.

A stand-in mail server records what would be sent; nothing leaves the machine."""

import datetime as dt
import smtplib

import pytest
from sqlalchemy import select

from app import jobs, mail, security
from app.config import get_settings
from app.models import AuditLog, JobRun, MagicLink

SMTP = "smtp://jarvis%40example.com:s3cret-pass@mail.example.com:587"


class Mailbox:
    def __init__(self) -> None:
        self.sent: list = []
        self.logins: list = []
        self.tls = 0
        self.fail: Exception | None = None


@pytest.fixture
def mailbox(monkeypatch):
    box = Mailbox()

    class Server:
        def __init__(self, host, port, timeout=None) -> None:
            self.host, self.port = host, port
            if isinstance(box.fail, OSError):
                raise box.fail

        def __enter__(self):
            return self

        def __exit__(self, *exc) -> None:
            return None

        def starttls(self) -> None:
            box.tls += 1

        def login(self, user, password) -> None:
            box.logins.append((user, password))
            if isinstance(box.fail, smtplib.SMTPAuthenticationError):
                raise box.fail

        def send_message(self, msg) -> None:
            box.sent.append((self.host, self.port, msg))

    monkeypatch.setattr(smtplib, "SMTP", Server)
    monkeypatch.setattr(smtplib, "SMTP_SSL", Server)
    s = get_settings()
    monkeypatch.setattr(s, "smtp_url", SMTP)
    monkeypatch.setattr(s, "mail_from", "jarvis@example.com")
    return box


def test_the_owner_is_welcomed_once_without_a_credential_in_the_mail(db, owner, mailbox):
    now = owner.created_at + dt.timedelta(minutes=1)
    assert jobs.tick(now)["welcome_email"] is True
    ((host, port, msg),) = mailbox.sent
    assert (host, port, mailbox.tls) == ("mail.example.com", 587, 1)
    assert mailbox.logins == [("jarvis@example.com", "s3cret-pass")]  # the user name is decoded from the address
    assert (msg["To"], msg["From"], msg["Subject"]) == (owner.email, "jarvis@example.com", "Welcome to Jarvis")
    body = msg.get_content()
    assert get_settings().frontend_url in body and "Settings, under Weather" in body and "until you confirm it" in body
    assert "token=" not in body and "/login/verify" not in body
    assert db.execute(select(MagicLink)).first() is None  # no sign-in link was made for it
    # Sent once: later ticks, even on later days, send nothing more.
    assert jobs.tick(now + dt.timedelta(minutes=1))["welcome_email"] is False
    assert jobs.tick(now + dt.timedelta(days=2))["welcome_email"] is False
    assert len(mailbox.sent) == 1
    assert db.execute(select(AuditLog.name).where(AuditLog.kind == "mail")).scalars().all() == ["welcome_sent"]


def test_a_failing_mail_server_is_tried_once_a_day_for_a_week(db, owner, mailbox):
    start = owner.created_at + dt.timedelta(minutes=1)
    mailbox.fail = OSError("connection refused")
    assert jobs.tick(start)["welcome_email"] is False
    assert jobs.tick(start + dt.timedelta(hours=1))["welcome_email"] is False  # not again the same day
    tries = db.execute(select(JobRun.day).where(JobRun.job == "welcome_try")).scalars().all()
    assert len(tries) == 1
    reasons = [r.detail["reason"] for r in db.execute(select(AuditLog).where(AuditLog.name == "welcome_failed")).scalars()]
    assert reasons == ["Could not reach the mail server mail.example.com on port 587."]
    assert "s3cret" not in str(reasons)
    mailbox.fail = None
    assert jobs.tick(start + dt.timedelta(days=1))["welcome_email"] is True  # the next day it goes out
    assert len(mailbox.sent) == 1


def test_no_welcome_in_demo_mode_without_a_mail_server_or_after_a_week(db, owner, mailbox, monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "demo_mode", True)
    assert jobs.welcome_email(db, owner, owner.created_at) is False
    monkeypatch.setattr(s, "demo_mode", False)
    monkeypatch.setattr(s, "smtp_url", None)
    assert jobs.welcome_email(db, owner, owner.created_at) is False
    monkeypatch.setattr(s, "smtp_url", SMTP)
    assert jobs.welcome_email(db, owner, owner.created_at + dt.timedelta(days=8)) is False
    assert mailbox.sent == []


def test_settings_say_whether_mail_works_and_a_test_email_checks_it(api, owner, mailbox, monkeypatch):
    got = api.get("/settings").json()["mail"]
    assert got == {"configured": True, "server": "mail.example.com:587", "from": "jarvis@example.com"}
    assert "s3cret" not in str(api.get("/settings").json())

    r = api.post("/settings/test-email")
    assert r.status_code == 200 and r.json() == {"sent": True, "to": owner.email}
    ((_, _, msg),) = mailbox.sent
    assert msg["Subject"] == "Jarvis test email" and "mail.example.com:587" in msg.get_content()
    assert "s3cret" not in msg.get_content()

    mailbox.fail = smtplib.SMTPAuthenticationError(535, b"bad credentials")
    r = api.post("/settings/test-email")
    assert r.status_code == 502 and r.json()["detail"] == "The mail server mail.example.com refused the user name or password."
    assert api.post("/settings/test-email").status_code == 502
    assert api.post("/settings/test-email").status_code == 429  # three in ten minutes

    monkeypatch.setattr(get_settings(), "smtp_url", None)
    assert api.get("/settings").json()["mail"] == {"configured": False, "server": "", "from": ""}
    security.limiter.reset()
    assert api.post("/settings/test-email").status_code == 409


def test_a_test_email_needs_the_owner(anon, mailbox):
    assert anon.post("/settings/test-email").status_code == 401
    assert mailbox.sent == []


def test_the_sign_in_link_goes_through_the_same_mail_server(db, owner, anon, mailbox):
    assert anon.post("/auth/magic-link", json={"email": owner.email}).status_code == 200
    ((_, _, msg),) = mailbox.sent
    assert msg["Subject"] == "Your Jarvis sign-in link" and "/login/verify?token=" in msg.get_content()
    # A mail server that is down does not change what the caller sees.
    mailbox.fail = OSError("down")
    assert anon.post("/auth/magic-link", json={"email": owner.email}).status_code == 200
    assert len(mailbox.sent) == 1


def test_smtps_uses_port_465_without_starttls(mailbox, monkeypatch):
    monkeypatch.setattr(get_settings(), "smtp_url", "smtps://mail.example.com")
    assert mail.server_label() == "mail.example.com:465"
    mail.send("owner@example.com", "Hi", "Hello")
    ((host, port, _),) = mailbox.sent
    assert (host, port, mailbox.tls, mailbox.logins) == ("mail.example.com", 465, 0, [])
    monkeypatch.setattr(get_settings(), "smtp_url", "http://mail.example.com")
    with pytest.raises(mail.MailError, match="No mail server is set"):
        mail.send("owner@example.com", "Hi", "Hello")
