"use client";

// Who the owner is, when they work, who matters to them, and when Jarvis may ask how they feel.

import { Plus, X } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { useSession } from "@/components/shell/context";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/field";
import { ErrorNote, Panel, Skeleton } from "@/components/ui/panel";
import { ApiError } from "@/lib/api";
import { useJarvis } from "@/lib/jarvis";
import { useContacts, useSetContact } from "@/lib/queries";
import type { Tier } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Choice, HoursSetting, Slider, TextSetting, useSave } from "./controls";

const HM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Every zone the browser knows, with the saved one always in the list. */
function timeZones(current: string): string[] {
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: "timeZone") => string[] };
  const known = intl.supportedValuesOf?.("timeZone") ?? [];
  const list = known.includes("UTC") ? known : ["UTC", ...known];
  return list.includes(current) ? list : [current, ...list];
}

function deviceZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return "";
  }
}

/** Name and time zone. */
export function ProfileFields() {
  const { owner } = useSession();
  const { save } = useSave();
  const zones = useMemo(() => timeZones(owner.timezone), [owner.timezone]);
  const here = deviceZone();
  return (
    <div>
      <div className="grid gap-4 @2xl:grid-cols-2">
        <TextSetting
          label="Name"
          hint="What Jarvis calls you."
          value={owner.name}
          autoComplete="name"
          maxLength={200}
          check={(v) => (v ? null : "Enter a name.")}
          onCommit={(name) => save({ name })}
        />
        <Field label="Time zone" hint="Every time in Jarvis is shown in this zone, and your working day is planned in it.">
          {(ids) => (
            <Select {...ids} value={owner.timezone} onChange={(e) => save({ timezone: e.target.value })}>
              {zones.map((z) => (
                <option key={z} value={z}>
                  {z.replaceAll("_", " ")}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {here && here !== owner.timezone && zones.includes(here) ? (
        <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] text-fg-2">
          This device is on {here.replaceAll("_", " ")}.
          <Button size="sm" variant="outline" onClick={() => save({ timezone: here })}>
            Use this device&apos;s zone
          </Button>
        </p>
      ) : null}
    </div>
  );
}

export function Profile() {
  const { owner } = useSession();
  return (
    <Panel id="profile" title="You">
      <ProfileFields />
      <p className="mt-4 border-t border-line pt-3 text-[0.8125rem] text-fg-3">
        Signed in as <span className="text-fg-2">{owner.email}</span>. This workspace has one owner and no other accounts.
      </p>
    </Panel>
  );
}

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function WorkingDays({ value, onChange }: { value: number[]; onChange: (days: number[]) => void }) {
  return (
    <fieldset className="min-w-0">
      <legend className="text-sm font-medium text-fg">Working days</legend>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {DAYS.map((label, day) => {
          const on = value.includes(day);
          const only = on && value.length === 1;
          return (
            <button
              key={label}
              type="button"
              aria-pressed={on}
              aria-disabled={only || undefined}
              // The name is what is shown ("Mon"), so it can be spoken as seen; the title spells it out.
              title={only ? `${DAY_NAMES[day]}. At least one working day is needed` : DAY_NAMES[day]}
              onClick={() => {
                if (only) return;
                onChange(on ? value.filter((d) => d !== day) : [...value, day].sort((a, b) => a - b));
              }}
              className={cn(
                "h-9 min-w-12 rounded-md border px-2.5 text-sm transition-colors",
                on ? "border-accent bg-accent-soft text-fg" : "border-line text-fg-3 hover:border-line-strong hover:text-fg",
              )}
            >
              {label}
            </button>
          );
        })}
      </div>
      <p className="mt-1.5 text-[0.8125rem] text-fg-3">Jarvis prepares a brief and asks for check-ins on these days only. You can still ask for a plan on any day.</p>
    </fieldset>
  );
}

/** Working hours and days, the brief time, the focus preference and quiet hours. */
export function ScheduleFields() {
  const { owner } = useSession();
  const { save } = useSave();
  const p = owner.prefs;
  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-x-4 gap-y-5 @2xl:grid-cols-2">
        <HoursSetting
          legend="Working hours"
          ordered
          value={p.working_hours}
          onCommit={(working_hours) => save({ prefs: { working_hours } })}
          hint="Jarvis plans your tasks inside these hours and keeps about 15% of the free time unplanned."
        />
        <TextSetting
          type="time"
          required
          label="Morning brief ready from"
          value={p.brief_time}
          check={(v) => (HM.test(v) ? null : "Enter a time.")}
          onCommit={(brief_time) => save({ prefs: { brief_time } })}
          hint="The day's plan is built at this time, so it is waiting when you start."
        />
      </div>
      <WorkingDays value={p.working_days} onChange={(working_days) => save({ prefs: { working_days } })} />
      <Choice
        legend="Best time for deep work"
        value={p.focus_preference}
        onChange={(focus_preference) => save({ prefs: { focus_preference } })}
        options={[
          { id: "morning", label: "Morning" },
          { id: "afternoon", label: "Afternoon" },
          { id: "evening", label: "Late in the day" },
        ]}
        hint="A starting point. Once Jarvis has learned your focus hours and you have accepted them on Insights, those are used instead."
      />
      <div className="grid gap-4 @2xl:grid-cols-2">
        <HoursSetting
          legend="Quiet hours"
          value={p.quiet_hours}
          onCommit={(quiet_hours) => save({ prefs: { quiet_hours } })}
          hint="Jarvis does not speak up on its own in these hours. Notices still arrive, as text."
        />
      </div>
    </div>
  );
}

export function Schedule() {
  return (
    <Panel id="schedule" title="Your working day">
      <ScheduleFields />
    </Panel>
  );
}

// ---- who matters ----------------------------------------------------------------------------------

const TIERS: { id: Tier; label: string }[] = [
  { id: "vip", label: "VIP" },
  { id: "team", label: "Team" },
  { id: "other", label: "Everyone else" },
];

const percent = (v: number) => `${Math.round(v * 100)}%`;

function People() {
  const contacts = useContacts();
  const setContact = useSetContact();
  const toast = useJarvis((s) => s.toast);
  const [address, setAddress] = useState("");
  const [display, setDisplay] = useState("");
  const [tier, setTier] = useState<Tier>("vip");
  const [problem, setProblem] = useState<string | null>(null);
  const list = contacts.data?.contacts ?? [];

  const add = (e: FormEvent) => {
    e.preventDefault();
    const value = address.trim();
    if (value.length < 3) {
      setProblem("Enter an email address or a phone number.");
      return;
    }
    setProblem(null);
    setContact.mutate(
      { address: value, display: display.trim(), tier },
      {
        onSuccess: () => {
          setAddress("");
          setDisplay("");
          toast(`${display.trim() || value} added. The next plan will use it.`, "ok");
        },
        onError: (err) => setProblem(err instanceof ApiError ? err.message : "That could not be saved. Try again."),
      },
    );
  };

  return (
    <div>
      <h3 className="text-sm font-medium text-fg">People</h3>
      <p className="mt-0.5 text-[0.8125rem] text-fg-3">
        Anyone not listed counts as everyone else, except colleagues on your own work domain, who count as team.
      </p>
      {contacts.isError ? (
        <div className="mt-3">
          <ErrorNote error={contacts.error} retry={() => void contacts.refetch()} />
        </div>
      ) : contacts.isPending ? (
        <Skeleton className="mt-3 h-24" />
      ) : list.length ? (
        <ul className="mt-3 divide-y divide-line rounded-lg border border-line">
          {list.map((c) => {
            const name = c.display || c.address;
            return (
              <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-fg">{name}</p>
                  {c.display ? <p className="truncate text-[0.8125rem] text-fg-3">{c.address}</p> : null}
                </div>
                <Select
                  aria-label={`How much ${name} matters`}
                  className="h-9 w-40"
                  value={c.tier}
                  disabled={setContact.isPending}
                  onChange={(e) =>
                    setContact.mutate(
                      { address: c.address, display: c.display, tier: e.target.value as Tier },
                      { onSuccess: () => toast(`${name} updated. The next plan will use it.`, "ok") },
                    )
                  }
                >
                  {TIERS.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </Select>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-3 rounded-lg border border-dashed border-line px-3 py-3 text-[0.8125rem] text-fg-3">Nobody is listed yet. You can also mark a sender from any message in the inbox.</p>
      )}
      <form onSubmit={add} className="mt-3 grid items-end gap-3 @2xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_10rem_auto]">
        <Field label="Email address or phone number" error={problem}>
          {(ids) => <Input {...ids} value={address} onChange={(e) => setAddress(e.target.value)} autoComplete="off" maxLength={320} placeholder="maria@northwind.example" />}
        </Field>
        <Field label="Name (optional)">{(ids) => <Input {...ids} value={display} onChange={(e) => setDisplay(e.target.value)} autoComplete="off" maxLength={200} />}</Field>
        <Field label="Counts as">
          {(ids) => (
            <Select {...ids} value={tier} onChange={(e) => setTier(e.target.value as Tier)}>
              {TIERS.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Button type="submit" disabled={setContact.isPending}>
          <Plus size={16} aria-hidden />
          Add
        </Button>
      </form>
    </div>
  );
}

export function Priorities() {
  const { owner } = useSession();
  const { save } = useSave();
  const weights = owner.prefs.importance_weights;
  return (
    <Panel id="priorities" title="Who matters most" bodyClassName="flex flex-col gap-5 p-4">
      <div>
        <p className="text-[0.8125rem] text-fg-2">
          How much the people involved count when Jarvis ranks a deadline that arrived in a message, and when it decides which of two clashing meetings to keep.
        </p>
        <div className="mt-3 grid gap-x-6 gap-y-4 @2xl:grid-cols-3">
          {TIERS.map((t) => (
            <Slider
              key={t.id}
              label={t.label}
              value={weights[t.id]}
              min={0}
              max={1}
              step={0.05}
              format={percent}
              onCommit={(v) => save({ prefs: { importance_weights: { ...weights, [t.id]: v } } })}
            />
          ))}
        </div>
      </div>
      <People />
    </Panel>
  );
}

// ---- energy check-ins -----------------------------------------------------------------------------

const MAX_CHECKINS = 4;

export function CheckInTimes() {
  const { owner } = useSession();
  const { save } = useSave();
  const times = owner.prefs.energy_checkin_times;
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const full = times.length >= MAX_CHECKINS;

  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!HM.test(draft)) setProblem("Choose a time first.");
    else if (times.includes(draft)) setProblem("That time is already on the list.");
    else {
      setProblem(null);
      save({ prefs: { energy_checkin_times: [...times, draft].sort() } });
      setDraft("");
    }
  };

  return (
    <Panel id="checkins" title="Energy check-ins">
      <p className="text-[0.8125rem] text-fg-2">
        On working days, at the times you choose, Jarvis asks how your energy is: a quiet notice with five buttons, never spoken. The answers help it find the hours where deep work goes best. With no times here, you are never asked.
      </p>
      {times.length ? (
        <ul aria-label="Check-in times" className="mt-3 flex flex-wrap gap-2">
          {times.map((t) => (
            <li key={t} className="inline-flex h-9 items-center gap-1 rounded-md border border-line bg-bg-2 pl-3 pr-1 text-sm text-fg tabular">
              {t}
              <button
                type="button"
                aria-label={`Remove the ${t} check-in`}
                onClick={() => save({ prefs: { energy_checkin_times: times.filter((x) => x !== t) } })}
                className="inline-flex h-7 w-7 items-center justify-center rounded text-fg-3 hover:bg-accent-soft hover:text-fg"
              >
                <X size={14} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {full ? (
        <p className="mt-3 text-[0.8125rem] text-fg-3">Four times is the most. Remove one to add another.</p>
      ) : (
        <form onSubmit={add} className="mt-3 flex flex-wrap items-end gap-3">
          <Field label="Add a time" error={problem} className="w-40">
            {(ids) => <Input {...ids} type="time" value={draft} onChange={(e) => setDraft(e.target.value)} />}
          </Field>
          <Button type="submit">
            <Plus size={16} aria-hidden />
            Add
          </Button>
        </form>
      )}
    </Panel>
  );
}
