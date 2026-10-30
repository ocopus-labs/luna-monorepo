/**
 * Dates and times in the **outlet's** timezone (VIZ-5, `currency-and-time`
 * skill): a calendar day is the outlet's business day, an hour on a Gantt
 * axis is the outlet's wall clock. Never the browser's: every conversion
 * goes through `Intl.DateTimeFormat` with an explicit IANA `timeZone`, and
 * day keys (`YYYY-MM-DD`, already the outlet's day, from the server's
 * `dateOnlyKeyInTz`) are plain calendar arithmetic in UTC, so a browser in
 * New York draws an Indian outlet's calendar exactly as one in Mumbai does.
 *
 * Pure data, no runtime: `test/chart-options-time.test.ts`.
 */

/** Milliseconds since the epoch (UTC): an instant. */
export type Instant = number;
/** A span of time in milliseconds. */
export type Millis = number;
/** An IANA timezone ("Asia/Kolkata"), the outlet's `business.timezone`. */
export type ZoneId = string;
/** Days since 1970-01-01 (a calendar day, no time). */
export type DayNum = number;
/** A `YYYY-MM-DD` day key. */
export type DayKey = string;
/** A wall-clock time read as if it were UTC (the arithmetic form of "10:00 in Mumbai"). */
export type WallMs = number;

export const DAY_MS: Millis = 86_400_000;
const MINUTE: Millis = 60_000;
const HOUR: Millis = 60 * MINUTE;

const KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The UTC date of a day number. */
const dateOf = (n: DayNum) => new Date(n * DAY_MS);

/** The day number (days since 1970-01-01) of a valid key, or null (2026-02-30 is not a day). */
export function dayNumber(key: DayKey): DayNum | null {
  const m = KEY.exec(key);
  if (!m) return null;
  const n = Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS);
  return dayKey(n) === key ? n : null;
}

/** The key of a day number. */
export function dayKey(n: DayNum): DayKey {
  return dateOf(n).toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday, for a day number. */
export function weekday(n: DayNum): number {
  return dateOf(n).getUTCDay();
}

/** Day of the month (1..31) of a day number. */
export function monthDay(n: DayNum): number {
  return dateOf(n).getUTCDate();
}

/** "2026-10": the month a day number is in. */
export function monthOf(n: DayNum): string {
  return dayKey(n).slice(0, 7);
}

const zones = new Map<string, ZoneId>();

/**
 * A valid IANA zone (an outlet saved with a typo falls back to UTC). The
 * check builds an `Intl.DateTimeFormat`, so it is memoised per zone (VIZ-7):
 * every day label goes through here, and a year calendar built ~730 of them
 * per mount (≈1 s on the tablet-class 4× CPU throttle).
 */
export function validZone(tz: ZoneId | undefined): ZoneId {
  if (!tz) return 'UTC';
  let zone = zones.get(tz);
  if (zone === undefined) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
      zone = tz;
    } catch {
      zone = 'UTC';
    }
    zones.set(tz, zone);
  }
  return zone;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** One cached formatter per zone and shape. */
