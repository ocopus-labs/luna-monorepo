import { dateKey, formatDayKey } from '@ocopus/client-core';
import type { AgentUsageDay } from '@ocopus/client-core';

/**
 * Settings › Assistant usage (assistant brief §5.10): period maths on
 * business-local `YYYY-MM-DD` keys, and the daily series with missing days
 * drawn as 0. Pure, so the page stays thin and this is unit-tested.
 */

export const USAGE_MAX_DAYS = 366;

export interface UsagePeriod {
  from: string;
  to: string;
  preset: 'period' | 'last_30_days' | 'last_90_days' | 'custom';
}

export const USAGE_PRESETS = [
  { id: 'period', label: 'This allowance period' },
  { id: 'last_30_days', label: 'Last 30 days' },
  { id: 'last_90_days', label: 'Last 90 days' },
] as const;

const KEY = /^\d{4}-\d{2}-\d{2}$/;

/** Shift a `YYYY-MM-DD` key by whole days (calendar maths in UTC, no zone). */
export function addDays(key: string, days: number): string {
  const d = new Date(`${key}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Inclusive day count between two keys. */
export function spanDays(from: string, to: string): number {
  return (
    Math.round(
      (new Date(`${to}T00:00:00.000Z`).getTime() - new Date(`${from}T00:00:00.000Z`).getTime()) /
        86_400_000,
    ) + 1
  );
}

/** Today in the business zone. */
export function todayKey(timezone: string, now: Date = new Date()): string {
  return dateKey(now, { timeZone: timezone || undefined });
}

/**
 * The period a preset names. `period` is the current allowance period, from
 * its first business-local day to today.
 */
export function presetPeriod(
  preset: UsagePeriod['preset'],
  today: string,
  periodStartKey: string | null,
): UsagePeriod {
  if (preset === 'last_90_days') return { from: addDays(today, -89), to: today, preset };
  if (preset === 'period' && periodStartKey && periodStartKey <= today) {
    return { from: periodStartKey, to: today, preset };
  }
  return {
    from: addDays(today, -29),
    to: today,
    preset: preset === 'period' ? 'period' : 'last_30_days',
  };
}

/**
 * The period in the URL, if it is a valid range (≤ 366 days, not after
 * today); otherwise the current allowance period.
 */
export function periodFromUrl(
  params: URLSearchParams,
  today: string,
  periodStartKey: string | null,
): UsagePeriod {
  const from = params.get('from');
  const to = params.get('to');
  if (
    from &&
    to &&
    KEY.test(from) &&
    KEY.test(to) &&
    from <= to &&
    to <= today &&
    spanDays(from, to) <= USAGE_MAX_DAYS
  ) {
    const def = presetPeriod('period', today, periodStartKey);
    if (from === def.from && to === def.to) return def;
    return { from, to, preset: 'custom' };
  }
  return presetPeriod('period', today, periodStartKey);
}

/** Step a period back or forward by its own length; null past today. */
export function stepPeriod(
  period: UsagePeriod,
  direction: -1 | 1,
  today: string,
): UsagePeriod | null {
  const len = spanDays(period.from, period.to);
  const from = addDays(period.from, direction * len);
  const to = addDays(period.to, direction * len);
  if (from > today) return null;
  return { from, to: to > today ? today : to, preset: 'custom' };
}

/** Every day of the range, with the server's days filled in and the rest 0. */
export function fillDays(
  from: string,
  to: string,
  days: readonly AgentUsageDay[],
): AgentUsageDay[] {
  const byDate = new Map(days.map((d) => [d.date, d]));
  const out: AgentUsageDay[] = [];
  const total = Math.min(spanDays(from, to), USAGE_MAX_DAYS);
  for (let i = 0; i < total; i++) {
    const date = addDays(from, i);
    const hit = byDate.get(date);
    out.push({ date, messages: hit?.messages ?? 0, tokens: hit?.tokens ?? 0 });
  }
  return out;
}

/** "1 Oct" for a key (the short day without its weekday). */
export function shortDay(key: string): string {
  return formatDayKey(key).split(' ').slice(1).join(' ');
}

/** "1 Oct – 31 Oct" for two keys. */
export function rangeLabel(from: string, to: string): string {
  const a = shortDay(from);
  return from === to ? a : `${a} – ${shortDay(to)}`;
}

/** The allowance period's day keys: first local day, last local day (end is exclusive). */
export function periodKeys(
  periodStart: string,
  periodEnd: string,
  timezone: string,
): { start: string; last: string } | null {
  const s = new Date(periodStart);
  const e = new Date(periodEnd);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return null;
  const tz = { timeZone: timezone || undefined };
  return { start: dateKey(s, tz), last: dateKey(new Date(e.getTime() - 1), tz) };
}

/** Compact counts for the strip and the axis ("12.4k"). */
export function compactCount(n: number): string {
  if (n < 10_000) return n.toLocaleString('en-IN');
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 100_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}
