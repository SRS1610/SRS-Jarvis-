"""Single-owner authentication, sessions, CSRF, rate limiting and security headers."""
from __future__ import annotations

import base64
import datetime as dt
import hashlib
import hmac
import logging
import re
import secrets
import time
import urllib.parse
from collections import defaultdict, deque
from typing import Any

from fastapi import Depends, HTTPException, Request, Response
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from . import audit
from .config import get_settings
from .db import get_db
from .models import AuthSession, EmailToken, MagicLink, Owner, utcnow

log = logging.getLogger("jarvis.security")
SESSION_COOKIE = "jarvis_session"
CSRF_COOKIE = "jarvis_csrf"
CSRF_HEADER = "x-csrf-token"
UNSAFE = {"POST", "PUT", "PATCH", "DELETE"}


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def csrf_token(session: AuthSession) -> str:
    """Bound to the session, so a token planted in a cookie by another origin is useless."""
    key = hashlib.sha256(b"jarvis-csrf:" + get_settings().master_key_bytes()).digest()
    return hmac.new(key, session.token_hash.encode(), hashlib.sha256).hexdigest()


def owner_default_prefs() -> dict[str, Any]:
    import json

    from .models import DEFAULT_PREFS

    return json.loads(json.dumps(DEFAULT_PREFS))


def ensure_owner(db: Session) -> Owner:
    """The first owner, created from OWNER_EMAIL / OWNER_NAME / OWNER_TIMEZONE when there is no account yet.
    Later accounts come from sign-up. Every account is an owner of its own data."""
    owner = db.execute(select(Owner).limit(1)).scalar()
    if owner is None:
        s = get_settings()
        email, name = s.owner_email.lower(), s.owner_name
        owner = Owner(email=email, name=name, timezone=s.owner_timezone, email_verified_at=utcnow())
        if s.demo_mode and email == "owner@example.com":  # a synthetic identity for the demo world
            owner.email, owner.name = "alex@acme.example", "Alex Rivera"
            owner.prefs = {**owner_default_prefs(), "working_days": [0, 1, 2, 3, 4, 5, 6]}
        db.add(owner)
        db.flush()
        audit.record(db, owner.id, "system", "auth", "owner_created", {})
        db.commit()
    return owner


# ------------------------------------------------------------------ sessions
def create_session(db: Session, owner: Owner, user_agent: str = "") -> tuple[str, AuthSession]:
    token = secrets.token_urlsafe(32)
    sess = AuthSession(owner_id=owner.id, token_hash=_hash(token), user_agent=user_agent[:300],
                       expires_at=utcnow() + dt.timedelta(days=get_settings().session_days))
    db.add(sess)
    db.flush()
    audit.record(db, owner.id, "owner", "auth", "login", {"session": sess.id[:8]})
    return token, sess


def set_cookies(response: Response, token: str, sess: AuthSession) -> None:
    s = get_settings()
    age = s.session_days * 86400
    common: dict[str, Any] = {"max_age": age, "secure": s.is_prod, "samesite": "lax", "path": "/"}
    response.set_cookie(SESSION_COOKIE, token, httponly=True, **common)
    response.set_cookie(CSRF_COOKIE, csrf_token(sess), httponly=False, **common)


def clear_cookies(response: Response) -> None:
    response.delete_cookie(SESSION_COOKIE, path="/")
    response.delete_cookie(CSRF_COOKIE, path="/")


def current_session(request: Request, db: Session) -> AuthSession | None:
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        return None
    sess = db.execute(select(AuthSession).where(AuthSession.token_hash == _hash(token))).scalar()
    now = utcnow()
    if sess is None or sess.revoked_at is not None or sess.expires_at <= now:
        return None
    if now - sess.last_seen_at > dt.timedelta(minutes=5):
        sess.last_seen_at = now
        db.commit()
    return sess


def _allowed_origins() -> set[str]:
    s = get_settings()
    out = set()
    for url in (s.frontend_url, s.base_url):
        p = urllib.parse.urlsplit(url)
        if p.scheme and p.netloc:
            out.add(f"{p.scheme}://{p.netloc}")
    return out


def check_origin(request: Request) -> None:
    """Unsafe requests must come from our own front end (defence in depth next to the CSRF token)."""
    if request.method not in UNSAFE:
        return
    origin = request.headers.get("origin")
    if origin is None:
        ref = request.headers.get("referer")
        if ref:
            p = urllib.parse.urlsplit(ref)
            origin = f"{p.scheme}://{p.netloc}"
    if origin is not None and origin not in _allowed_origins():
        raise HTTPException(403, "Cross-origin request refused")