function formatter(zone: ZoneId, shape: Intl.DateTimeFormatOptions, locale = 'en-IN') {
  const key = `${locale}|${zone}|${JSON.stringify(shape)}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, { ...shape, timeZone: zone });
    formatters.set(key, f);
  }
  return f;
}

const PARTS: Intl.DateTimeFormatOptions = {
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
};

/** The wall clock in `tz` at an instant. */
export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export function wallClock(ms: Instant, tz: ZoneId): WallClock {
  const p: Record<string, number> = {};
  for (const part of formatter(validZone(tz), PARTS, 'en-US').formatToParts(new Date(ms))) {
    if (part.type !== 'literal') p[part.type] = Number(part.value);
  }
  return {
    year: p.year ?? 1970,
    month: p.month ?? 1,
    day: p.day ?? 1,
    hour: (p.hour ?? 0) % 24,
    minute: p.minute ?? 0,
  };
}

/** Milliseconds `tz` is ahead of UTC at an instant (IST: +5:30). */
export function zoneOffset(ms: Instant, tz: ZoneId): Millis {
  const w = wallClock(ms, tz);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
  return asUtc - Math.floor(ms / MINUTE) * MINUTE;
}

/** The outlet's day number at an instant ("today" for that outlet). */
export function dayInZone(ms: Instant, tz: ZoneId): DayNum {
  const w = wallClock(ms, tz);
  return Math.round(Date.UTC(w.year, w.month - 1, w.day) / DAY_MS);
}

/** The instant of a wall-clock time in `tz` (two passes settle a DST edge). */
export function zonedInstant(wall: WallMs, tz: ZoneId): Instant {
  const first = wall - zoneOffset(wall, tz);
  return wall - zoneOffset(first, tz);
}

/** The steps a time axis may tick at, finest first. */
export const TIME_STEPS: readonly Millis[] = [
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  2 * HOUR,
  3 * HOUR,
  6 * HOUR,
  12 * HOUR,
  DAY_MS,
  2 * DAY_MS,
  7 * DAY_MS,
];

/** A time window: two instants. */
export interface TimeRange {
  start: Instant;
  end: Instant;
}

/** The finest step whose ticks are at least `room.gap` px apart over `room.width` px. */
export function timeStep(span: Millis, room: { width: number; gap: number }): Millis {
  const pxPerMs = span > 0 ? room.width / span : 0;
  return TIME_STEPS.find((s) => s * pxPerMs >= room.gap) ?? 7 * DAY_MS;
}

const MAX_TICKS = 400;

/** Day ticks: the outlet's midnights every `days` (weeks from Monday). */
function dayTicks(range: TimeRange, days: number, zone: ZoneId): Instant[] {
  let d = Math.floor((range.start + zoneOffset(range.start, zone)) / DAY_MS);
  if (days === 7) d -= (weekday(d) + 6) % 7;
  const out: Instant[] = [];
  for (let at = zonedInstant(d * DAY_MS, zone); at <= range.end && out.length < MAX_TICKS;) {
    if (at >= range.start) out.push(at);
    d += days;
    at = zonedInstant(d * DAY_MS, zone);
  }
  return out;
}

/** Clock ticks: every `step` on the outlet's wall clock (a repeated DST hour once). */
function clockTicks(range: TimeRange, step: Millis, zone: ZoneId): Instant[] {
  const out: Instant[] = [];
  let wall = Math.ceil((range.start + zoneOffset(range.start, zone)) / step) * step;
  for (let at = zonedInstant(wall, zone); at <= range.end && out.length < MAX_TICKS;) {
    if (at >= range.start && out[out.length - 1] !== at) out.push(at);
    wall += step;
    at = zonedInstant(wall, zone);
  }
  return out;
}

/**
 * Tick instants every `step` across a window, on the outlet's wall clock:
 * hours fall on the hour in `tz` (IST's :30 offset included), days on the
 * outlet's midnight (a DST day is 23 or 25 hours, still one tick).
 */
export function timeTicks(range: TimeRange, step: Millis, tz: ZoneId): Instant[] {
  const zone = validZone(tz);
  return step >= DAY_MS
    ? dayTicks(range, Math.round(step / DAY_MS), zone)
    : clockTicks(range, step, zone);
}

const CLOCK: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
const DATE: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' };

/** "10:30" (the outlet's clock, 24 h as the till shows it). */
export function clockText(ms: Instant, tz: ZoneId): string {
  return formatter(validZone(tz), CLOCK).format(ms);
}

/** "Thu, 29 Oct" (the outlet's date). */
export function dateText(ms: Instant, tz: ZoneId): string {
  return formatter(validZone(tz), DATE).format(ms);
}

/** A tick label: the clock below a day step; the date from a day up. */
export function tickText(ms: Instant, step: Millis, tz: ZoneId): string {
  return step >= DAY_MS ? dateText(ms, tz) : clockText(ms, tz);
}

/** "Thu, 29 Oct" for a day number (UTC arithmetic: the key is already the outlet's day). */
export function dayText(n: DayNum): string {
  return dateText(n * DAY_MS, 'UTC');
}

/** "Oct", or "Oct 2026" with the year. */
export function monthText(n: DayNum, withYear = false): string {
  const shape: Intl.DateTimeFormatOptions = withYear
    ? { month: 'short', year: 'numeric' }
    : { month: 'short' };
  return formatter('UTC', shape).format(n * DAY_MS);
}

/** "Mon" … "Sun" for weekday 0–6 (0 = Sunday). */
export function weekdayText(wd: number): string {
  // 2026-10-04 was a Sunday.
  return formatter('UTC', { weekday: 'short' }).format(Date.UTC(2026, 9, 4 + wd));
}
