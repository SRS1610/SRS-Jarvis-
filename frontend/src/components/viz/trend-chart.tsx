"use client";

import { ChartNoAxesCombined, Table2 } from "lucide-react";
import { useId, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useSize } from "@/components/avatar/use-size";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { dayNumber, niceScale } from "./scale";

export interface TrendPoint {
  /** Date key in the owner's zone, "2026-12-09". */
  day: string;
  value: number | null;
}

interface TrendChartProps {
  title: string;
  /** One line on what is measured and how to read it. */
  caption: string;
  /** Observed days only, oldest first. Days without a value are skipped, never invented. */
  points: TrendPoint[];
  /** A line for a level that moves; columns for a count per day. */
  form: "line" | "columns";
  /** The value in full, for the tooltip, the end label and the table. */
  format: (value: number) => string;
  /** Shorter text for axis ticks. Defaults to `format`. */
  tick?: (value: number) => string;
  /** Fix the top of the scale (1 for a share, 3 for "out of three"). */
  max?: number;
  /** Explicit tick values; otherwise clean steps are chosen. */
  ticks?: number[];
  /** Step sizes to choose from when the unit has its own round numbers (minutes). */
  steps?: number[];
  /** "Wed 9 Dec" */
  dayLabel: (day: string) => string;
  /** "9 Dec" */
  shortDay: (day: string) => string;
  /** Header of the value column in the table view. */
  valueHeader: string;
  /** New data is on its way: keep the last render, dimmed. */
  stale?: boolean;
  /** No data has arrived yet: the frame and its title, with a placeholder as tall as the plot. */
  loading?: boolean;
  className?: string;
}

const HEIGHT = 176;
const TOP = 18;
const BOTTOM = 24;
const CHAR = 6.3;

interface Mark {
  day: string;
  value: number;
  x: number;
  y: number;
}

