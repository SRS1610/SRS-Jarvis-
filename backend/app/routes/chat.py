"""Conversation (SSE stream), transcript export and the voice proxies (TTS / STT)."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import logging
import time
from collections.abc import Generator, Iterator
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response, WebSocket
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import security
from ..config import get_settings
from ..db import get_db, new_session
from ..jarvis.loop import run_turn
from ..models import AuthSession, ChatMessage, Conversation, Owner, utcnow
from ..observability import span
from ..timeutil import fmt_local, iso

router = APIRouter()
log = logging.getLogger("jarvis.chat")


class ChatIn(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    conversation_id: str | None = Field(default=None, max_length=32)


@router.post("/chat/stream")
def chat_stream(body: ChatIn, owner: Owner = Depends(security.require_owner)) -> StreamingResponse:
    """Server-sent events: text deltas, the emotion tag, every tool call (timeline) and its cards."""
    owner_id, text, conversation_id = owner.id, body.text.strip(), body.conversation_id

    def events() -> Iterator[str]:
        db = new_session()
        turn: Generator[dict[str, Any], None, None] | None = None
        try:
            o = db.get(Owner, owner_id)
            if o is None:
                return
            with span("jarvis.turn", current=False):  # a generator: see span()
                turn = run_turn(db, o, text, conversation_id)
                for ev in turn:
                    yield f"data: {json.dumps(ev, default=str)}\n\n"
        finally:
            if turn is not None:
                turn.close()  # client went away (barge-in): the loop saves what was said so far
            db.close()

    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"})


def _messages(db: Session, owner: Owner, conversation_id: str | None, limit: int = 200) -> tuple[str | None, list[ChatMessage]]:
    if conversation_id:
        conv = db.get(Conversation, conversation_id)
    else:
        conv = db.execute(select(Conversation).where(Conversation.owner_id == owner.id)
                          .order_by(Conversation.created_at.desc()).limit(1)).scalar()
    if conv is None or conv.owner_id != owner.id:
        return None, []
    rows = db.execute(select(ChatMessage).where(ChatMessage.conversation_id == conv.id)
                      .order_by(ChatMessage.created_at.desc(), ChatMessage.id.desc()).limit(limit)).scalars().all()[::-1]
    return conv.id, list(rows)


@router.get("/chat/messages")
def chat_messages(conversation_id: str | None = None, owner: Owner = Depends(security.require_owner),
                  db: Session = Depends(get_db)) -> dict[str, Any]:
    cid, rows = _messages(db, owner, conversation_id, limit=60)
    return {"conversation_id": cid, "messages": [
        {"id": m.id, "role": m.role, "text": m.text, "emotion": m.emotion, "timeline": m.timeline, "created_at": iso(m.created_at)}
        for m in rows if m.text or m.timeline]}


@router.get("/chat/transcript")
def transcript(conversation_id: str | None = None, format: str = "txt", owner: Owner = Depends(security.require_owner),
               db: Session = Depends(get_db)) -> Response:
    """Transcript export (accessibility requirement): plain text or JSON."""
    cid, rows = _messages(db, owner, conversation_id, limit=2000)
    if format == "json":
        data = {"conversation_id": cid, "exported_at": iso(utcnow()), "messages": [
            {"role": m.role, "text": m.text, "at": iso(m.created_at),
             "tools": [{"name": t.get("name"), "summary": t.get("summary"), "ok": t.get("ok")} for t in (m.timeline or [])]} for m in rows]}
        return Response(json.dumps(data, indent=1), media_type="application/json",
                        headers={"Content-Disposition": 'attachment; filename="jarvis-transcript.json"'})
    lines = [f"Jarvis transcript ({owner.timezone})", ""]
    for m in rows:
        who = "You" if m.role == "user" else "Jarvis"
        for t in m.timeline or []:
            lines.append(f"        [tool] {t.get('name')}: {t.get('summary')}")
        if m.text:
            lines.append(f"[{fmt_local(owner, m.created_at)}] {who}: {m.text}")
    return Response("\n".join(lines) + "\n", media_type="text/plain; charset=utf-8",
                    headers={"Content-Disposition": 'attachment; filename="jarvis-transcript.txt"'})


# ----------------------------------------------------------------------- voice
TTS_ENGINES = ("browser", "elevenlabs", "openai")


def tts_provider(owner: Owner | None = None) -> str:
    """The speech engine for this owner. A deployment can pin one with TTS_PROVIDER; otherwise the owner's
    choice is used when that engine has a key, and "auto" means the best engine that has one."""
    s = get_settings()
    have = {"elevenlabs": bool(s.elevenlabs_api_key), "openai": bool(s.openai_api_key)}
    wanted = s.tts_provider
    if wanted in have:
        return wanted if have[wanted] else "browser"
    if wanted == "browser":
        return "browser"
    pref = ((owner.pref("voice") or {}).get("provider") if owner else None) or "auto"
    if pref == "browser":
        return "browser"
    if have.get(pref):
        return pref
    return "elevenlabs" if have["elevenlabs"] else "openai" if have["openai"] else "browser"


def stt_provider() -> str:
    s = get_settings()
    have = {"deepgram": bool(s.deepgram_api_key), "openai": bool(s.openai_api_key)}
    if s.stt_provider in have:
        return s.stt_provider if have[s.stt_provider] else "browser"
    if s.stt_provider == "browser":
        return "browser"
    return "deepgram" if have["deepgram"] else "openai" if have["openai"] else "browser"


@router.get("/voice/config")
def voice_config(owner: Owner = Depends(security.require_owner)) -> dict[str, Any]:
    """Which engines the browser should use. "browser" means the Web Speech API (development default)."""
    s = get_settings()
    return {"tts": tts_provider(owner), "stt": stt_provider(), "tts_pinned": s.tts_provider in TTS_ENGINES,
            "available_tts": ["browser", *[p for p, ok in (("elevenlabs", s.elevenlabs_api_key), ("openai", s.openai_api_key)) if ok]]}


class TtsIn(BaseModel):
    text: str = Field(min_length=1, max_length=1500)


@router.post("/voice/tts")
def tts(body: TtsIn, owner: Owner = Depends(security.require_owner)) -> dict[str, Any]:
    """One sentence-sized chunk of speech. ElevenLabs returns character timestamps (used for visemes);
    OpenAI returns audio only (the avatar falls back to amplitude-driven lip sync)."""
    s = get_settings()
    provider = tts_provider(owner)
    voice = owner.pref("voice") or {}
    try:
        if provider == "elevenlabs":
            voice_id = voice.get("voice_id") if voice.get("provider") == "elevenlabs" and voice.get("voice_id") else s.elevenlabs_voice_id
            r = httpx.post(f"https://api.elevenlabs.io/v1/text-to-speech/{voice_id}/with-timestamps",
                           params={"output_format": "mp3_44100_128"}, headers={"xi-api-key": s.elevenlabs_api_key or ""},
                           json={"text": body.text, "model_id": s.elevenlabs_model}, timeout=30)
            if r.status_code != 200:
                raise HTTPException(502, f"Text-to-speech failed ({r.status_code}).")
            data = r.json()
            al = data.get("alignment") or {}
            return {"provider": provider, "mime": "audio/mpeg", "audio_b64": data.get("audio_base64", ""),
                    "alignment": {"chars": al.get("characters", []), "starts": al.get("character_start_times_seconds", []),
                                  "ends": al.get("character_end_times_seconds", [])} if al else None}
        if provider == "openai":
            voice_id = voice.get("voice_id") if voice.get("provider") == "openai" and voice.get("voice_id") else s.openai_tts_voice
            r = httpx.post("https://api.openai.com/v1/audio/speech", headers={"Authorization": f"Bearer {s.openai_api_key}"},
                           json={"model": s.openai_tts_model, "voice": voice_id, "input": body.text, "response_format": "mp3"}, timeout=30)
            if r.status_code != 200:
                raise HTTPException(502, f"Text-to-speech failed ({r.status_code}).")
            return {"provider": provider, "mime": "audio/mpeg", "audio_b64": base64.b64encode(r.content).decode(), "alignment": None}
    except httpx.HTTPError as e:
        raise HTTPException(502, "Could not reach the text-to-speech service.") from e
    return {"provider": "browser"}


@router.post("/voice/transcribe")
async def transcribe(request: Request, owner: Owner = Depends(security.require_owner)) -> dict[str, Any]:
    """Non-streaming transcription of one push-to-talk recording (OpenAI). Audio is forwarded, never stored."""
    s = get_settings()
    if stt_provider() != "openai":
        raise HTTPException(400, "Server-side transcription is not configured.")
    audio = await request.body()
    if not audio or len(audio) > 8_000_000:
        raise HTTPException(413 if audio else 400, "Recording missing or too large.")
    mime = request.headers.get("content-type", "audio/webm").split(";")[0]
    try:
        async with httpx.AsyncClient(timeout=60) as http:
            r = await http.post("https://api.openai.com/v1/audio/transcriptions", headers={"Authorization": f"Bearer {s.openai_api_key}"},
                                data={"model": s.openai_stt_model}, files={"file": (f"speech.{mime.split('/')[-1]}", audio, mime)})
    except httpx.HTTPError as e:
        raise HTTPException(502, "Could not reach the transcription service.") from e
    if r.status_code != 200:
        raise HTTPException(502, f"Transcription failed ({r.status_code}).")
    return {"text": r.json().get("text", "")}


def _ticket_key() -> bytes:
    return hashlib.sha256(b"jarvis-stt:" + get_settings().master_key_bytes()).digest()


def make_ticket(session_id: str, ttl: int = 60) -> str:
    body = base64.urlsafe_b64encode(json.dumps({"sid": session_id, "exp": int(time.time()) + ttl}).encode()).decode()
    return f"{body}.{hmac.new(_ticket_key(), body.encode(), hashlib.sha256).hexdigest()}"


def check_ticket(ticket: str) -> str | None:
    body, _, sig = ticket.partition(".")
    if not sig or not hmac.compare_digest(sig, hmac.new(_ticket_key(), body.encode(), hashlib.sha256).hexdigest()):
        return None
    try:
        data = json.loads(base64.urlsafe_b64decode(body))
    except ValueError:
        return None
    return data.get("sid") if data.get("exp", 0) >= time.time() else None


@router.post("/voice/stt-ticket")
def stt_ticket(request: Request, owner: Owner = Depends(security.require_owner)) -> dict[str, Any]:
    """A one-minute ticket for the streaming transcription socket. WebSockets carry no CSRF token, so the
    socket is opened with this instead of the cookie alone."""
    if stt_provider() != "deepgram":
        raise HTTPException(400, "Streaming transcription is not configured.")
    return {"ticket": make_ticket(request.state.session.id), "path": "/voice/stt"}


@router.websocket("/voice/stt")
async def stt_socket(ws: WebSocket, ticket: str = "") -> None:
    """Streaming speech-to-text: browser audio chunks -> Deepgram live API -> interim and final transcripts.
    The provider key stays on the server; audio is relayed and not stored."""
    import websockets

    s = get_settings()
    origin = ws.headers.get("origin")
    sid = check_ticket(ticket)
    ok = bool(sid) and bool(s.deepgram_api_key) and (origin is None or origin in security._allowed_origins())
    if ok:
        db = new_session()
        try:
            sess = db.get(AuthSession, sid)
            ok = sess is not None and sess.revoked_at is None and sess.expires_at > utcnow()
        finally:
            db.close()
    if not ok:
        await ws.close(code=4401)
        return
    await ws.accept()
    url = f"{s.deepgram_ws_url}?model={s.deepgram_model}&interim_results=true&smart_format=true&endpointing=400"
    try:
        async with websockets.connect(url, additional_headers={"Authorization": f"Token {s.deepgram_api_key}"}) as upstream:
            async def up() -> None:
                while True:
                    msg = await ws.receive()
                    if msg["type"] == "websocket.disconnect":
                        return
                    if msg.get("bytes"):
                        await upstream.send(msg["bytes"])
                    elif msg.get("text") == "stop":
                        await upstream.send(json.dumps({"type": "CloseStream"}))
                        return

            async def down() -> None:
                async for raw in upstream:
                    try:
                        data = json.loads(raw)
                    except (ValueError, TypeError):
                        continue
                    if data.get("type") == "Results":
                        alts = (data.get("channel") or {}).get("alternatives") or [{}]
                        await ws.send_json({"text": alts[0].get("transcript", ""), "final": bool(data.get("is_final")),
                                            "speech_final": bool(data.get("speech_final"))})

            tasks = [asyncio.create_task(up()), asyncio.create_task(down())]
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            await asyncio.wait(tasks, timeout=1.5)  # let final transcripts drain after "stop"
            for t in tasks:
                t.cancel()
    except Exception:  # noqa: BLE001 - upstream trouble ends the socket; the browser falls back
        log.warning("speech-to-text stream ended with an error")
    try:
        await ws.close()
    except RuntimeError:
        pass
