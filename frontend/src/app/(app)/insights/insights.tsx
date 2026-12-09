"use client";

// How the owner's days are going, and what Jarvis has noticed about how they work. Every learned
// pattern is shown with its evidence and does nothing until the owner accepts it. Patterns come
// from timing and completion signals only, never from what messages say.

import { Check, Pencil, Play, RotateCcw, ShieldCheck, Sparkles, Square, Trash2, X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent, type ReactNode } from "react";
import { useNow } from "@/components/shell/context";
import { Page, Section } from "@/components/shell/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { ErrorNote, Skeleton } from "@/components/ui/panel";
import { StatRow, StatTile, type Delta } from "@/components/viz/figures";
import { mean } from "@/components/viz/scale";
import { TrendChart } from "@/components/viz/trend-chart";
import { api, ApiError } from "@/lib/api";
import { duration, keyDate, keyDay } from "@/lib/format";
import { useJarvis } from "@/lib/jarvis";
import { keys, useDecideFact, useDeleteFact, useFacts, useFocus, useMetrics, useSimple } from "@/lib/queries";
import type { Fact, MetricDay } from "@/lib/types";
import { cn } from "@/lib/utils";

const RANGES = [14, 30, 90] as const;
const MINUTE_STEPS = [15, 30, 60, 120, 240, 480, 720, 1440];
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

const percent = (v: number) => `${Math.round(v * 100)}%`;
/** Axis text for minutes: "30 min" below an hour, then hours ("1 h", "1.5 h"), so one axis never mixes "90 min" with "2 h". */
const minutesTick = (v: number) => (v === 0 ? "0" : v < 60 ? `${v} min` : `${+(v / 60).toFixed(1)} h`);

/** What accepting a pattern changes in the plan, in the planner's own terms. */
function effect(key: string): string {
  if (key === "focus_window") return "Deep work is scheduled in this window first.";
  if (key.startsWith("duration_multiplier.")) return "Blocks for these tasks are sized by this factor instead of your raw estimate.";
  if (key.startsWith("reply_expectation.")) return "A message that waits more than twice this long is flagged as later than usual.";
  if (key === "admin_batch") return "The two reply batches of the day are placed at these times.";
  if (key === "meeting_buffer") return "This buffer is kept free after each meeting, and heavy meeting days get a lighter plan.";
  if (key === "light_meeting_day") return "On this weekday, deep work counts as a good fit all day, not only in the focus window.";
  return "It is taken into account when the day is planned.";
}

// ---- figures ------------------------------------------------------------------------------------

function change(values: number[], want: "up" | "down", flat: number, describe: (diff: number) => string): Delta | null {
  const half = Math.floor(values.length / 2);
  if (half < 2) return null;
  const recent = mean(values.slice(-half));
  const earlier = mean(values.slice(-2 * half, -half));
  if (recent === null || earlier === null) return null;
  const diff = recent - earlier;
  if (Math.abs(diff) < flat) return { direction: "flat", good: null, text: `Level with the ${half} days before` };
  const direction = diff > 0 ? "up" : "down";
  return { direction, good: direction === want, text: `${direction === "up" ? "Up" : "Down"} ${describe(Math.abs(diff))} on the ${half} days before` };
}

function series(trend: MetricDay[], key: Exclude<keyof MetricDay, "day">): number[] {
  return trend.map((d) => d[key]).filter((v): v is number => v !== null);
}

