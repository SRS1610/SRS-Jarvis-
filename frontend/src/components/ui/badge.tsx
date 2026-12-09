import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

const TONES = {
  neutral: "border-line text-fg-2",
  accent: "border-line-strong text-accent bg-accent-soft",
  ok: "border-ok/50 text-ok",
  warn: "border-warn/50 text-warn",
  danger: "border-danger/60 text-danger",
} as const;

export type Tone = keyof typeof TONES;

export function Badge({ tone = "neutral", className, ...props }: HTMLAttributes<HTMLSpanElement> & { tone?: Tone }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center gap-1 whitespace-nowrap rounded border px-1.5 font-mono text-[0.6875rem] uppercase tracking-wider",
        TONES[tone],
        className,
      )}
      {...props}
    />
  );
}
