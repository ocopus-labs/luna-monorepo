import { formatMoney, type PnlCompare } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';

/**
 * RX-44 profit and loss display rules, shared by Finance › Books › Profit
 * and loss and HQ › Profit and loss. Every figure is the server's; this
 * only names the sections and words a change against the comparison
 * period.
 */

export type PnlSection = 'revenue' | 'cost_of_sales' | 'other_income' | 'expenses';

/** Statement order: gross profit sits after cost of sales. */
export const PNL_SECTION_ORDER: readonly PnlSection[] = [
  'revenue',
  'cost_of_sales',
  'other_income',
  'expenses',
];

export function pnlSectionLabel(s: PnlSection): string {
  switch (s) {
    case 'revenue':
      return m.finance_books_pl_revenue();
    case 'cost_of_sales':
      return m.finance_books_pl_cost_of_sales();
    case 'other_income':
      return m.finance_books_pl_other_income();
    case 'expenses':
      return m.finance_books_pl_expenses();
  }
}

export function pnlSectionTotalLabel(s: PnlSection): string {
  switch (s) {
    case 'revenue':
      return m.finance_books_pl_total_revenue();
    case 'cost_of_sales':
      return m.finance_books_pl_total_cost_of_sales();
    case 'other_income':
      return m.finance_books_pl_total_other_income();
    case 'expenses':
      return m.finance_books_pl_total_expenses();
  }
}

export function pnlCompareLabel(c: PnlCompare | null): string {
  return c === 'previous'
    ? m.finance_books_pl_compare_previous()
    : c === 'last_year'
      ? m.finance_books_pl_compare_last_year()
      : m.finance_books_pl_compare_none();
}

export interface PnlChange {
  text: string;
  tone: 'success' | 'destructive' | 'neutral';
  direction: 'up' | 'down' | 'flat';
}

/**
 * A head's change against the comparison period: "+12.5%", "−3%", "New"
 * (nothing to compare with), "0%". Up is good for income and bad for a
 * cost (`cost`).
 */
export function pnlChange(
  current: number | string,
  previous: number | string | null | undefined,
  cost = false,
): PnlChange | null {
  if (previous === null || previous === undefined) return null;
  const cur = Number(current);
  const prev = Number(previous);
  if (!Number.isFinite(cur) || !Number.isFinite(prev)) return null;
  if (prev === 0) {
    return cur === 0
      ? { text: '0%', tone: 'neutral', direction: 'flat' }
      : { text: m.hq_change_new(), tone: 'neutral', direction: cur > 0 ? 'up' : 'down' };
  }
  const pct = ((cur - prev) / Math.abs(prev)) * 100;
  const rounded = Math.round(pct * 10) / 10;
  const direction = rounded > 0 ? 'up' : rounded < 0 ? 'down' : 'flat';
  const good = direction === 'flat' ? null : (direction === 'up') !== cost;
  const abs = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 }).format(
    Math.abs(rounded),
  );
  return {
    text: direction === 'up' ? `+${abs}%` : direction === 'down' ? `−${abs}%` : '0%',
    tone: good === null ? 'neutral' : good ? 'success' : 'destructive',
    direction,
  };
}

/**
 * A headline figure to the rupee ("₹46,67,234", "−₹1,200") for the KPI strip,
 * where paise would be cut off; the statement below keeps every paisa.
 */
export function headlineMoney(amount: number | string, currency: string): string {
  const n = Math.round(Number(amount));
  if (!Number.isFinite(n)) return '—';
  const s = formatMoney(String(Math.abs(n)), currency, { trimZeroFraction: true });
  return n < 0 ? `−${s}` : s;
}

/** A margin as "38.2%", or "—" without revenue. */
export function marginText(pct: number | null | undefined): string {
  return pct === null || pct === undefined
    ? '—'
    : `${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 }).format(pct)}%`;
}

export const isCostSection = (s: PnlSection) => s === 'cost_of_sales' || s === 'expenses';
