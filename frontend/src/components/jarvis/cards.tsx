"use client";

// The things Jarvis shows next to what it says: messages, events, the brief, drafts, learned facts.

import { ArrowRight, NotebookPen, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { useNow, useTz } from "@/components/shell/context";
import { ago, CHANNEL_LABEL, dayKey, day as dayLabel, duration, time } from "@/lib/format";
import type { CalendarEvent, Cards, Fact, Forecast, Item, Plan } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ActionCard } from "./action-card";
import { SourceIcon } from "./source";
import { degrees, WeatherIcon } from "./weather";

const TIER_TONE = { vip: "accent", team: "neutral", other: "neutral" } as const;

export function ItemRow({ item, compact }: { item: Item; compact?: boolean }) {
  const now = useNow(60_000);
  return (
    <Link href={`/inbox?item=${item.id}`} className="group flex items-start gap-3 rounded-md px-2 py-2 hover:bg-accent-soft">
      <SourceIcon source={item.source} labels={item.labels} className="mt-0.5" />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="truncate text-sm font-medium text-fg">{item.sender_name || item.sender}</span>
          {item.contact_tier === "vip" ? <Badge tone={TIER_TONE.vip}>VIP</Badge> : null}
          <span className="ml-auto shrink-0 text-[0.75rem] text-fg-3 tabular">{ago(item.received_at, now)}</span>
        </span>
        <span className={cn("block text-[0.8125rem] text-fg-2", compact ? "truncate" : "line-clamp-2")}>{item.subject || item.preview}</span>
      </span>
    </Link>
  );
}

export function EventRow({ event }: { event: CalendarEvent }) {
  const tz = useTz();
  return (
    <div className="flex items-start gap-3 px-2 py-1.5">
      <span className="w-[5.5rem] shrink-0 text-[0.8125rem] text-fg-2 tabular">
        {event.all_day ? "All day" : `${time(event.start, tz)}–${time(event.end, tz)}`}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-fg">{event.title}</span>
        <span className="block truncate text-[0.75rem] text-fg-3">
          {dayLabel(event.start, tz)}
          {event.location ? ` · ${event.location}` : ""}
        </span>
      </span>
      {event.conflict ? (
        <Badge tone="warn">
          <TriangleAlert size={11} aria-hidden /> Clash
        </Badge>
      ) : null}
    </div>
  );
}

function BriefCard({ plan }: { plan: Plan }) {
  const tz = useTz();
  return (
    <div className="flex flex-col gap-2">
      <ol className="flex flex-col gap-1.5">
        {plan.priorities.map((p) => (
          <li key={p.rank} className="flex items-start gap-2.5">
            <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-line-strong font-mono text-[0.6875rem] text-accent">{p.rank}</span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm text-fg">{p.title}</span>
              <span className="block text-[0.75rem] text-fg-3">
                {duration(p.planned_minutes)}
                {p.scheduled_start ? ` · ${time(p.scheduled_start, tz)}` : ""} · {p.why}
              </span>
            </span>
          </li>
        ))}
      </ol>
      <p className="text-[0.8125rem] text-fg-2">
        {plan.reply_waiting ?? plan.reply_queue.length} to reply · {plan.schedule.filter((b) => b.kind === "meeting").length} meetings · {plan.conflicts.length} conflict{plan.conflicts.length === 1 ? "" : "s"}
      </p>
      <More href="/plan">Open the plan</More>
    </div>
  );
}

function FactRow({ fact }: { fact: Fact }) {
  return (
    <div className="flex items-start gap-2 px-2 py-1.5">
      <span className="min-w-0 flex-1 text-sm text-fg">{fact.statement}</span>
      <Badge tone={fact.status === "confirmed" ? "ok" : fact.status === "rejected" ? "neutral" : "accent"}>{fact.status === "suggested" ? "Needs review" : fact.status}</Badge>
    </div>
  );
}

