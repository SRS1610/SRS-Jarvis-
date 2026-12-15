"""Sign-in with Google: only the owner's verified address gets in, and the token must be for this app."""
import time
from types import SimpleNamespace

import httpx
import pytest

from app.connectors import google

CLIENT = "argus-test-client.apps.googleusercontent.com"


@pytest.fixture(autouse=True)
def settings(monkeypatch):
    monkeypatch.setattr(google, "get_settings", lambda: SimpleNamespace(
        google_client_id=CLIENT, google_client_secret="secret", base_url="https://argus-ai.services/api"))


def _client(claims: dict | None, status: int = 200) -> httpx.Client:
    def handler(request: httpx.Request) -> httpx.Response:
        if claims is None:
            return httpx.Response(400, json={"error": "invalid_token"})
        return httpx.Response(status, json=claims)
    return httpx.Client(transport=httpx.MockTransport(handler))


def _claims(**over) -> dict:
    base = {"aud": CLIENT, "iss": "https://accounts.google.com", "email": "sri.bng@gmail.com",
            "email_verified": "true", "exp": str(int(time.time()) + 600)}
    base.update(over)
    return base


def test_valid_token_is_accepted():
    assert google.verify_id_token("tok", http=_client(_claims()))["email"] == "sri.bng@gmail.com"


@pytest.mark.parametrize("over", [
    {"aud": "someone-else.apps.googleusercontent.com"},  # issued for another app
    {"iss": "https://evil.example"},                     # not Google
    {"email_verified": "false"},                         # address not verified
    {"exp": str(int(time.time()) - 5)},                  # expired
])
def test_bad_claims_are_refused(over):
    assert google.verify_id_token("tok", http=_client(_claims(**over))) is None


def test_rejected_by_google_is_refused():
    assert google.verify_id_token("tok", http=_client(None)) is None


def test_sign_in_asks_only_for_identity():
    url = google.login_auth_url("state", "challenge")
    assert "scope=openid+email" in url
    assert "gmail" not in url and "calendar" not in url
    assert "redirect_uri=https%3A%2F%2Fargus-ai.services%2Fapi%2Fauth%2Fgoogle%2Fcallback" in url


# ---------------------------------------------------------------- the whole sign-in, end to end
from urllib.parse import parse_qs, urlparse  # noqa: E402

from app.config import get_settings  # noqa: E402


@pytest.fixture
def sign_in(monkeypatch):
    """The real app and real settings, with Google's two calls replaced by fakes."""
    from app.main import app
    from tests.conftest import Api

    s = get_settings()
    monkeypatch.setattr(s, "owner_email", "sri.bng@gmail.com")
    monkeypatch.setattr(s, "google_client_id", CLIENT)
    monkeypatch.setattr(s, "google_client_secret", "secret")
    monkeypatch.setattr(s, "frontend_url", "https://argus-ai.services")
    monkeypatch.setattr(s, "base_url", "https://argus-ai.services/api")
    fake = {"email": "sri.bng@gmail.com", "aud": CLIENT}
    monkeypatch.setattr(google, "exchange_login_code", lambda code, verifier, http=None: {"id_token": "tok:" + code})

    def verify(token, http=None):
        return dict(fake) if token == "tok:good" else None
    monkeypatch.setattr(google, "verify_id_token", verify)
    return Api(app), fake


def _start(api) -> str:
    r = api.get("/auth/google/start", follow_redirects=False)
    assert r.status_code == 303
    assert r.headers["location"].startswith("https://accounts.google.com/")
    return parse_qs(urlparse(r.headers["location"]).query)["state"][0]


def test_owner_signs_in_with_google(sign_in):
    api, _ = sign_in
    state = _start(api)
    r = api.get(f"/auth/google/callback?code=good&state={state}", follow_redirects=False)
    assert r.status_code == 303
    assert r.headers["location"] == "https://argus-ai.services/"
    assert "jarvis_session" in r.headers.get("set-cookie", "")
    me = api.get("/auth/me").json()
    assert me["authenticated"] is True and me["owner"]["email"] == "sri.bng@gmail.com"


def test_another_google_account_is_refused(sign_in):
    api, fake = sign_in
    fake["email"] = "someone.else@gmail.com"
    state = _start(api)
    r = api.get(f"/auth/google/callback?code=good&state={state}", follow_redirects=False)
    assert r.headers["location"] == "https://argus-ai.services/login?error=not_owner"
    assert "jarvis_session" not in r.headers.get("set-cookie", "")
    assert api.get("/auth/me").json().get("authenticated") is not True


def test_wrong_state_is_refused(sign_in):
    api, _ = sign_in
    _start(api)
    r = api.get("/auth/google/callback?code=good&state=forged", follow_redirects=False)
    assert r.headers["location"] == "https://argus-ai.services/login?error=oauth_state"


def test_callback_without_start_is_refused(sign_in):
    api, _ = sign_in
    r = api.get("/auth/google/callback?code=good&state=x", follow_redirects=False)
    assert r.headers["location"] == "https://argus-ai.services/login?error=oauth_state"


def test_user_cancelling_at_google_is_reported(sign_in):
    api, _ = sign_in
    state = _start(api)
    r = api.get(f"/auth/google/callback?error=access_denied&state={state}", follow_redirects=False)
    assert r.headers["location"] == "https://argus-ai.services/login?error=denied"


def test_start_without_google_configured(sign_in, monkeypatch):
    api, _ = sign_in
    monkeypatch.setattr(get_settings(), "google_client_secret", None)
    r = api.get("/auth/google/start", follow_redirects=False)
    assert r.headers["location"] == "https://argus-ai.services/login?error=google_unavailable"


def test_the_sign_in_page_is_told_whether_google_is_offered(sign_in, monkeypatch):
    api, _ = sign_in
    assert api.get("/health").json()["google_sign_in"] is True
    assert api.get("/auth/me").json()["google_sign_in"] is True
    monkeypatch.setattr(get_settings(), "demo_mode", True)  # the demo has no real accounts
    assert api.get("/health").json()["google_sign_in"] is False
    r = api.get("/auth/google/start", follow_redirects=False)
    assert r.headers["location"] == "https://argus-ai.services/login?error=google_unavailable"
    monkeypatch.setattr(get_settings(), "demo_mode", False)
    monkeypatch.setattr(get_settings(), "google_client_id", None)
    assert api.get("/auth/me").json()["google_sign_in"] is False
