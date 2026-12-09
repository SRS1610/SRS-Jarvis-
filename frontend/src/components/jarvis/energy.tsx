"use client";

import { cn } from "@/lib/utils";

export const ENERGY = ["Very low", "Low", "Steady", "Good", "High"];

interface Props {
  /** The level just given, if any. */
  value: number | null;
  onPick: (level: number) => void;
  disabled?: boolean;
  /** Id of the question these buttons answer. */
  labelledBy: string;
  /** Numbers only, with the two ends named underneath (for narrow places). */
  compact?: boolean;
  className?: string;
}

/** Five buttons, 1 to 5: how much energy the owner has right now. */
export function EnergyScale({ value, onPick, disabled, labelledBy, compact, className }: Props) {
  return (
    <div className={className}>
      <div role="group" aria-labelledby={labelledBy} className={cn("flex gap-1.5", compact ? "" : "flex-wrap")}>
        {ENERGY.map((label, i) => {
          const level = i + 1;
          const on = value === level;
          return (
            <button
              key={label}
              type="button"
              aria-pressed={on}
              aria-label={compact ? `${level}, ${label.toLowerCase()}` : undefined}
              disabled={disabled}
              onClick={() => onPick(level)}
              className={cn(
                "h-8 rounded-full border text-[0.8125rem] transition-colors disabled:opacity-50",
                compact ? "min-w-0 flex-1" : "px-3",
                on ? "border-accent bg-accent text-accent-ink" : "border-line text-fg-2 hover:border-line-strong hover:text-fg",
              )}
            >
              <span className="font-semibold">{level}</span>
              {compact ? null : ` ${label}`}
            </button>
          );
        })}
      </div>
      {compact ? (
        <p aria-hidden className="mt-1 flex justify-between text-[0.6875rem] text-fg-3">
          <span>{ENERGY[0]}</span>
          <span>{ENERGY[4]}</span>
        </p>
      ) : null}
    </div>
  );
}
