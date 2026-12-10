"use client";

// The "Now" side of the drawer: what is waiting for a confirmation, what Jarvis raised on its own,
// the next meeting with its prep notes, and today's plan at a glance.

import { ArrowRight, MapPin, TriangleAlert, Users } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ErrorNote, Skeleton } from "@/components/ui/panel";
import { useNow, useTz } from "@/components/shell/context";
import { duration, people, time, until } from "@/lib/format";
import { useActions, useGeneratePlan, useNotifications, usePlan, useTickPriority } from "@/lib/queries";
import type { Block, Plan } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ActionCard } from "./action-card";
import { DoneBox } from "./done-box";
import { KIND_BAR, KIND_LABEL } from "./kinds";
import { Notices } from "./notices";

function SectionHead({ id, title, children }: { id: string; title: string; children?: React.ReactNode }) {
  return (
    <header className="mb-2 flex min-h-6 items-center justify-between gap-2">
      <h2 id={id} className="label">
        {title}
      </h2>
      {children}
    </header>
  );
}

function Pending() {
  const actions = useActions("pending");
  const list = actions.data?.actions ?? [];
  return (
    <section aria-labelledby="now-pending">
      <SectionHead id="now-pending" title="Waiting for your OK">
        {list.length ? <Badge tone="accent">{list.length}</Badge> : null}
      </SectionHead>
      {actions.isError ? (
        <ErrorNote error={actions.error} retry={() => void actions.refetch()} />
      ) : actions.isPending ? (
        <Skeleton className="h-28" />
      ) : list.length ? (
        <div className="flex flex-col gap-3">
          {list.map((a) => (
            <ActionCard key={a.id} action={a} />
          ))}
        </div>
      ) : (
        <p className="rounded-lg border border-dashed border-line px-3 py-3 text-[0.8125rem] text-fg-3">Nothing is waiting. Jarvis never sends or changes anything until you confirm it here.</p>
      )}
    </section>
  );
}

