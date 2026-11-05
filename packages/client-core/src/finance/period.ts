import { FINANCE_RANGE_MAX_DAYS } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import { uiDateLocale } from '../format/date';
import { formatMoney, type MoneyAmount } from '../format/money';

/**
 * Finance periods (finance-brief §4, D14): calendar periods made of
 * business-timezone date keys (`YYYY-MM-DD`), restated in words. Weeks start
 * Monday; "This month" is the 1st to today. The URL holds `from`/`to`; the
 * server resolves them in the business zone, so a browser in another zone
 * still gets the business's day.
 */

export type PeriodPreset =
  'today' | 'yesterday' | 'this_week' | 'this_month' | 'last_month' | 'custom';

export interface Period {
  readonly from: string;
  readonly to: string;
  readonly preset: PeriodPreset;
}

/** `label` is a getter: each read is in the current UI language. */
export const PERIOD_PRESETS: readonly {
  id: Exclude<PeriodPreset, 'custom'>;
  readonly label: string;
}[] = [
  {
    id: 'today',
    get label() {
      return m.common_today();
    },
  },
  {
    id: 'yesterday',
    get label() {
      return m.finance_cc_preset_yesterday();
    },
  },
  {
    id: 'this_week',
    get label() {
      return m.finance_cc_preset_this_week();
    },
  },
  {
    id: 'this_month',
    get label() {
      return m.finance_cc_preset_this_month();
    },
  },
  {
    id: 'last_month',
    get label() {
      return m.finance_cc_preset_last_month();
    },
  },
];

const KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

const toDate = (key: string) => new Date(`${key}T00:00:00Z`);
const toKey = (d: Date) => d.toISOString().slice(0, 10);

export function isDateKey(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = KEY.exec(value);
  if (!m) return false;
  const d = toDate(value);
  return !Number.isNaN(d.getTime()) && toKey(d) === value;
}

export function addDays(key: string, days: number): string {
  const d = toDate(key);
  d.setUTCDate(d.getUTCDate() + days);
  return toKey(d);
}

/** Inclusive days between two keys (`5 Oct → 5 Oct` = 1). */
export function spanDays(from: string, to: string): number {
  return Math.round((toDate(to).getTime() - toDate(from).getTime()) / 86_400_000) + 1;
}

export function mondayOf(key: string): string {
  const d = toDate(key);
  return addDays(key, -((d.getUTCDay() + 6) % 7));
}

export function monthStart(key: string): string {
  return `${key.slice(0, 7)}-01`;
}

export function monthEnd(key: string): string {
  const d = toDate(monthStart(key));
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return toKey(d);
}

function addMonths(key: string, months: number): string {
  const d = toDate(monthStart(key));
  d.setUTCMonth(d.getUTCMonth() + months);
  return toKey(d);
}

export function presetPeriod(preset: Exclude<PeriodPreset, 'custom'>, today: string): Period {
  switch (preset) {
    case 'today':
      return { from: today, to: today, preset };
    case 'yesterday': {
      const y = addDays(today, -1);
      return { from: y, to: y, preset };
    }
    case 'this_week':
      return { from: mondayOf(today), to: today, preset };
    case 'this_month':
      return { from: monthStart(today), to: today, preset };
    case 'last_month': {
      const start = addMonths(today, -1);
      return { from: start, to: monthEnd(start), preset };
    }
  }
}

/** Which preset a range is, so a URL range reads back as "This week". */
export function classifyPeriod(from: string, to: string, today: string): PeriodPreset {
  for (const p of PERIOD_PRESETS) {
    const r = presetPeriod(p.id, today);
    if (r.from === from && r.to === to) return p.id;
  }
  return 'custom';
}

/** True for a range the API accepts: two keys, `from ≤ to`, ≤ 366 days, not in the future. */
export function isValidPeriod(from: string, to: string, today: string): boolean {
  return (
    isDateKey(from) &&
    isDateKey(to) &&
    from <= to &&
    to <= today &&
    spanDays(from, to) <= FINANCE_RANGE_MAX_DAYS
  );
}

