"use client";

// How Settings saves, and the controls it is built from. There is no Save button: a switch or a
// choice is saved when it changes, a typed value when you leave the field or press Enter.

import { Check, CircleAlert, LoaderCircle } from "lucide-react";
import { createContext, useContext, useId, useMemo, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { Field, Input } from "@/components/ui/field";
import { ApiError } from "@/lib/api";
import { useJarvis } from "@/lib/jarvis";
import { useSaveSettings, type SettingsPatch } from "@/lib/queries";
import type { Hours } from "@/lib/types";
import { cn } from "@/lib/utils";

type SaveState = "idle" | "saving" | "saved" | "error";

interface Saver {
  save: (patch: SettingsPatch) => void;
  state: SaveState;
}

const SaveContext = createContext<Saver | null>(null);

export function SaveProvider({ children }: { children: ReactNode }) {
  const mutation = useSaveSettings();
  const toast = useJarvis((s) => s.toast);
  const { mutate, status } = mutation;
  const saver = useMemo<Saver>(
    () => ({
      save: (patch) =>
        mutate(patch, {
          onError: (e) => toast(e instanceof ApiError ? `Not saved. ${e.message}` : "Not saved. The server could not be reached.", "danger"),
        }),
      state: status === "pending" ? "saving" : status === "success" ? "saved" : status === "error" ? "error" : "idle",
    }),
    [mutate, status, toast],
  );
  return <SaveContext.Provider value={saver}>{children}</SaveContext.Provider>;
}

export function useSave(): Saver {
  const saver = useContext(SaveContext);
  if (!saver) throw new Error("useSave must be used inside SaveProvider");
  return saver;
}

/** "Saved", in words, where the page's actions sit. */
export function SaveStatus() {
  const { state } = useSave();
  return (
    <p role="status" className="inline-flex h-8 items-center gap-1.5 text-[0.8125rem] text-fg-2">
      {state === "saving" ? (
        <>
          <LoaderCircle size={14} className="animate-spin" aria-hidden />
          Saving…
        </>
      ) : state === "saved" ? (
        <>
          <Check size={14} className="text-ok" aria-hidden />
          Saved
        </>
      ) : state === "error" ? (
        <>
          <CircleAlert size={14} className="text-danger" aria-hidden />
          The last change was not saved
        </>
      ) : (
        "Changes are saved as you make them"
      )}
    </p>
  );
}

// ---- typed values -------------------------------------------------------------------------------

interface CommitProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "defaultValue"> {
  value: string;
  onCommit: (value: string) => void;
  /** Says why a value cannot be saved, or null when it can. */
  check?: (value: string) => string | null;
  onProblem?: (problem: string | null) => void;
}

/** A text box that saves when you leave it or press Enter, and never on a half-typed value. */
export function CommitInput({ value, onCommit, check, onProblem, ...props }: CommitProps) {
  const [draft, setDraft] = useState(value);
  const [saved, setSaved] = useState(value);
  if (saved !== value) {
    // The saved value changed (this save landing, another device, a reset): show it, unless
    // something newer has been typed in the meantime.
    setSaved(value);
    if (draft === saved) setDraft(value);
  }
  const commit = () => {
    const next = draft.trim();
    const problem = check ? check(next) : null;
    onProblem?.(problem);
    if (problem) return;
    if (next !== draft) setDraft(next);
    if (next !== value) onCommit(next);
  };
  return (
    <Input
      {...props}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
      }}
    />
  );
}

interface TextSettingProps extends Omit<CommitProps, "onProblem"> {
  label: string;
  hint?: ReactNode;
  fieldClassName?: string;
}

export function TextSetting({ label, hint, fieldClassName, ...props }: TextSettingProps) {
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Field label={label} hint={hint} error={problem} className={fieldClassName}>
      {(ids) => <CommitInput {...ids} {...props} onProblem={setProblem} />}
    </Field>
  );
}

const HM = /^([01]\d|2[0-3]):[0-5]\d$/;

interface HoursProps {
  legend: string;
  hint?: ReactNode;
  value: Hours;
  onCommit: (value: Hours) => void;
  /** The end has to come after the start (a working day); otherwise the range may run past midnight. */
  ordered?: boolean;
}

