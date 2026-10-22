import { LAUNCH_CONFIG } from '@ocopus/domain/browser';
import { dateLocale } from '@ocopus/i18n';
import { m } from '@ocopus/i18n/messages';
import { getLocale } from '@ocopus/i18n/runtime';

/**
 * Date and time formatting (PRD 00 `FND-FR-83`): tenant times render in the
 * business's IANA zone (default `Asia/Kolkata` at launch), never the browser's.
 * Date-only values (report ranges, validity dates, "today") are `YYYY-MM-DD`
 * keys, not instants. This module is the only place allowed to call
 * `Intl.DateTimeFormat`/`toLocale*String`.
 *
 * Language (i18n-plan §3.3): with no `locale` option, dates follow the active
 * UI language (`getLocale()`, which the web app keeps reactive) through
 * `dateLocale()`: Hindi and Marathi month and day names, always Western
 * digits (`6 अक्टू॰ 2026`). Numbers never follow it (see money.ts).
 */

export type Instant = string | number | Date;

export interface DateFormatOptions {
  timeZone?: string;
  locale?: string;
}

function toDate(value: Instant): Date {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new RangeError(`Invalid date: ${String(value)}`);
  return date;
}

function zone(options: DateFormatOptions): string {
  return options.timeZone ?? LAUNCH_CONFIG.defaultTimezone;
}

/** The active UI language's date locale (`en-IN`, `hi-IN-u-nu-latn`, …). */
export function uiDateLocale(): string {
  return dateLocale(getLocale());
}

function locale(options: DateFormatOptions): string {
  return options.locale ? dateLocale(options.locale) : uiDateLocale();
}