function Figures({ trend, stale }: { trend: MetricDay[]; stale: boolean }) {
  const adherence = series(trend, "plan_adherence");
  const priorities = series(trend, "priorities_completed");
  const latency = series(trend, "reply_latency_minutes");
  const deep = series(trend, "deep_work_minutes");
  const days = (n: number) => `Average of ${n} observed day${n === 1 ? "" : "s"}`;
  const value = (values: number[], show: (v: number) => string) => {
    const m = mean(values);
    return m === null ? "No data yet" : show(m);
  };
  return (
    <StatRow label="Averages for the selected range" className={cn("transition-opacity", stale && "opacity-60")}>
      <StatTile label="Plan adherence" value={value(adherence, percent)} note={days(adherence.length)} delta={change(adherence, "up", 0.02, (d) => `${Math.round(d * 100)} points`)} />
      <StatTile
        label="Priorities completed"
        value={value(priorities, (m) => `${m.toFixed(1)} of 3`)}
        note="Per day, out of the top three"
        delta={change(priorities, "up", 0.15, (d) => d.toFixed(1))}
      />
      <StatTile label="Time to reply" value={value(latency, duration)} note="Median per day, all contacts" delta={change(latency, "down", 5, duration)} />
      <StatTile label="Deep work" value={value(deep, duration)} note="Per day" delta={change(deep, "up", 5, duration)} />
    </StatRow>
  );
}

function Trends({ trend, stale }: { trend: MetricDay[]; stale: boolean }) {
  const points = (key: Exclude<keyof MetricDay, "day">) => trend.map((d) => ({ day: d.day, value: d[key] }));
  const shared = { dayLabel: keyDay, shortDay: keyDate, stale };
  return (
    <div className="grid gap-4 @2xl:grid-cols-2">
      <TrendChart
        {...shared}
        title="Plan adherence"
        caption="Share of planned blocks you finished each day"
        form="line"
        points={points("plan_adherence")}
        format={percent}
        max={1}
        ticks={[0, 0.5, 1]}
        valueHeader="Finished"
      />
      <TrendChart
        {...shared}
        title="Priorities completed"
        caption="How many of the day's top three got done"
        form="columns"
        points={points("priorities_completed")}
        format={(v) => `${v} of 3`}
        tick={(v) => String(v)}
        max={3}
        ticks={[0, 1, 2, 3]}
        valueHeader="Completed"
      />
      <TrendChart
        {...shared}
        title="Time to reply"
        caption="Median wait before you answered, per day"
        form="line"
        points={points("reply_latency_minutes")}
        format={duration}
        tick={minutesTick}
        steps={MINUTE_STEPS}
        valueHeader="Median wait"
      />
      <TrendChart
        {...shared}
        title="Deep work"
        caption="Focused time logged each day"
        form="columns"
        points={points("deep_work_minutes")}
        format={duration}
        tick={minutesTick}
        steps={MINUTE_STEPS}
        valueHeader="Focused time"
      />
    </div>
  );
}

// ---- check-ins ----------------------------------------------------------------------------------

const ENERGY = ["Very low", "Low", "Steady", "Good", "High"];

function CheckIns() {
  const now = useNow(30_000);
  const toast = useJarvis((s) => s.toast);
  const focus = useFocus();
  const [energy, setEnergy] = useState<number | null>(null);
  const logEnergy = useSimple((level: number) => api("/activity/energy", { body: { level } }), [keys.focus]);
  const toggle = useSimple((action: "start" | "stop") => api("/activity/focus", { body: { action } }), [keys.focus]);
  const active = focus.data?.active ?? false;
  const running = active && focus.data?.started_at ? Math.max(0, Math.round((now - new Date(focus.data.started_at).getTime()) / 60000)) : 0;
  return (
    <section aria-label="Check-ins" className="hud grid gap-x-8 gap-y-4 px-4 py-3.5 @2xl:grid-cols-2">
      <div>
        <h2 id="energy-label" className="text-sm font-medium text-fg">
          How is your energy right now?
        </h2>
        <div role="group" aria-labelledby="energy-label" className="mt-2 flex flex-wrap gap-1.5">
          {ENERGY.map((label, i) => {
            const level = i + 1;
            return (
              <button
                key={label}
                type="button"
                aria-pressed={energy === level}
                disabled={logEnergy.isPending}
                onClick={() =>
                  logEnergy.mutate(level, {
                    onSuccess: () => {
                      setEnergy(level);
                      toast(`Energy noted: ${label.toLowerCase()}.`, "ok");
                    },
                  })
                }
                className={cn(
                  "h-8 rounded-full border px-3 text-[0.8125rem] transition-colors",
                  energy === level ? "border-accent bg-accent text-accent-ink" : "border-line text-fg-2 hover:border-line-strong hover:text-fg",
                )}
              >
                <span className="font-semibold">{level}</span> {label}
              </button>
            );
          })}
        </div>
      </div>
      <div>
        <h2 className="text-sm font-medium text-fg">Focus session</h2>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <Button size="sm" variant={active ? "outline" : "secondary"} disabled={toggle.isPending || focus.isPending} onClick={() => toggle.mutate(active ? "stop" : "start")}>
            {active ? <Square size={13} aria-hidden /> : <Play size={13} aria-hidden />}
            {active ? "Stop the session" : "Start a session"}
          </Button>
          <p role="status" className="text-[0.8125rem] text-fg-2">
            {active ? `Running for ${duration(running)}.` : "Tell Jarvis when you start deep work so it learns your best hours."}
          </p>
        </div>
      </div>
    </section>
  );
}

