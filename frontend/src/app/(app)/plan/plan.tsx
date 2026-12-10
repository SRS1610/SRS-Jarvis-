"use client";

// Today's plan in full: what matters most and why, the time-blocked day, who is waiting for a
// reply, what to know before each meeting, calendar clashes with the fix Argus proposes, and the
// end-of-day review. Ticking something off is the only change made here directly. Anything that
// touches the calendar or sends a message stays a proposal to confirm.

import { ArrowRight, CalendarClock, Check, Lightbulb, MapPin, PenLine, Plus, RefreshCw, TriangleAlert, Users, Volume2 } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { ActionCard } from "@/components/jarvis/action-card";
import { DoneBox } from "@/components/jarvis/done-box";
import { KIND_BAR, KIND_LABEL } from "@/components/jarvis/kinds";
import { SourceIcon } from "@/components/jarvis/source";
import { useAsk, useNow, useTz } from "@/components/shell/context";
import { Page } from "@/components/shell/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/field";
import { Empty, ErrorNote, Panel, Skeleton } from "@/components/ui/panel";
import { MeterList, StatRow, StatTile } from "@/components/viz/figures";
import { ApiError } from "@/lib/api";
import { dueText, duration, longDay, people, time } from "@/lib/format";
import { useArgus } from "@/lib/jarvis";
import { ImprovementCard } from "@/components/jarvis/improvements";
import { useActions, useCompletePlanItem, useFacts, useGeneratePlan, useNotes, usePlan, useReview, useSubmitReview, useTickPriority } from "@/lib/queries";
import type { Block, Plan, Review, ReviewEntry, SlipReason } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Notes, Tasks, type TasksHandle } from "./tasks";

const TRIGGER: Record<string, string> = { morning: "as your morning brief", on_demand: "on request", replan: "after a re-plan" };

const SCORES = [
  { key: "urgency", name: "Urgency" },
  { key: "importance", name: "Importance" },
  { key: "effort", name: "Quick to do" },
  { key: "energy_fit", name: "Fits your energy" },
] as const;

const REASONS: Record<SlipReason, string> = {
  underestimated: "It took longer than planned",
  interrupted: "I was interrupted",
  meetings: "Meetings ran over",
  low_energy: "Low energy",
  blocked: "Blocked by someone or something",
  deprioritized: "I chose to drop it",
  other: "Something else",
};

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// ---- first step ---------------------------------------------------------------------------------

function FirstStep({ plan }: { plan: Plan }) {
  const { ask, busy } = useAsk();
  const first = plan.first_action;
  if (!first) return null;
  const reply = first.kind === "reply" ? plan.reply_queue.find((r) => r.item_id === first.item_id) : undefined;
  return (
    <section aria-labelledby="plan-first" className="hud flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
      <Lightbulb size={18} className="shrink-0 text-accent" aria-hidden />
      <div className="min-w-0 flex-1 basis-64">
        <h2 id="plan-first" className="label">
          Suggested first step
        </h2>
        <p className="text-sm font-medium text-fg">{first.label}</p>
      </div>
      {first.kind === "resolve_conflict" ? (
        <Button asChild variant="primary" size="sm">
          <a href="#plan-clashes">
            Review the fix
            <ArrowRight size={14} aria-hidden />
          </a>
        </Button>
      ) : first.kind === "reply" && first.item_id ? (
        <>
          <Button asChild size="sm">
            <Link href={`/inbox?item=${first.item_id}`}>Open the message</Link>
          </Button>
          {reply ? (
            <Button variant="primary" size="sm" disabled={busy} onClick={() => ask(draftRequest(reply.sender_name, reply.subject))}>
              <PenLine size={14} aria-hidden />
              Draft a reply
            </Button>
          ) : null}
        </>
      ) : first.kind === "start_block" ? (
        <Button asChild size="sm">
          <a href="#plan-schedule">See the schedule</a>
        </Button>
      ) : null}
    </section>
  );
}

function draftRequest(name: string, subject: string): string {
  return subject ? `Draft a reply to ${name} about “${subject}”` : `Draft a reply to ${name}`;
}

