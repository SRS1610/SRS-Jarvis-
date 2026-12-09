// Dates and durations, always shown in the owner's time zone.

const cache = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = timeZone + JSON.stringify(options);
  let f = cache.get(key);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat("en-GB", { ...options, timeZone });
    } catch {
      f = new Intl.DateTimeFormat("en-GB", options);
    }
    cache.set(key, f);
  }
  return f;
}

/** "14:30" */
export function time(iso: string, tz: string): string {
  return formatter(tz, { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
}

/** "Mon 9 Dec" */
export function day(iso: string, tz: string): string {
  return formatter(tz, { weekday: "short", day: "numeric", month: "short" }).format(new Date(iso));
}

/** "Monday 9 December" */
export function longDay(iso: string, tz: string): string {
  return formatter(tz, { weekday: "long", day: "numeric", month: "long" }).format(new Date(iso));
}

/** "2026-12-09" in the owner's zone. */
export function dayKey(iso: string | Date, tz: string): string {
  const parts = formatter(tz, { year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(typeof iso === "string" ? new Date(iso) : iso);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Minutes since midnight in the owner's zone. */
export function minuteOfDay(iso: string, tz: string): number {
  const [h, m] = time(iso, tz).split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** "due today 18:00" or "due Fri 11 Dec". */
export function dueText(iso: string, tz: string, now: number): string {
  return dayKey(iso, tz) === dayKey(new Date(now), tz) ? `due today ${time(iso, tz)}` : `due ${day(iso, tz)}`;
}

/** "45 min", "1 h 20 min", "2 h" */
export function duration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** "just now", "12 min ago", "3 h ago", "2 d ago" - relative to the server's clock. */
export function ago(iso: string, now: number): string {
  const m = Math.round((now - new Date(iso).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} d ago`;
}

/** "in 25 min", "in 2 h", or "now" for the next meeting. */
export function until(iso: string, now: number): string {
  const m = Math.round((new Date(iso).getTime() - now) / 60000);
  if (m <= 0) return "now";
  if (m < 60) return `in ${m} min`;
  return `in ${duration(m)}`;
}

export function dateTime(iso: string, tz: string): string {
  return `${day(iso, tz)}, ${time(iso, tz)}`;
}

/** A "YYYY-MM-DD" key as "Wed 9 Dec". */
export function keyDay(key: string): string {
  return day(`${key}T12:00:00Z`, "UTC");
}

/** A "YYYY-MM-DD" key as "9 Dec". */
export function keyDate(key: string): string {
  return formatter("UTC", { day: "numeric", month: "short" }).format(new Date(`${key}T12:00:00Z`));
}

export const SOURCE_LABEL: Record<string, string> = { gmail: "Email", whatsapp: "WhatsApp", sms: "SMS", calendar: "Calendar" };

/** Minutes the zone is ahead of UTC at the given instant. */
function offsetMinutes(utc: number, tz: string): number {
  const parts = formatter(tz, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(utc));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const local = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"));
  return Math.round((local - utc) / 60000);
}

/** An instant as the value of a datetime-local input, in the owner's zone: "2026-12-09T14:30". */
export function toLocalInput(iso: string, tz: string): string {
  return `${dayKey(iso, tz)}T${time(iso, tz)}`;
}

/** The reverse: a datetime-local value read in the owner's zone, as an ISO instant. */
export function fromLocalInput(value: string, tz: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!m) return null;
  const wall = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  let utc = wall - offsetMinutes(wall, tz) * 60000;
  utc = wall - offsetMinutes(utc, tz) * 60000; // settle across a daylight-saving change
  return new Date(utc).toISOString();
}

/** The instant a calendar day starts in the owner's zone. */
export function startOfDay(key: string, tz: string): string {
  return fromLocalInput(`${key}T00:00`, tz) ?? new Date().toISOString();
}

/** Move a "YYYY-MM-DD" key by whole days. */
export function addDays(key: string, days: number): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days)).toISOString().slice(0, 10);
}

/** "MS" for "Maria Santos". */
export function initials(name: string): string {
  const parts = name.replace(/[^\p{L}\p{N}\s]/gu, "").trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "")).toUpperCase() || "?";
}

/** "Priya, Tom and 2 others" */
export function people(names: string[], max = 2): string {
  if (names.length <= max) return names.join(names.length === 2 ? " and " : ", ");
  const rest = names.length - max;
  return `${names.slice(0, max).join(", ")} and ${rest} other${rest === 1 ? "" : "s"}`;
}

export const CHANNEL_LABEL: Record<string, string> = { email: "Email", gmail: "Email", whatsapp: "WhatsApp", sms: "SMS", calendar: "Calendar" };
