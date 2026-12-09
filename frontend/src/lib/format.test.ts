import { describe, expect, it } from "vitest";
import {
  addDays, ago, dateTime, day, dayKey, dueText, duration, fromLocalInput, initials, keyDate, keyDay, longDay, minuteOfDay, people, startOfDay, time,
  toLocalInput, until,
} from "./format";

const MANILA = "Asia/Manila";
const at = (iso: string) => new Date(iso).getTime();

describe("times in the owner's zone", () => {
  it("shows the wall clock of the zone, on a 24-hour clock", () => {
    expect(time("2026-12-10T00:45:00Z", MANILA)).toBe("08:45");
    expect(time("2026-12-10T09:30:00Z", MANILA)).toBe("17:30");
    expect(time("2026-12-10T00:45:00Z", "America/Los_Angeles")).toBe("16:45");
    // Midnight is 00:00, never 24:00.
    expect(time("2026-12-09T16:00:00Z", MANILA)).toBe("00:00");
    expect(minuteOfDay("2026-12-10T00:45:00Z", MANILA)).toBe(525);
    expect(minuteOfDay("2026-12-09T16:00:00Z", MANILA)).toBe(0);
  });

  it("names the day the zone is in", () => {
    expect(day("2026-12-10T00:45:00Z", MANILA)).toBe("Thu 10 Dec");
    expect(longDay("2026-12-10T00:45:00Z", MANILA)).toBe("Thursday 10 December");
    expect(dateTime("2026-12-10T00:45:00Z", MANILA)).toBe("Thu 10 Dec, 08:45");
    // 17:00 UTC is already tomorrow in Manila and still this morning in Los Angeles.
    expect(dayKey("2026-12-09T17:00:00Z", MANILA)).toBe("2026-12-10");
    expect(dayKey("2026-12-09T17:00:00Z", "America/Los_Angeles")).toBe("2026-12-09");
    expect(dayKey(new Date("2026-12-09T17:00:00Z"), "UTC")).toBe("2026-12-09");
  });

  it("falls back instead of failing on an unknown zone", () => {
    expect(time("2026-12-10T00:45:00Z", "Not/AZone")).toMatch(/^\d{2}:\d{2}$/);
  });

  it("says when something is due", () => {
    const now = at("2026-12-10T00:45:00Z");
    expect(dueText("2026-12-10T10:00:00Z", MANILA, now)).toBe("due today 18:00");
    expect(dueText("2026-12-11T10:00:00Z", MANILA, now)).toBe("due Fri 11 Dec");
    // Late evening UTC is the next day in Manila.
    expect(dueText("2026-12-10T17:30:00Z", MANILA, now)).toBe("due Fri 11 Dec");
  });
});

describe("durations and distances in time", () => {
  it("writes durations in hours and minutes", () => {
    expect(duration(45)).toBe("45 min");
    expect(duration(80)).toBe("1 h 20 min");
    expect(duration(120)).toBe("2 h");
    expect(duration(59.6)).toBe("1 h");
    expect(duration(-5)).toBe("0 min");
  });

  it("says how long ago and how soon", () => {
    const now = at("2026-12-10T08:00:00Z");
    expect(ago("2026-12-10T07:59:40Z", now)).toBe("just now");
    expect(ago("2026-12-10T07:48:00Z", now)).toBe("12 min ago");
    expect(ago("2026-12-10T05:00:00Z", now)).toBe("3 h ago");
    expect(ago("2026-12-08T08:00:00Z", now)).toBe("2 d ago");
    expect(until("2026-12-10T07:00:00Z", now)).toBe("now");
    expect(until("2026-12-10T08:25:00Z", now)).toBe("in 25 min");
    expect(until("2026-12-10T10:00:00Z", now)).toBe("in 2 h");
    expect(until("2026-12-10T09:30:00Z", now)).toBe("in 1 h 30 min");
  });
});

describe("calendar days", () => {
  it("formats and moves day keys", () => {
    expect(keyDay("2026-12-09")).toBe("Wed 9 Dec");
    expect(keyDate("2026-12-09")).toBe("9 Dec");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-12-10", 0)).toBe("2026-12-10");
  });

  it("finds the start of a day in the zone", () => {
    expect(startOfDay("2026-12-10", MANILA)).toBe("2026-12-09T16:00:00.000Z");
    expect(startOfDay("2026-12-10", "UTC")).toBe("2026-12-10T00:00:00.000Z");
    expect(startOfDay("2026-07-01", "America/New_York")).toBe("2026-07-01T04:00:00.000Z");
  });
});

describe("date and time fields", () => {
  it("reads a field in the owner's zone and writes it back the same", () => {
    expect(fromLocalInput("2026-12-10T14:30", MANILA)).toBe("2026-12-10T06:30:00.000Z");
    expect(toLocalInput("2026-12-10T06:30:00Z", MANILA)).toBe("2026-12-10T14:30");
    for (const tz of [MANILA, "Europe/London", "America/New_York", "Australia/Sydney", "Asia/Kolkata", "UTC"]) {
      for (const value of ["2026-01-15T09:00", "2026-06-30T23:45", "2026-12-10T00:00", "2026-11-01T12:00", "2026-03-29T12:00"]) {
        const iso = fromLocalInput(value, tz);
        expect(iso, `${value} ${tz}`).not.toBeNull();
        expect(toLocalInput(iso!, tz), `${value} ${tz}`).toBe(value);
      }
    }
  });

  it("follows daylight saving", () => {
    // London is on UTC in winter and an hour ahead in summer.
    expect(fromLocalInput("2026-01-15T09:00", "Europe/London")).toBe("2026-01-15T09:00:00.000Z");
    expect(fromLocalInput("2026-07-15T09:00", "Europe/London")).toBe("2026-07-15T08:00:00.000Z");
    // New York, the afternoon after the clocks went back.
    expect(fromLocalInput("2026-11-01T12:00", "America/New_York")).toBe("2026-11-01T17:00:00.000Z");
  });

  it("rejects text that is not a date and time", () => {
    expect(fromLocalInput("tomorrow", MANILA)).toBeNull();
    expect(fromLocalInput("", MANILA)).toBeNull();
  });
});

describe("names", () => {
  it("makes initials", () => {
    expect(initials("Maria Santos")).toBe("MS");
    expect(initials("maria de la cruz")).toBe("MC");
    expect(initials("Cher")).toBe("C");
    expect(initials("  ")).toBe("?");
    expect(initials("Åsa Öberg")).toBe("ÅÖ");
  });

  it("lists people without running long", () => {
    expect(people([])).toBe("");
    expect(people(["Priya"])).toBe("Priya");
    expect(people(["Priya", "Tom"])).toBe("Priya and Tom");
    expect(people(["Priya", "Tom", "Sofia"])).toBe("Priya, Tom and 1 other");
    expect(people(["Priya", "Tom", "Sofia", "David"])).toBe("Priya, Tom and 2 others");
    expect(people(["Priya", "Tom", "Sofia"], 3)).toBe("Priya, Tom, Sofia");
  });
});