// ---- priorities ---------------------------------------------------------------------------------

function Priorities({ plan, now, onAdd }: { plan: Plan; now: number; onAdd: () => void }) {
  const tz = useTz();
  const { tick, can, pending } = useTickPriority();
  return (
    <Panel title="Top priorities" aside={<span className="text-xs text-fg-3">Ranked by Argus, decided by you</span>}>
      {plan.priorities.length ? (
        <ol className="flex flex-col gap-2.5">
          {plan.priorities.map((p) => {
            const done = p.status === "done";
            return (
              <li key={p.rank} className="rounded-lg border border-line bg-bg-2/60 p-3.5">
                <div className="flex items-start gap-3">
                  {can(p) ? (
                    <DoneBox done={done} title={p.title} mark={p.rank} disabled={pending} onDone={() => tick(p)} className="mt-0.5" />
                  ) : (
                    <span aria-hidden className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border border-line font-mono text-[0.6875rem] text-fg-3">
                      {p.rank}
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <h3 className={cn("text-sm font-semibold text-fg", done && "line-through opacity-60")}>{p.title}</h3>
                    <p className="mt-0.5 text-[0.8125rem] text-fg-2">{p.why}</p>
                    <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-fg-3">
                      <span>{KIND_LABEL[p.kind] ?? p.kind}</span>
                      <span>{duration(p.planned_minutes)} planned</span>
                      <span>{p.scheduled_start ? `Starts ${time(p.scheduled_start, tz)}` : "Not on the schedule yet"}</span>
                      {p.due_at ? <span>{capital(dueText(p.due_at, tz, now))}</span> : null}
                    </p>
                    {p.late && !done ? (
                      <p className="mt-1.5 flex items-start gap-1.5 text-xs text-warn">
                        <TriangleAlert size={13} aria-hidden className="mt-px shrink-0" />
                        There is not enough free time before its deadline, so part of it is planned for afterwards.
                      </p>
                    ) : null}
                  </div>
                </div>
                <MeterList
                  className="mt-3 border-t border-line pt-3"
                  label={`How “${p.title}” was ranked`}
                  rows={SCORES.map((s) => ({ name: s.name, value: p.scores[s.key], figure: `${Math.round(p.scores[s.key] * 100)}%` }))}
                />
              </li>
            );
          })}
        </ol>
      ) : (
        <div className="text-sm text-fg-2">
          <p className="font-medium text-fg">Nothing to rank yet.</p>
          <p className="mt-1">Argus picks the top three from your task list and from messages that carry a deadline. Add what you need to get done, then re-plan.</p>
          <Button size="sm" className="mt-3" onClick={onAdd}>
            <Plus size={14} aria-hidden />
            Add a task
          </Button>
        </div>
      )}
    </Panel>
  );
}

// ---- schedule -----------------------------------------------------------------------------------

function Schedule({ plan, now }: { plan: Plan; now: number }) {
  const tz = useTz();
  const complete = useCompletePlanItem();
  const blocks = plan.schedule;
  /** The "now" marker sits before the first block that has not ended. */
  const nowAt = blocks.findIndex((b) => new Date(b.end).getTime() > now);
  const row = (b: Block, i: number) => {
    const start = new Date(b.start).getTime();
    const end = new Date(b.end).getTime();
    const done = b.status === "done";
    const current = start <= now && end > now;
    const planned = b.kind !== "meeting" && Boolean(b.plan_item_id);
    return (
      <li key={`${b.start}-${i}`} className={cn("flex items-stretch gap-3", (end <= now || done) && "opacity-60")}>
        <span className="tabular w-[5.5rem] shrink-0 pt-2 text-right text-xs text-fg-3">
          {time(b.start, tz)}–{time(b.end, tz)}
        </span>
        <span aria-hidden className={cn("my-1.5 w-1 shrink-0 rounded-full", KIND_BAR[b.kind] ?? "bg-kind-admin")} />
        <span className="min-w-0 flex-1 py-1.5">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className={cn("text-sm text-fg", done && "line-through")}>{b.title}</span>
            {current ? <Badge tone="ok">Now</Badge> : null}
            {b.conflict ? (
              <Badge tone="warn">
                <TriangleAlert size={11} aria-hidden /> Clash
              </Badge>
            ) : null}
            {b.late && !done && b.due_at ? (
              <Badge tone="warn">
                <TriangleAlert size={11} aria-hidden /> After its {time(b.due_at, tz)} deadline
              </Badge>
            ) : null}
          </span>
          <span className="block text-xs text-fg-3">
            {KIND_LABEL[b.kind] ?? b.kind} · {duration((end - start) / 60000)}
            {b.location ? ` · ${b.location}` : ""}
            {b.priority_rank ? ` · Priority ${b.priority_rank}` : ""}
          </span>
        </span>
        {planned && b.plan_item_id ? (
          <DoneBox done={done} title={b.title} disabled={complete.isPending} onDone={() => complete.mutate({ id: b.plan_item_id as string })} className="mt-2" />
        ) : null}
      </li>
    );
  };
  return (
    <Panel title="Schedule" id="plan-schedule" aside={<span className="text-xs text-fg-3">Tick a block when it is done</span>} className="scroll-mt-4">
      {blocks.length ? (
        <ol className="flex flex-col">
          {blocks.map((b, i) => (
            <FragmentWithNow key={`${b.start}-${i}`} show={i === nowAt} now={now}>
              {row(b, i)}
            </FragmentWithNow>
          ))}
        </ol>
      ) : (
        <p className="text-sm text-fg-3">Nothing is on the schedule today.</p>
      )}
    </Panel>
  );
}

function FragmentWithNow({ show, now, children }: { show: boolean; now: number; children: React.ReactNode }) {
  const tz = useTz();
  return (
    <>
      {show ? (
        <li className="flex items-center gap-3 py-0.5" aria-label={`Now, ${time(new Date(now).toISOString(), tz)}`}>
          <span className="tabular w-[5.5rem] shrink-0 text-right text-xs font-medium text-accent">Now {time(new Date(now).toISOString(), tz)}</span>
          <span aria-hidden className="h-px flex-1 bg-accent/60" />
        </li>
      ) : null}
      {children}
    </>
  );
}

// ---- clashes ------------------------------------------------------------------------------------

function Clashes({ plan }: { plan: Plan }) {
  const tz = useTz();
  const actions = useActions("all").data?.actions ?? [];
  if (!plan.conflicts.length) return null;
  return (
    <Panel title="Calendar clashes" id="plan-clashes" aside={<Badge tone="warn">{plan.conflicts.length}</Badge>} className="scroll-mt-4">
      <ul className="flex flex-col gap-3">
        {plan.conflicts.map((c) => {
          const fix = c.proposed_action_id ? actions.find((a) => a.id === c.proposed_action_id) : undefined;
          return (
            <li key={c.event_ids.join("-")}>
              <p className="flex items-start gap-2 text-sm text-fg">
                <TriangleAlert size={16} className="mt-0.5 shrink-0 text-warn" aria-hidden />
                <span>
                  {c.titles.map((t) => `“${t}”`).join(" and ")} overlap by {duration(c.overlap_minutes)} from {time(c.start, tz)}.
                </span>
              </p>
              <p className="mt-1 pl-6 text-[0.8125rem] text-fg-2">
                {fix ? `Argus suggests: ${c.suggestion} Nothing moves until you confirm.` : `Argus suggests: ${c.suggestion}`}
              </p>
              {fix ? <ActionCard action={fix} className="mt-3" /> : null}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

// ---- reply queue --------------------------------------------------------------------------------

function ReplyQueue({ plan, now }: { plan: Plan; now: number }) {
  const tz = useTz();
  const { ask, busy } = useAsk();
  const batches = plan.schedule.filter((b) => b.kind === "replies" || (b.kind === "comms" && /^reply batch/i.test(b.title)));
  return (
    <Panel
      title="Reply queue"
      aside={plan.reply_queue.length ? <Badge tone="accent">{Math.max(plan.reply_waiting ?? 0, plan.reply_queue.length)}</Badge> : null}
      bodyClassName="px-4 pb-2 pt-3"
    >
      {batches.length ? (
        <p className="mb-1 flex items-center gap-2 text-[0.8125rem] text-fg-2">
          <CalendarClock size={15} className="shrink-0 text-fg-3" aria-hidden />
          Batched into {batches.map((b) => time(b.start, tz)).join(" and ")}, most urgent first.
        </p>
      ) : null}
      {plan.reply_queue.length ? (
        <ul className="divide-y divide-line">
          {plan.reply_queue.map((r) => (
            <li key={r.item_id} className="flex items-start gap-3 py-2.5">
              <SourceIcon source={r.source} labels={r.labels} className="mt-0.5" />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <Link href={`/inbox?item=${r.item_id}`} className="truncate text-sm font-medium text-fg underline-offset-2 hover:underline">
                    {r.sender_name || r.sender}
                  </Link>
                  {r.contact_tier === "vip" ? <Badge tone="accent">VIP</Badge> : null}
                  {r.overdue ? <Badge tone="warn">Later than usual</Badge> : null}
                </p>
                <p className="truncate text-[0.8125rem] text-fg-2">{r.subject || r.preview}</p>
                <p className="text-xs text-fg-3">
                  Waiting {duration(r.waiting_minutes)}
                  {r.typical_reply_minutes ? ` · you usually answer in about ${duration(r.typical_reply_minutes)}` : ""}
                  {r.deadline_at ? ` · ${dueText(r.deadline_at, tz, now)}` : ""}
                </p>
              </div>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => ask(draftRequest(r.sender_name || r.sender, r.subject))} className="shrink-0">
                <PenLine size={14} aria-hidden />
                Draft
                <span className="sr-only"> a reply to {r.sender_name || r.sender}</span>
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="pb-2 text-sm text-fg-3">Nobody is waiting for a reply.</p>
      )}
      {(plan.reply_waiting ?? 0) > plan.reply_queue.length ? (
        <p className="border-t border-line py-2.5 text-[0.8125rem]">
          <Link href="/inbox" className="text-accent underline-offset-2 hover:underline">
            {plan.reply_waiting! - plan.reply_queue.length} more waiting in the inbox
          </Link>
        </p>
      ) : null}
    </Panel>
  );
}

// ---- meeting prep -------------------------------------------------------------------------------

function MeetingPrep({ plan }: { plan: Plan }) {
  const tz = useTz();
  return (
    <Panel title="Meeting prep">
      {plan.prep.length ? (
        <ul className="flex flex-col gap-4">
          {plan.prep.map((p) => {
            const block = plan.schedule.find((b) => b.event_id === p.event_id);
            return (
              <li key={p.event_id}>
                <h3 className="text-sm font-semibold text-fg">{p.title}</h3>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-fg-3">
                  <span className="tabular">
                    {time(p.start, tz)}–{time(p.end, tz)}
                  </span>
                  {p.attendees.length ? (
                    <span className="inline-flex items-center gap-1">
                      <Users size={12} aria-hidden />
                      {people(p.attendees, 3)}
                    </span>
                  ) : null}
                  {block?.location ? (
                    <span className="inline-flex items-center gap-1">
                      <MapPin size={12} aria-hidden />
                      {block.location}
                    </span>
                  ) : null}
                </p>
                {p.notes.length ? (
                  <ul className="mt-1.5 flex flex-col gap-1">
                    {p.notes.map((n, i) => (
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
                ) : (
                  <p className="mt-1 text-[0.8125rem] text-fg-3">Nothing recent from these people.</p>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-fg-3">No meetings with other people are left today.</p>
      )}
    </Panel>
  );
}

// ---- what did not fit, and what shaped the plan --------------------------------------------------

function Deferred({ plan }: { plan: Plan }) {
  if (!plan.deferred.length) return null;
  return (
    <Panel title="Not today">
      <ul className="flex flex-col gap-2">
        {plan.deferred.map((d) => (
          <li key={d.task_id ?? d.title} className="text-sm">
            <span className="text-fg">{d.title}</span>
            <span className="block text-xs text-fg-3">{d.reason}</span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function Basis({ plan }: { plan: Plan }) {
  const facts = useFacts().data?.facts ?? [];
  const used = plan.used_facts.map((key) => facts.find((f) => f.key === key)?.statement ?? key);
  const stats = plan.stats;
  return (
    <Panel title="What shaped this plan">
      <ul className="flex flex-col gap-1.5 text-[0.8125rem] text-fg-2">
        <li>Your calendar, open tasks, messages that need a reply and their deadlines.</li>
        <li>
          Deep work goes into your best focus window first; replies are batched; about {Math.round(stats.buffer_pct * 100)}% of your free time stays unplanned.
        </li>
        {used.length ? (
          used.map((statement) => (
            <li key={statement} className="flex gap-2">
              <Check size={14} className="mt-0.5 shrink-0 text-ok" aria-hidden />
              <span>Learned and confirmed by you: {statement}</span>
            </li>
          ))
        ) : (
          <li>
            No learned patterns were used. Only ones you confirm count:{" "}
            <Link href="/insights" className="font-medium text-accent underline-offset-2 hover:underline">
              review what Argus has noticed
            </Link>
            .
          </li>
        )}
      </ul>
    </Panel>
  );
}

// ---- end-of-day review --------------------------------------------------------------------------

function entryLabel(e: ReviewEntry, tz: string): string {
  return `${e.title}, ${time(e.start, tz)}–${time(e.end, tz)}`;
}

function DayReview({ now }: { now: number }) {
  const tz = useTz();
  const review = useReview();
  const submit = useSubmitReview();
  const toast = useArgus((s) => s.toast);
  const [open, setOpen] = useState(false);
  const [slips, setSlips] = useState<Record<string, SlipReason>>({});
  const data: Review | null | undefined = review.data?.review;

  if (review.isError) return <ErrorNote error={review.error} retry={() => void review.refetch()} />;
  if (review.isPending) return <Skeleton className="h-32" />;
  if (!data) return null;

  const all = [...data.done, ...data.slipped];
  const total = all.length;
  const lastEnd = all.reduce((m, e) => Math.max(m, new Date(e.end).getTime()), 0);
  const over = total > 0 && now >= lastEnd;
  const result = data.submitted;
  const editing = open || (over && !result);

  const save = () =>
    submit.mutate(
      Object.fromEntries(data.slipped.map((e) => [e.plan_item_id, slips[e.plan_item_id] ?? e.slip_reason ?? "other"])),
      {
        onSuccess: () => {
          setOpen(false);
          toast("Review saved. Tomorrow's plan will take it into account.", "ok");
        },
        onError: (e) => toast(e instanceof ApiError ? e.message : "The review could not be saved.", "danger"),
      },
    );

  return (
    <Panel
      id="review"
      title="End-of-day review"
      aside={total ? <span className="text-xs text-fg-3">{data.done.length} of {total} planned blocks done</span> : null}
    >
      {total === 0 ? (
        <p className="text-sm text-fg-3">Nothing was planned today, so there is nothing to review.</p>
      ) : (
        <div className="flex flex-col gap-4">
          {data.done.length ? (
            <div>
              <h3 className="mb-1 text-sm font-medium text-fg">Done</h3>
              <ul className="flex flex-col gap-1 text-[0.8125rem] text-fg-2">
                {data.done.map((e) => (
                  <li key={e.plan_item_id} className="flex gap-2">
                    <Check size={14} className="mt-0.5 shrink-0 text-ok" aria-hidden />
                    <span>
                      {e.title} <span className="tabular text-fg-3">{time(e.start, tz)}</span>
                      {e.actual_minutes ? <span className="text-fg-3"> · took {duration(e.actual_minutes)}</span> : null}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {result && !open ? (
            <div>
              <h3 className="mb-1 text-sm font-medium text-fg">For tomorrow</h3>
              <ul className="flex flex-col gap-1 text-[0.8125rem] text-fg-2">
                {result.adjustments.map((a) => (
                  <li key={a} className="flex gap-2">
                    <span aria-hidden className="mt-[0.45rem] h-1 w-1 shrink-0 rounded-full bg-accent" />
                    <span>{a}</span>
                  </li>
                ))}
              </ul>
              {Object.keys(result.slip_counts).length ? (
                <p className="mt-2 text-xs text-fg-3">
                  Slipped: {Object.entries(result.slip_counts).map(([reason, n]) => `${n} × ${(REASONS[reason as SlipReason] ?? reason).toLowerCase()}`).join(", ")}. Reviewed {time(result.submitted_at, tz)}.
                </p>
              ) : (
                <p className="mt-2 text-xs text-fg-3">Reviewed {time(result.submitted_at, tz)}.</p>
              )}
              {data.slipped.length ? (
                <Button size="sm" variant="ghost" className="-ml-3 mt-1" onClick={() => setOpen(true)}>
                  Change the reasons
                </Button>
              ) : null}
              {data.improvements?.length ? (
                <div className="mt-3">
                  <h3 className="mb-1.5 text-sm font-medium text-fg">Worth trying, from your last two weeks</h3>
                  <ul className="grid gap-2 @3xl:grid-cols-2">
                    {data.improvements.map((i) => (
                      <ImprovementCard key={i.key} item={i} compact />
                    ))}
                  </ul>
                  <Link href="/insights#improvements" className="mt-2 inline-block text-[0.8125rem] text-accent underline-offset-2 hover:underline">
                    The numbers behind these are on Insights
                  </Link>
                </div>
              ) : null}
            </div>
          ) : editing ? (
            data.slipped.length ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  save();
                }}
              >
                <h3 className="text-sm font-medium text-fg">Not done: what got in the way?</h3>
                <p className="mb-2 text-[0.8125rem] text-fg-3">Your answers adjust tomorrow&rsquo;s plan. They only become a lasting pattern if you confirm it on the Insights page.</p>
                <ul className="flex flex-col gap-2">
                  {data.slipped.map((e) => (
                    <li key={e.plan_item_id} className="grid items-center gap-x-3 gap-y-1 @2xl:grid-cols-[minmax(0,1fr)_17rem]">
                      <label htmlFor={`slip-${e.plan_item_id}`} className="min-w-0 text-sm text-fg">
                        {e.title} <span className="tabular text-xs text-fg-3">{time(e.start, tz)}–{time(e.end, tz)}</span>
                      </label>
                      <Select
                        id={`slip-${e.plan_item_id}`}
                        aria-label={`Why “${entryLabel(e, tz)}” was not done`}
                        value={slips[e.plan_item_id] ?? e.slip_reason ?? "other"}
                        onChange={(ev) => setSlips((s) => ({ ...s, [e.plan_item_id]: ev.target.value as SlipReason }))}
                        className="h-9"
                      >
                        {data.reasons.map((r) => (
                          <option key={r} value={r}>
                            {REASONS[r] ?? r}
                          </option>
                        ))}
                      </Select>
                    </li>
                  ))}
                </ul>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Button type="submit" variant="primary" size="sm" disabled={submit.isPending}>
                    {submit.isPending ? "Saving…" : "Save the review"}
                  </Button>
                  {open ? (
                    <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
                      Not now
                    </Button>
                  ) : null}
                </div>
              </form>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <p className="text-sm text-fg-2">Everything planned is done.</p>
                <Button variant="primary" size="sm" disabled={submit.isPending} onClick={save}>
                  Close the day
                </Button>
              </div>
            )
          ) : (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <p className="min-w-0 flex-1 basis-72 text-sm text-fg-2">
                Your last planned block ends at {time(new Date(lastEnd).toISOString(), tz)}. After that, Argus asks what was done, what slipped and why, and proposes changes for tomorrow.
              </p>
              <Button size="sm" onClick={() => setOpen(true)}>
                Review early
              </Button>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

// ---- page ---------------------------------------------------------------------------------------

export function PlanScreen() {
  const tz = useTz();
  const now = useNow();
  const plan = usePlan();
  const generate = useGeneratePlan();
  const toast = useArgus((s) => s.toast);
  const { ask, busy } = useAsk();
  const tasks = useRef<TasksHandle>(null);
  const hasNotes = Boolean(useNotes().data?.notes.length);
  const data = plan.data?.plan;
  const addTask = () => tasks.current?.add();

  const replan = () =>
    generate.mutate(undefined, {
      onSuccess: () => toast(data ? "Plan rebuilt from now. Finished blocks were kept." : "Today's plan is ready.", "ok"),
      onError: (e) => toast(e instanceof ApiError ? e.message : "The plan could not be rebuilt.", "danger"),
    });

  const description = data
    ? `${longDay(`${data.day}T12:00:00Z`, "UTC")} · built ${time(data.generated_at, tz)}${TRIGGER[data.trigger] ? ` ${TRIGGER[data.trigger]}` : ""}`
    : "Your day, planned around your meetings and your best hours.";

  return (
    <Page
      title="Plan"
      description={description}
      actions={
        data ? (
          <>
            <Button size="sm" onClick={addTask}>
              <Plus size={15} aria-hidden />
              Add a task
            </Button>
            <Button size="sm" disabled={busy} onClick={() => ask("Brief me")}>
              <Volume2 size={15} aria-hidden />
              Brief me
            </Button>
            <Button size="sm" disabled={generate.isPending} onClick={replan}>
              <RefreshCw size={15} aria-hidden className={cn(generate.isPending && "animate-spin")} />
              {generate.isPending ? "Re-planning…" : "Re-plan from now"}
            </Button>
          </>
        ) : null
      }
    >
      {plan.isError ? (
        <ErrorNote error={plan.error} retry={() => void plan.refetch()} />
      ) : plan.isPending ? (
        <div className="grid gap-4 @2xl:grid-cols-2">
          <Skeleton className="h-20 @2xl:col-span-2" />
          <Skeleton className="h-96" />
          <Skeleton className="h-96" />
        </div>
      ) : data ? (
        <>
          <FirstStep plan={data} />
          <Figures plan={data} />
          <div className="grid items-start gap-4 @2xl:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-4">
              <Priorities plan={data} now={now} onAdd={addTask} />
              <Clashes plan={data} />
            </div>
            <div className="flex min-w-0 flex-col gap-4">
              <Schedule plan={data} now={now} />
              <Deferred plan={data} />
            </div>
          </div>
          <div className="grid items-start gap-4 @2xl:grid-cols-2">
            <ReplyQueue plan={data} now={now} />
            <MeetingPrep plan={data} />
          </div>
          <div className="grid items-start gap-4 @2xl:grid-cols-2">
            <Tasks ref={tasks} plan={data} onReplan={replan} replanning={generate.isPending} className={cn(!hasNotes && "@2xl:col-span-2")} />
            <Notes />
          </div>
          <DayReview now={now} />
          <Basis plan={data} />
        </>
      ) : (
        <div className="hud">
          <Empty title="No plan for today yet" icon={<CalendarClock size={28} aria-hidden />}>
            <p>Argus builds one each morning. You can also ask for it now.</p>
            <Button variant="primary" className="mt-4" disabled={generate.isPending} onClick={replan}>
              {generate.isPending ? "Planning…" : "Plan my day"}
            </Button>
          </Empty>
        </div>
      )}
    </Page>
  );
}

function Figures({ plan }: { plan: Plan }) {
  const tz = useTz();
  const s = plan.stats;
  const meetings = plan.schedule.filter((b) => b.kind === "meeting").length;
  const blocks = plan.schedule.filter((b) => b.kind !== "meeting").length;
  return (
    <StatRow label="Today in numbers">
      <StatTile label="In meetings" value={duration(s.meeting_minutes)} note={`${meetings} meeting${meetings === 1 ? "" : "s"}`} />
      <StatTile label="Planned work" value={duration(s.scheduled_minutes)} note={`${blocks} block${blocks === 1 ? "" : "s"}`} />
      <StatTile label="Left unplanned" value={`${Math.round(s.buffer_pct * 100)}%`} note={`${duration(s.buffer_minutes)} of buffer`} />
      <StatTile
        label="Best focus window"
        value={s.focus_window ? `${time(s.focus_window[0], tz)}–${time(s.focus_window[1], tz)}` : "Not set"}
        note="Deep work goes here first"
      />
    </StatRow>
  );
}
