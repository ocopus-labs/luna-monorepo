import { m } from '@ocopus/i18n/messages';
import { spanDays } from '../finance/period';
import { uiDateLocale } from '../format/date';
import type { AnalyticsChange, HomeComparison, HomeHourBucket } from './api';

/**
 * View helpers for the business home (analytics-brief §3 "Comparisons",
 * §6.1). Pure presentation of server values: nothing here adds, subtracts
 * or averages money. Date keys are business-timezone `YYYY-MM-DD`, so the
 * words are the business's days whatever the browser's zone.
 */

const keyDate = (key: string) => new Date(`${key}T00:00:00Z`);
const dayMonth = (key: string) =>
  new Intl.DateTimeFormat(uiDateLocale(), { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
    keyDate(key),
  );

/** "Fri" for a date key, in the UI language. */
export const weekdayOf = (key: string) =>
  new Intl.DateTimeFormat(uiDateLocale(), { weekday: 'short', timeZone: 'UTC' }).format(keyDate(key));

/**
 * What a figure is compared with, in words (D4): "vs last Fri by 14:05" for
 * today, "vs Thu, 9 Oct" for another single day, "vs previous 7 days" for a
 * range, "vs the same days last week" for an analytics week compare. A
 * range still open today says where the comparison stops.
 */
export function comparisonLabel(c: HomeComparison): string {
  const time = c.cutoff;
  if (c.mode === 'same_weekday') {
    const day = weekdayOf(c.from);
    return time ? m.dash_cc_vs_last_weekday_by({ day, time }) : m.dash_cc_vs_last_weekday({ day });
  }
  if (c.mode === 'previous_week') {
    return time
      ? m.dash_cc_vs_same_days_last_week_up_to({ time })
      : m.dash_cc_vs_same_days_last_week();
  }
  const days = spanDays(c.from, c.to);
  if (days === 1) {
    const day = weekdayOf(c.from);
    const date = dayMonth(c.from);
    return time ? m.dash_cc_vs_day_by({ day, date, time }) : m.dash_cc_vs_day({ day, date });
  }
  return time
    ? m.dash_cc_vs_previous_days_up_to({ count: days, time })
    : m.dash_cc_vs_previous_days({ count: days });
}

export type DeltaDirection = 'up' | 'down' | 'flat' | 'new';

export interface DeltaView {
  direction: DeltaDirection;
  /** "12%" / "new" / "no change". */
  amount: string;
  /** Status tone: up is good unless `higherIsBetter` is false (refunds). */
  tone: 'success' | 'destructive' | 'muted';
}

/**
 * A server delta as words + a tone (never colour alone). `changePct` null
 * means the base was 0: "new" when there is something now, else no change.
 */
export function deltaView(
  change: AnalyticsChange | null | undefined,
  options: { higherIsBetter?: boolean } = {},
): DeltaView | null {
  if (!change) return null;
  const better = options.higherIsBetter ?? true;
  if (change.changePct === null) {
    return change.change > 0
      ? { direction: 'new', amount: m.dash_cc_delta_new(), tone: 'muted' }
      : { direction: 'flat', amount: m.dash_cc_delta_no_change(), tone: 'muted' };
  }
  if (change.changePct === 0 || change.change === 0) {
    return { direction: 'flat', amount: m.dash_cc_delta_no_change(), tone: 'muted' };
  }
  const up = change.changePct > 0;
  const pct = Math.abs(change.changePct);
  return {
    direction: up ? 'up' : 'down',
    amount: `${pct >= 10 ? Math.round(pct) : pct.toFixed(1).replace(/\.0$/, '')}%`,
    tone: up === better ? 'success' : 'destructive',
  };
}

/** "09:00" for an hour of day. */
export const hourLabel = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

/**
 * The hours the chart draws (an01): the business's trading hours over the
 * last 28 days padded by one either side, widened to any hour with orders
 * in either window and to the current hour; 08:00–22:00 with no history.
 */
export function chartHours(
  buckets: readonly Pick<HomeHourBucket, 'hour' | 'orders' | 'previousOrders'>[],
  trading: { first: number; last: number } | null | undefined,
  currentHour: number | null | undefined,
): number[] {
  let first = trading ? trading.first - 1 : 8;
  let last = trading ? trading.last + 1 : 22;
  for (const b of buckets) {
    if (b.orders > 0 || b.previousOrders > 0) {
      first = Math.min(first, b.hour);
      last = Math.max(last, b.hour);
    }
  }
  if (typeof currentHour === 'number') {
    first = Math.min(first, currentHour);
    last = Math.max(last, currentHour);
  }
  first = Math.max(0, first);
  last = Math.min(23, last);
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

/** "18 min", "1 h 05 min". */
export function minutesWords(minutes: number): string {
  if (minutes < 60) return m.format_cc_minutes({ minutes });
  const h = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0
    ? m.format_cc_hours({ hours: h })
    : m.format_cc_hours_minutes({ hours: h, minutes: String(rest).padStart(2, '0') });
}

const UNIT_WORDS: Readonly<Record<string, () => string>> = {
  piece: () => '',
  pc: () => '',
  l: () => 'L',
  ml: () => 'ml',
  kg: () => 'kg',
  g: () => 'g',
  dozen: () => m.inv_cc_unit_dozen(),
};

/** "Paneer 0.4 kg, Milk 2 L, Cups 40": the first `n` low items, inline. */
export function lowStockWords(
  items: readonly { name: string; quantity: number; unit: string }[],
  n = 3,
): string {
  return items
    .slice(0, n)
    .map((i) => {
      const unit = UNIT_WORDS[i.unit.toLowerCase()]?.() ?? i.unit;
      const qty = Number.isInteger(i.quantity)
        ? String(i.quantity)
        : String(Math.round(i.quantity * 100) / 100);
      return `${i.name} ${qty}${unit ? ` ${unit}` : ''}`;
    })
    .join(', ');
}

/** Axis ticks for money: "₹1.2L", "₹850" (en-IN compact). Display only. */
export function formatMoneyCompact(value: number, currency: string, locale = 'en-IN'): string {
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(value);
  } catch {
    return String(value);
  }
}
