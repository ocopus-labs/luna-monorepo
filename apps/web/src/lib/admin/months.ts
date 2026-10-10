/**
 * IST month and day keys for the console (platform-admin §7: platform months
 * and days are Asia/Kolkata, whatever zone the admin's browser is in).
 */
const IST = 'Asia/Kolkata';

const dayFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: IST,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** `YYYY-MM-DD` of an instant in IST. */
export const istDay = (at: Date = new Date()) => dayFmt.format(at);

/** `YYYY-MM` of an instant in IST. */
export const istMonth = (at: Date = new Date()) => istDay(at).slice(0, 7);

export function shiftMonth(key: string, delta: number): string {
  const [y = 1970, m = 1] = key.split('-').map(Number);
  const i = y * 12 + (m - 1) + delta;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
}

export function shiftDay(key: string, delta: number): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) + delta * 86_400_000).toISOString().slice(0, 10);
}

/** Inclusive days from `from` to `to`. */
export function daysBetween(from: string, to: string): number {
  return (
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
  );
}

const monthLong = new Intl.DateTimeFormat('en-IN', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const monthShort = new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'UTC' });
const dayShort = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const dayLong = new Intl.DateTimeFormat('en-IN', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

/** "October 2026". */
export const monthLabel = (key: string) => monthLong.format(new Date(`${key}-01T00:00:00Z`));
/** "Oct". */
export const monthShortLabel = (key: string) => monthShort.format(new Date(`${key}-01T00:00:00Z`));
/** "8 Oct". */
export const dayLabel = (key: string) => dayShort.format(new Date(`${key}T00:00:00Z`));
/** "Thu, 8 Oct 2026". */
export const dayLongLabel = (key: string) => dayLong.format(new Date(`${key}T00:00:00Z`));
