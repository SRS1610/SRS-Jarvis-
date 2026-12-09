import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A change against a named earlier period, e.g. "+8 pts vs the 5 days before". */
export interface Delta {
  direction: "up" | "down" | "flat";
  /** Whether that direction is the one the owner wants. */
  good: boolean | null;
  text: string;
}

interface StatTileProps {
  label: string;
  value: ReactNode;
  /** Context under the value: what it covers, how many days it is based on. */
  note?: ReactNode;
  delta?: Delta | null;
  className?: string;
}

/** One headline number: a plain label, the value, and what it is measured against. */
export function StatTile({ label, value, note, delta, className }: StatTileProps) {
  const Arrow = delta?.direction === "up" ? ArrowUpRight : delta?.direction === "down" ? ArrowDownRight : Minus;
  return (
    <div className={cn("flex min-w-0 flex-col gap-0.5 rounded-lg border border-line bg-bg-2/60 px-3.5 py-3", className)}>
      <dt className="text-[0.8125rem] text-fg-2">{label}</dt>
      <dd className="text-2xl font-semibold leading-tight tracking-tight text-fg">{value}</dd>
      {delta ? (
        <dd className="flex items-center gap-1 text-xs text-fg-2">
          <Arrow size={14} aria-hidden className={cn("shrink-0", delta.good === null ? "text-fg-3" : delta.good ? "text-ok" : "text-danger")} />
          <span>{delta.text}</span>
        </dd>
      ) : null}
      {note ? <dd className="text-xs text-fg-3">{note}</dd> : null}
    </div>
  );
}

export function StatRow({ children, className, label }: { children: ReactNode; className?: string; label: string }) {
  return (
    <dl aria-label={label} className={cn("grid grid-cols-2 gap-2 @2xl:grid-cols-4", className)}>
      {children}
    </dl>
  );
}

export interface MeterRow {
  name: string;
  /** 0 to 1. */
  value: number;
  /** The same value in words or digits, shown beside the bar. */
  figure: string;
}

/** Several ratios read side by side: a name, a bar and the figure on every row. */
export function MeterList({ rows, label, className }: { rows: MeterRow[]; label: string; className?: string }) {
  return (
    <ul aria-label={label} className={cn("grid gap-1.5", className)}>
      {rows.map((row) => {
        const pct = Math.round(Math.min(1, Math.max(0, row.value)) * 100);
        return (
          <li key={row.name} className="grid grid-cols-[6.25rem_minmax(0,1fr)_2.5rem] items-center gap-2 text-xs">
            <span className="truncate text-fg-2">{row.name}</span>
            <span
              role="meter"
              aria-label={row.name}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
              aria-valuetext={row.figure}
              className="block h-2 overflow-hidden rounded-r-[4px] bg-viz-track"
            >
              <span className="block h-full rounded-r-[4px] bg-viz-1" style={{ width: `${pct}%` }} />
            </span>
            <span className="text-right text-fg">{row.figure}</span>
          </li>
        );
      })}
    </ul>
  );
}