function More({ href, children }: { href: string; children: string }) {
  return (
    <Link href={href} className="inline-flex items-center gap-1 self-start rounded px-2 py-1 text-[0.8125rem] font-medium text-accent hover:underline">
      {children}
      <ArrowRight size={13} aria-hidden />
    </Link>
  );
}

/** Morning, afternoon and evening side by side; the spoken answer carries the details. */
function WeatherCard({ forecast: f }: { forecast: Forecast }) {
  return (
    <div className="rounded-lg border border-line bg-bg-2 px-3 py-2">
      <p className="text-[0.8125rem] text-fg-2">
        {f.day === "today" ? "Today" : "Tomorrow"} in {f.place} · <span className="tabular">{Math.round(f.low)}–{degrees(f.high, f.unit)}</span>
      </p>
      <ul className="mt-2 grid grid-cols-3 gap-2">
        {f.parts.map((p) => (
          <li key={p.name} className="flex flex-col gap-0.5">
            <span className="label">{p.name}</span>
            <span className="flex items-center gap-1.5 text-[0.8125rem] text-fg">
              <WeatherIcon code={p.code} day={p.name !== "evening"} size={14} aria-hidden className="shrink-0 text-fg-2" />
              <span className="tabular">{degrees(p.temp, f.unit)}</span>
            </span>
            <span className="text-[0.75rem] leading-snug text-fg-3">
              {p.label}
              {p.rain_chance != null && p.rain_chance >= 30 ? `, ${p.rain_chance}% rain` : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const SHOWN = 4;

/** Renders whatever a tool attached to its result. */
export function CardView({ cards }: { cards: Cards }) {
  const tz = useTz();
  switch (cards.type) {
    case "items":
      return cards.items.length ? (
        <div className="flex flex-col">
          {cards.items.slice(0, SHOWN).map((item) => (
            <ItemRow key={item.id} item={item} compact />
          ))}
          {Math.max(cards.total ?? 0, cards.items.length) > SHOWN ? (
            <More href="/inbox">{`All ${Math.max(cards.total ?? 0, cards.items.length)} in the inbox`}</More>
          ) : null}
        </div>
      ) : null;
    case "events": {
      if (!cards.events.length) return null;
      const first = dayKey(cards.events[0]!.start, tz);
      return (
        <div className="flex flex-col">
          {cards.events.slice(0, 6).map((e) => (
            <EventRow key={e.id} event={e} />
          ))}
          {cards.events.length > 6 ? <More href={`/calendar?day=${first}`}>{`All ${cards.events.length} on the calendar`}</More> : null}
        </div>
      );
    }
    case "brief":
      return <BriefCard plan={cards.plan} />;
    case "draft":
      return (
        <div className="rounded-lg border border-line bg-bg-2">
          <div className="flex items-center gap-2 border-b border-line px-3 py-2">
            <SourceIcon source={cards.channel} />
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-fg">{cards.subject || `${CHANNEL_LABEL[cards.channel] ?? "Message"} to ${cards.to}`}</span>
            <Badge>Draft</Badge>
          </div>
          <div className="px-3 py-2">
            <p className="line-clamp-5 whitespace-pre-wrap text-[0.8125rem] leading-relaxed text-fg-2">{cards.draft}</p>
          </div>
        </div>
      );
    case "facts":
      return cards.facts.length ? (
        <div className="flex flex-col">
          {cards.facts.slice(0, 5).map((f) => (
            <FactRow key={f.id} fact={f} />
          ))}
          <More href="/insights">Review in Insights</More>
        </div>
      ) : null;
    case "note":
      return (
        <div className="flex flex-col gap-1">
          <p className="flex items-start gap-2 px-2 text-[0.8125rem] text-fg-2">
            <NotebookPen size={14} className="mt-0.5 shrink-0 text-fg-3" aria-hidden />
            {cards.text}
          </p>
          <More href="/plan#plan-notes">See your notes</More>
        </div>
      );
    case "action":
      return <ActionCard action={cards.action} />;
    case "weather":
      return <WeatherCard forecast={cards.forecast} />;
    default:
      return null;
  }
}
