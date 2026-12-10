"use client";

// The conversation, as a transcript: what the owner asked, what Jarvis did (every tool call),
// what it found, and what it said. Spoken replies are always here as text too.

import { Check, ChevronRight, Download, LoaderCircle, Mic, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/panel";
import { useJarvis, type Turn } from "@/lib/jarvis";
import type { ToolCall } from "@/lib/types";
import { cn } from "@/lib/utils";
import { CardView } from "./cards";

/** How each tool reads in the timeline: while it runs, and once it has finished. */
const TOOLS: Record<string, [running: string, done: string]> = {
  get_today_brief: ["Reading today's plan", "Read today's plan"],
  plan_day: ["Building a new plan for today", "Built a new plan for today"],
  get_weather: ["Checking the weather", "Checked the weather"],
  search_inbox: ["Searching your inbox", "Searched your inbox"],
  get_thread: ["Reading the conversation", "Read the conversation"],
  get_calendar: ["Checking your calendar", "Checked your calendar"],
  draft_reply: ["Drafting a reply", "Drafted a reply"],
  get_insights: ["Looking at what I have learned", "Looked at what I have learned"],
  log_note: ["Saving a note", "Saved a note"],
  propose_action: ["Preparing an action for you to confirm", "Prepared an action for you to confirm"],
};

function ToolRow({ call }: { call: ToolCall }) {
  const [running, done] = TOOLS[call.name] ?? [`Running ${call.name}`, `Ran ${call.name}`];
  const failed = call.ok === false;
  return (
    <li className="flex flex-col gap-2">
      <details className="group">
        <summary className="flex cursor-pointer list-none items-start gap-2 rounded-md py-1 text-[0.8125rem] [&::-webkit-details-marker]:hidden">
          <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center">
            {call.running ? (
              <LoaderCircle size={14} className="animate-spin text-accent" aria-hidden />
            ) : failed ? (
              <X size={14} className="text-danger" aria-hidden />
            ) : (
              <Check size={14} className="text-ok" aria-hidden />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className="font-medium text-fg">{call.running ? running : failed ? `Could not finish: ${done.toLowerCase()}` : done}</span>
            {call.summary ? <span className="block text-fg-3">{call.summary}</span> : null}
          </span>
          <ChevronRight size={14} className="mt-0.5 shrink-0 text-fg-3 transition-transform group-open:rotate-90" aria-hidden />
        </summary>
        <div className="ml-6 mt-1 rounded-md border border-line bg-bg px-3 py-2">
          <p className="label mb-1">Tool call</p>
          <pre className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-[0.75rem] leading-relaxed text-fg-2">
            {call.name}({JSON.stringify(call.args, null, 1)})
          </pre>
        </div>
      </details>
      {call.cards ? (
        <div className="ml-6">
          <CardView cards={call.cards} />
        </div>
      ) : null}
    </li>
  );
}

/** One turn: the owner's words, or what Jarvis did (each tool call), found and said. */
export function TurnView({ turn }: { turn: Turn }) {
  if (turn.role === "user") {
    return (
      <div className="flex flex-col items-end gap-1">
        <span className="label flex items-center gap-1">
          {turn.via === "voice" ? <Mic size={11} aria-label="Spoken" role="img" /> : null}
          You
        </span>
        <p className="max-w-[88%] whitespace-pre-wrap break-words rounded-2xl rounded-tr-sm border border-line-strong bg-accent-soft px-3.5 py-2 text-sm text-fg">{turn.text}</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <span className="label !text-accent">Jarvis</span>
      {turn.tools.length ? (
        <div>
          <p className="sr-only">What I did</p>
          <ol className="flex flex-col gap-1 border-l border-line pl-3">
            {turn.tools.map((call) => (
              <ToolRow key={call.id} call={call} />
            ))}
          </ol>
        </div>
      ) : null}
      {turn.text ? (
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-fg">
          {turn.text}
          {turn.streaming ? <span aria-hidden className="ml-0.5 inline-block h-4 w-[2px] translate-y-0.5 bg-accent [animation:blink-dot_1s_steps(2)_infinite]" /> : null}
        </p>
      ) : turn.streaming && !turn.tools.length ? (
        <p className="flex items-center gap-2 text-sm text-fg-3">
          <LoaderCircle size={14} className="animate-spin" aria-hidden />
          Thinking…
        </p>
      ) : null}
      {turn.error && !turn.text.includes(turn.error) ? (
        <p role="alert" className="rounded-md border border-danger/60 bg-danger/5 px-3 py-2 text-[0.8125rem] text-fg">
          {turn.error}
        </p>
      ) : null}
    </div>
  );
}

export function Conversation({ className }: { className?: string }) {
  const turns = useJarvis((s) => s.turns);
  const muted = useJarvis((s) => s.muted);
  const send = useJarvis((s) => s.send);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);

  // Follow new text unless the owner has scrolled up to read something.
  useEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [turns]);

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", className)}>
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        // With the voice on, the reply is already being spoken; announce text only in text-only mode.
        role="log"
        aria-live={muted ? "polite" : "off"}
        aria-label="Conversation with Jarvis"
        tabIndex={0}
        className="relative min-h-0 flex-1 overflow-y-auto px-4 py-4"
      >
        {turns.length ? (
          <div className="flex flex-col gap-5">
            {turns.map((t) => (
              <TurnView key={t.id} turn={t} />
            ))}
          </div>
        ) : (
          <Empty title="Ask Jarvis anything about your day">
            <p>Everything it looks up and every action it prepares shows up here, step by step.</p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {["What needs my reply today?", "What is on my calendar?", "Draft a reply to Maria"].map((q) => (
                <Button key={q} size="sm" onClick={() => void send(q)}>
                  {q}
                </Button>
              ))}
            </div>
          </Empty>
        )}
      </div>
      {turns.length ? (
        <div className="flex items-center justify-between gap-2 border-t border-line px-4 py-2">
          <span className="text-[0.75rem] text-fg-3">Kept as text, always</span>
          <Button asChild variant="ghost" size="sm">
            <a href="/api/chat/transcript?format=txt" download="jarvis-transcript.txt">
              <Download size={14} aria-hidden />
              Export transcript
            </a>
          </Button>
        </div>
      ) : null}
    </div>
  );
}
