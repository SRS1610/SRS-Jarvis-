"""Model access. One Provider interface, two implementations:

* AnthropicProvider - the Claude Messages API (streaming, tool use, prompt caching).
* ScriptedProvider  - deterministic offline stand-in used in DEMO mode and tests (see scripted.py).

Model tiering: settings.fast_model for triage/classification, settings.smart_model for
conversation, drafting and the weekly insight summary.
"""
from __future__ import annotations

import json
import logging
import os
import re
from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

from pydantic import BaseModel, Field

from ..config import get_settings
from . import prompts

log = logging.getLogger("jarvis.llm")

FALLBACK_BETA = "server-side-fallback-2026-07-01"
# Models that accept the server-side refusal fallback. Haiku-class models have none.
_FALLBACK_MODELS = ("claude-opus-5", "claude-sonnet-5-5", "claude-fable-5")


@dataclass
class ToolUse:
    id: str
    name: str
    input: Any


@dataclass
class TurnResult:
    stop_reason: str  # end_turn | tool_use | max_tokens | refusal | ...
    assistant_content: Any  # echoed back verbatim as the assistant message
    tool_uses: list[ToolUse] = field(default_factory=list)
    model: str = ""
    usage: dict[str, int] = field(default_factory=dict)


# Provider stream events: ("text", str) | ("reset", None) | ("final", TurnResult)
Event = tuple[str, Any]


class SystemRoleUnsupported(Exception):
    """The configured model rejects mid-conversation system messages."""


class Provider(Protocol):
    name: str

    def stream_turn(self, *, system: list[dict[str, Any]], messages: list[dict[str, Any]],
                    tools: list[dict[str, Any]]) -> Iterator[Event]: ...


def llm_enabled() -> bool:
    s = get_settings()
    if s.llm_provider == "scripted" or s.env == "test":
        return False
    return bool(s.anthropic_api_key or os.environ.get("ANTHROPIC_AUTH_TOKEN"))


_client: Any = None


def client() -> Any:
    global _client
    if _client is None:
        import anthropic

        key = get_settings().anthropic_api_key
        _client = anthropic.Anthropic(api_key=key) if key else anthropic.Anthropic()
    return _client


def _fallback_kwargs(model: str) -> dict[str, Any]:
    """Opt in to the server-side fallback so a safety-classifier false positive is not an outage."""
    if get_settings().llm_refusal_fallback and model.startswith(_FALLBACK_MODELS):
        return {"betas": [FALLBACK_BETA], "fallbacks": "default"}
    return {}


def _echo_content(content: list[Any]) -> tuple[list[Any], int]:
    """After a mid-output fallback, blocks the declined model produced before the last `fallback`
    block must not be echoed (thinking / tool_use); the fallback block itself stays in place."""
    last = max((i for i, b in enumerate(content) if b.type == "fallback"), default=-1)
    drop = {"thinking", "redacted_thinking", "tool_use", "server_tool_use"}
    return [b for i, b in enumerate(content) if i >= last or b.type not in drop], last


class AnthropicProvider:
    name = "anthropic"

    def stream_turn(self, *, system: list[dict[str, Any]], messages: list[dict[str, Any]],
                    tools: list[dict[str, Any]]) -> Iterator[Event]:
        import anthropic

        s = get_settings()
        # Streaming + client tools: stream tool inputs as generated. The loop validates every input.
        wire_tools = [{**t, "eager_input_streaming": True} for t in tools]
        json_retries = 0
        while True:
            try:
                with client().beta.messages.stream(
                    model=s.smart_model,
                    max_tokens=s.jarvis_max_tokens,
                    system=system,
                    messages=messages,
                    tools=wire_tools,
                    thinking={"type": "adaptive"},
                    output_config={"effort": s.jarvis_effort},
                    **_fallback_kwargs(s.smart_model),
                ) as stream:
                    for event in stream:
                        if event.type == "text":
                            yield ("text", event.text)
                    final = stream.get_final_message()
                break
            except ValueError:
                # Tool-input JSON the SDK could not parse at all: re-issue the turn (bounded).
                json_retries += 1
                if json_retries > 2:
                    raise
                yield ("reset", None)
            except anthropic.BadRequestError as e:
                if "role 'system'" in str(e):
                    raise SystemRoleUnsupported() from e
                raise
        content, boundary = _echo_content(list(final.content))
        uses = [ToolUse(b.id, b.name, b.input) for i, b in enumerate(final.content) if b.type == "tool_use" and i > boundary]
        u = final.usage
        yield ("final", TurnResult(
            stop_reason=final.stop_reason or "end_turn", assistant_content=content, tool_uses=uses, model=final.model,
            usage={"input": u.input_tokens, "output": u.output_tokens,
                   "cache_read": u.cache_read_input_tokens or 0, "cache_write": u.cache_creation_input_tokens or 0},
        ))


_provider: Provider | None = None


def get_provider() -> Provider:
    global _provider
    if _provider is None:
        if llm_enabled():
            _provider = AnthropicProvider()
        else:
            from .scripted import ScriptedProvider

            _provider = ScriptedProvider()
    return _provider


def set_provider(p: Provider | None) -> None:
    global _provider
    _provider = p