/** A single-series trend with a hover and keyboard readout and a table twin. */
export function TrendChart(props: TrendChartProps) {
  const { title, caption, form, format, dayLabel, shortDay, valueHeader, stale, loading, className } = props;
  const id = useId();
  const [attach, size] = useSize<HTMLDivElement>();
  const [table, setTable] = useState(false);
  const [active, setActive] = useState<number | null>(null);

  const observed = props.points.filter((p): p is { day: string; value: number } => p.value !== null && Number.isFinite(p.value));
  const tick = props.tick ?? format;
  const highest = observed.reduce((m, p) => Math.max(m, p.value), 0);
  const scale = props.ticks ? { top: props.max ?? Math.max(...props.ticks), ticks: props.ticks } : niceScale(props.max ?? highest, props.steps);
  const last = observed[observed.length - 1];
  // A line ends in its full value; a column carries one short number on its cap.
  const endLabel = last ? (form === "line" ? format(last.value) : tick(last.value)) : "";

  const left = 10 + CHAR * Math.max(...scale.ticks.map((t) => tick(t).length));
  const right = form === "line" ? Math.min(92, 16 + CHAR * endLabel.length) : 12;
  const width = size.width;
  const innerW = Math.max(0, width - left - right);
  const innerH = HEIGHT - TOP - BOTTOM;
  const first = observed[0] ? dayNumber(observed[0].day) : 0;
  const span = last ? dayNumber(last.day) - first + 1 : 1;
  const step = innerW / span;
  const yOf = (v: number) => TOP + innerH - (scale.top ? (v / scale.top) * innerH : 0);
  const marks: Mark[] = observed.map((p) => ({ ...p, x: left + (dayNumber(p.day) - first + 0.5) * step, y: yOf(p.value) }));
  const baseline = TOP + innerH;
  const columnW = Math.max(2, Math.min(24, step - 2));

  const current = active !== null ? marks[active] : undefined;
  const labelEvery = Math.max(1, Math.ceil(marks.length / Math.max(1, Math.floor(innerW / 72))));
  const axisDays = marks.filter((_, i) => (marks.length - 1 - i) % labelEvery === 0);

  const nearest = (clientX: number, target: HTMLElement): number | null => {
    if (!marks.length) return null;
    const x = clientX - target.getBoundingClientRect().left;
    let best = 0;
    for (let i = 1; i < marks.length; i++) if (Math.abs(marks[i]!.x - x) < Math.abs(marks[best]!.x - x)) best = i;
    return best;
  };
  const onPointer = (e: PointerEvent<HTMLDivElement>) => setActive(nearest(e.clientX, e.currentTarget));
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!marks.length) return;
    const at = active ?? marks.length - 1;
    const next =
      e.key === "ArrowLeft" || e.key === "ArrowDown" ? Math.max(0, at - 1)
      : e.key === "ArrowRight" || e.key === "ArrowUp" ? Math.min(marks.length - 1, at + 1)
      : e.key === "Home" ? 0
      : e.key === "End" ? marks.length - 1
      : null;
    if (next === null) return;
    e.preventDefault();
    setActive(next);
  };

  const line = marks.map((m, i) => `${i ? "L" : "M"}${m.x.toFixed(1)} ${m.y.toFixed(1)}`).join(" ");
  const area = marks.length > 1 ? `${line} L${marks[marks.length - 1]!.x.toFixed(1)} ${baseline} L${marks[0]!.x.toFixed(1)} ${baseline} Z` : "";

  return (
    <figure className={cn("hud flex min-w-0 flex-col", className)} aria-labelledby={`${id}-title`}>
      <figcaption className="flex items-start justify-between gap-3 px-4 pt-3.5">
        <div className="min-w-0">
          <h2 id={`${id}-title`} className="font-medium text-fg">{title}</h2>
          <p id={`${id}-caption`} className="text-xs text-fg-3">{caption}</p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={table}
          disabled={loading}
          onClick={() => setTable((t) => !t)}
          className="-mr-2 -mt-1 shrink-0"
        >
          {table ? <ChartNoAxesCombined size={14} aria-hidden /> : <Table2 size={14} aria-hidden />}
          {table ? "Chart" : "Table"}
          <span className="sr-only"> view of {title.toLowerCase()}</span>
        </Button>
      </figcaption>

      {loading ? (
        // The plot's own box, margins included: the chart is drawn exactly where its placeholder was.
        <div aria-hidden className="mx-1 mb-2 mt-1 animate-pulse rounded-md bg-panel-2" style={{ height: HEIGHT }} />
      ) : observed.length === 0 ? (
        <p className="mx-4 mb-2 mt-1 flex items-center justify-center text-center text-sm text-fg-3" style={{ minHeight: HEIGHT }}>
          No days observed yet. This fills in as you use your plan.
        </p>
      ) : table ? (
        <div className={cn("relative mx-4 mb-4 mt-2 max-h-56 overflow-y-auto rounded-md border border-line", stale && "opacity-60")} tabIndex={0} role="region" aria-label={`${title} by day`}>
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-panel-2 text-left text-xs text-fg-2">
              <tr>
                <th scope="col" className="px-3 py-1.5 font-medium">Day</th>
                <th scope="col" className="px-3 py-1.5 text-right font-medium">{valueHeader}</th>
              </tr>
            </thead>
            <tbody>
              {[...observed].reverse().map((p) => (
                <tr key={p.day} className="border-t border-line">
                  <th scope="row" className="px-3 py-1.5 text-left font-normal text-fg-2">{dayLabel(p.day)}</th>
                  <td className="tabular px-3 py-1.5 text-right text-fg">{format(p.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          ref={attach}
          role="slider"
          tabIndex={0}
          aria-label={`${title}, day by day. Use the arrow keys to read each day.`}
          aria-describedby={`${id}-caption`}
          aria-orientation="horizontal"
          aria-valuemin={0}
          aria-valuemax={Math.max(0, marks.length - 1)}
          aria-valuenow={active ?? Math.max(0, marks.length - 1)}
          aria-valuetext={current ? `${dayLabel(current.day)}: ${format(current.value)}` : last ? `Latest, ${dayLabel(last.day)}: ${format(last.value)}` : undefined}
          onPointerMove={onPointer}
          onPointerDown={onPointer}
          onPointerLeave={() => setActive(null)}
          onFocus={() => setActive((a) => a ?? marks.length - 1)}
          onBlur={() => setActive(null)}
          onKeyDown={onKey}
          className={cn("relative mx-1 mb-2 mt-1 touch-pan-y select-none rounded-md transition-opacity", stale && "opacity-60")}
          style={{ height: HEIGHT }}
        >
          {width > 0 ? (
            <svg width={width} height={HEIGHT} aria-hidden className="block overflow-visible text-[0.6875rem]">
              {scale.ticks.map((t) => (
                <g key={t}>
                  <line x1={left} x2={width - right} y1={yOf(t)} y2={yOf(t)} className={t === 0 ? "stroke-viz-axis" : "stroke-viz-grid"} strokeWidth={1} shapeRendering="crispEdges" />
                  <text x={left - 6} y={yOf(t)} dy="0.32em" textAnchor="end" className="fill-fg-3">{tick(t)}</text>
                </g>
              ))}
              {axisDays.map((m) => (
                <text key={m.day} x={m.x} y={HEIGHT - 6} textAnchor="middle" className="fill-fg-3">{shortDay(m.day)}</text>
              ))}

              {form === "line" ? (
                <>
                  {area ? <path d={area} className="fill-viz-1" opacity={0.1} /> : null}
                  {current ? <line x1={current.x} x2={current.x} y1={TOP} y2={baseline} className="stroke-fg-3" strokeWidth={1} shapeRendering="crispEdges" /> : null}
                  <path d={line} fill="none" className="stroke-viz-1" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                  {marks.length ? (
                    <>
                      <circle cx={marks[marks.length - 1]!.x} cy={marks[marks.length - 1]!.y} r={5} className="fill-viz-1 stroke-panel" strokeWidth={2} />
                      <text x={marks[marks.length - 1]!.x + 10} y={marks[marks.length - 1]!.y} dy="0.32em" className="fill-fg font-medium">{endLabel}</text>
                    </>
                  ) : null}
                  {current && active !== marks.length - 1 ? <circle cx={current.x} cy={current.y} r={5} className="fill-viz-1 stroke-panel" strokeWidth={2} /> : null}
                </>
              ) : (
                <>
                  {marks.map((m, i) => {
                    const h = Math.max(0, baseline - m.y);
                    const r = Math.min(4, columnW / 2, h);
                    const x0 = m.x - columnW / 2;
                    const d = `M${x0} ${baseline} V${m.y + r} Q${x0} ${m.y} ${x0 + r} ${m.y} H${x0 + columnW - r} Q${x0 + columnW} ${m.y} ${x0 + columnW} ${m.y + r} V${baseline} Z`;
                    return <path key={m.day} d={d} className="fill-viz-1" opacity={active === null || active === i ? 1 : 0.55} />;
                  })}
                  {marks.length ? (
                    <text x={marks[marks.length - 1]!.x} y={marks[marks.length - 1]!.y - 6} textAnchor="middle" className="fill-fg font-medium">{endLabel}</text>
                  ) : null}
                </>
              )}
            </svg>
          ) : null}

          {current ? (
            <div
              className="pointer-events-none absolute z-10 whitespace-nowrap rounded-md border border-line-strong bg-bg-2 px-2.5 py-1.5 text-xs shadow-lg"
              style={{
                top: Math.max(0, Math.min(current.y - 52, HEIGHT - 60)),
                left: current.x > width / 2 ? undefined : current.x + 12,
                right: current.x > width / 2 ? width - current.x + 12 : undefined,
              }}
            >
              <div className="flex items-center gap-1.5">
                <span aria-hidden className={cn("shrink-0 bg-viz-1", form === "line" ? "h-0.5 w-3 rounded-full" : "size-2 rounded-[2px]")} />
                <span className="text-sm font-semibold text-fg">{format(current.value)}</span>
              </div>
              <div className="text-fg-2">{dayLabel(current.day)}</div>
            </div>
          ) : null}
        </div>
      )}
    </figure>
  );
}
