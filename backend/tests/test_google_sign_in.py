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