def require_owner(request: Request, db: Session = Depends(get_db)) -> Owner:
    sess = current_session(request, db)
    if sess is None:
        raise HTTPException(401, "Not signed in")
    if request.method in UNSAFE:
        check_origin(request)
        sent = request.headers.get(CSRF_HEADER, "")
        if not sent or not hmac.compare_digest(sent, csrf_token(sess)):
            raise HTTPException(403, "CSRF token missing or invalid")
    owner = db.get(Owner, sess.owner_id)
    if owner is None:
        raise HTTPException(401, "Not signed in")
    request.state.session = sess
    return owner


# --------------------------------------------------------------- magic links
def start_magic_link(db: Session, email: str) -> None:
    """Always behaves the same from the outside, whether or not the address has an account."""
    s = get_settings()
    owner = account_by_email(db, email)
    if owner is None:
        return
    if owner.email_verified_at is None:  # never confirmed: a sign-in link would not let them in, this will
        send_finish_setup(db, owner)
        return
    token = secrets.token_urlsafe(32)
    code = f"{secrets.randbelow(1_000_000):06d}"
    # A new request replaces the codes asked for before: only the latest one can be typed.
    db.execute(update(MagicLink).where(MagicLink.owner_id == owner.id, MagicLink.used_at.is_(None), MagicLink.code_hash != "")
               .values(code_hash=""))
    db.add(MagicLink(owner_id=owner.id, token_hash=_hash(token), code_hash=_code_hash(code),
                     expires_at=utcnow() + dt.timedelta(minutes=s.magic_link_minutes)))
    db.commit()
    link = f"{s.frontend_url}/login/verify?token={token}"
    if s.smtp_url:
        _send_mail(owner.email, link, code)
    else:  # no mail server yet: the link goes to the server's log, which only whoever runs the server can read (D57)
        log.warning("Argus email to %s (SMTP_URL is not set, so it is here instead): sign-in link %s  code: %s",
                    owner.email, link, code)


def _send_mail(to: str, link: str, code: str) -> None:
    from . import mail

    try:
        mail.send(to, *mail.sign_in_link(link, code))
    except mail.MailError as e:
        log.error("could not send the sign-in email: %s", e)
    else:
        log.info("Argus email sent to %s: sign-in link", to)


# ------------------------------------------------------------------ accounts (email and password)
PASSWORD_MIN, PASSWORD_MAX = 12, 256
EMAIL_TOKEN_MINUTES = 60
_SCRYPT = {"n": 2**14, "r": 8, "p": 1, "dklen": 32}
_DUMMY_HASH: str | None = None


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, **_SCRYPT)
    return "scrypt$" + base64.b64encode(salt).decode() + "$" + base64.b64encode(digest).decode()


def verify_password(password: str, stored: str) -> bool:
    try:
        kind, salt_b64, digest_b64 = stored.split("$")
        if kind != "scrypt":
            return False
        digest = hashlib.scrypt(password.encode(), salt=base64.b64decode(salt_b64), **_SCRYPT)
        return hmac.compare_digest(digest, base64.b64decode(digest_b64))
    except ValueError:
        return False


def _no_account_check(password: str) -> None:
    """Spend the same time on an unknown address as on a known one, so the reply does not show which exist."""
    global _DUMMY_HASH
    if _DUMMY_HASH is None:
        _DUMMY_HASH = hash_password("not-a-real-password")
    verify_password(password, _DUMMY_HASH)


def account_by_email(db: Session, email: str) -> Owner | None:
    return db.execute(select(Owner).where(Owner.email == email.strip().lower())).scalar()


def sign_up(db: Session, email: str, name: str, password: str, timezone: str) -> Owner | None:
    """A new account, not yet confirmed. None when the address already has one: the caller answers the same."""
    if account_by_email(db, email) is not None:
        return None
    owner = Owner(email=email.strip().lower(), name=name.strip() or email.strip().split("@")[0], timezone=timezone,
                  password_hash=hash_password(password), prefs=owner_default_prefs())
    db.add(owner)
    db.flush()
    audit.record(db, owner.id, "system", "auth", "account_created", {})
    return owner