/** A start and an end time, saved together. */
export function HoursSetting({ legend, hint, value, onCommit, ordered }: HoursProps) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  const [saved, setSaved] = useState(value);
  const [problem, setProblem] = useState<string | null>(null);
  if (saved.start !== value.start || saved.end !== value.end) {
    // Follow the saved value, but keep an edge that has been edited since: leaving one box saves
    // both, and that save must not wipe what is already being typed in the other.
    setSaved(value);
    setDraft({ start: draft.start === saved.start ? value.start : draft.start, end: draft.end === saved.end ? value.end : draft.end });
  }
  const commit = () => {
    const bad = !HM.test(draft.start) || !HM.test(draft.end) ? "Enter both times." : ordered && draft.end <= draft.start ? "The end has to be after the start." : null;
    setProblem(bad);
    if (bad || (draft.start === value.start && draft.end === value.end)) return;
    onCommit(draft);
  };
  const describedBy = problem || hint ? `${id}-note` : undefined;
  const input = (edge: "start" | "end") => (
    <div className="min-w-0 flex-1">
      <label htmlFor={`${id}-${edge}`} className="sr-only">
        {legend}: {edge === "start" ? "from" : "until"}
      </label>
      <Input
        id={`${id}-${edge}`}
        type="time"
        required
        value={draft[edge]}
        aria-describedby={describedBy}
        aria-invalid={problem ? true : undefined}
        onChange={(e) => {
          const typed = e.target.value;
          setDraft((d) => ({ ...d, [edge]: typed }));
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
    </div>
  );
  return (
    <fieldset className="min-w-0">
      <legend className="text-sm font-medium text-fg">{legend}</legend>
      <div className="mt-1.5 flex items-center gap-2">
        {input("start")}
        <span aria-hidden className="text-sm text-fg-3">
          to
        </span>
        {input("end")}
      </div>
      {problem ? (
        <p id={`${id}-note`} role="alert" className="mt-1.5 text-[0.8125rem] text-danger">
          {problem}
        </p>
      ) : hint ? (
        <p id={`${id}-note`} className="mt-1.5 text-[0.8125rem] text-fg-3">
          {hint}
        </p>
      ) : null}
    </fieldset>
  );
}

// ---- choices ------------------------------------------------------------------------------------

interface ChoiceProps<T extends string> {
  legend: string;
  hint?: ReactNode;
  value: T;
  options: { id: T; label: string; detail?: string }[];
  onChange: (value: T) => void;
  /** Options with a line of explanation each, laid out as cards. */
  cards?: boolean;
  className?: string;
}

/** One of a few: real radio buttons, so arrow keys move between them. */
export function Choice<T extends string>({ legend, hint, value, options, onChange, cards, className }: ChoiceProps<T>) {
  const name = useId();
  return (
    <fieldset className={cn("min-w-0", className)}>
      <legend className="text-sm font-medium text-fg">{legend}</legend>
      {hint ? <p className="mt-0.5 text-[0.8125rem] text-fg-3">{hint}</p> : null}
      <div className={cn("mt-2", cards ? "grid gap-2 @xl:grid-cols-3" : "flex flex-wrap gap-2")}>
        {options.map((o) => (
          <label key={o.id} className="relative block cursor-pointer">
            <input type="radio" name={name} value={o.id} checked={value === o.id} onChange={() => onChange(o.id)} className="peer sr-only" />
            <span
              className={cn(
                "flex rounded-md border border-line text-sm text-fg-2 transition-colors hover:border-line-strong",
                "peer-checked:border-accent peer-checked:bg-accent-soft peer-checked:text-fg",
                "peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring",
                cards ? "h-full flex-col gap-1 px-3 py-2.5" : "h-9 items-center px-3.5",
              )}
            >
              <span className={cn(cards && "font-medium text-fg")}>{o.label}</span>
              {cards && o.detail ? <span className="text-[0.8125rem] leading-snug text-fg-2">{o.detail}</span> : null}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

interface SliderProps {
  label: string;
  hint?: ReactNode;
  value: number;
  min: number;
  max: number;
  step: number;
  /** The value in words, shown beside the label and read out by screen readers. */
  format: (value: number) => string;
  onCommit: (value: number) => void;
  className?: string;
}

/** A slider that saves when you let go, not on every step of the drag. */
export function Slider({ label, hint, value, min, max, step, format, onCommit, className }: SliderProps) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  const [saved, setSaved] = useState(value);
  if (saved !== value) {
    setSaved(value);
    if (draft === saved) setDraft(value);
  }
  const commit = () => {
    if (draft !== value) onCommit(draft);
  };
  return (
    <div className={cn("min-w-0", className)}>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-sm font-medium text-fg">
          {label}
        </label>
        <output htmlFor={id} className="text-sm text-fg-2 tabular">
          {format(draft)}
        </output>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={draft}
        aria-valuetext={format(draft)}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(e) => setDraft(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
        className="mt-2 block h-6 w-full cursor-pointer accent-accent"
      />
      {hint ? (
        <p id={`${id}-hint`} className="mt-1 text-[0.8125rem] text-fg-3">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
