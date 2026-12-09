// Small pieces of arithmetic for charts: where a day sits on the axis and which round numbers to tick.

/** Days since the epoch for a "YYYY-MM-DD" key, so calendar gaps keep their true width. */
export function dayNumber(key: string): number {
  const [y, m, d] = key.split("-").map(Number);
  return Math.round(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) / 86_400_000);
}

export interface Scale {
  /** Top of the axis: the first clean number at or above the data. */
  top: number;
  ticks: number[];
}

/**
 * A scale from zero to a clean number with at most `maxTicks` steps.
 * `steps` lists the round step sizes of the unit (for minutes: 15, 30, 60...).
 */
export function niceScale(max: number, steps?: number[], maxTicks = 4): Scale {
  const high = Number.isFinite(max) && max > 0 ? max : 1;
  let step = 0;
  if (steps?.length) {
    step = steps.find((s) => high / s <= maxTicks) ?? steps[steps.length - 1]!;
  } else {
    const power = 10 ** Math.floor(Math.log10(high / maxTicks));
    step = [1, 2, 5, 10].map((m) => m * power).find((s) => high / s <= maxTicks) ?? 10 * power;
  }
  const count = Math.max(1, Math.ceil(high / step - 1e-9));
  const ticks = Array.from({ length: count + 1 }, (_, i) => +(i * step).toFixed(6));
  return { top: count * step, ticks };
}

/** Mean of the values, or null when there are none. */
export function mean(values: number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}