def _email_token(db: Session, owner: Owner, purpose: str) -> str:
    """A fresh one-time token. Earlier ones of the same purpose stop working."""
    token = secrets.token_urlsafe(32)
    db.execute(update(EmailToken).where(EmailToken.owner_id == owner.id, EmailToken.purpose == purpose,
                                        EmailToken.used_at.is_(None)).values(used_at=utcnow()))
    db.add(EmailToken(owner_id=owner.id, purpose=purpose, token_hash=_hash(token),
                      expires_at=utcnow() + dt.timedelta(minutes=EMAIL_TOKEN_MINUTES)))
    db.flush()
    return token


def _take_email_token(db: Session, token: str, purpose: str) -> Owner | None:
    row = db.execute(select(EmailToken).where(EmailToken.token_hash == _hash(token),
                                              EmailToken.purpose == purpose)).scalar()
    if row is None or row.used_at is not None or row.expires_at <= utcnow():
        return None
    row.used_at = utcnow()
    db.flush()
    return db.get(Owner, row.owner_id)


def _account_mail(to: str, subject: str, body: str) -> None:
    from . import mail

    if get_settings().smtp_url:
        try:
            mail.send(to, subject, body)
        except mail.MailError as e:
            log.error("could not send account email: %s", e)
        else:
            log.info("Argus email sent to %s: %s", to, subject)
    else:  # as for sign-in links (D57): the server's log stands in for the mailbox until SMTP_URL is set
        link = re.search(r"https?://\S+", body)  # the one thing in the message to act on
        log.warning("Argus email to %s (SMTP_URL is not set, so it is here instead): %s: %s", to, subject,
                    link.group(0) if link else body)


def send_confirmation(db: Session, owner: Owner) -> None:
    from . import mail

    token = _email_token(db, owner, "verify")
    db.commit()
    link = f"{get_settings().frontend_url}/login/confirm?verify={token}"
    _account_mail(owner.email, *mail.confirm_address(link))


def confirm_address(db: Session, token: str) -> Owner | None:
    owner = _take_email_token(db, token, "verify")
    if owner is not None:
        owner.email_verified_at = owner.email_verified_at or utcnow()
    return owner


def password_sign_in(db: Session, email: str, password: str) -> Owner | None:
    """The owner with this address and password, once the address is confirmed. Otherwise None."""
    owner = account_by_email(db, email)
    if owner is None or not owner.password_hash:
        _no_account_check(password)
        return None
    if not verify_password(password, owner.password_hash) or owner.email_verified_at is None:
        return None
    return owner


def send_finish_setup(db: Session, owner: Owner) -> None:
    """For an address that already has an account: a link to choose a password, which also confirms the address.
    Sent when someone signs up again with the address, or asks for a sign-in link before it was ever confirmed,
    so an account whose first confirmation link was lost or expired is never stuck. Whoever opens it sets the
    password, so a password chosen by someone who signed up with an address that is not theirs never survives it."""
    from . import mail

    token = _email_token(db, owner, "reset")
    db.commit()
    _account_mail(owner.email, *mail.finish_setup(f"{get_settings().frontend_url}/login/confirm?reset={token}"))


def request_reset(db: Session, email: str) -> None:
    """Email a link to choose a new password. Also for an account never confirmed: the link proves the address.
    The reply is the same either way."""
    from . import mail

    owner = account_by_email(db, email)
    if owner is None:
        return
    token = _email_token(db, owner, "reset")
    db.commit()
    link = f"{get_settings().frontend_url}/login/confirm?reset={token}"
    _account_mail(owner.email, *mail.reset_password(link))


def finish_reset(db: Session, token: str, password: str) -> Owner | None:
    """Set the new password and end every session the old one had opened."""
    owner = _take_email_token(db, token, "reset")
    if owner is None:
        return None
    owner.password_hash = hash_password(password)
    owner.email_verified_at = owner.email_verified_at or utcnow()  # the reset link proves the address too
    db.execute(update(AuthSession).where(AuthSession.owner_id == owner.id, AuthSession.revoked_at.is_(None))
               .values(revoked_at=utcnow()))
    audit.record(db, owner.id, "owner", "auth", "password_changed", {})
    return owner


CODE_TRIES = 5


def _code_hash(code: str) -> str:
    key = hashlib.sha256(b"jarvis-code:" + get_settings().master_key_bytes()).digest()
    return hmac.new(key, code.encode(), hashlib.sha256).hexdigest()