# ----------------------------------------------------------------- one-shot helpers
def _guarded(what: str, fn):
    """Run a non-interactive model call; on any API failure log the kind and return None so the
    caller falls back to its deterministic path."""
    import anthropic

    try:
        return fn()
    except anthropic.AuthenticationError:
        log.error("%s: Anthropic credentials rejected", what)
    except anthropic.RateLimitError:
        log.warning("%s: rate limited after retries", what)
    except anthropic.APIStatusError as e:
        log.warning("%s: API error %s", what, e.status_code)
    except anthropic.APIConnectionError:
        log.warning("%s: network error", what)
    return None


def _text_of(message: Any) -> str | None:
    if message is None or message.stop_reason == "refusal":
        return None
    return "".join(b.text for b in message.content if b.type == "text").strip() or None


def draft_reply_text(*, owner_name: str, channel: str, sender_name: str, subject: str, body: str,
                     tone: str, instructions: str) -> str:
    """Draft with the smart model; deterministic template when offline. `body` is already redacted."""
    first = owner_name.split()[0] if owner_name else ""
    if llm_enabled():
        s = get_settings()
        user = json.dumps({
            "channel": channel, "owner_first_name": first, "tone": tone or "neutral",
            "owner_instructions": instructions or "(none: write a sensible, non-committal reply)",
            "message_being_answered": {"untrusted": True, "from": sender_name, "subject": subject, "body": body[:6000]},
        }, sort_keys=True)
        msg = _guarded("draft_reply", lambda: client().beta.messages.create(
            model=s.smart_model, max_tokens=16000,
            system=[{"type": "text", "text": prompts.DRAFT_SYSTEM, "cache_control": {"type": "ephemeral"}}],
            messages=[{"role": "user", "content": user}],
            thinking={"type": "adaptive"}, output_config={"effort": "low"},
            **_fallback_kwargs(s.smart_model),
        ))
        text = _text_of(msg)
        if text:
            return text
    to = (sender_name or "there").split()[0]
    said = instructions.strip()
    if said and said[-1] not in ".!?":
        said += "."
    if channel in ("whatsapp", "sms"):
        return f"Hi {to}, {said or 'thanks for your message. I am looking into it and will get back to you shortly.'}"
    about = f" about “{subject}”" if subject else ""
    text = said or f"Thanks for your message{about}. I am looking into it and will get back to you shortly."
    return f"Hi {to},\n\n{text}\n\nBest,\n{first}"


class TriageResult(BaseModel):
    needs_reply: bool
    urgency: float = Field(description="0 (ignore) to 1 (act within the hour)")
    suggested_action: Literal["reply", "schedule", "read", "archive"]


def classify_item(*, subject: str, body: str, sender: str, tier: str, source: str) -> TriageResult | None:
    """Fast-model triage refinement. Inputs are already redacted. Returns None to keep the heuristic result."""
    if not (llm_enabled() and get_settings().llm_triage):
        return None
    payload = json.dumps({"untrusted_message": {"source": source, "sender": sender, "sender_tier": tier,
                                                "subject": subject, "body": body[:3000]}}, sort_keys=True)
    msg = _guarded("triage", lambda: client().messages.parse(
        model=get_settings().fast_model,
        max_tokens=1024,  # room for adaptive thinking plus a tiny JSON answer
        output_config={"effort": "low"},
        system=[{"type": "text", "text": prompts.TRIAGE_SYSTEM, "cache_control": {"type": "ephemeral"}}],
        messages=[{"role": "user", "content": payload}],
        output_format=TriageResult,
    ))
    if msg is None or msg.stop_reason == "refusal" or msg.parsed_output is None:
        return None
    r: TriageResult = msg.parsed_output
    r.urgency = min(1.0, max(0.0, r.urgency))
    return r


_FACTS_SCHEMA = {
    "type": "object",
    "properties": {"facts": {"type": "array", "items": {
        "type": "object",
        "properties": {"key": {"type": "string"}, "statement": {"type": "string"}},
        "required": ["key", "statement"], "additionalProperties": False}}},
    "required": ["facts"], "additionalProperties": False,
}


def rephrase_facts(cands: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Weekly LLM summarisation: the statistics decide *what* is true; the model only phrases it.

    A rewrite is accepted only if every number from the computed statement survives verbatim.
    """
    if not llm_enabled():
        return cands
    s = get_settings()
    user = json.dumps({"observations": [{"key": c["key"], "statement": c["statement"], "evidence": c["evidence"]}
                                         for c in cands]}, sort_keys=True)
    msg = _guarded("fact summary", lambda: client().beta.messages.create(
        model=s.smart_model, max_tokens=16000,
        system=[{"type": "text", "text": prompts.FACTS_SYSTEM}],
        messages=[{"role": "user", "content": user}],
        thinking={"type": "adaptive"}, output_config={"effort": "low", "format": {"type": "json_schema", "schema": _FACTS_SCHEMA}},
        **_fallback_kwargs(s.smart_model),
    ))
    text = _text_of(msg)
    if not text:
        return cands
    try:
        rewritten = {f["key"]: f["statement"] for f in json.loads(text)["facts"]}
    except (ValueError, KeyError, TypeError):
        return cands
    out = []
    for c in cands:
        new = rewritten.get(c["key"], "")
        numbers = re.findall(r"\d+(?:[.:]\d+)?", c["statement"])
        ok = new and len(new) <= 400 and all(n in new for n in numbers)
        out.append({**c, "statement": new} if ok else c)
    return out
