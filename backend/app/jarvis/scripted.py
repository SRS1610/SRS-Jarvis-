"""Offline stand-in for the language model (DEMO mode and tests).

It speaks the same Provider protocol as the Claude provider: given the conversation so far it either
requests tools or produces a final reply, so the whole loop (tools, audit, pending actions, cards,
voice) runs without an API key. It is rule-based on purpose and says so when it is out of its depth.
"""
from __future__ import annotations

import datetime as dt
import json
import re
import uuid
from collections.abc import Iterator
from typing import Any

from ..models import utcnow
from .llm import Event, ToolUse, TurnResult

_NOW = re.compile(r"Current local time: \w+ (\d{2} \w+ \d{4}), (\d{2}:\d{2})")


INTRODUCTION = ("I am Jarvis, your chief of staff. I read your messages and calendar, plan your day and draft replies. "
                "Nothing is sent or changed until you confirm it. Here is your first brief.")


def _use(name: str, **args: Any) -> ToolUse:
    return ToolUse(f"toolu_demo_{uuid.uuid4().hex[:12]}", name, args)


def _short(s: str, n: int = 60) -> str:
    s = " ".join((s or "").split())
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


def _join(names: list[str]) -> str:
    return names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]


class ScriptedProvider:
    name = "scripted"

    def stream_turn(self, *, system: list[dict[str, Any]], messages: list[dict[str, Any]],
                    tools: list[dict[str, Any]]) -> Iterator[Event]:
        user_text, calls = self._turn_state(messages)
        self._today = self._local_today(messages)
        text, uses = self._decide(user_text.lower().strip(), user_text, calls)
        if uses:
            content = [{"type": "tool_use", "id": u.id, "name": u.name, "input": u.input} for u in uses]
            yield ("final", TurnResult("tool_use", content, uses, model="scripted"))
            return
        for chunk in re.findall(r"\S+\s*", text):  # stream word by word like a real model
            yield ("text", chunk)
        yield ("final", TurnResult("end_turn", [{"type": "text", "text": text}], [], model="scripted"))

    @staticmethod
    def _local_today(messages: list[dict[str, Any]]) -> dt.date:
        """Read the owner's local date from the per-turn context note, the way the real model does."""
        for m in reversed(messages):
            c = m["content"]
            texts = [c] if isinstance(c, str) else [b.get("text", "") for b in c if isinstance(b, dict)]
            for t in texts:
                hit = _NOW.search(t or "")
                if hit:
                    return dt.datetime.strptime(hit.group(1), "%d %B %Y").date()
        return utcnow().date()

    # ---- conversation state: the owner's last message and the tool results gathered since
    @staticmethod
    def _turn_state(messages: list[dict[str, Any]]) -> tuple[str, list[tuple[str, dict[str, Any], dict[str, Any], bool]]]:
        start, user_text = 0, ""
        for i, m in enumerate(messages):
            if m["role"] != "user":
                continue
            c = m["content"]
            if isinstance(c, str):
                start, user_text = i, c
            elif c and all(b.get("type") == "text" for b in c):
                start, user_text = i, c[-1]["text"]
        names: dict[str, tuple[str, dict[str, Any]]] = {}
        calls = []
        for m in messages[start + 1:]:
            if m["role"] == "assistant" and isinstance(m["content"], list):
                for b in m["content"]:
                    if isinstance(b, dict) and b.get("type") == "tool_use":
                        names[b["id"]] = (b["name"], b["input"])
            elif m["role"] == "user" and isinstance(m["content"], list):
                for b in m["content"]:
                    if b.get("type") == "tool_result" and b["tool_use_id"] in names:
                        n, inp = names[b["tool_use_id"]]
                        calls.append((n, inp, json.loads(b["content"]), not b.get("is_error")))
        return user_text, calls

    def _decide(self, q: str, raw: str, calls: list) -> tuple[str, list[ToolUse]]:
        done = {c[0]: c for c in calls}
        failed = next((c for c in calls if not c[3]), None)
        if failed:
            return f"[emotion:concerned] I tried, but that did not work: {failed[2].get('error', 'unknown error')} Nothing was changed.", []

        # --- note
        m = re.search(r"\b(?:note|remember|jot down)\b(?: that| this)?[:,]?\s*(.+)", raw, re.I | re.S)
        if m and "log_note" not in done:
            return "", [_use("log_note", text=m.group(1).strip())]
        if "log_note" in done:
            return "[emotion:neutral] I saved that note. It is on your Plan page, where you can turn it into a task.", []

        # --- draft / reply to someone
        # The inbox asks with the subject in quotes ("... about “<subject>”"); the request itself is the rest.
        bare = re.sub(r"\babout\s+[“\"].*?[”\"]", "", raw, flags=re.S)
        m = re.search(r"\b(?:draft|write|reply|respond)\b.*?\bto\s+([A-Za-z][\w'.-]+)", bare, re.I)
        if m and not re.search(r"\bneeds?\b|\bwhat\b", bare, re.I):
            who = m.group(1)
            if "search_inbox" not in done:
                return "", [_use("search_inbox", query=f"is:needs_reply from:{who}")]
            items = done["search_inbox"][2].get("items", [])
            if not items:
                return f"[emotion:neutral] I searched your inbox and found nothing from {who} that is waiting for a reply.", []
            # A quoted subject picks that message; otherwise the most urgent one from that sender.
            it = next((i for i in items if i.get("subject") and i["subject"].lower() in q), items[0])
            if "draft_reply" not in done:
                said = re.search(r"\b(?:saying|say|that|tell (?:him|her|them))\b[:,]?\s*(.+)", bare, re.I | re.S)
                return "", [_use("draft_reply", item_id=it["item_id"], tone="warm", instructions=said.group(1).strip() if said else "")]
            d = done["draft_reply"][2]
            if "propose_action" not in done:
                if d["channel"] == "gmail":
                    payload = {"to": [d["to"]], "subject": d["subject"] or "Re:", "body": d["draft"], "in_reply_to_item_id": d["item_id"]}
                    return "", [_use("propose_action", type="send_email", payload=payload)]
                kind = "send_whatsapp" if d["channel"] == "whatsapp" else "send_sms"
                return "", [_use("propose_action", type=kind, payload={"to": d["to"], "body": d["draft"], "in_reply_to_item_id": d["item_id"]})]
            return (f"[emotion:neutral] I drafted a reply to {it['sender_name']} and prepared it as a pending action. "
                    "Nothing has been sent. Review it in the drawer, edit if you like, and press Confirm to send."), []

        # --- decline a meeting
        m = re.search(r"\bdecline\b(?: the| my)?\s*(.+)", raw, re.I)
        if m:
            if "get_calendar" not in done:
                today = self._today
                return "", [_use("get_calendar", range_start=today.isoformat(), range_end=(today + dt.timedelta(days=7)).isoformat())]
            words = set(re.findall(r"[a-z0-9]{3,}", m.group(1).lower())) - {"meeting", "the", "call", "invite"}
            events = done["get_calendar"][2].get("events", [])
            match = next((e for e in events if words & set(re.findall(r"[a-z0-9]{3,}", e["title"].lower()))), None)
            if not match:
                return "[emotion:neutral] I checked your calendar for the next week and could not tell which event you mean. Which one should I decline?", []
            if "propose_action" not in done:
                return "", [_use("propose_action", type="decline_event", payload={"event_id": match["event_id"]})]
            return f"[emotion:neutral] I prepared a decline for {_short(match['title'], 50)}. It is pending: nothing changes until you confirm.", []

        # --- what needs a reply
        if re.search(r"\b(repl(y|ies)|respond|answer|inbox|unanswered|waiting on me|messages?|emails?)\b", q):
            if "search_inbox" not in done:
                return "", [_use("search_inbox", query="is:needs_reply")]
            items = done["search_inbox"][2].get("items", [])
            if not items:
                return "[emotion:celebratory] I checked your inbox: nothing is waiting for a reply. You are clear.", []
            top = items[0]
            names = [i["sender_name"] for i in items[:3]]
            who = ", ".join(names) + " and others" if len(items) > 3 else _join(names)
            more = f" The cards show all {len(items)}." if len(items) > 3 else ""
            channel = {"gmail": "email", "whatsapp": "WhatsApp", "sms": "SMS"}.get(top["source"], top["source"])
            topic = _short(top["subject"] or top["preview"], 60).rstrip(".!?…")
            return (f"[emotion:neutral] I checked your inbox: {len(items)} message{'s' if len(items) != 1 else ''} "
                    f"need{'s' if len(items) == 1 else ''} a reply, from {who}. "
                    f"The most urgent is from {top['sender_name']} by {channel}: {topic}.{more} "
                    f"I suggest starting there: say draft a reply to {top['sender_name'].split()[0]} and I will prepare one."), []

        # --- insights
        if re.search(r"\b(learn(ed|t)?|insights?|patterns?|habits?|productiv\w*|how am i doing)\b", q):
            if "get_insights" not in done:
                return "", [_use("get_insights", period="month")]
            d = done["get_insights"][2]
            facts = d.get("facts", [])
            if not facts:
                return "[emotion:neutral] I looked, and I do not have enough activity yet to suggest any patterns. I need about two weeks of data.", []
            conf = sum(1 for f in facts if f["status"] == "confirmed")
            return (f"[emotion:warm] I have {len(facts)} observations about how you work; {conf} are confirmed and used in planning. "
                    f"The strongest one: {facts[0]['statement']} "
                    "I suggest reviewing the suggested ones on the Insights page, since I only use what you confirm."), []

        # --- calendar
        if re.search(r"\b(calendar|meetings?|schedule[d]?|events?|free|busy)\b", q) and "plan" not in q:
            if "get_calendar" not in done:
                today = self._today
                span = 7 if re.search(r"\bweek\b", q) else 2 if "tomorrow" in q else 1
                return "", [_use("get_calendar", range_start=today.isoformat(), range_end=(today + dt.timedelta(days=span - 1)).isoformat())]
            events = done["get_calendar"][2].get("events", [])
            if not events:
                return "[emotion:neutral] I checked your calendar and found no events in that period.", []
            first = events[0]
            return (f"[emotion:neutral] I checked your calendar: {len(events)} event{'s' if len(events) != 1 else ''} in that period. "
                    f"The first is {_short(first['title'], 50)} at {first['start_local'][-5:]}. The cards list the rest."), []

        # --- brief / plan
        if re.search(r"\b(brief|plan|priorit\w*|today|my day|afternoon|morning|focus|what should i|what's on|whats on)\b", q):
            if "get_today_brief" not in done:
                return "", [_use("get_today_brief")]
            d = done["get_today_brief"][2]
            emo = "concerned" if d.get("conflicts") else "warm"
            speech = d["spoken_summary"]
            if re.search(r"\bintroduce yourself\b", q):  # the first session: who Jarvis is, right after the greeting
                hello, _, rest = speech.partition(". ")
                speech = f"{hello}. {INTRODUCTION} {rest}" if rest else f"{INTRODUCTION} {speech}"
                emo = "warm"
            return f"[emotion:{emo}] {speech}", []

        if re.search(r"\b(hello|hi|hey|good (morning|afternoon|evening))\b", q):
            return ("[emotion:warm] Hello. I am Jarvis, your chief of staff. Ask me to brief you, "
                    "to show what needs a reply, or to plan your afternoon."), []
        return ("[emotion:neutral] I am running in offline demo mode without a language model, so I only understand a few requests. "
                "Try: brief me, what needs a reply, draft a reply to someone, what is on my calendar, or what have you learned."), []