def verify_sign_in_code(db: Session, code: str) -> Owner | None:
    """The six-digit code from the latest sign-in email. Single use, expires with its link, and
    stops working after five wrong tries."""
    link = db.execute(select(MagicLink).where(MagicLink.code_hash != "", MagicLink.used_at.is_(None))
                      .order_by(MagicLink.expires_at.desc()).limit(1)).scalar()
    if link is None or link.expires_at <= utcnow():
        return None
    if not hmac.compare_digest(link.code_hash, _code_hash(code.strip())):
        link.code_tries += 1
        if link.code_tries >= CODE_TRIES:
            link.code_hash = ""
        db.commit()
        return None
    link.used_at = utcnow()
    db.flush()
    return db.get(Owner, link.owner_id)


def verify_magic_link(db: Session, token: str) -> Owner | None:
    link = db.execute(select(MagicLink).where(MagicLink.token_hash == _hash(token))).scalar()
    if link is None or link.used_at is not None or link.expires_at <= utcnow():
        return None
    link.used_at = utcnow()
    db.flush()
    return db.get(Owner, link.owner_id)


# ------------------------------------------------------------- rate limiting
class RateLimiter:
    """Sliding window per (client, bucket). In-process: one API instance serves the single owner."""

    def __init__(self) -> None:
        self.hits: dict[tuple[str, str], deque[float]] = defaultdict(deque)

    def allow(self, client: str, bucket: str, limit: int, window: float = 60.0) -> bool:
        now = time.monotonic()
        q = self.hits[(client, bucket)]
        while q and now - q[0] > window:
            q.popleft()
        if len(q) >= limit:
            return False
        q.append(now)
        if len(self.hits) > 5000:  # bound memory under address churn
            for key in [k for k, v in self.hits.items() if not v or now - v[-1] > window][:2500]:
                self.hits.pop(key, None)
        return True

    def reset(self) -> None:
        self.hits.clear()


limiter = RateLimiter()


# Reading the session and signing out guess nothing, and the app calls them on every page:
# they share the ordinary budget. Everything else under /auth/ is a sign-in attempt.
AUTH_ORDINARY = ("/auth/me", "/auth/logout", "/auth/sessions")


def bucket_for(path: str) -> tuple[str, int]:
    s = get_settings()
    if path.startswith("/auth/") and not path.startswith(AUTH_ORDINARY):
        return "auth", 20
    if path.startswith("/webhooks/"):
        return "webhook", 600
    if path.startswith("/chat/") or path.startswith("/voice/"):
        return "talk", 60
    return "api", s.rate_limit_per_minute


def client_id(scope: dict[str, Any]) -> str:
    """Who a request is counted against. Behind a trusted proxy that is the address the proxy saw: the
    LAST X-Forwarded-For entry. Earlier entries are whatever the caller sent and could be made up to
    slip past the rate limits."""
    if get_settings().trust_proxy:
        seen = [part.strip() for k, v in scope.get("headers", []) if k == b"x-forwarded-for" for part in v.decode("latin-1").split(",")]
        seen = [part for part in seen if part]
        if seen:
            return seen[-1]
    client = scope.get("client")
    return client[0] if client else "unknown"


API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"


class SecurityMiddleware:
    """Pure ASGI (so streaming responses are never buffered): rate limit + security headers."""

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope.get("path", "")
        bucket, limit = bucket_for(path)
        if path != "/health" and not limiter.allow(client_id(scope), bucket, limit):
            await send({"type": "http.response.start", "status": 429,
                        "headers": [(b"content-type", b"application/json"), (b"retry-after", b"30")]})
            await send({"type": "http.response.body", "body": b'{"detail":"Too many requests. Slow down and try again."}'})
            return
        prod = get_settings().is_prod

        async def send_wrapper(message: dict[str, Any]) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                headers += [
                    (b"x-content-type-options", b"nosniff"), (b"x-frame-options", b"DENY"),
                    (b"referrer-policy", b"no-referrer"), (b"content-security-policy", API_CSP.encode()),
                    (b"permissions-policy", b"camera=(), geolocation=(), microphone=(self)"),
                    (b"cross-origin-resource-policy", b"same-site"),
                ]
                if not any(k == b"cache-control" for k, _ in headers):
                    headers.append((b"cache-control", b"no-store"))
                if prod:
                    headers.append((b"strict-transport-security", b"max-age=63072000; includeSubDomains"))
                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, send_wrapper)
