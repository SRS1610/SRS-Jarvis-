"""Sign-in (email magic link or the owner's Google account), sessions, settings, data export and account deletion."""
from __future__ import annotations

import base64
import datetime as dt
import hmac
import json
import re
import secrets
import time
from typing import Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from .. import audit, demo, mail, models, security, vault
from ..actions import action_dict
from ..config import get_settings
from ..connectors import google
from ..connectors.base import ConnectorError
from ..db import get_db
from ..items import event_dict, item_dict, read_body
from ..learning import fact_dict
from ..models import DEFAULT_PREFS, AuthSession, Owner, utcnow
from ..timeutil import iso

router = APIRouter()
HM = r"^([01]\d|2[0-3]):[0-5]\d$"


def owner_dict(owner: Owner) -> dict[str, Any]:
    prefs = {**json.loads(json.dumps(DEFAULT_PREFS)), **(owner.prefs or {})}
    prefs.setdefault("retention_days", get_settings().retention_days)
    return {"id": owner.id, "email": owner.email, "name": owner.name, "timezone": owner.timezone, "prefs": prefs}


# ------------------------------------------------------------------------ auth
@router.get("/auth/me")
def me(request: Request, response: Response, db: Session = Depends(get_db)) -> dict[str, Any]:
    from ..jarvis.llm import get_provider

    s = get_settings()
    sess = security.current_session(request, db)
    base = {"authenticated": False, "demo_mode": s.demo_mode, "google_sign_in": google_sign_in_available(), "email": mail.configured(),
            "llm": get_provider().name, "server_now": iso(utcnow())}
    if sess is None:
        return base
    owner = db.get(Owner, sess.owner_id)
    if owner is None:
        return base
    token = security.csrf_token(sess)
    response.set_cookie(security.CSRF_COOKIE, token, httponly=False, secure=s.is_prod, samesite="lax", path="/",
                        max_age=s.session_days * 86400)
    return {**base, "authenticated": True, "owner": owner_dict(owner), "csrf_token": token}


class EmailIn(BaseModel):
    email: str = Field(min_length=3, max_length=320)


@router.post("/auth/magic-link")
def magic_link(body: EmailIn, request: Request, db: Session = Depends(get_db)) -> dict[str, Any]:
    security.check_origin(request)
    security.start_magic_link(db, body.email)
    return {"sent": True}  # identical answer whether or not the address is the owner's


class TokenIn(BaseModel):
    token: str = Field(min_length=10, max_length=200)


@router.post("/auth/verify")
def verify(body: TokenIn, request: Request, response: Response, db: Session = Depends(get_db)) -> dict[str, Any]:
    security.check_origin(request)
    owner = security.verify_magic_link(db, body.token)
    if owner is None:
        raise HTTPException(400, "This sign-in link is invalid or has expired. Request a new one.")
    token, sess = security.create_session(db, owner, request.headers.get("user-agent", ""))
    db.commit()
    security.set_cookies(response, token, sess)
    return {"authenticated": True, "owner": owner_dict(owner), "csrf_token": security.csrf_token(sess)}


class CodeIn(BaseModel):
    code: str = Field(pattern=r"^\s*\d{6}\s*$")


