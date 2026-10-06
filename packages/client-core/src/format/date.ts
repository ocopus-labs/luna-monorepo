import { LAUNCH_CONFIG } from '@ocopus/domain';

/**
 * Date and time formatting (PRD 00 `FND-FR-83`): tenant times render in the
 * business's IANA zone (default `Asia/Kolkata` at launch), never the browser's.
 * Date-only values (report ranges, validity dates, "today") are `YYYY-MM-DD`
 * keys, not instants. This module is the only place allowed to call
 * `Intl.DateTimeFormat`/`toLocale*String`.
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

function locale(options: DateFormatOptions): string {
  return options.locale ?? LAUNCH_CONFIG.defaultLocale;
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
