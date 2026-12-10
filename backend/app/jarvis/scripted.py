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


GREETING_MARK = "Ask me for your update for the day"
FALLBACK_MARK = "offline demo mode without a language model"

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
        self._hm = self._local_hm(messages)
        text, uses = self._answer(user_text, calls)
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

    @staticmethod
    def _local_hm(messages: list[dict[str, Any]]) -> str:
        """The owner's local time ("HH:MM") from the same context note."""
        for m in reversed(messages):
            c = m["content"]
            texts = [c] if isinstance(c, str) else [b.get("text", "") for b in c if isinstance(b, dict)]
            for t in texts:
                hit = _NOW.search(t or "")
                if hit:
                    return hit.group(2)
        return "00:00"

    @staticmethod
    def _list(things: list[str], most: int = 5) -> str:
        """Say a short list in full; a long one as its first three and a count."""
        if len(things) <= most:
            return _join(things)
        return ", ".join(things[:3]) + f" and {len(things) - 3} more"

    def _schedule_reply(self, d: dict[str, Any], rebuilt: bool, since: str = "") -> str:
        """The day's plan, from now (or from `since`, "HH:MM") on, the way it is said aloud."""
        ahead = [b for b in d.get("schedule", []) if (b.get("end_local") or "")[-5:] > self._hm
                 and (b.get("start_local") or "")[-5:] >= since]
        if not ahead:
            return "[emotion:neutral] There is nothing left in today's plan. The working day is over."
        said = [f"{_short(b['title'], 40)} at {b['start_local'][-5:]}" for b in ahead]
        span = f"from {since}" if since else "from now on"
        did = (f"I built a new plan for {'your afternoon' if since == '13:00' else 'your evening' if since == '17:00' else 'the rest of today'}"
               if rebuilt else "I read today's plan")
        text = f"[emotion:warm] {did}: {len(ahead)} block{'s' if len(ahead) != 1 else ''} {span}. {self._list(said)}."
        top = next((p for p in d.get("priorities", []) if (p.get("scheduled_local") or "")[-5:] >= (since or self._hm)), None)
        if top:
            text += f" Your top priority, {_short(top['title'], 50)}, starts at {top['scheduled_local'][-5:]}."
        window = d.get("focus_window_local")
        if rebuilt and window and window[1][-5:] > (since or self._hm):
            text += f" I kept {window[0][-5:]} to {window[1][-5:]}, your best focus time, for deep work."
        used = len(d.get("confirmed_patterns_used") or [])
        if rebuilt and used:
            text += (f" It follows the {used} pattern{'s' if used != 1 else ''} you confirmed about how you work; "
                     "tick each block when it is done and I will learn from what really happens.")
        elif rebuilt:
            text += " Tick each block when it is done and I will learn from what really happens."
        return text + " The Plan page shows every block."

    # ---- several requests in one message, as people dictate them
    @staticmethod
    def _sentences(raw: str) -> list[str]:
        """The message's sentences, or the whole message when it dictates text (a draft or a note), which a
        split would cut in pieces."""
        if re.search(r"\b(note|remember|jot down|draft|write|saying|say that|tell (him|her|them))\b", raw, re.I):
            return [raw]
        parts = [p.strip() for p in re.split(r"(?<=[.?!])\s+", raw.strip()) if p.strip()]
        return parts or [raw]

    @staticmethod
    def _key(name: str, args: dict[str, Any]) -> str:
        return name + json.dumps(args, sort_keys=True)

    def _answer(self, raw: str, calls: list) -> tuple[str, list[ToolUse]]:
        """Answer each sentence in turn. Every sentence still waiting for data asks for it in the same step, a
        result two sentences need is fetched once, and the answers are joined without repeats."""
        parts = self._sentences(raw)
        if len(parts) == 1:
            return self._decide(raw.lower().strip(), raw, calls)
        known: dict[str, Any] = {}
        for c in calls:
            known.setdefault(self._key(c[0], c[1]), c)
        answers: list[str] = []
        wanted: dict[str, ToolUse] = {}
        for part in parts:
            mine: list = []
            for _ in range(8):  # a sentence needs at most three tools in a row (find, draft, propose)
                text, uses = self._decide(part.lower().strip(), part, mine)
                if not uses:
                    answers.append(text)
                    break
                got = [known.get(self._key(u.name, u.input)) for u in uses]
                if all(got):
                    mine.extend(got)
                    continue
                for u, g in zip(uses, got, strict=True):
                    if g is None:
                        wanted.setdefault(self._key(u.name, u.input), u)
                break
        if wanted:
            return "", list(wanted.values())
        return self._combine(answers), []

    @staticmethod
    def _combine(answers: list[str]) -> str:
        tagged = [(m.group(1) if (m := re.match(r"\[emotion:(\w+)\]\s*", a)) else "neutral", re.sub(r"^\[emotion:\w+\]\s*", "", a))
                  for a in answers]
        small_talk = [t for t in tagged if GREETING_MARK in t[1] or FALLBACK_MARK in t[1]]
        real = [t for t in tagged if t not in small_talk]
        if not real:  # small talk only: "how are you" is answered rather than only greeted
            return next((a for a in answers if "doing well" in a), answers[0])
        kept: list[tuple[str, str]] = []
        for emo, body in real:
            if any(body in k for _, k in kept):
                continue
            kept = [k for k in kept if k[1] not in body]  # a later, fuller answer replaces one it contains
            kept.append((emo, body))
        said: set[str] = set()
        bodies: list[str] = []
        for _, body in kept:  # a sentence already said (a list of blocks, a closing hint) is not said twice
            fresh = [s for s in re.split(r"(?<=[.?!])\s+", body) if s and s not in said]
            said.update(fresh)
            if fresh:
                bodies.append(" ".join(fresh))
        hello = "Hello. I am doing well, thank you for asking. " if any("doing well" in t[1] for t in small_talk) else ""
        return f"[emotion:{kept[0][0]}] {hello}" + " ".join(bodies)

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

        # --- calls to the WhatsApp Business number
        if (re.search(r"\b(called|calls?|rang|phoned)\b", q) and "calendar" not in q
                and re.search(r"\b(whatsapp|who|how many|missed|anyone|anybody|number)\b", q)):
            if "search_inbox" not in done:
                return "", [_use("search_inbox", query="is:call", sources=["whatsapp"], since=self._today.isoformat())]
            calls = done["search_inbox"][2].get("items", [])
            if not calls:
                return ("[emotion:neutral] I checked: nobody has called your WhatsApp Business number today. I can only see "
                        "calls to a WhatsApp Business number with calling switched on, not to a personal WhatsApp."), []
            people = list(dict.fromkeys(c["sender_name"] or c["sender"] for c in calls))
            missed = [c for c in calls if c.get("kind") == "missed call"]
            heard = [f"{c['sender_name'] or c['sender']} at {c['received_local'][-5:]}{', missed' if c.get('kind') == 'missed call' else ''}"
                     for c in reversed(calls)]
            text = (f"[emotion:neutral] {len(people)} {'person' if len(people) == 1 else 'people'} called your WhatsApp "
                    f"Business number today, {len(calls)} call{'s' if len(calls) != 1 else ''} in all: {self._list(heard)}.")
            named = next((c["sender_name"] for c in missed if c["sender_name"]), "")
            if missed:
                text += f" You missed {len(missed)}."
                if named:
                    text += f" Say draft a reply to {named.split()[0]} and I will prepare a WhatsApp message for you to confirm."
            return text, []

        # --- what needs a reply
        if re.search(r"\b(repl(y|ies)|respond|answer|inbox|unanswered|waiting on me|messages?|emails?)\b", q):
            if "search_inbox" not in done:
                return "", [_use("search_inbox", query="is:needs_reply")]
            found = done["search_inbox"][2]
            items = found.get("items", [])
            if not items:
                return "[emotion:celebratory] I checked your inbox: nothing is waiting for a reply. You are clear.", []
            n = max(found.get("total", 0), len(items))
            top = items[0]
            names = [i["sender_name"] for i in items[:3]]
            who = ", ".join(names) + " and others" if n > 3 else _join(names)
            more = (f" The cards show the first {len(items)}, and the inbox has all {n}." if n > len(items)
                    else f" The cards show all {n}." if n > 3 else "")
            channel = {"gmail": "email", "whatsapp": "WhatsApp", "sms": "SMS"}.get(top["source"], top["source"])
            topic = _short(top["subject"] or top["preview"], 60).rstrip(".!?…")
            return (f"[emotion:neutral] I checked your inbox: {n} message{'s' if n != 1 else ''} "
                    f"need{'s' if n == 1 else ''} a reply, from {who}. "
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

        # --- a new schedule: rebuilds only Jarvis's own plan, nothing is sent or moved
        part = re.search(r"\bplan (?:my|the) (afternoon|evening|rest|day)\b", q)
        if (part or re.search(r"\b(create|make|build|redo|rebuild|draw up|set up|give me|new|fresh)\b.{0,30}\b(schedule|plan|timetable)\b", q)
                or re.search(r"\bre-?plan\b", q)):
            start = {"afternoon": "13:00", "evening": "17:00"}.get(part.group(1) if part else "", "")
            start = start if start > self._hm else ""
            if "plan_day" not in done:
                return "", [_use("plan_day", from_time=start) if start else _use("plan_day")]
            return self._schedule_reply(done["plan_day"][2], rebuilt=True, since=start), []

        # --- the day's schedule: the plan, meetings and work blocks together
        if (re.search(r"\b(my|the|today'?s?)\s+(schedule|timetable|agenda)\b", q)
                and not re.search(r"\b(week|tomorrow|calendar)\b", q)):
            if "get_today_brief" not in done:
                return "", [_use("get_today_brief")]
            return self._schedule_reply(done["get_today_brief"][2], rebuilt=False), []

        # --- weather (the day's update below includes it, so a request for both is answered there)
        if (re.search(r"\b(weather|forecast|rain\w*|sunny|sunshine|umbrella|temperature|gloomy|cloudy|hot|cold|warm)\b", q)
                and not re.search(r"\b(brief|updates?|going on|happening|everything|my day)\b", q)):
            day = "tomorrow" if "tomorrow" in q else "today"
            if "get_weather" not in done:
                return "", [_use("get_weather", day=day)]
            d = done["get_weather"][2]
            if not d.get("set"):
                return ("[emotion:neutral] I do not know where you are yet. Choose your town in Settings, under Weather, "
                        "and I will tell you the forecast."), []
            emo = {"bright": "warm", "mixed": "warm", "stormy": "concerned"}.get(d.get("feel", ""), "neutral")
            return f"[emotion:{emo}] {d['summary']}", []

        # --- calendar
        if re.search(r"\b(calendar|meetings?|appointments?|schedule[d]?|events?|free|busy)\b", q) and "plan" not in q:
            span = 7 if re.search(r"\bweek\b", q) else 2 if "tomorrow" in q else 1
            if "get_calendar" not in done:
                today = self._today
                return "", [_use("get_calendar", range_start=today.isoformat(), range_end=(today + dt.timedelta(days=span - 1)).isoformat())]
            events = done["get_calendar"][2].get("events", [])
            noun = "appointment" if "appointment" in q else "meeting" if "meeting" in q else "event"
            when = {1: "today", 2: "today and tomorrow", 7: "in the next seven days"}[span]
            if not events:
                return f"[emotion:neutral] I checked your calendar: you have no {noun}s {when}.", []
            listed = [f"{_short(e['title'], 40)} at {e['start_local'][-5:]}" if span == 1 else
                    f"{_short(e['title'], 40)} on {dt.date.fromisoformat(e['start_local'][:10]).strftime('%A')} at {e['start_local'][-5:]}"
                    for e in events]
            return (f"[emotion:neutral] I checked your calendar: you have {len(events)} {noun}{'s' if len(events) != 1 else ''} {when}. "
                    f"{self._list(listed)}. The cards list them all."), []

        # --- brief / plan
        if re.search(r"\b(brief|plan|priorit\w*|today|my day|the day|updates?|going on|happening|everything|afternoon|morning|focus|"
                     r"what should i|what's on|whats on)\b", q):
            if "get_today_brief" not in done:
                return "", [_use("get_today_brief")]
            d = done["get_today_brief"][2]
            emo = "concerned" if d.get("conflicts") else "warm"
            speech = d["spoken_summary"]
            if d.get("weather"):  # the weather goes straight after the greeting
                hello, _, rest = speech.partition(". ")
                speech = f"{hello}. {d['weather']} {rest}" if rest else f"{speech} {d['weather']}"
            if re.search(r"\bintroduce yourself\b", q):  # the first session: who Jarvis is, right after the greeting
                hello, _, rest = speech.partition(". ")
                speech = f"{hello}. {INTRODUCTION} {rest}" if rest else f"{INTRODUCTION} {speech}"
                emo = "warm"
            return f"[emotion:{emo}] {speech}", []

        how = re.search(r"\bhow are (you|things)\b|\bhow('?s| is) it going\b|\bhow are you doing\b", q)
        if how or re.search(r"\b(hello|hi|hey|good (morning|afternoon|evening))\b", q):
            fine = " I am doing well, thank you for asking." if how else ""
            return (f"[emotion:warm] Hello.{fine} I am Jarvis, your chief of staff. Ask me for your update for the day, "
                    "what needs a reply, your appointments, or to make you a schedule."), []
        return ("[emotion:neutral] I am running in offline demo mode without a language model, so I only understand a few requests. "
                "Try: brief me, what needs a reply, draft a reply to someone, what is on my calendar, or what have you learned."), []
