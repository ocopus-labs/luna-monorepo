import type { OrderActivity } from '@ocopus/client-core';
import type { CalendarDay, RoseDatum } from '@ocopus/ui/charts';

/**
 * UI-4d: the Orders charts' data from `GET …/orders/activity` (counts only).
 * Every time is the outlet's own clock (`timeZone`), never the browser's.
 */

/** The hour (0–23) of `ms` on the outlet's clock. */
export function hourInZone(ms: number, timeZone: string): number {
  const h = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    hourCycle: 'h23',
    timeZone,
  }).format(ms);
  return Number(h) % 24;
}

/** `YYYY-MM-DD` moved by `days` calendar days. */
export function addDays(key: string, days: number): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The short weekday of a day key ("Thu"), in the UI's date language. */
export function weekdayShort(key: string, locale = 'en-IN'): string {
  return new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(
    Date.parse(`${key}T12:00:00Z`),
  );
}

/** Orders placed up to and including `hour` (the hours so far today). */
export function ordersBy(activity: OrderActivity | null | undefined, hour: number): number | null {
  if (!activity?.hours) return null;
  return activity.hours.filter((h) => h.hour <= hour).reduce((a, h) => a + h.orders, 0);
}

const pad = (h: number) => String(h).padStart(2, '0');

/** "09:00 to 10:00". */
export function hourRange(h: number, to: string): string {
  return `${pad(h)}:00 ${to} ${pad((h + 1) % 24)}:00`;
}

/**
 * The 24 petals of today's orders by hour. Every hour is drawn (a rose is a
 * clock); the rim labels name every third hour so they never collide.
 */
export function rosePetals(
  activity: OrderActivity,
  words: { to: string; orders: (count: number) => string },
): RoseDatum[] {
  return (activity.hours ?? []).map((h) => ({
    id: `h-${h.hour}`,
    label: h.hour % 3 === 0 ? pad(h.hour) : '',
    longLabel: hourRange(h.hour, words.to),
    value: h.orders,
    display: words.orders(h.orders),
  }));
}

/** The busiest hour(s) of the window, for the lime petals (none on a zero day). */
export function busiestHours(activity: OrderActivity): string[] {
  const hours = activity.hours ?? [];
  const top = Math.max(0, ...hours.map((h) => h.orders));
  if (top === 0) return [];
  return hours.filter((h) => h.orders === top).map((h) => `h-${h.hour}`);
}

/** The calendar's days: orders placed (cancelled ones left out). */
export function calendarDays(
  activity: OrderActivity,
  orders: (count: number) => string,
): CalendarDay[] {
  return activity.days.map((d) => ({
    date: d.date,
    value: d.orders,
    display: orders(d.orders),
    short: String(d.orders),
  }));
}

/** The window's total orders (zero means the calendar has nothing to say). */
export function totalOrders(activity: OrderActivity | null | undefined): number {
  return activity ? activity.days.reduce((a, d) => a + d.orders, 0) : 0;
}
