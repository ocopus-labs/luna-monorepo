import {
  PERIOD_PRESETS,
  addDays,
  isValidPeriod,
  presetPeriod,
  spanDays,
  stepPeriod,
  type Period,
  type PeriodPreset,
} from '../finance/period';
import { m } from '@ocopus/i18n/messages';
import { uiDateLocale } from '../format/date';
import type { CompareMode, HeatmapData } from './api';

/**
 * The analytics page's range and comparison (analytics-brief §5.1, an09,
 * an19): the Finance presets plus two rolling ones ("Last 7 days", "Last 30
 * days", labelled as rolling), and `?compare=prev|week`. Date keys are
 * business-timezone `YYYY-MM-DD`; the server resolves them in the business
 * zone. Nothing here touches money.
 */

export type AnalyticsPreset = PeriodPreset | 'last_7_days' | 'last_30_days';

export interface AnalyticsPeriod {
  readonly from: string;
  readonly to: string;
  readonly preset: AnalyticsPreset;
}

const ROLLING: Readonly<Record<'last_7_days' | 'last_30_days', number>> = {
  last_7_days: 7,
  last_30_days: 30,
};

/** `label` is a getter (the Finance presets' too): each read is in the current UI language. */
export const ANALYTICS_PRESETS: readonly {
  id: Exclude<AnalyticsPreset, 'custom'>;
  readonly label: string;
}[] = [
  PERIOD_PRESETS[0]!, // Today
  PERIOD_PRESETS[1]!, // Yesterday
  {
    id: 'last_7_days',
    get label() {
      return m.dash_cc_preset_last_7_days();
    },
  },
  {
    id: 'last_30_days',
    get label() {
      return m.dash_cc_preset_last_30_days();
    },
  },
  ...PERIOD_PRESETS.slice(2), // This week, This month, Last month
];

/**
 * CQ-21 (R-19): Analytics (trends) opens on the last 7 days: a trend needs
 * more than one day, and a week is what an owner compares first.
 */
export const ANALYTICS_DEFAULT_PRESET = 'last_7_days' as const;

/** CQ-21 (R-19): Reports open on today, the day being closed. */
export const REPORTS_DEFAULT_PRESET = 'today' as const;

export function analyticsPresetPeriod(
  preset: Exclude<AnalyticsPreset, 'custom'>,
  today: string,
): AnalyticsPeriod {
  if (preset === 'last_7_days' || preset === 'last_30_days') {
    return { from: addDays(today, -(ROLLING[preset] - 1)), to: today, preset };
  }
  return presetPeriod(preset, today);
}

export function classifyAnalyticsPeriod(from: string, to: string, today: string): AnalyticsPreset {
  for (const p of ANALYTICS_PRESETS) {
    const r = analyticsPresetPeriod(p.id, today);
    if (r.from === from && r.to === to) return p.id;
  }
  return 'custom';
}

/**
 * The range in a URL, or the page's default (`fallback`, Analytics' last 7
 * days unless given) when it is missing or invalid. `today` is the business
 * day on the business clock (`dateKey(now, { timeZone })`), so the default
 * follows the outlet's zone, not the device's.
 */
export function analyticsPeriodFromParams(
  params: { get(name: string): string | null },
  today: string,
  fallback: Exclude<AnalyticsPreset, 'custom'> = ANALYTICS_DEFAULT_PRESET,
): AnalyticsPeriod {
  const from = params.get('from');
  const to = params.get('to');
  if (from && to && isValidPeriod(from, to, today)) {
    return { from, to, preset: classifyAnalyticsPeriod(from, to, today) };
  }
  return analyticsPresetPeriod(fallback, today);
}

/** One period earlier or later, keeping its shape; rolling ranges step by their length. */
export function stepAnalyticsPeriod(
  p: AnalyticsPeriod,
  direction: -1 | 1,
  today: string,
): AnalyticsPeriod | null {
  const base: Period =
    p.preset === 'last_7_days' || p.preset === 'last_30_days'
      ? { from: p.from, to: p.to, preset: 'custom' }
      : { from: p.from, to: p.to, preset: p.preset };
  const next = stepPeriod(base, direction, today);
  return next
    ? { from: next.from, to: next.to, preset: classifyAnalyticsPeriod(next.from, next.to, today) }
    : null;
}