@router.post("/auth/verify-code")
def verify_code(body: CodeIn, request: Request, response: Response, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Sign in with the code from the email, where the link cannot be used: an app on a phone's home screen."""
    security.check_origin(request)
    owner = security.verify_sign_in_code(db, body.code)
    if owner is None:
        raise HTTPException(400, "That code is wrong or has expired. Check the latest email, or ask for a new one.")
    token, sess = security.create_session(db, owner, request.headers.get("user-agent", ""))
    db.commit()
    security.set_cookies(response, token, sess)
    return {"authenticated": True, "owner": owner_dict(owner), "csrf_token": security.csrf_token(sess)}


class SignUpIn(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    name: str = Field(default="", max_length=200)
    password: str = Field(min_length=security.PASSWORD_MIN, max_length=security.PASSWORD_MAX)
    timezone: str = Field(default="UTC", max_length=64)


EMAIL_SHAPE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


@router.post("/auth/signup")
def sign_up(body: SignUpIn, request: Request, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Make an account, then email a link to confirm the address. Same reply whether or not the address was taken:
    a taken address is emailed a link to choose a password instead."""
    security.check_origin(request)
    email = body.email.strip()
    if not EMAIL_SHAPE.match(email):
        raise HTTPException(422, "Enter a valid email address.")
    try:
        ZoneInfo(body.timezone)
    except (ZoneInfoNotFoundError, ValueError):
        raise HTTPException(422, "Unknown time zone.") from None
    owner = security.sign_up(db, email, body.name, body.password, body.timezone)
    if owner is not None:
        db.commit()
        security.send_confirmation(db, owner)
    elif (existing := security.account_by_email(db, email)) is not None:
        security.send_finish_setup(db, existing)  # already has an account: a way in, not a second one
    return {"sent": True}


class PasswordIn(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=1, max_length=security.PASSWORD_MAX)


@router.post("/auth/login")
def password_login(body: PasswordIn, request: Request, response: Response, db: Session = Depends(get_db)) -> dict[str, Any]:
    security.check_origin(request)
    owner = security.password_sign_in(db, body.email, body.password)
    if owner is None:
        raise HTTPException(400, "That email and password do not match a confirmed account.")
    token, sess = security.create_session(db, owner, request.headers.get("user-agent", ""))
    audit.record(db, owner.id, "owner", "auth", "signed_in", {"method": "password"})
    db.commit()
    security.set_cookies(response, token, sess)
    return {"authenticated": True, "owner": owner_dict(owner), "csrf_token": security.csrf_token(sess)}


class EmailTokenIn(BaseModel):
    token: str = Field(min_length=10, max_length=200)


@router.post("/auth/confirm-email")
def confirm_email(body: EmailTokenIn, request: Request, db: Session = Depends(get_db)) -> dict[str, Any]:
    security.check_origin(request)
    if security.confirm_address(db, body.token) is None:
        raise HTTPException(400, "This link is invalid or has expired. Sign up again to get a new one.")
    db.commit()
    return {"confirmed": True}


class ForgotIn(BaseModel):
    email: str = Field(min_length=3, max_length=320)


@router.post("/auth/password/forgot")
def forgot_password(body: ForgotIn, request: Request, db: Session = Depends(get_db)) -> dict[str, Any]:
    security.check_origin(request)
    security.request_reset(db, body.email)
    return {"sent": True}


class ResetIn(BaseModel):
    token: str = Field(min_length=10, max_length=200)
    password: str = Field(min_length=security.PASSWORD_MIN, max_length=security.PASSWORD_MAX)


@router.post("/auth/password/reset")
def reset_password(body: ResetIn, request: Request, db: Session = Depends(get_db)) -> dict[str, Any]:
    security.check_origin(request)
    if security.finish_reset(db, body.token, body.password) is None:
        raise HTTPException(400, "This link is invalid or has expired. Ask for a new one.")
    db.commit()
    return {"reset": True}


@router.post("/auth/demo")
def demo_login(request: Request, response: Response, db: Session = Depends(get_db)) -> dict[str, Any]:
    """DEMO mode only: sign in as the synthetic owner. Disabled (404) everywhere else."""
    if not get_settings().demo_mode:
        raise HTTPException(404, "Not found")
    security.check_origin(request)
    owner = security.ensure_owner(db)
    demo.seed_tasks(db, owner, utcnow())
    demo.seed_history(db, owner)
    token, sess = security.create_session(db, owner, request.headers.get("user-agent", ""))
    db.commit()
    security.set_cookies(response, token, sess)
    return {"authenticated": True, "owner": owner_dict(owner), "csrf_token": security.csrf_token(sess)}


SIGN_IN_OAUTH_COOKIE = "jarvis_signin_oauth"
SIGN_IN_AAD = b"google-sign-in"


def google_sign_in_available() -> bool:
    """Offered when the server has a Google OAuth client. Not in demo mode, which has no real accounts.
    The sign-in page shows the button only then."""
    s = get_settings()
    return not s.demo_mode and bool(s.google_client_id and s.google_client_secret)


@router.get("/auth/google/start")
def google_sign_in_start() -> RedirectResponse:
    """Send the owner to Google to sign in. Only the address in OWNER_EMAIL can get in afterwards."""
    s = get_settings()
    if not google_sign_in_available():
        return RedirectResponse(f"{s.frontend_url}/login?error=google_unavailable", status_code=303)
    state = secrets.token_urlsafe(24)
    verifier, challenge = google.pkce_pair()
    blob = vault.seal_json({"state": state, "verifier": verifier, "exp": time.time() + 600}, aad=SIGN_IN_AAD)
    out = RedirectResponse(google.login_auth_url(state, challenge), status_code=303)
    out.set_cookie(SIGN_IN_OAUTH_COOKIE, base64.urlsafe_b64encode(blob).decode(), max_age=600, httponly=True,
                   secure=s.is_prod, samesite="lax", path="/")
    return out


@router.get("/auth/google/callback")
def google_sign_in_callback(request: Request, code: str = "", state: str = "", error: str = "",
                            db: Session = Depends(get_db)) -> RedirectResponse:
    s = get_settings()

    def refused(reason: str) -> RedirectResponse:
        out = RedirectResponse(f"{s.frontend_url}/login?error={reason}", status_code=303)
        out.delete_cookie(SIGN_IN_OAUTH_COOKIE, path="/")
        return out

    try:
        ctx = vault.unseal_json(base64.urlsafe_b64decode(request.cookies.get(SIGN_IN_OAUTH_COOKIE, "")), aad=SIGN_IN_AAD)
    except Exception:  # noqa: BLE001 - any failure means there is no valid sign-in attempt
        return refused("oauth_state")
    if error:
        return refused("denied")
    if not code or float(ctx.get("exp", 0)) < time.time() or not hmac.compare_digest(str(ctx.get("state", "")), state):
        return refused("oauth_state")
    try:
        tok = google.exchange_login_code(code, str(ctx.get("verifier", "")))
    except (ConnectorError, httpx.HTTPError):
        return refused("oauth_exchange")
    claims = google.verify_id_token(str(tok.get("id_token") or ""))
    owner = security.account_by_email(db, str(claims.get("email", ""))) if claims else None
    if owner is None or owner.email_verified_at is None:
        return refused("not_owner")
    token, sess = security.create_session(db, owner, request.headers.get("user-agent", ""))
    audit.record(db, owner.id, "owner", "auth", "signed_in", {"method": "google"})
    db.commit()
    out = RedirectResponse(f"{s.frontend_url}/", status_code=303)
    security.set_cookies(out, token, sess)
    out.delete_cookie(SIGN_IN_OAUTH_COOKIE, path="/")
    return out


@router.post("/auth/logout")
def logout(request: Request, response: Response, owner: Owner = Depends(security.require_owner),
           db: Session = Depends(get_db)) -> dict[str, Any]:
    sess: AuthSession = request.state.session
    sess.revoked_at = utcnow()
    audit.record(db, owner.id, "owner", "auth", "logout", {"session": sess.id[:8]})
    db.commit()
    security.clear_cookies(response)
    return {"authenticated": False}


@router.get("/auth/sessions")
def sessions(request: Request, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    now = utcnow()
    rows = db.execute(select(AuthSession).where(AuthSession.owner_id == owner.id, AuthSession.revoked_at.is_(None),
                                                AuthSession.expires_at > now).order_by(AuthSession.last_seen_at.desc())).scalars()
    return {"sessions": [{"id": r.id, "user_agent": r.user_agent, "created_at": iso(r.created_at), "last_seen_at": iso(r.last_seen_at),
                          "expires_at": iso(r.expires_at), "current": r.id == request.state.session.id} for r in rows]}


@router.delete("/auth/sessions/{session_id}")
def revoke_session(session_id: str, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    sess = db.get(AuthSession, session_id)
    if sess is None or sess.owner_id != owner.id:
        raise HTTPException(404, "Session not found")
    sess.revoked_at = utcnow()
    audit.record(db, owner.id, "owner", "auth", "session_revoked", {"session": sess.id[:8]})
    db.commit()
    return {"ok": True}


# -------------------------------------------------------------------- settings
class Hours(BaseModel):
    start: str = Field(pattern=HM)
    end: str = Field(pattern=HM)


class Voice(BaseModel):
    provider: Literal["auto", "browser", "elevenlabs", "openai"] = "auto"
    voice_id: str = Field(default="", max_length=100)
    muted: bool = False
    hands_free: bool = False
    rate: float = Field(default=1.0, ge=0.5, le=2.0)


class Weights(BaseModel):
    vip: float = Field(ge=0, le=1)
    team: float = Field(ge=0, le=1)
    other: float = Field(ge=0, le=1)


class WeatherPlace(BaseModel):
    place: str = Field(default="", max_length=160)  # empty turns the weather off
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    unit: Literal["celsius", "fahrenheit"] = "celsius"

    @model_validator(mode="after")
    def _where(self) -> WeatherPlace:
        self.place = re.sub(r"[\x00-\x1f\x7f]", "", self.place).strip()
        if self.place and (self.latitude is None or self.longitude is None):
            raise ValueError("a place needs its latitude and longitude")
        if not self.place:
            self.latitude = self.longitude = None
        else:  # about a kilometre: enough for a forecast, no closer to the owner's door
            self.latitude, self.longitude = round(self.latitude or 0, 2), round(self.longitude or 0, 2)
        return self


class PrefsPatch(BaseModel):
    model_config = {"extra": "forbid"}
    working_hours: Hours | None = None
    working_days: list[int] | None = Field(default=None, max_length=7)
    focus_preference: Literal["morning", "afternoon", "evening"] | None = None
    quiet_hours: Hours | None = None
    brief_time: str | None = Field(default=None, pattern=HM)
    voice: Voice | None = None
    avatar_style: Literal["hologram", "minimal", "2d"] | None = None
    theme: Literal["dark", "light", "system"] | None = None
    reduced_motion: bool | None = None
    energy_checkin_times: list[str] | None = Field(default=None, max_length=4)
    importance_weights: Weights | None = None
    weather: WeatherPlace | None = None
    retention_days: int | None = Field(default=None, ge=1, le=365)
    onboarding_step: int | None = Field(default=None, ge=0, le=5)
    onboarded: bool | None = None
    evening_review: bool | None = None
    weekly_email: bool | None = None
    face: Literal["builtin", "photo"] | None = None  # "photo" only once a picture has been saved (PUT /settings/face)

    @field_validator("working_days")
    @classmethod
    def _days(cls, v: list[int] | None) -> list[int] | None:
        if v is not None and (not v or any(d not in range(7) for d in v)):
            raise ValueError("working_days must be weekday numbers 0 (Monday) to 6 (Sunday)")
        return sorted(set(v)) if v is not None else v

    @field_validator("working_hours")
    @classmethod
    def _working_hours(cls, v: Hours | None) -> Hours | None:
        # The planner lays the day out between these two times, so the window cannot wrap past midnight.
        if v is not None and v.end <= v.start:
            raise ValueError("working hours must end after they start")
        return v

    @field_validator("energy_checkin_times")
    @classmethod
    def _checkins(cls, v: list[str] | None) -> list[str] | None:
        if v is not None and any(not re.fullmatch(HM, t) for t in v):
            raise ValueError("check-in times must be HH:MM")
        return sorted(set(v)) if v is not None else v


class SettingsPatch(BaseModel):
    model_config = {"extra": "forbid"}
    name: str | None = Field(default=None, min_length=1, max_length=200)
    timezone: str | None = Field(default=None, max_length=64)
    prefs: PrefsPatch | None = None


@router.get("/settings")
def get_settings_route(owner: Owner = Depends(security.require_owner)) -> dict[str, Any]:
    return {"owner": owner_dict(owner), "mail": mail_status()}


def mail_status() -> dict[str, Any]:
    """Whether Argus can email the owner, and through which server (never its user name or password)."""
    s = get_settings()
    return {"configured": mail.configured(), "server": mail.server_label(), "from": s.mail_from if mail.configured() else ""}


@router.post("/settings/test-email")
def test_email(owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    """Send the owner a test message, so a mail server can be checked before a sign-in link depends on it."""
    if not mail.configured():
        raise HTTPException(409, "No mail server is set. Set SMTP_URL, then restart Argus.")
    if not security.limiter.allow(f"owner:{owner.id}", "test-email", 3, window=600):
        raise HTTPException(429, "Three test emails in ten minutes is enough. Try again later.")
    try:
        mail.send(owner.email, *mail.test_message(owner.name))
    except mail.MailError as e:
        audit.record(db, owner.id, "owner", "mail", "test_email_failed", {"reason": str(e)})
        db.commit()
        raise HTTPException(502, str(e)) from e
    audit.record(db, owner.id, "owner", "mail", "test_email_sent", {})
    db.commit()
    return {"sent": True, "to": owner.email}


@router.patch("/settings")
def patch_settings(body: SettingsPatch, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    if body.name is not None:
        owner.name = body.name.strip()
    if body.timezone is not None:
        try:
            ZoneInfo(body.timezone)
        except Exception as e:  # noqa: BLE001
            raise HTTPException(422, "Unknown time zone") from e
        owner.timezone = body.timezone
    if body.prefs is not None:
        changed = body.prefs.model_dump(exclude_none=True)
        if body.prefs.weather is not None:  # saved whole: no place means no coordinates either
            changed["weather"] = body.prefs.weather.model_dump()
        if changed.get("face") == "photo" and not (owner.prefs or {}).get("face_version"):
            raise HTTPException(409, "There is no picture of you yet. Add one first.")
        kept = int(owner.pref("retention_days") or get_settings().retention_days)
        owner.prefs = {**(owner.prefs or {}), **changed}
        audit.record(db, owner.id, "owner", "data", "settings_changed", {"keys": sorted(changed)})
        if changed.get("retention_days", kept) != kept:
            _apply_retention(db, owner, changed["retention_days"] - kept)
    db.commit()
    return {"owner": owner_dict(owner)}


def _apply_retention(db: Session, owner: Owner, delta_days: int) -> None:
    """A new retention period applies to what is already stored: every message text lives that much longer or
    shorter, and text that is now past its date is deleted at once rather than at the nightly run."""
    from ..sync import purge_expired_bodies

    delta = dt.timedelta(days=delta_days)
    rows = db.execute(select(models.ItemBody.id, models.ItemBody.expires_at).where(models.ItemBody.owner_id == owner.id)).all()
    if rows:
        db.execute(update(models.ItemBody), [{"id": i, "expires_at": expires + delta} for i, expires in rows])
    purge_expired_bodies(db, owner)


def _rows(db: Session, model: Any, owner: Owner) -> list[Any]:
    return list(db.execute(select(model).where(model.owner_id == owner.id)).scalars())


def _plain(row: Any, skip: tuple[str, ...] = ()) -> dict[str, Any]:
    out = {}
    for col in row.__table__.columns:
        if col.name in skip:
            continue
        v = getattr(row, col.name)
        out[col.name] = v.isoformat() if isinstance(v, dt.datetime | dt.date) else v
    return out


@router.get("/settings/export")
def export(owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> Response:
    """Everything Argus holds about the owner, as one JSON document. Secrets are never exported."""
    m = models
    items = []
    for it in _rows(db, m.Item, owner):
        items.append({**item_dict(it), "recipients": it.recipients, "labels": it.labels, "body": read_body(db, it)})
    data = {
        "exported_at": iso(utcnow()), "format": "jarvis-export-v1", "owner": owner_dict(owner),
        "connections": [_plain(c, skip=("secrets_enc",)) for c in _rows(db, m.Connection, owner)],
        "contacts": [_plain(c) for c in _rows(db, m.Contact, owner)],
        "items": items,
        "calendar_events": [event_dict(e) for e in _rows(db, m.CalendarEvent, owner)],
        "tasks": [_plain(t) for t in _rows(db, m.Task, owner)],
        "plans": [_plain(p) for p in _rows(db, m.Plan, owner)],
        "plan_items": [_plain(p) for p in _rows(db, m.PlanItem, owner)],
        "pending_actions": [action_dict(a) for a in _rows(db, m.PendingAction, owner)],
        "learned_facts": [fact_dict(f) for f in _rows(db, m.LearnedFact, owner)],
        "activity_events": [_plain(e) for e in _rows(db, m.ActivityEvent, owner)],
        "daily_features": [_plain(f) for f in _rows(db, m.DailyFeature, owner)],
        "focus_sessions": [_plain(f) for f in _rows(db, m.FocusSession, owner)],
        "notes": [_plain(n) for n in _rows(db, m.Note, owner)],
        "files": [_plain(f, skip=("ciphertext",)) for f in _rows(db, m.OwnerFile, owner)],
        "conversations": [_plain(c) for c in _rows(db, m.ChatMessage, owner)],
        "notifications": [_plain(n) for n in _rows(db, m.Notification, owner)],
        "audit_log": [_plain(a) for a in _rows(db, m.AuditLog, owner)],
    }
    audit.record(db, owner.id, "owner", "data", "export", {"items": len(items)})
    db.commit()
    return Response(json.dumps(data, indent=1, default=str), media_type="application/json",
                    headers={"Content-Disposition": 'attachment; filename="argus-export.json"'})


class DeleteIn(BaseModel):
    confirm: str


@router.delete("/settings/account")
def delete_account(body: DeleteIn, response: Response, owner: Owner = Depends(security.require_owner),
                   db: Session = Depends(get_db)) -> dict[str, Any]:
    """Full account deletion: provider grants are revoked, then every row is removed."""
    if body.confirm != "DELETE":
        raise HTTPException(422, 'Type DELETE to confirm.')
    from ..sync import revoke_connection

    for conn in _rows(db, models.Connection, owner):
        if conn.status == "connected":
            revoke_connection(db, owner, conn)
    owner_id = owner.id
    db.expunge_all()
    for model in (models.ItemBody, models.Item, models.CalendarEvent, models.PlanItem, models.Plan, models.Task, models.PendingAction,
                  models.ActivityEvent, models.DailyFeature, models.LearnedFact, models.FocusSession, models.Notification, models.Note,
                  models.ChatMessage, models.Conversation, models.JobRun, models.AuditLog, models.Contact, models.Connection,
                  models.MagicLink, models.AuthSession, models.OwnerFile):
        db.execute(delete(model).where(model.owner_id == owner_id))
    db.execute(delete(Owner).where(Owner.id == owner_id))
    db.commit()
    security.clear_cookies(response)
    return {"deleted": True}
