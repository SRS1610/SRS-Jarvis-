"use client";

import { Check } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { cn } from "@/lib/utils";

interface DoneBoxProps {
  done: boolean;
  /** What is being ticked off, read out with the checkbox. */
  title: string;
  /** Shown in the box until it is ticked: a priority's rank. */
  mark?: ReactNode;
  disabled?: boolean;
  onDone: () => void;
  className?: string;
  ref?: Ref<HTMLButtonElement>;
}

/** Ticks a planned item off. One way only: what is done stays done for the day's review. */
export function DoneBox({ done, title, mark, disabled, onDone, className, ref }: DoneBoxProps) {
  return (
    <button
      ref={ref}
      type="button"
      role="checkbox"
      aria-checked={done}
      aria-label={`Mark “${title}” as done`}
      disabled={done || disabled}
      onClick={onDone}
      className={cn(
        "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border font-mono text-[0.6875rem] disabled:pointer-events-none",
        done ? "border-ok bg-ok text-accent-ink" : "border-line-strong text-accent hover:bg-accent-soft",
        className,
      )}
    >
      {done ? <Check size={13} aria-hidden /> : mark}
    </button>
  );
}