function NextMeeting({ plan, now }: { plan: Plan; now: number }) {
  const tz = useTz();
  const next = plan.schedule.filter((b) => b.kind === "meeting" && new Date(b.end).getTime() > now).sort((a, b) => a.start.localeCompare(b.start))[0];
  if (!next) {
    return (
      <section aria-labelledby="now-next">
        <SectionHead id="now-next" title="Next meeting" />
        <p className="text-[0.8125rem] text-fg-3">No more meetings today.</p>
      </section>
    );
  }
  const prep = plan.prep.find((p) => p.event_id === next.event_id);
  const live = new Date(next.start).getTime() <= now;
  return (
    <section aria-labelledby="now-next">
      <SectionHead id="now-next" title="Next meeting">
        <span className={cn("font-mono text-[0.6875rem] uppercase tracking-wider", live ? "text-ok" : "text-accent")}>{live ? "Happening now" : until(next.start, now)}</span>
      </SectionHead>
      <div className="rounded-lg border border-line bg-bg-2 px-3 py-3">
        <div className="flex items-start gap-2">
          <h3 className="min-w-0 flex-1 text-sm font-semibold text-fg">{next.title}</h3>
          {next.conflict ? (
            <Badge tone="warn">
              <TriangleAlert size={11} aria-hidden /> Clash
            </Badge>
          ) : null}
        </div>
        <p className="mt-0.5 text-[0.8125rem] text-fg-2 tabular">
          {time(next.start, tz)}–{time(next.end, tz)}
        </p>
        <ul className="mt-1.5 flex flex-col gap-1 text-[0.8125rem] text-fg-2">
          {next.location ? (
            <li className="flex items-center gap-1.5">
              <MapPin size={13} className="text-fg-3" aria-hidden />
              {next.location}
            </li>
          ) : null}
          {prep?.attendees.length ? (
            <li className="flex items-center gap-1.5">
              <Users size={13} className="text-fg-3" aria-hidden />
              {people(prep.attendees, 3)}
            </li>
          ) : null}
        </ul>
        {prep?.notes.length ? (
          <div className="mt-3 border-t border-line pt-2.5">
            <p className="label mb-1.5">Prep notes</p>
            <ul className="flex flex-col gap-1.5">
              {prep.notes.map((n, i) => (
                <li key={i} className="flex gap-2 text-[0.8125rem] leading-snug text-fg-2">
                  <span aria-hidden className="mt-[0.45rem] h-1 w-1 shrink-0 rounded-full bg-accent" />
                  {n.item_id ? (
                    <Link href={`/inbox?item=${n.item_id}`} className="underline decoration-line-strong underline-offset-2 hover:text-fg hover:decoration-accent">
                      {n.text}
                    </Link>
                  ) : (
                    <span>{n.text}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </section>
  );
}

export function ScheduleList({ blocks, now, dense }: { blocks: Block[]; now: number; dense?: boolean }) {
  const tz = useTz();
  return (
    <ol className="flex flex-col">
      {blocks.map((b, i) => {
        const start = new Date(b.start).getTime();
        const end = new Date(b.end).getTime();
        const past = end <= now || b.status === "done";
        const current = start <= now && end > now;
        return (
          <li key={`${b.start}-${i}`} className={cn("flex items-stretch gap-2.5", dense ? "min-h-8" : "min-h-10", past && "opacity-55")}>
            <span className="w-11 shrink-0 pt-1.5 text-right font-mono text-[0.75rem] text-fg-3 tabular">{time(b.start, tz)}</span>
            <span aria-hidden className={cn("my-1 w-1 shrink-0 rounded-full", KIND_BAR[b.kind] ?? "bg-kind-admin")} />
            <span className="min-w-0 flex-1 py-1">
              <span className="flex items-baseline gap-2">
                <span className={cn("truncate text-[0.8125rem] text-fg", b.status === "done" && "line-through")}>{b.title}</span>
                {current ? <Badge tone="ok">Now</Badge> : null}
                {b.conflict ? <Badge tone="warn">Clash</Badge> : null}
              </span>
              {dense ? null : (
                <span className="block text-[0.75rem] text-fg-3">
                  {KIND_LABEL[b.kind] ?? b.kind} · {duration((end - start) / 60000)}
                </span>
              )}
            </span>
            {dense ? <span className="shrink-0 pt-1.5 font-mono text-[0.6875rem] uppercase tracking-wider text-fg-3">{KIND_LABEL[b.kind] ?? b.kind}</span> : null}
          </li>
        );
      })}
    </ol>
  );
}

function PlanGlance({ plan, now }: { plan: Plan; now: number }) {
  const tz = useTz();
  const { tick, can, pending } = useTickPriority();
  const upcoming = plan.schedule.filter((b) => new Date(b.end).getTime() > now);
  return (
    <section aria-labelledby="now-plan">
      <SectionHead id="now-plan" title="Today's plan">
        <Link href="/plan" className="inline-flex items-center gap-1 text-[0.8125rem] font-medium text-accent hover:underline">
          Open
          <ArrowRight size={13} aria-hidden />
        </Link>
      </SectionHead>
      <ol className="flex flex-col gap-1">
        {plan.priorities.map((p) => {
          const done = p.status === "done";
          return (
            <li key={p.rank} className="flex items-start gap-2.5 rounded-lg border border-line bg-bg-2 px-3 py-2.5">
              {can(p) ? (
                <DoneBox done={done} title={p.title} mark={p.rank} disabled={pending} onDone={() => tick(p)} className="mt-0.5" />
              ) : (
                <span aria-hidden className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border border-line font-mono text-[0.6875rem] text-fg-3">
                  {p.rank}
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className={cn("block text-sm font-medium text-fg", done && "line-through opacity-60")}>{p.title}</span>
                <span className="block text-[0.75rem] text-fg-3">
                  {duration(p.planned_minutes)}
                  {p.scheduled_start ? ` · ${time(p.scheduled_start, tz)}` : ""} · {p.why}
                </span>
              </span>
            </li>
          );
        })}
      </ol>
      {upcoming.length ? (
        <div className="mt-3">
          <p className="label mb-1">Rest of the day</p>
          <ScheduleList blocks={upcoming} now={now} dense />
        </div>
      ) : null}
    </section>
  );
}

export function NowPanel() {
  const plan = usePlan();
  const actions = useActions("pending");
  const notices = useNotifications();
  const generate = useGeneratePlan();
  const now = useNow();
  const data = plan.data?.plan;
  // The three lists answer one after another. Until all of them have, one placeholder fills the
  // panel: a list that arrived late would push everything under it down.
  if (plan.isPending || actions.isPending || notices.isPending)
    return (
      <div className="flex flex-col gap-6 p-4" aria-busy="true">
        <span className="sr-only">Loading</span>
        <Skeleton className="h-28" />
        <Skeleton className="h-24" />
        <Skeleton className="h-40" />
      </div>
    );
  return (
    <div className="flex flex-col gap-6 p-4">
      <Pending />
      <Notices />
      {plan.isError ? (
        <ErrorNote error={plan.error} retry={() => void plan.refetch()} />
      ) : data ? (
        <>
          <NextMeeting plan={data} now={now} />
          <PlanGlance plan={data} now={now} />
        </>
      ) : (
        <section aria-labelledby="now-plan">
          <SectionHead id="now-plan" title="Today's plan" />
          <p className="mb-3 text-[0.8125rem] text-fg-2">There is no plan for today yet.</p>
          <Button variant="primary" size="sm" onClick={() => generate.mutate(undefined)} disabled={generate.isPending}>
            Plan my day
          </Button>
        </section>
      )}
    </div>
  );
}
