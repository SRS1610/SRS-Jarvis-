import { describe, expect, it } from "vitest";
import { dayNumber, mean, niceScale } from "./scale";

describe("dayNumber", () => {
  it("keeps calendar gaps at their true width", () => {
    expect(dayNumber("2026-12-10") - dayNumber("2026-12-09")).toBe(1);
    expect(dayNumber("2026-12-01") - dayNumber("2026-11-27")).toBe(4);
    expect(dayNumber("2027-01-01") - dayNumber("2026-12-31")).toBe(1);
    expect(dayNumber("2028-03-01") - dayNumber("2028-02-28")).toBe(2);
  });
});

describe("niceScale", () => {
  it("ends on a round number at or above the data", () => {
    expect(niceScale(3)).toEqual({ top: 3, ticks: [0, 1, 2, 3] });
    expect(niceScale(100)).toEqual({ top: 100, ticks: [0, 50, 100] });
    expect(niceScale(87)).toEqual({ top: 100, ticks: [0, 50, 100] });
    expect(niceScale(0.84)).toEqual({ top: 1, ticks: [0, 0.5, 1] });
  });

  it("uses the unit's own round steps when given", () => {
    const minutes = [15, 30, 60, 120, 240];
    expect(niceScale(130, minutes)).toEqual({ top: 180, ticks: [0, 60, 120, 180] });
    expect(niceScale(44, minutes)).toEqual({ top: 45, ticks: [0, 15, 30, 45] });
    expect(niceScale(60, minutes)).toEqual({ top: 60, ticks: [0, 15, 30, 45, 60] });
  });

  it("still gives a usable axis when there is nothing to show", () => {
    for (const empty of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(niceScale(empty), String(empty)).toEqual({ top: 1, ticks: [0, 0.5, 1] });
    }
  });

  it("never draws more steps than asked, and never cuts the data off", () => {
    for (const max of [0.07, 0.4, 1, 2.3, 7, 9.99, 12, 48, 133, 999, 1001, 87654]) {
      for (const maxTicks of [3, 4, 6]) {
        const s = niceScale(max, undefined, maxTicks);
        expect(s.top, `${max}/${maxTicks}`).toBeGreaterThanOrEqual(max);
        expect(s.ticks.length - 1, `${max}/${maxTicks}`).toBeLessThanOrEqual(maxTicks);
        expect(s.ticks[0]).toBe(0);
        expect(s.ticks[s.ticks.length - 1]).toBeCloseTo(s.top);
      }
    }
  });
});

describe("mean", () => {
  it("averages, and has no answer for nothing", () => {
    expect(mean([1, 2, 3])).toBe(2);
    expect(mean([0.5])).toBe(0.5);
    expect(mean([])).toBeNull();
  });
});
