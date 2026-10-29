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

export const DAY_MS = 86_400_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A `YYYY-MM-DD` day key. */
export type DayKey = string;

const KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The day number (days since 1970-01-01) of a valid key, or null. */
export function dayNumber(key: string): number | null {
  const m = KEY.exec(key);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  // 2026-02-30 is not a day.
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) {
    return null;
  }
  return Math.round(ms / DAY_MS);
}

/** The key of a day number. */
export function dayKey(n: number): DayKey {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday, for a day number. */
export function weekday(n: number): number {
  return new Date(n * DAY_MS).getUTCDay();
}

/** A valid IANA zone (an outlet saved with a typo falls back to UTC). */
export function validZone(tz: string | undefined): string {
  if (!tz) return 'UTC';
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

const partsFmt = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(tz: string): Intl.DateTimeFormat {
  let f = partsFmt.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    partsFmt.set(tz, f);
  }
  return f;
}

/** The wall clock in `tz` at an instant. */
export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export function wallClock(ms: number, tz: string): WallClock {
  const p: Record<string, number> = {};
  for (const part of partsFormatter(validZone(tz)).formatToParts(new Date(ms))) {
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
export function zoneOffset(ms: number, tz: string): number {
  const w = wallClock(ms, tz);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
  return asUtc - Math.floor(ms / MINUTE) * MINUTE;
}

/** The outlet's day number at an instant ("today" for that outlet). */
export function dayInZone(ms: number, tz: string): number {
  const w = wallClock(ms, tz);
  return Math.round(Date.UTC(w.year, w.month - 1, w.day) / DAY_MS);
}

/** The instant of a wall-clock time in `tz` (two passes settle a DST edge). */
export function zonedInstant(wallUtcMs: number, tz: string): number {
  let at = wallUtcMs - zoneOffset(wallUtcMs, tz);
  at = wallUtcMs - zoneOffset(at, tz);
  return at;
}

/** The steps a time axis may tick at, finest first. */
export const TIME_STEPS = [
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
] as const;

/** The finest step whose ticks are at least `minGap` px apart. */
export function timeStep(spanMs: number, widthPx: number, minGap: number): number {
  const pxPerMs = spanMs > 0 ? widthPx / spanMs : 0;
  for (const s of TIME_STEPS) if (s * pxPerMs >= minGap) return s;
  return TIME_STEPS[TIME_STEPS.length - 1] ?? DAY_MS;
}

/**
 * Tick instants every `step` from `start` to `end`, on the outlet's wall
 * clock: hours fall on the hour in `tz` (IST's :30 offset included), days
 * on the outlet's midnight (a DST day is 23 or 25 hours, still one tick).
 */
export function timeTicks(range: { start: number; end: number }, step: number, tz: string) {
  const zone = validZone(tz);
  const out: number[] = [];
  const wallStart = range.start + zoneOffset(range.start, zone);
  if (step >= DAY_MS) {
    const days = Math.round(step / DAY_MS);
    let d = Math.floor(wallStart / DAY_MS);
    if (days === 7) d -= (weekday(d) + 6) % 7; // weeks start on Monday
    for (; out.length < 400; d += days) {
      const at = zonedInstant(d * DAY_MS, zone);
      if (at > range.end) break;
      if (at >= range.start) out.push(at);
    }
    return out;
  }
  let wall = Math.ceil(wallStart / step) * step;
  for (; out.length < 400; wall += step) {
    const at = zonedInstant(wall, zone);
    if (at > range.end) break;
    if (at >= range.start && out[out.length - 1] !== at) out.push(at);
  }
  return out;
}

const labelFmt = new Map<string, Intl.DateTimeFormat>();

function formatter(key: string, make: () => Intl.DateTimeFormat) {
  let f = labelFmt.get(key);
  if (!f) {
    f = make();
    labelFmt.set(key, f);
  }
  return f;
}

/** "10:30" (the outlet's clock, 24 h as the till shows it). */
export function clockText(ms: number, tz: string): string {
  const zone = validZone(tz);
  return formatter(`c|${zone}`, () =>
    Intl.DateTimeFormat('en-IN', {
      timeZone: zone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }),
  ).format(ms);
}

/** "Thu 29 Oct" (the outlet's date). */
export function dateText(ms: number, tz: string): string {
  const zone = validZone(tz);
  return formatter(`d|${zone}`, () =>
    Intl.DateTimeFormat('en-IN', {
      timeZone: zone,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    }),
  ).format(ms);
}

/** A tick label: the clock below a day step; the date from a day up. */
export function tickText(ms: number, step: number, tz: string): string {
  return step >= DAY_MS ? dateText(ms, tz) : clockText(ms, tz);
}

/** "Thu 29 Oct" for a day number (UTC arithmetic: the key is already the outlet's day). */
export function dayText(n: number): string {
  return dateText(n * DAY_MS, 'UTC');
}

/** "Oct", "Oct 2026" for a day number. */
export function monthText(n: number, withYear = false): string {
  return formatter(`m|${withYear}`, () =>
    Intl.DateTimeFormat('en-IN', {
      timeZone: 'UTC',
      month: 'short',
      ...(withYear ? { year: 'numeric' as const } : {}),
    }),
  ).format(n * DAY_MS);
}

/** "Mon" … "Sun" for weekday 0–6 (0 = Sunday). */
export function weekdayText(wd: number): string {
  // 2026-10-04 was a Sunday.
  return formatter('w', () =>
    Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', weekday: 'short' }),
  ).format(Date.UTC(2026, 9, 4 + wd));
}
