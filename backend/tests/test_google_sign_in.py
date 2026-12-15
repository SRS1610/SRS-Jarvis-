"""Signing in with the owner's Google account: only that account gets in, and nothing else is granted."""
from __future__ import annotations

import base64
import json
import time
from urllib.parse import parse_qs, urlsplit

import pytest
from sqlalchemy import select

from app import models, security
from app.config import get_settings
from app.connectors import google
from app.connectors.base import ConnectorError
from app.routes.auth import SIGN_IN_COOKIE

CLIENT = "argus-test.apps.googleusercontent.com"


@pytest.fixture
def configured(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "google_client_id", CLIENT)
    monkeypatch.setattr(s, "google_client_secret", "test-secret")


def id_token(**claims) -> str:
    body = {"iss": "https://accounts.google.com", "aud": CLIENT, "exp": time.time() + 300,
            "email": "alex@acme.example", "email_verified": True, **claims}
    part = lambda obj: base64.urlsafe_b64encode(json.dumps(obj).encode()).rstrip(b"=").decode()  # noqa: E731
    return f"{part({'alg': 'RS256'})}.{part(body)}.signature"


def start(anon) -> dict[str, str]:
    r = anon.post("/auth/google/start")
    assert r.status_code == 200
    return {k: v[0] for k, v in parse_qs(urlsplit(r.json()["url"]).query).items()}


def google_answers(monkeypatch, **claims) -> list[dict]:
    """Google's token endpoint, answering with an ID token for these claims (the nonce is the one asked for)."""
    calls: list[dict] = []

    def exchange(code, verifier, http=None, redirect_uri=None):
        calls.append({"code": code, "verifier": verifier, "redirect_uri": redirect_uri})
        return {"access_token": "ya29.not-kept", "id_token": id_token(**{"nonce": pending["nonce"], **claims})}

    pending: dict[str, str] = {}
    monkeypatch.setattr(google, "exchange_code", exchange)
    calls.append(pending)  # calls[0] holds the nonce; the test fills it in after start()
    return calls


def test_the_sign_in_page_is_told_whether_google_is_offered(anon, configured, monkeypatch):
    assert anon.get("/health").json()["google_sign_in"] is True
    assert anon.get("/auth/me").json()["google_sign_in"] is True
    monkeypatch.setattr(get_settings(), "demo_mode", True)  # the demo has no real accounts
    assert anon.get("/health").json()["google_sign_in"] is False


def test_without_a_google_client_the_option_is_off(anon):
    assert anon.get("/auth/me").json()["google_sign_in"] is False
    assert anon.post("/auth/google/start").status_code == 404
    r = anon.get("/auth/google/callback", params={"code": "c", "state": "s"}, follow_redirects=False)
    assert r.headers["location"] == "http://localhost:3000/login?error=google_off"


def test_google_is_asked_for_the_identity_only(anon, configured):
    r = anon.post("/auth/google/start")
    q = parse_qs(urlsplit(r.json()["url"]).query)
    assert r.json()["url"].startswith("https://accounts.google.com/")
    assert q["scope"] == ["openid email"]  # no Gmail, no Calendar
    assert "access_type" not in q  # no lasting access
    assert q["redirect_uri"] == ["http://localhost:8000/auth/google/callback"]
    assert q["code_challenge_method"] == ["S256"] and len(q["state"][0]) >= 24 and len(q["nonce"][0]) >= 24
    cookie = r.headers["set-cookie"].lower()
    assert f"{SIGN_IN_COOKIE}=" in cookie and "httponly" in cookie and "max-age=600" in cookie


def test_a_start_from_another_site_is_refused(anon, configured):
    assert anon.post("/auth/google/start", headers={"Origin": "https://evil.example"}).status_code == 403


def test_the_owner_signs_in_with_their_google_account(anon, db, owner, configured, monkeypatch):
    calls = google_answers(monkeypatch, email="Alex@Acme.example")
    q = start(anon)
    calls[0]["nonce"] = q["nonce"]
    r = anon.get("/auth/google/callback", params={"code": "the-code", "state": q["state"]}, follow_redirects=False)
    assert r.status_code == 303 and r.headers["location"] == "http://localhost:3000/"
    assert calls[1]["code"] == "the-code" and calls[1]["redirect_uri"] == "http://localhost:8000/auth/google/callback"
    me = anon.get("/auth/me").json()
    assert me["authenticated"] is True and me["owner"]["email"] == "alex@acme.example"
    assert SIGN_IN_COOKIE not in anon.cookies  # the attempt is used up
    assert db.execute(select(models.Connection)).first() is None  # signing in connects nothing
    actions = [a for (a,) in db.execute(select(models.AuditLog.name).where(models.AuditLog.kind == "auth"))]
    assert "google_sign_in" in actions


