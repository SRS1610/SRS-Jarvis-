"use client";

// The calendar: a week (or one day) as a time grid, with today's planned blocks drawn beside the
// meetings. It is read-only. Changes are proposed by Jarvis and wait for a Confirm.

import { CalendarX2, ChevronLeft, ChevronRight, MapPin, TriangleAlert, Users } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { ActionCard } from "@/components/jarvis/action-card";
import { KIND_LABEL } from "@/components/jarvis/kinds";
import { useAsk, useIsDesktop, useNow, useSession, useTz } from "@/components/shell/context";
import { Page } from "@/components/shell/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { ErrorNote, Skeleton } from "@/components/ui/panel";
import { addDays, dayKey, duration, longDay, minuteOfDay, time } from "@/lib/format";
import { useActions, useCalendar, usePlan } from "@/lib/queries";
import type { Attendee, Block, CalendarEvent, Conflict } from "@/lib/types";
import { cn } from "@/lib/utils";

const HOUR = 56; // pixels per hour
/** Every entry is a button or a link, so none is drawn smaller than a 24 px target (WCAG 2.5.8). */
const MIN_HEIGHT = 24;
/** The minutes that height stands for, plus the 2 px gap under each entry. A shorter entry is laid out as this long. */
const MIN_MINUTES = Math.ceil(((MIN_HEIGHT + 2) / HOUR) * 60);
const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const weekdayOf = (key: string) => (new Date(`${key}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
const noon = (key: string) => new Date(`${key}T12:00:00Z`);
const dayNumber = (key: string) => Number(key.slice(8));
const monthName = (key: string) => new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" }).format(noon(key));

function rangeLabel(first: string, last: string): string {
  const month = (key: string, year = false) => new Intl.DateTimeFormat("en-GB", { month: "long", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" }).format(noon(key));
  if (first === last) return new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(noon(first));
  if (first.slice(0, 7) === last.slice(0, 7)) return `${dayNumber(first)}–${dayNumber(last)} ${month(last, true)}`;
  return `${dayNumber(first)} ${month(first, first.slice(0, 4) !== last.slice(0, 4))} – ${dayNumber(last)} ${month(last, true)}`;
}

// ---- layout -------------------------------------------------------------------------------------

/** Something drawn in a day column: a calendar event, or a block Jarvis planned. */
interface Entry {
  id: string;
  title: string;
  start: number; // minutes since midnight
  end: number;
  event?: CalendarEvent;
  block?: Block;
}

interface Placed extends Entry {
  col: number;
  cols: number;
}

/** Entries that overlap share the column's width side by side. */
function place(entries: Entry[]): Placed[] {
  const sorted = [...entries].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Placed[] = [];
  let cluster: Placed[] = [];
  let clusterEnd = -1;
  const flush = () => {
    const cols = Math.max(...cluster.map((c) => c.col)) + 1;
    for (const c of cluster) out.push({ ...c, cols });
    cluster = [];
  };
  for (const entry of sorted) {
    if (cluster.length && entry.start >= clusterEnd) flush();
    const taken = cluster.filter((c) => c.end > entry.start).map((c) => c.col);
    let col = 0;
    while (taken.includes(col)) col += 1;
    cluster.push({ ...entry, col, cols: 1 });
    clusterEnd = Math.max(cluster.length === 1 ? -1 : clusterEnd, entry.end);
  }
  if (cluster.length) flush();
  return out;
}

const RESPONSE: Record<string, string> = { accepted: "Accepted", declined: "Declined", tentative: "Maybe", needsAction: "No answer yet" };

// ---- pieces -------------------------------------------------------------------------------------

function EventChip({ entry, height, dayLabel, onOpen }: { entry: Placed; height: number; dayLabel: string; onOpen: (e: CalendarEvent) => void }) {
  const tz = useTz();
  const ev = entry.event!;
  const declined = ev.response_status === "declined";
  const unanswered = ev.response_status === "needsAction";
  const span = `${time(ev.start, tz)} to ${time(ev.end, tz)}`;
  const tight = height < 32;
  return (
    <button
      type="button"
      onClick={() => onOpen(ev)}
      aria-haspopup="dialog"
      className={cn(
        "relative z-[1] flex h-full w-full flex-col overflow-hidden rounded-md border bg-panel-2 px-1.5 text-left hover:brightness-125",
        tight ? "justify-center" : "py-1",
        ev.conflict ? "border-warn border-l-[3px] border-l-warn" : "border-line border-l-[3px] border-l-kind-meeting",
        unanswered && "border-dashed",
        declined && "opacity-55",
      )}
    >
      <span className={cn("flex items-center gap-1 font-medium text-fg", tight ? "text-[0.6875rem] leading-none" : "text-[0.75rem] leading-tight", declined && "line-through")}>
        {ev.conflict ? <TriangleAlert size={11} className="shrink-0 text-warn" aria-hidden /> : null}
        <span className={cn("min-w-0", tight || height < 62 ? "truncate" : "line-clamp-2")}>{ev.title}</span>
      </span>
      {height >= 46 && entry.cols === 1 ? (
        <span aria-hidden className="mt-0.5 truncate text-[0.6875rem] text-fg-2 tabular">
          {time(ev.start, tz)}–{time(ev.end, tz)}
        </span>
      ) : null}
      {/* The name a screen reader hears starts with the title that is shown, then says the rest in words. */}
      <span className="sr-only">
        on {dayLabel}, {span}
        {ev.location ? `, ${ev.location}` : ""}
        {ev.conflict ? ", clashes with another event" : ""}
        {declined ? ", declined" : ""}
        {unanswered ? ", you have not answered" : ""}
      </span>
    </button>
  );
}

const BLOCK_BAR: Record<string, string> = { deep: "border-l-kind-deep", admin: "border-l-kind-admin", comms: "border-l-kind-admin", replies: "border-l-kind-replies" };

function BlockChip({ entry, height, dayLabel }: { entry: Placed; height: number; dayLabel: string }) {
  const tz = useTz();
  const b = entry.block!;
  const kind = KIND_LABEL[b.kind] ?? b.kind;
  const done = b.status === "done";
  const tight = height < 36;
  return (
    <Link
      href="/plan"
      className={cn(
        "flex h-full w-full overflow-hidden rounded-md border border-dashed border-line-strong border-l-[3px] bg-bg/70 px-1.5 hover:bg-accent-soft",
        tight ? "items-center gap-1.5" : "flex-col py-1",
        BLOCK_BAR[b.kind] ?? "border-l-kind-admin",
        done && "opacity-55",
      )}
    >
      <span className="shrink-0 font-mono text-[0.625rem] uppercase leading-none tracking-wider text-fg-3">{kind}</span>
      <span className="sr-only">block:</span>
      <span className={cn("truncate text-fg-2", tight ? "text-[0.6875rem] leading-none" : "mt-0.5 text-[0.75rem] leading-tight", done && "line-through")}>{b.title}</span>
      <span className="sr-only">
        planned for {dayLabel}, {time(b.start, tz)} to {time(b.end, tz)}
        {done ? ", done" : ""}
      </span>
    </Link>
  );
}

interface GridProps {
  days: string[];
  today: string;
  selected: string;
  events: CalendarEvent[];
  blocks: Block[];
  now: number;
  from: number; // first hour shown
  to: number; // last hour shown (exclusive)
  onOpen: (e: CalendarEvent) => void;
  dayHref: (key: string) => string;
}

function Grid({ days, today, selected, events, blocks, now, from, to, onOpen, dayHref }: GridProps) {
  const tz = useTz();
  const hours = Array.from({ length: to - from }, (_, i) => from + i);
  const height = (to - from) * HOUR;
  const single = days.length === 1;
  const y = (minute: number) => ((Math.min(Math.max(minute, from * 60), to * 60) - from * 60) / 60) * HOUR;
  const nowMinute = minuteOfDay(new Date(now).toISOString(), tz);
  const allDay = events.filter((e) => e.all_day);

  const columns = days.map((key) => {
    const entries: Entry[] = events
      .filter((e) => !e.all_day && dayKey(e.start, tz) === key)
      .map((e) => {
        const start = minuteOfDay(e.start, tz);
        const end = dayKey(e.end, tz) === key ? minuteOfDay(e.end, tz) : 24 * 60;
        return { id: e.id, title: e.title, start, end: Math.max(end, start + MIN_MINUTES), event: e };
      });
    if (key === today) {
      for (const [i, b] of blocks.entries()) {
        const start = minuteOfDay(b.start, tz);
        entries.push({ id: `block-${i}`, title: b.title, start, end: Math.max(minuteOfDay(b.end, tz), start + MIN_MINUTES), block: b });
      }
    }
    return { key, placed: place(entries), whole: allDay.filter((e) => dayKey(e.start, tz) <= key && key < dayKey(e.end, tz)) };
  });

  return (
    <div className={cn("grid", single ? "min-w-0" : "min-w-[44rem]")} style={{ gridTemplateColumns: `3rem repeat(${days.length}, minmax(0, 1fr))` }}>
      {/* day headers */}
      <div className="sticky top-0 z-20 border-b border-line bg-panel" />
      {columns.map(({ key, whole }) => {
        const isToday = key === today;
        return (
          <div key={key} className={cn("sticky top-0 z-20 border-b border-l border-line bg-panel px-2 py-2", key === selected && !single && "bg-panel-2")}>
            <Link href={dayHref(key)} replace scroll={false} className="group inline-flex items-center gap-2 rounded">
              <span className="font-mono text-[0.6875rem] uppercase tracking-wider text-fg-3 group-hover:text-fg">{DAY_NAMES[weekdayOf(key)]}</span>
              <span className={cn("inline-flex h-7 min-w-7 items-center justify-center rounded-full px-1 text-sm font-semibold tabular", isToday ? "bg-accent text-accent-ink" : "text-fg")}>{dayNumber(key)}</span>
              {/* What is shown ("Thu 10") starts the name; the rest completes it for a screen reader. */}
              <span className="sr-only">
                {monthName(key)}
                {isToday ? ", today" : ""}: open the day
              </span>
            </Link>
            {whole.map((e) => (
              <button key={e.id} type="button" onClick={() => onOpen(e)} aria-haspopup="dialog" className="mt-1 block min-h-6 w-full truncate rounded border border-line bg-panel-2 px-1.5 py-0.5 text-left text-[0.75rem] text-fg">
                <span className="sr-only">All day: </span>
                {e.title}
              </button>
            ))}
          </div>
        );
      })}

      {/* hours */}
      <div aria-hidden className="relative" style={{ height }}>
        {hours.map((h) => (
          <span key={h} className="absolute right-2 -translate-y-1/2 font-mono text-[0.6875rem] text-fg-3 tabular" style={{ top: (h - from) * HOUR }}>
            {h === from ? "" : `${String(h).padStart(2, "0")}:00`}
          </span>
        ))}
      </div>

      {/* day columns */}
      {columns.map(({ key, placed }) => {
        const label = longDay(noon(key).toISOString(), "UTC");
        const count = placed.filter((p) => p.event).length;
        return (
          <section
            key={key}
            aria-label={`${label}, ${count} event${count === 1 ? "" : "s"}`}
            className={cn("relative border-l border-line", key === today && "bg-accent-soft/40")}
            style={{ height, backgroundImage: "linear-gradient(to bottom, var(--line) 1px, transparent 1px)", backgroundSize: `100% ${HOUR}px` }}
          >
            <ul>
              {placed.map((p) => {
                const top = y(p.start);
                const h = Math.max(y(p.end) - top - 2, MIN_HEIGHT);
                // Side by side where there is room. In a narrow week column, overlapping entries
                // are layered instead, each one indented, so their titles stay readable.
                const layered = !single && p.cols > 1;
                const left = layered ? p.col * Math.min(40, 80 / p.cols) : (p.col / p.cols) * 100;
                const width = layered ? 100 - left : 100 / p.cols;
                return (
                  <li
                    key={p.id}
                    className={cn("absolute px-0.5", layered && p.col > 0 && "[&>*]:shadow-[0_0_0_2px_var(--panel)]")}
                    style={{ top: top + 1, height: h, left: `${left}%`, width: `${width}%`, zIndex: layered ? p.col + 1 : undefined }}
                  >
                    {p.event ? <EventChip entry={p} height={h} dayLabel={label} onOpen={onOpen} /> : <BlockChip entry={p} height={h} dayLabel={label} />}
                  </li>
                );
              })}
            </ul>
            {key === today && nowMinute >= from * 60 && nowMinute <= to * 60 ? (
              <div aria-hidden className="pointer-events-none absolute inset-x-0 z-10 flex items-center" style={{ top: y(nowMinute) }}>
                <span className="-ml-1 h-2 w-2 rounded-full bg-danger" />
                <span className="h-px flex-1 bg-danger" />
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

function Person({ a }: { a: Attendee }) {
  return (
    <li className="flex items-baseline justify-between gap-3 py-1">
      <span className="min-w-0 truncate text-sm text-fg">{a.name || a.email}</span>
      <span className={cn("shrink-0 text-[0.75rem]", a.response === "accepted" ? "text-ok" : a.response === "declined" ? "text-danger" : "text-fg-3")}>{RESPONSE[a.response] ?? a.response}</span>
    </li>
  );
}

function EventDialog({ event, conflict, onClose }: { event: CalendarEvent; conflict: Conflict | undefined; onClose: () => void }) {
  const tz = useTz();
  const { owner } = useSession();
  const jarvis = useAsk();
  const busy = jarvis.busy;
  const actions = useActions("all").data?.actions ?? [];
  const fix = conflict?.proposed_action_id ? actions.find((a) => a.id === conflict.proposed_action_id) : undefined;
  const others = event.attendees.filter((a) => a.email !== owner.email);
  const minutes = (new Date(event.end).getTime() - new Date(event.start).getTime()) / 60000;
  const ask = (text: string) => {
    onClose();
    jarvis.ask(text);
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={event.title}
        description={event.all_day ? `${longDay(event.start, tz)} · all day` : `${longDay(event.start, tz)} · ${time(event.start, tz)}–${time(event.end, tz)} · ${duration(minutes)}`}
      >
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-1.5">
            {event.response_status === "accepted" ? <Badge tone="ok">You accepted</Badge> : null}
            {event.response_status === "declined" ? <Badge tone="danger">You declined</Badge> : null}
            {event.response_status === "tentative" ? <Badge>You said maybe</Badge> : null}
            {event.response_status === "needsAction" ? <Badge tone="warn">Not answered yet</Badge> : null}
            {event.is_organizer ? <Badge>You organise this</Badge> : null}
            {event.conflict ? (
              <Badge tone="warn">
                <TriangleAlert size={11} aria-hidden /> Clash
              </Badge>
            ) : null}
          </div>
          {event.location ? (
            <p className="flex items-center gap-2 text-sm text-fg-2">
              <MapPin size={15} className="text-fg-3" aria-hidden />
              {event.location}
            </p>
          ) : null}
          {others.length ? (
            <div>
              <p className="mb-1 flex items-center gap-2 text-sm text-fg-2">
                <Users size={15} className="text-fg-3" aria-hidden />
                {others.length} other{others.length === 1 ? "" : "s"}
                {event.is_organizer ? "" : ` · organised by ${event.attendees.find((a) => a.email === event.organizer)?.name || event.organizer}`}
              </p>
              <ul className="divide-y divide-line rounded-md border border-line px-3">
                {others.map((a) => (
                  <Person key={a.email} a={a} />
                ))}
              </ul>
            </div>
          ) : null}
          {conflict ? (
            <div className="rounded-lg border border-warn/50 bg-warn/5 px-3 py-3">
              <p className="text-sm text-fg">
                Overlaps {conflict.titles.filter((t) => t !== event.title).map((t) => `“${t}”`).join(" and ") || "another event"} by {duration(conflict.overlap_minutes)}.
              </p>
              <p className="mt-1 text-[0.8125rem] text-fg-2">Jarvis suggests: {conflict.suggestion} It stays a suggestion until you confirm it.</p>
              {fix ? <ActionCard action={fix} className="mt-3" /> : null}
            </div>
          ) : null}
          <p className="text-[0.8125rem] text-fg-3">Jarvis can only propose a change to an event. Nothing is moved, declined or answered until you confirm it.</p>
        </div>
        <DialogFooter>
          {event.response_status !== "declined" && !event.all_day ? (
            <Button onClick={() => ask(`Decline the ${event.title}`)} disabled={busy}>
              <CalendarX2 size={15} aria-hidden />
              Ask Jarvis to decline
            </Button>
          ) : null}
          <Button variant="primary" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const LEGEND = [
  { label: "Meeting", bar: "bg-kind-meeting" },
  { label: "Focus", bar: "bg-kind-deep" },
  { label: "Admin", bar: "bg-kind-admin" },
  { label: "Replies", bar: "bg-kind-replies" },
];

// ---- page ---------------------------------------------------------------------------------------

export function Calendar() {
  const tz = useTz();
  const { owner } = useSession();
  const params = useSearchParams();
  const router = useRouter();
  const desktop = useIsDesktop();
  const now = useNow();
  const today = dayKey(new Date(now), tz);
  const rawDay = params.get("day") ?? "";
  const selected = /^\d{4}-\d{2}-\d{2}$/.test(rawDay) && !Number.isNaN(noon(rawDay).getTime()) ? rawDay : today;
  const rawView = params.get("view");
  // A week needs room: phones and narrow windows start on the day.
  const view: "week" | "day" = rawView === "week" || rawView === "day" ? rawView : desktop ? "week" : "day";
  const first = view === "week" ? addDays(selected, -weekdayOf(selected)) : selected;
  const days = useMemo(() => Array.from({ length: view === "week" ? 7 : 1 }, (_, i) => addDays(first, i)), [first, view]);
  const last = days[days.length - 1] ?? first;
  const calendar = useCalendar(first, last);
  const plan = usePlan().data?.plan ?? null;
  const [open, setOpen] = useState<CalendarEvent | null>(null);

  const events = useMemo(() => calendar.data?.events ?? [], [calendar.data]);
  const blocks = useMemo(() => (plan && plan.day === today ? plan.schedule.filter((b) => b.kind !== "meeting") : []), [plan, today]);
  const { from, to } = useMemo(() => {
    const starts = [Number(owner.prefs.working_hours.start.slice(0, 2)) * 60];
    const ends = [Number(owner.prefs.working_hours.end.slice(0, 2)) * 60 + Number(owner.prefs.working_hours.end.slice(3, 5))];
    for (const e of events) {
      if (e.all_day) continue;
      starts.push(minuteOfDay(e.start, tz));
      ends.push(dayKey(e.end, tz) === dayKey(e.start, tz) ? minuteOfDay(e.end, tz) : 24 * 60);
    }
    for (const b of blocks) {
      starts.push(minuteOfDay(b.start, tz));
      ends.push(minuteOfDay(b.end, tz));
    }
    return { from: Math.max(0, Math.floor(Math.min(...starts) / 60) - 1), to: Math.min(24, Math.ceil(Math.max(...ends) / 60) + 1) };
  }, [events, blocks, owner.prefs.working_hours, tz]);

  const href = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    const query = next.toString();
    return query ? `/calendar?${query}` : "/calendar";
  };
  const go = (patch: Record<string, string | null>) => router.replace(href(patch), { scroll: false });
  const step = view === "week" ? 7 : 1;
  const clashes = events.filter((e) => e.conflict).length;
  const conflictOf = (e: CalendarEvent) => plan?.conflicts.find((c) => c.event_ids.includes(e.id));

  return (
    <Page
      title="Calendar"
      description={
        <>
          <span className="text-fg">{rangeLabel(first, last)}</span>
          {clashes ? <span className="text-warn"> · {clashes} events clash</span> : null}
        </>
      }
      fill
      actions={
        <>
          <div role="group" aria-label="Move through the calendar" className="flex items-center gap-1">
            <Button size="icon" variant="ghost" aria-label={view === "week" ? "Previous week" : "Previous day"} onClick={() => go({ day: addDays(selected, -step) })}>
              <ChevronLeft size={18} aria-hidden />
            </Button>
            <Button onClick={() => go({ day: null })} disabled={selected === today}>
              Today
            </Button>
            <Button size="icon" variant="ghost" aria-label={view === "week" ? "Next week" : "Next day"} onClick={() => go({ day: addDays(selected, step) })}>
              <ChevronRight size={18} aria-hidden />
            </Button>
          </div>
          <div role="group" aria-label="How much to show" className="flex rounded-md border border-line p-0.5">
            {(["week", "day"] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => go({ view: v })}
                className={cn("h-8 rounded px-3 text-[0.8125rem] font-medium capitalize", view === v ? "bg-accent text-accent-ink" : "text-fg-2 hover:text-fg")}
              >
                {v}
              </button>
            ))}
          </div>
        </>
      }
    >
      <ul aria-label="What the colours mean" className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 text-[0.75rem] text-fg-2">
        {LEGEND.map((l) => (
          <li key={l.label} className="flex items-center gap-1.5">
            <span aria-hidden className={cn("h-3 w-1 rounded-full", l.bar)} />
            {l.label}
          </li>
        ))}
        <li className="flex items-center gap-1.5">
          <span aria-hidden className="h-3 w-3 rounded-sm border border-dashed border-line-strong" />
          Planned by Jarvis
        </li>
        <li className="flex items-center gap-1.5">
          <TriangleAlert size={12} className="text-warn" aria-hidden />
          Clash
        </li>
      </ul>

      <div className="hud flex min-h-0 flex-1 flex-col">
        {calendar.isError ? (
          <div className="p-4">
            <ErrorNote error={calendar.error} retry={() => void calendar.refetch()} />
          </div>
        ) : calendar.isPending ? (
          <div className="grid flex-1 grid-cols-7 gap-2 p-4" role="status" aria-label="Loading the calendar">
            {days.map((d) => (
              <Skeleton key={d} className="h-64" />
            ))}
          </div>
        ) : (
          <div className="relative min-h-0 flex-1 overflow-auto rounded-[inherit] max-lg:pb-20">
            <Grid days={days} today={today} selected={selected} events={events} blocks={blocks} now={now} from={from} to={to} onOpen={setOpen} dayHref={(key) => href({ day: key === today ? null : key, view: "day" })} />
          </div>
        )}
      </div>
      {/* On a phone the grid needs this line's height; every event's own dialog says the same. */}
      <p className="shrink-0 text-[0.8125rem] text-fg-3 max-lg:hidden">Jarvis reads your calendar. Moving, creating or declining an event is always a proposal you confirm first.</p>

      {open ? <EventDialog event={open} conflict={conflictOf(open)} onClose={() => setOpen(null)} /> : null}
    </Page>
  );
}
