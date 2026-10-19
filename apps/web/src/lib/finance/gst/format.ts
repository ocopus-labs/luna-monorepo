import { uiDateLocale } from '@ocopus/client-core';

/** "5 Oct" for a `YYYY-MM-DD` key (a calendar date: no zone shift). */
export function shortDate(key: string): string {
  return new Intl.DateTimeFormat(uiDateLocale(), {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
  }).format(new Date(`${key}T00:00:00Z`));
}

/** "5 Oct 2026". */
export function longDate(key: string): string {
  return new Intl.DateTimeFormat(uiDateLocale(), {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(`${key}T00:00:00Z`));
}

/** "1 – 30 Sep 2026", "1 Apr – 9 Oct 2026", "5 Oct 2026". */
export function rangeLabel(from: string, to: string): string {
  if (from === to) return longDate(from);
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  const sameMonth = sameYear && from.slice(0, 7) === to.slice(0, 7);
  const fmt = (key: string, opts: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(uiDateLocale(), { timeZone: 'UTC', ...opts }).format(
      new Date(`${key}T00:00:00Z`),
    );
  const start = sameMonth
    ? fmt(from, { day: 'numeric' })
    : sameYear
      ? fmt(from, { day: 'numeric', month: 'short' })
      : longDate(from);
  return `${start} – ${longDate(to)}`;
}
