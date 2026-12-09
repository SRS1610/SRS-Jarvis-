"""Streaming conversation loop with tool use.

run_turn() yields UI events (text deltas, the visible tool timeline, cards, pending actions) while it
drives the model. Rules enforced here rather than left to the prompt:
  * only the eight contract tools can run, each validated and written to the audit log;
  * nothing runs when the model stops on max_tokens or a refusal;
  * third-party content read during the turn marks later proposals as derived from external content.
"""
from __future__ import annotations

import datetime as dt
import json
import logging
import re
from collections.abc import Generator
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import audit
from ..models import ChatMessage, Conversation, Owner, utcnow
from ..redact import redact_obj
from . import llm, prompts
from .tools import TOOL_SPECS, ToolContext, dispatch

log = logging.getLogger("jarvis.loop")
MAX_TOOL_ROUNDS = 6
HISTORY_MESSAGES = 16
_TAG = re.compile(r"^\s*\[emotion:\s*([a-z]+)\s*\]\s*", re.I)


class EmotionFilter:
    """Strips the leading [emotion:x] tag from a streamed text block and reports the emotion."""

    def __init__(self) -> None:
        self.buf = ""
        self.done = False
        self.emotion: str | None = None

    def feed(self, delta: str) -> str:
        if self.done:
            return delta
        self.buf += delta
        stripped = self.buf.lstrip()
        if stripped and not "[emotion:".startswith(stripped[:9].lower()):  # cannot be a tag
            return self._flush()
        m = _TAG.match(self.buf)
        if m:
            self.emotion = m.group(1).lower() if m.group(1).lower() in prompts.EMOTIONS else "neutral"
            self.buf = self.buf[m.end():]
            return self._flush()
        if len(self.buf) > 40:  # never a tag: let it through
            return self._flush()
        return ""

    def _flush(self) -> str:
        self.done = True
        out, self.buf = self.buf, ""
        return out

    def end(self) -> str:
        return "" if self.done else self._flush()


def get_conversation(db: Session, owner: Owner, conversation_id: str | None) -> Conversation:
    conv = db.get(Conversation, conversation_id) if conversation_id else None
    if conv is None or conv.owner_id != owner.id:
        conv = Conversation(owner_id=owner.id)
        db.add(conv)
        db.flush()
    return conv


def _history(db: Session, conv: Conversation) -> list[dict[str, Any]]:
    """Earlier turns are replayed as plain text only: no tool results (so third-party content never
    outlives the turn that fetched it) and no thinking blocks (nothing to invalidate)."""
    rows = db.execute(select(ChatMessage).where(ChatMessage.conversation_id == conv.id)
                      .order_by(ChatMessage.created_at.desc(), ChatMessage.id.desc()).limit(HISTORY_MESSAGES)).scalars().all()[::-1]
    while rows and rows[0].role != "user":
        rows = rows[1:]
    out: list[dict[str, Any]] = []
    for r in rows:
        if not r.text.strip():
            continue
        if out and out[-1]["role"] == r.role:  # keep strict alternation
            out[-1]["content"] += "\n" + r.text
        else:
            out.append({"role": r.role, "content": r.text})
    return out


def _turn_messages(history: list[dict[str, Any]], user_text: str, note: str, system_role: bool) -> list[dict[str, Any]]:
    if system_role:  # operator channel: cannot be spoofed by anything in user or tool content
        return [*history, {"role": "user", "content": user_text}, {"role": "system", "content": note}]
    return [*history, {"role": "user", "content": [
        {"type": "text", "text": f"<system-reminder>{note}</system-reminder>"}, {"type": "text", "text": user_text}]}]


_system_role_ok = True