/** `6 Oct 2026, 14:05` in the business zone (24 h). */
export function formatDateTime(value: Instant, options: DateFormatOptions = {}): string {
  return new Intl.DateTimeFormat(locale(options), {
    timeZone: zone(options),
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(toDate(value));
}

/** `6 Oct 2026` in the business zone. */
export function formatDate(value: Instant, options: DateFormatOptions = {}): string {
  return new Intl.DateTimeFormat(locale(options), {
    timeZone: zone(options),
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(toDate(value));
}

/** `14:05` in the business zone. */
export function formatTime(value: Instant, options: DateFormatOptions = {}): string {
  return new Intl.DateTimeFormat(locale(options), {
    timeZone: zone(options),
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(toDate(value));
}

/** The calendar day an instant falls on in a zone, as a `YYYY-MM-DD` key. */
export function dateKey(value: Instant, options: Pick<DateFormatOptions, 'timeZone'> = {}): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone(options),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(toDate(value));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Format a date key without any zone shift (`'2026-11-01'` → `1 Nov 2026`). */
export function formatDateKey(
  key: string,
  options: Pick<DateFormatOptions, 'locale'> = {},
): string {
  const match = DATE_KEY.exec(key);
  if (!match) throw new RangeError(`Invalid date key: ${key}`);
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return new Intl.DateTimeFormat(locale(options), {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

/** A date key as a short day: `Tue 7 Oct` (tables-brief §5.1). */
export function formatDayKey(key: string, options: Pick<DateFormatOptions, 'locale'> = {}): string {
  const match = DATE_KEY.exec(key);
  if (!match) throw new RangeError(`Invalid date key: ${key}`);
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  const tag = locale(options);
  const formatter = new Intl.DateTimeFormat(tag, {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
  // Other languages keep their own order and punctuation (`मंगल, 7 अक्टू॰`);
  // English keeps the compact `Tue 7 Oct` the screens were designed with.
  if (!tag.startsWith('en')) return formatter.format(date);
  const parts = formatter.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('weekday')} ${get('day')} ${get('month')}`;
}

/**
 * A date key's short weekday, day number and short month in the UI language
 * (`{ weekday: 'Sat', day: '24', month: 'Oct' }`), for date strips (CX12).
 * The day is always Western digits.
 */
export function dayKeyParts(
  key: string,
  options: Pick<DateFormatOptions, 'locale'> = {},
): { weekday: string; day: string; month: string } {
  const match = DATE_KEY.exec(key);
  if (!match) throw new RangeError(`Invalid date key: ${key}`);
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  const parts = new Intl.DateTimeFormat(locale(options), {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return { weekday: get('weekday'), day: String(Number(match[3])), month: get('month') };
}

/**
 * The device's IANA zone. Account pages have no business, so their times
 * (sessions, consent history) use the device zone and say so (PRD 01 §8).
 */
export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || LAUNCH_CONFIG.defaultTimezone;
  } catch {
    return LAUNCH_CONFIG.defaultTimezone;
  }
}

/** A short zone name for a label, e.g. `IST` or `GMT+5:30`. */
export function timeZoneLabel(timeZone: string, at: Instant = Date.now(), locale?: string): string {
  // Zone abbreviations (`IST`) stay English: they read the same to everyone.
  const parts = new Intl.DateTimeFormat(locale ?? LAUNCH_CONFIG.defaultLocale, {
    timeZone,
    timeZoneName: 'short',
  }).formatToParts(toDate(at));
  return parts.find((p) => p.type === 'timeZoneName')?.value ?? timeZone;
}

/**
 * "3 days ago", "in 2 hours", "just now" relative to `now`, in the UI
 * language. Hindi `कल` means both yesterday and tomorrow, so a whole day away
 * reads as a number (`1 दिन पहले`) there rather than the ambiguous word.
 */
export function formatRelative(value: Instant, now: Instant = Date.now(), locale?: string): string {
  const diffSeconds = Math.round((toDate(value).getTime() - toDate(now).getTime()) / 1000);
  const abs = Math.abs(diffSeconds);
  const tag = locale ? dateLocale(locale) : uiDateLocale();
  if (abs < 45) return m.format_just_now({}, { locale: uiLanguage(tag) });
  const rtf = new Intl.RelativeTimeFormat(tag, {
    numeric: tag.startsWith('hi') ? 'always' : 'auto',
  });
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 31_536_000],
    ['month', 2_592_000],
    ['week', 604_800],
    ['day', 86_400],
    ['hour', 3600],
    ['minute', 60],
  ];
  for (const [unit, seconds] of units) {
    if (abs >= seconds) return rtf.format(Math.round(diffSeconds / seconds), unit);
  }
  return m.format_just_now({}, { locale: uiLanguage(tag) });
}

/** The message locale for a date locale tag (`hi-IN-u-nu-latn` → `hi`). */
function uiLanguage(tag: string): 'en' | 'hi' | 'mr' {
  const language = tag.slice(0, 2);
  return language === 'hi' || language === 'mr' ? language : 'en';
}

/** A user's display preferences (BE-36), as the account area applies them. */
export interface UserDateStyle {
  readonly timeZone: string;
  /** `DD/MM/YYYY`, `MM/DD/YYYY` or `YYYY-MM-DD`. */
  readonly dateFormat: string;
  /** `12h` or `24h`. */
  readonly timeFormat: string;
}

/** `06/10/2026`, `10/06/2026` or `2026-10-06` in the given zone. */
export function formatUserDate(value: Instant, style: UserDateStyle): string {
  const [year, month, day] = dateKey(value, { timeZone: style.timeZone }).split('-');
  switch (style.dateFormat) {
    case 'MM/DD/YYYY':
      return `${month}/${day}/${year}`;
    case 'YYYY-MM-DD':
      return `${year}-${month}-${day}`;
    default:
      return `${day}/${month}/${year}`;
  }
}

/** `2:30 pm` or `14:30` in the given zone. */
export function formatUserTime(value: Instant, style: UserDateStyle): string {
  const h12 = style.timeFormat === '12h';
  const parts = new Intl.DateTimeFormat(uiDateLocale(), {
    timeZone: style.timeZone,
    hour: h12 ? 'numeric' : '2-digit',
    minute: '2-digit',
    hourCycle: h12 ? 'h12' : 'h23',
  }).formatToParts(toDate(value));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return h12
    ? `${get('hour')}:${get('minute')} ${get('dayPeriod').toLowerCase()}`
    : `${get('hour')}:${get('minute')}`;
}

/**
 * `9:14 pm`, or `9:14:05 pm` with `seconds`, in the zone (default IST): the
 * customer-facing 12-hour clock of the trackers and the maintenance page.
 */
export function formatClockTime(
  value: Instant,
  options: { timeZone?: string; seconds?: boolean } = {},
): string {
  const parts = new Intl.DateTimeFormat(uiDateLocale(), {
    timeZone: options.timeZone ?? LAUNCH_CONFIG.defaultTimezone,
    hour: 'numeric',
    minute: '2-digit',
    ...(options.seconds && { second: '2-digit' }),
    hourCycle: 'h12',
  }).formatToParts(toDate(value));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const sec = options.seconds ? `:${get('second')}` : '';
  return `${get('hour')}:${get('minute')}${sec} ${get('dayPeriod').toLowerCase()}`;
}

export function formatUserDateTime(value: Instant, style: UserDateStyle): string {
  return `${formatUserDate(value, style)}, ${formatUserTime(value, style)}`;
}

/** Every IANA zone the runtime knows, for a time-zone picker. */
export function supportedTimeZones(): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf(key: string): string[] }).supportedValuesOf(
      'timeZone',
    );
  } catch {
    return [LAUNCH_CONFIG.defaultTimezone];
  }
}

/** Offset of `timeZone` from UTC at instant `t`, in ms (wall clock − UTC). */
function zoneOffsetMs(t: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(t));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const wall = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return wall - Math.floor(t / 1000) * 1000;
}

/**
 * The instant a business day starts (`'2026-10-07'` in Asia/Kolkata →
 * `2026-10-06T18:30:00.000Z`). Date filters send these bounds, so "today"
 * means the business's day, not the device's or UTC's (GAPS-46).
 */
export function zonedDayStart(key: string, timeZone: string): string {
  const match = DATE_KEY.exec(key);
  if (!match) throw new RangeError(`Invalid date key: ${key}`);
  const guess = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  let start = guess - zoneOffsetMs(guess, timeZone);
  start = guess - zoneOffsetMs(start, timeZone);
  return new Date(start).toISOString();
}

/** `Mar 2025` in the business zone ("Customer since Mar 2025"). */
export function formatMonthYear(value: Instant, options: DateFormatOptions = {}): string {
  return new Intl.DateTimeFormat(locale(options), {
    timeZone: zone(options),
    month: 'short',
    year: 'numeric',
  }).format(toDate(value));
}