/** The period in a URL, or today when it is missing or invalid. */
export function periodFromParams(
  params: { get(name: string): string | null },
  today: string,
): Period {
  const from = params.get('from');
  const to = params.get('to');
  if (from && to && isValidPeriod(from, to, today)) {
    return { from, to, preset: classifyPeriod(from, to, today) };
  }
  return presetPeriod('today', today);
}

const isWholeMonth = (p: { from: string; to: string }) =>
  p.from === monthStart(p.from) && p.to === monthEnd(p.from);
const isWholeWeek = (p: { from: string; to: string }) =>
  p.from === mondayOf(p.from) && p.to === addDays(p.from, 6);

/**
 * One period earlier or later, keeping its shape: a day steps a day, a
 * calendar week a week, a calendar month a month, anything else its own
 * length. Never past today (`null`).
 */
export function stepPeriod(p: Period, direction: -1 | 1, today: string): Period | null {
  let from: string;
  let to: string;
  if (p.from === p.to) {
    from = to = addDays(p.from, direction);
  } else if (isWholeMonth(p) || p.preset === 'this_month') {
    from = addMonths(p.from, direction);
    to = monthEnd(from);
  } else if (isWholeWeek(p) || p.preset === 'this_week') {
    from = addDays(mondayOf(p.from), 7 * direction);
    to = addDays(from, 6);
  } else {
    const len = spanDays(p.from, p.to);
    from = addDays(p.from, len * direction);
    to = addDays(p.to, len * direction);
  }
  if (from > today) return null;
  if (to > today) to = today;
  return { from, to, preset: classifyPeriod(from, to, today) };
}

const fmt = (key: string, opts: Intl.DateTimeFormatOptions, locale = uiDateLocale()) =>
  new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...opts }).format(toDate(key));

/** "8 Oct" */
export const shortDay = (key: string) => fmt(key, { day: 'numeric', month: 'short' });

/**
 * The period in words: "Today, 8 Oct", "Yesterday, 7 Oct", "Fri, 3 Oct",
 * "This week, 6 – 8 Oct", "October 2026", "1 – 8 Oct 2026".
 */
export function periodLabel(p: { from: string; to: string }, today: string): string {
  if (p.from === p.to) {
    if (p.from === today) return m.finance_cc_period_today({ day: shortDay(p.from) });
    if (p.from === addDays(today, -1))
      return m.finance_cc_period_yesterday({ day: shortDay(p.from) });
    const sameYear = p.from.slice(0, 4) === today.slice(0, 4);
    return fmt(p.from, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      ...(sameYear ? {} : { year: 'numeric' }),
    });
  }
  if (isWholeMonth(p) || (p.from === monthStart(today) && p.to === today)) {
    const month = fmt(p.from, { month: 'long', year: 'numeric' });
    return p.to === today && !isWholeMonth(p) ? m.finance_cc_period_this_month({ month }) : month;
  }
  const range =
    p.from.slice(0, 7) === p.to.slice(0, 7)
      ? `${fmt(p.from, { day: 'numeric' })} – ${shortDay(p.to)}`
      : `${shortDay(p.from)} – ${shortDay(p.to)}`;
  const year = p.to.slice(0, 4) !== today.slice(0, 4) ? ` ${p.to.slice(0, 4)}` : '';
  if (p.from === mondayOf(today) && p.to === today) return m.finance_cc_period_this_week({ range });
  return `${range}${year}`;
}

/** The comparison period of the same shape just before (for deltas). */
export function previousPeriod(p: Period, today: string): Period | null {
  return stepPeriod(p, -1, today);
}

/**
 * Money with a true minus (U+2212) and, with `sign: 'always'`, a plus on
 * gains: "−₹30.00", "+₹6,420.00". Formatted by `formatMoney` (Intl, en-IN,
 * the given currency); only the sign glyph changes.
 */
export function signedMoney(
  amount: MoneyAmount,
  currency: string,
  sign: 'auto' | 'always' = 'auto',
): string {
  const text = formatMoney(amount, currency, {
    signDisplay: sign === 'always' ? 'exceptZero' : 'auto',
  });
  return text.replace(/^-/, '−').replace(/^\+/, '+');
}