def run_turn(db: Session, owner: Owner, user_text: str, conversation_id: str | None = None,
             provider: llm.Provider | None = None, now: dt.datetime | None = None) -> Generator[dict[str, Any], None, None]:
    global _system_role_ok
    now = now or utcnow()
    provider = provider or llm.get_provider()
    conv = get_conversation(db, owner, conversation_id)
    history = _history(db, conv)
    db.add(ChatMessage(owner_id=owner.id, conversation_id=conv.id, role="user", text=user_text, created_at=now))
    reply = ChatMessage(owner_id=owner.id, conversation_id=conv.id, role="assistant", text="",
                        created_at=now + dt.timedelta(milliseconds=1))
    db.add(reply)
    db.commit()
    yield {"type": "start", "conversation_id": conv.id, "message_id": reply.id, "provider": provider.name}

    system = prompts.system_blocks(db, owner)  # built once: byte-identical for every request of this turn
    note = prompts.context_note(owner, now)
    messages = _turn_messages(history, user_text, note, _system_role_ok)
    ctx = ToolContext(db=db, owner=owner, now=now, conversation_id=conv.id)
    timeline: list[dict[str, Any]] = []
    parts: list[str] = []  # completed text blocks
    emotion = "neutral"
    current = ""

    def finish(error: str | None = None) -> dict[str, Any]:
        text = " ".join(p.strip() for p in [*parts, current] if p.strip())
        reply.text, reply.emotion, reply.timeline = text, emotion, timeline
        db.commit()
        return {"type": "done", "message_id": reply.id, "conversation_id": conv.id, "text": text,
                "emotion": emotion, "error": error}

    try:
        for _round in range(MAX_TOOL_ROUNDS + 1):
            filt, current, result = EmotionFilter(), "", None
            try:
                stream = provider.stream_turn(system=system, messages=messages, tools=TOOL_SPECS)
                for kind, value in stream:
                    if kind == "text":
                        out = filt.feed(value)
                        if filt.emotion and filt.emotion != emotion:
                            emotion = filt.emotion
                            yield {"type": "emotion", "value": emotion}
                        if out:
                            current += out
                            yield {"type": "text", "delta": out}
                    elif kind == "reset":
                        filt, current = EmotionFilter(), ""
                        yield {"type": "reset"}
                    elif kind == "final":
                        result = value
            except llm.SystemRoleUnsupported:
                if not _system_role_ok or _round > 0:
                    raise
                _system_role_ok = False  # remembered for the process lifetime
                messages = _turn_messages(history, user_text, note, False)
                continue
            tail = filt.end()
            if tail:
                current += tail
                yield {"type": "text", "delta": tail}
            assert result is not None

            if result.stop_reason == "refusal":
                current, emotion = "I can't help with that request.", "concerned"
                yield {"type": "reset"}
                yield {"type": "emotion", "value": emotion}
                yield {"type": "text", "delta": current}
                break
            if result.stop_reason == "max_tokens" and result.tool_uses:
                # A truncated tool input can parse as a valid partial object: never run it.
                yield {"type": "reset"}
                current, emotion = "My answer was cut off before I could finish. Please ask again, perhaps more narrowly.", "concerned"
                yield {"type": "emotion", "value": emotion}
                yield {"type": "text", "delta": current}
                break
            if not result.tool_uses:
                break
            if _round == MAX_TOOL_ROUNDS:
                yield {"type": "reset"}
                current, emotion = "That took more steps than I allow myself in one go. Tell me which part matters most.", "concerned"
                yield {"type": "emotion", "value": emotion}
                yield {"type": "text", "delta": current}
                break

            if current.strip():
                parts.append(current)
            current = ""
            messages.append({"role": "assistant", "content": result.assistant_content})
            results = []
            for use in result.tool_uses:
                shown = redact_obj(use.input) if isinstance(use.input, dict) else {}
                yield {"type": "tool_start", "id": use.id, "name": use.name, "args": shown}
                res = dispatch(ctx, use.name, use.input)
                audit.record(db, owner.id, "jarvis", "tool_call", use.name,
                             {"args": shown, "ok": res.ok, "summary": res.summary, **res.audit},
                             action_id=res.audit.get("pending_action_id"))
                db.commit()
                entry = {"id": use.id, "name": use.name, "args": shown, "ok": res.ok, "summary": res.summary}
                timeline.append({**entry, "cards": res.cards})
                yield {"type": "tool_result", **entry, "cards": res.cards}
                results.append({"type": "tool_result", "tool_use_id": use.id,
                                "content": json.dumps(res.data, sort_keys=True, default=str),
                                **({} if res.ok else {"is_error": True})})
            messages.append({"role": "user", "content": results})  # all results in one user message
        yield finish()
    except GeneratorExit:  # client went away (barge-in / stop): keep what was said so far
        finish()
        raise
    except Exception as e:  # noqa: BLE001 - surfaced to the UI as the avatar's error state
        log.exception("turn failed")
        db.rollback()
        yield {"type": "reset"}
        emotion, current = "concerned", _friendly_error(e)
        parts.clear()
        yield {"type": "emotion", "value": emotion}
        yield {"type": "text", "delta": current}
        yield finish(error=e.__class__.__name__)


def _friendly_error(e: Exception) -> str:
    try:
        import anthropic
    except ImportError:  # pragma: no cover
        return "Sorry, something went wrong on my side. Please try again."
    if isinstance(e, anthropic.AuthenticationError | anthropic.PermissionDeniedError):
        return "Sorry, I can't reach my language model: the Anthropic credentials were rejected. Check the server configuration."
    if isinstance(e, anthropic.RateLimitError):
        return "Sorry, I'm being rate limited right now. Give me a moment and try again."
    if isinstance(e, anthropic.APIConnectionError):
        return "Sorry, I couldn't reach my language model. Check the network and try again."
    if isinstance(e, anthropic.APIStatusError):
        return "Sorry, my language model returned an error. Please try again in a moment."
    return "Sorry, something went wrong on my side. Please try again."