// ---- learned patterns ---------------------------------------------------------------------------

function EditFact({ fact, onClose }: { fact: Fact; onClose: () => void }) {
  const decide = useDecideFact();
  const toast = useJarvis((s) => s.toast);
  const p = fact.params;
  const text = (v: unknown, fallback = "") => (typeof v === "string" || typeof v === "number" ? String(v) : fallback);
  const slots = Array.isArray(p.slots) ? p.slots.map((s) => text(s)) : [];
  const [values, setValues] = useState<Record<string, string>>({
    start: text(p.start, "09:00"),
    end: text(p.end, "11:00"),
    multiplier: text(p.multiplier, "1"),
    median_minutes: text(p.median_minutes, "60"),
    slot_a: slots[0] ?? "11:00",
    slot_b: slots[1] ?? "16:00",
    buffer_minutes: text(p.buffer_minutes, "15"),
    weekday: text(p.weekday, "2"),
    statement: fact.statement,
  });
  const [problem, setProblem] = useState<string | null>(null);
  const set = (name: string) => (e: { target: { value: string } }) => setValues((v) => ({ ...v, [name]: e.target.value }));

  const key = fact.key;
  const kind = key === "focus_window" ? "window" : key.startsWith("duration_multiplier.") ? "multiplier" : key.startsWith("reply_expectation.") ? "reply" : key === "admin_batch" ? "slots" : key === "meeting_buffer" ? "buffer" : key === "light_meeting_day" ? "weekday" : "text";

  const payload = (): { params?: Record<string, unknown>; statement?: string } => {
    switch (kind) {
      case "window":
        return { params: { start: values.start, end: values.end } };
      case "multiplier":
        return { params: { ...p, multiplier: Number(values.multiplier) } };
      case "reply":
        return { params: { ...p, median_minutes: Number(values.median_minutes) } };
      case "slots":
        return { params: { slots: [values.slot_a, values.slot_b] } };
      case "buffer":
        return { params: { ...p, buffer_minutes: Number(values.buffer_minutes) } };
      case "weekday":
        return { params: { weekday: Number(values.weekday) } };
      default:
        return { statement: (values.statement ?? "").trim() };
    }
  };

  const save = (accept: boolean) => (e?: FormEvent) => {
    e?.preventDefault();
    setProblem(null);
    decide.mutate(
      { id: fact.id, ...payload(), ...(accept ? { status: "confirmed" as const } : {}) },
      {
        onSuccess: () => {
          toast(accept ? "Saved and in use from the next plan." : "Saved.", "ok");
          onClose();
        },
        onError: (err) => setProblem(err instanceof ApiError ? err.message : "That could not be saved."),
      },
    );
  };

  const suggested = fact.status !== "confirmed";
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent title="Correct this pattern" description="Set the values Jarvis should plan with. The sentence is rewritten to match.">
        <form onSubmit={save(suggested)} className="flex flex-col gap-4">
          <p className="rounded-md border border-line bg-bg-2 px-3 py-2 text-[0.8125rem] text-fg-2">{fact.statement}</p>
          {kind === "window" ? (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Best hours start">{(ids) => <Input {...ids} type="time" required value={values.start} onChange={set("start")} />}</Field>
              <Field label="Best hours end">{(ids) => <Input {...ids} type="time" required value={values.end} onChange={set("end")} />}</Field>
            </div>
          ) : kind === "multiplier" ? (
            <Field label="Actual time compared with your estimate" hint="1.3 means a one-hour estimate is planned as about 80 minutes.">
              {(ids) => <Input {...ids} type="number" inputMode="decimal" min={0.3} max={5} step={0.05} required value={values.multiplier} onChange={set("multiplier")} />}
            </Field>
          ) : kind === "reply" ? (
            <Field label="Usual time to reply, in minutes" hint="Messages waiting more than twice this long are flagged.">
              {(ids) => <Input {...ids} type="number" inputMode="numeric" min={1} max={10080} step={1} required value={values.median_minutes} onChange={set("median_minutes")} />}
            </Field>
          ) : kind === "slots" ? (
            <div className="grid grid-cols-2 gap-3">
              <Field label="First reply batch">{(ids) => <Input {...ids} type="time" required value={values.slot_a} onChange={set("slot_a")} />}</Field>
              <Field label="Second reply batch">{(ids) => <Input {...ids} type="time" required value={values.slot_b} onChange={set("slot_b")} />}</Field>
            </div>
          ) : kind === "buffer" ? (
            <Field label="Minutes kept free after each meeting">
              {(ids) => <Input {...ids} type="number" inputMode="numeric" min={0} max={60} step={5} required value={values.buffer_minutes} onChange={set("buffer_minutes")} />}
            </Field>
          ) : kind === "weekday" ? (
            <Field label="Lightest meeting day">
              {(ids) => (
                <Select {...ids} value={values.weekday} onChange={set("weekday")}>
                  {WEEKDAYS.map((name, i) => (
                    <option key={name} value={i}>
                      {name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          ) : (
            <Field label="In your words" hint="Jarvis does not keep patterns about health, religion, politics, sexuality, finances or relationships.">
              {(ids) => <Textarea {...ids} required minLength={3} maxLength={400} value={values.statement} onChange={set("statement")} />}
            </Field>
          )}
          {problem ? (
            <p role="alert" className="text-[0.8125rem] text-danger">
              {problem}
            </p>
          ) : null}
          <DialogFooter>
            <Button onClick={onClose}>Cancel</Button>
            {suggested ? (
              <Button onClick={() => save(false)()} disabled={decide.isPending}>
                Save only
              </Button>
            ) : null}
            <Button type="submit" variant="primary" disabled={decide.isPending}>
              {suggested ? "Save and use" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function FactCard({ fact }: { fact: Fact }) {
  const decide = useDecideFact();
  const remove = useDeleteFact();
  const toast = useJarvis((s) => s.toast);
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  const busy = decide.isPending || remove.isPending;
  const set = (status: Fact["status"], done: string) =>
    decide.mutate({ id: fact.id, status }, { onSuccess: () => toast(done, "ok"), onError: (e) => toast(e instanceof ApiError ? e.message : "That did not work.", "danger") });
  const confidence = Math.round(fact.confidence * 100);
  return (
    <li className={cn("rounded-lg border border-line bg-bg-2/60 p-4", fact.status === "rejected" && "opacity-75")}>
      <p className="text-[0.9375rem] leading-snug text-fg">{fact.statement}</p>
      <div className="mt-2.5 grid items-center gap-x-4 gap-y-1 text-xs text-fg-3 @xl:grid-cols-[13rem_minmax(0,1fr)]">
        <span className="flex items-center gap-2">
          <span className="shrink-0 text-fg-2">Confidence</span>
          <span role="meter" aria-label="Confidence" aria-valuemin={0} aria-valuemax={100} aria-valuenow={confidence} aria-valuetext={`${confidence}%`} className="block h-2 flex-1 overflow-hidden rounded-r-[4px] bg-viz-track">
            <span className="block h-full rounded-r-[4px] bg-viz-1" style={{ width: `${confidence}%` }} />
          </span>
          <span className="w-8 shrink-0 text-right text-fg">{confidence}%</span>
        </span>
        <span>
          Based on {fact.evidence_count} observation{fact.evidence_count === 1 ? "" : "s"}
        </span>
      </div>
      {fact.evidence.length ? (
        <ul className="mt-2 flex flex-col gap-0.5 text-[0.8125rem] text-fg-2">
          {fact.evidence.map((line) => (
            <li key={line} className="flex gap-2">
              <span aria-hidden className="mt-[0.5rem] h-1 w-1 shrink-0 rounded-full bg-fg-3" />
              <span>{line}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="mt-2 text-[0.8125rem] text-fg-2">
        <span className="font-medium text-fg">{fact.status === "confirmed" ? "In use: " : "If you accept: "}</span>
        {effect(fact.key)}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {fact.status === "suggested" ? (
          <>
            <Button variant="primary" size="sm" disabled={busy} onClick={() => set("confirmed", "Accepted. It shapes your plan from the next one.")}>
              <Check size={14} aria-hidden />
              Accept
            </Button>
            <Button size="sm" disabled={busy} onClick={() => setEditing(true)}>
              <Pencil size={13} aria-hidden />
              Correct it
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => set("rejected", "Rejected. Jarvis will not use it.")}>
              <X size={14} aria-hidden />
              Reject
            </Button>
          </>
        ) : fact.status === "confirmed" ? (
          <>
            <Button size="sm" disabled={busy} onClick={() => setEditing(true)}>
              <Pencil size={13} aria-hidden />
              Correct it
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => set("rejected", "Stopped. Jarvis no longer uses it.")}>
              <X size={14} aria-hidden />
              Stop using it
            </Button>
          </>
        ) : (
          <Button size="sm" disabled={busy} onClick={() => set("suggested", "Moved back to your decisions.")}>
            <RotateCcw size={13} aria-hidden />
            Reconsider
          </Button>
        )}
        <Button size="sm" variant="ghost" className="ml-auto" disabled={busy} onClick={() => setAsking(true)}>
          <Trash2 size={13} aria-hidden />
          Delete
          <span className="sr-only">: {fact.statement}</span>
        </Button>
      </div>
      {editing ? <EditFact fact={fact} onClose={() => setEditing(false)} /> : null}
      {asking ? (
        <Dialog open onOpenChange={(open) => !open && setAsking(false)}>
          <DialogContent title="Delete this pattern?" description="It is removed for good, with its evidence summary. Jarvis may suggest it again if the same pattern shows up later.">
            <p className="rounded-md border border-line bg-bg-2 px-3 py-2 text-[0.8125rem] text-fg-2">{fact.statement}</p>
            <DialogFooter>
              <Button onClick={() => setAsking(false)}>Keep it</Button>
              <Button
                variant="danger"
                disabled={remove.isPending}
                onClick={() => remove.mutate(fact.id, { onSuccess: () => toast("Deleted.", "ok"), onError: () => toast("That could not be deleted.", "danger") })}
              >
                Delete
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </li>
  );
}

function Group({ id, title, hint, facts, aside }: { id: string; title: string; hint: string; facts: Fact[]; aside?: ReactNode }) {
  if (!facts.length) return null;
  return (
    <Section id={id} title={title} aside={aside}>
      <p className="-mt-1 mb-2 text-[0.8125rem] text-fg-3">{hint}</p>
      <ul className="grid gap-3 @3xl:grid-cols-2">
        {facts.map((f) => (
          <FactCard key={f.id} fact={f} />
        ))}
      </ul>
    </Section>
  );
}

function Patterns() {
  const facts = useFacts();
  if (facts.isError) return <ErrorNote error={facts.error} retry={() => void facts.refetch()} />;
  if (facts.isPending) return <Skeleton className="h-64" />;
  const all = facts.data.facts;
  const by = (status: Fact["status"]) => all.filter((f) => f.status === status);
  const suggested = by("suggested");
  return (
    <div className="flex flex-col gap-5">
      <div className="hud flex items-start gap-3 px-4 py-3">
        <ShieldCheck size={18} className="mt-0.5 shrink-0 text-accent" aria-hidden />
        <p className="text-[0.8125rem] text-fg-2">
          <span className="font-medium text-fg">Only patterns you accept shape your plan.</span> They come from when you finish tasks, start focus sessions, check in and reply. Jarvis never reads what your messages say to
          learn about you, and never keeps anything about health, religion, politics, sexuality, finances or relationships.
        </p>
      </div>
      {all.length === 0 ? (
        <div className="hud px-6 py-10 text-center">
          <p className="font-medium text-fg">Nothing noticed yet</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-fg-2">After about two weeks of use, Jarvis suggests patterns here, each with the evidence behind it. You decide which ones count.</p>
        </div>
      ) : null}
      <Group
        id="facts-suggested"
        title="Waiting for your decision"
        hint="Suggestions only. None of these affects your plan yet."
        facts={suggested}
        aside={suggested.length ? <Badge tone="accent">{suggested.length}</Badge> : null}
      />
      <Group id="facts-confirmed" title="In use" hint="Accepted by you. The planner uses these." facts={by("confirmed")} />
      <Group id="facts-rejected" title="Rejected" hint="Not used. Delete one to remove it completely." facts={by("rejected")} />
    </div>
  );
}

// ---- page ---------------------------------------------------------------------------------------

export function Insights() {
  const router = useRouter();
  const params = useSearchParams();
  const asked = Number(params.get("days"));
  const days = (RANGES as readonly number[]).includes(asked) ? asked : 14;
  const metrics = useMetrics(days);
  const toast = useJarvis((s) => s.toast);
  const analyse = useSimple(() => api<{ facts: Fact[] }>("/insights/run", { body: {} }), [keys.facts, ["metrics"]]);
  const trend = metrics.data?.trend ?? [];
  const stale = metrics.isPlaceholderData;

  const pick = (n: number) => {
    const next = new URLSearchParams(params);
    if (n === 14) next.delete("days");
    else next.set("days", String(n));
    const query = next.toString();
    router.replace(query ? `/insights?${query}` : "/insights", { scroll: false });
  };

  return (
    <Page
      title="Insights"
      description="How your days are going, and what Jarvis has noticed about the way you work."
      actions={
        <Button
          size="sm"
          disabled={analyse.isPending}
          onClick={() =>
            analyse.mutate(undefined, {
              onSuccess: () => toast("Analysis finished. Anything new is waiting for your decision below.", "ok"),
              onError: (e) => toast(e instanceof ApiError ? e.message : "The analysis could not run.", "danger"),
            })
          }
        >
          <Sparkles size={15} aria-hidden />
          {analyse.isPending ? "Analysing…" : "Run the analysis now"}
        </Button>
      }
    >
      <div role="group" aria-label="Time range" className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-[0.8125rem] text-fg-3">Show the last</span>
        {RANGES.map((n) => (
          <button
            key={n}
            type="button"
            aria-pressed={days === n}
            onClick={() => pick(n)}
            className={cn(
              "h-8 rounded-full border px-3 text-[0.8125rem] font-medium transition-colors",
              days === n ? "border-accent bg-accent text-accent-ink" : "border-line text-fg-2 hover:border-line-strong hover:text-fg",
            )}
          >
            {n} days
          </button>
        ))}
        {metrics.data ? (
          <span className="ml-2 text-[0.8125rem] text-fg-3" role="status">
            {trend.length} day{trend.length === 1 ? "" : "s"} with data
          </span>
        ) : null}
      </div>

      {metrics.isError ? (
        <ErrorNote error={metrics.error} retry={() => void metrics.refetch()} />
      ) : metrics.isPending ? (
        <>
          <div className="grid grid-cols-2 gap-2 @2xl:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-[5.5rem]" />
            ))}
          </div>
          <div className="grid gap-4 @2xl:grid-cols-2">
            <Skeleton className="h-60" />
            <Skeleton className="h-60" />
          </div>
        </>
      ) : (
        <>
          <Figures trend={trend} stale={stale} />
          <Trends trend={trend} stale={stale} />
        </>
      )}

      <CheckIns />
      <Patterns />
    </Page>
  );
}