@pytest.mark.parametrize("claims", [{"email": "someone@else.example"}, {"email_verified": False}, {"email_verified": "false"}])
def test_any_other_google_account_is_turned_away(anon, db, owner, configured, monkeypatch, claims):
    calls = google_answers(monkeypatch, **claims)
    q = start(anon)
    calls[0]["nonce"] = q["nonce"]
    r = anon.get("/auth/google/callback", params={"code": "c", "state": q["state"]}, follow_redirects=False)
    assert r.headers["location"] == "http://localhost:3000/login?error=google_not_owner"
    assert anon.get("/auth/me").json()["authenticated"] is False
    assert db.execute(select(models.AuthSession)).first() is None
    refused = db.execute(select(models.AuditLog).where(models.AuditLog.name == "google_sign_in_refused")).scalar_one()
    assert "else.example" not in json.dumps(refused.detail or {})


@pytest.mark.parametrize("claims", [
    {"aud": "another-app.apps.googleusercontent.com"},
    {"iss": "https://evil.example"},
    {"exp": time.time() - 10},
    {"nonce": "from-another-attempt"},
])
def test_an_identity_that_is_not_for_this_attempt_is_refused(anon, owner, configured, monkeypatch, claims):
    calls = google_answers(monkeypatch, **claims)
    q = start(anon)
    calls[0]["nonce"] = q["nonce"]
    r = anon.get("/auth/google/callback", params={"code": "c", "state": q["state"]}, follow_redirects=False)
    assert r.headers["location"] == "http://localhost:3000/login?error=google_failed"
    assert anon.get("/auth/me").json()["authenticated"] is False


def test_the_answer_must_come_back_to_the_browser_that_asked(anon, owner, configured, monkeypatch):
    google_answers(monkeypatch)
    q = start(anon)
    forged = anon.get("/auth/google/callback", params={"code": "c", "state": "forged"}, follow_redirects=False)
    assert forged.headers["location"] == "http://localhost:3000/login?error=google_state"
    anon.cookies.clear()  # another browser: no attempt of its own
    r = anon.get("/auth/google/callback", params={"code": "c", "state": q["state"]}, follow_redirects=False)
    assert r.headers["location"] == "http://localhost:3000/login?error=google_state"
    assert anon.get("/auth/me").json()["authenticated"] is False


def test_an_attempt_expires_after_ten_minutes(anon, owner, configured, monkeypatch):
    google_answers(monkeypatch)
    q = start(anon)
    monkeypatch.setattr(time, "time", lambda: 10**12)
    r = anon.get("/auth/google/callback", params={"code": "c", "state": q["state"]}, follow_redirects=False)
    assert r.headers["location"] == "http://localhost:3000/login?error=google_state"


def test_cancelling_on_google_returns_to_the_sign_in_page(anon, configured):
    q = start(anon)
    r = anon.get("/auth/google/callback", params={"error": "access_denied", "state": q["state"]}, follow_redirects=False)
    assert r.headers["location"] == "http://localhost:3000/login?error=google_denied"


def test_google_failing_to_answer_is_reported(anon, configured, monkeypatch):
    def broken(*a, **kw):
        raise ConnectorError("Google token exchange failed (400)")

    monkeypatch.setattr(google, "exchange_code", broken)
    q = start(anon)
    r = anon.get("/auth/google/callback", params={"code": "c", "state": q["state"]}, follow_redirects=False)
    assert r.headers["location"] == "http://localhost:3000/login?error=google_failed"


def test_an_id_token_that_is_not_one_is_refused(configured):
    for bad in ("", "abc", "a.!!!.c", "a." + base64.urlsafe_b64encode(b"[1]").decode() + ".c"):
        with pytest.raises(ConnectorError):
            google.id_token_claims(bad, "n")
    assert google.verified_email(google.id_token_claims(id_token(nonce="n", email=" Alex@Acme.example "), "n")) == "alex@acme.example"


def test_the_gmail_connection_keeps_its_own_return_address(configured):
    q = parse_qs(urlsplit(google.auth_url("s" * 24, "c")).query)
    assert q["redirect_uri"] == ["http://localhost:8000/connections/google/callback"]
    assert security.SESSION_COOKIE != SIGN_IN_COOKIE