/** "Compare with the same period last week" works for up to 7 days. */
export function canCompareWeek(p: { from: string; to: string }): boolean {
  return spanDays(p.from, p.to) <= 7;
}

/**
 * The compare mode in a URL: `prev` or `week` (week only for ≤ 7 days);
 * `null` means the server default (today vs the same weekday, else the
 * previous period).
 */
export function compareFromParams(
  params: { get(name: string): string | null },
  p: { from: string; to: string },
): CompareMode | null {
  const v = params.get('compare');
  if (v === 'prev') return 'prev';
  if (v === 'week' && canCompareWeek(p)) return 'week';
  return null;
}

/** Which compare option the control shows as selected for a server default. */
export function effectiveCompare(
  mode: CompareMode | null,
  p: { from: string; to: string },
  today: string,
): CompareMode {
  if (mode) return mode;
  return p.from === today && p.to === today ? 'week' : 'prev';
}

/** Monday to Sunday as [short, long] in the UI language ("Mon", "Monday"). */
function weekdayNames(): (readonly [string, string])[] {
  const locale = uiDateLocale();
  const short = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const long = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' });
  // 2024-01-01 was a Monday.
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(Date.UTC(2024, 0, 1 + i));
    return [short.format(d), long.format(d)] as const;
  });
}

export interface HeatmapView {
  rows: { id: string; label: string; longLabel: string }[];
  columns: { id: string; label: string; longLabel: string }[];
  /** `[weekday][hour]` over the shown hours. */
  hours: number[];
}

/**
 * The heatmap's axes (an11): Monday first; hours from the first to the
 * last with any order in the range, padded by one (08:00–22:00 when the
 * range is empty), so a lunch-and-dinner restaurant doesn't draw nine empty
 * night columns. Display only; the cell values are the server's.
 */
export function heatmapView(data: Pick<HeatmapData, 'cells'>): HeatmapView {
  let first = 24;
  let last = -1;
  for (const c of data.cells) {
    if (c.orders > 0) {
      first = Math.min(first, c.hour);
      last = Math.max(last, c.hour);
    }
  }
  if (last < 0) {
    first = 8;
    last = 22;
  } else {
    first = Math.max(0, first - 1);
    last = Math.min(23, last + 1);
  }
  const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  return {
    rows: weekdayNames().map(([label, longLabel], i) => ({ id: `d-${i + 1}`, label, longLabel })),
    columns: hours.map((h) => ({
      id: `h-${h}`,
      label: String(h).padStart(2, '0'),
      longLabel: `${String(h).padStart(2, '0')}:00`,
    })),
    hours,
  };
}

/** "8 Oct" or "1 – 7 Oct" for a trend bucket (a day or a week run). */
export function bucketLabel(b: { from: string; to: string }): string {
  const day = (k: string) =>
    new Intl.DateTimeFormat(uiDateLocale(), {
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    }).format(new Date(`${k}T00:00:00Z`));
  if (b.from === b.to) return day(b.from);
  return b.from.slice(0, 7) === b.to.slice(0, 7)
    ? `${Number(b.from.slice(8))} – ${day(b.to)}`
    : `${day(b.from)} – ${day(b.to)}`;
}

/** "Thu, 8 Oct" (long label for a day bucket). */
export function bucketLongLabel(b: { from: string; to: string }): string {
  if (b.from !== b.to) return bucketLabel(b);
  return new Intl.DateTimeFormat(uiDateLocale(), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${b.from}T00:00:00Z`));
}

/** Percentage-point change in words for a rate ("up 1.2 pts"). */
export function pointsWords(change: number): string {
  const v = Math.abs(change);
  const n = v >= 10 ? String(Math.round(v)) : v.toFixed(1).replace(/\.0$/, '');
  return m.dash_cc_pct_points({ value: n });
}
