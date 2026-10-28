import { formatDateKey, type HqPnl, type HqPnlCurrency, type HqPnlOutlet, type HqPnlTotals } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import { accountLabel } from '$lib/finance/books/labels';
import {
  PNL_SECTION_ORDER,
  isCostSection,
  pnlSectionLabel,
  type PnlSection,
} from '$lib/finance/books/pnl';

/**
 * UI-4a HQ › Profit and loss view model. The brand statement is one table
 * (account, moved between outlets, brand total, the compared period): each
 * section is a parent row carrying its total with its accounts as sub-rows,
 * and gross and net profit are result rows. Every amount is the server's,
 * per currency; nothing here adds money up.
 */

export interface StatementRow {
  key: string;
  label: string;
  kind: 'section' | 'account' | 'result';
  amount: string;
  eliminated: string;
  comparison: string | null;
  /** A cost line: a fall is good. */
  cost: boolean;
  margin?: number | null;
  subRows?: StatementRow[];
}

export function sectionTotal(s: PnlSection, t: HqPnlTotals): string {
  switch (s) {
    case 'revenue':
      return t.revenue;
    case 'cost_of_sales':
      return t.costOfSales;
    case 'other_income':
      return t.otherIncome;
    default:
      return t.expenses;
  }
}

/** A section as a parent row carrying its total, its accounts as sub-rows. */
function sectionRow(c: HqPnlCurrency, s: PnlSection): StatementRow | null {
  const cmp = c.comparison;
  const accounts = c.rows.filter((r) => r.section === s);
  if (accounts.length === 0) return null;
  const cost = isCostSection(s);
  return {
    key: `section:${s}`,
    label: pnlSectionLabel(s),
    kind: 'section',
    amount: sectionTotal(s, c.consolidated),
    eliminated: sectionTotal(s, c.eliminations),
    comparison: cmp ? sectionTotal(s, cmp) : null,
    cost,
    subRows: accounts.map((r) => ({
      key: r.key,
      label: accountLabel(r),
      kind: 'account',
      amount: r.consolidated,
      eliminated: r.eliminated,
      comparison: cmp ? (r.comparison ?? '0') : null,
      cost,
    })),
  };
}

export function statementRows(c: HqPnlCurrency): StatementRow[] {
  const cmp = c.comparison;
  const out: StatementRow[] = [];
  for (const s of PNL_SECTION_ORDER) {
    const row = sectionRow(c, s);
    if (row) out.push(row);
    if (s === 'cost_of_sales') {
      out.push({
        key: 'gross',
        label: m.finance_books_pl_gross_profit(),
        kind: 'result',
        amount: c.consolidated.grossProfit,
        eliminated: c.eliminations.grossProfit,
        comparison: cmp ? cmp.grossProfit : null,
        cost: false,
        margin: c.consolidated.grossMarginPct,
      });
    }
  }
  out.push({
    key: 'net',
    label:
      Number(c.consolidated.netProfit) < 0
        ? m.finance_books_pl_net_loss()
        : m.finance_books_pl_net_profit(),
    kind: 'result',
    amount: c.consolidated.netProfit,
    eliminated: c.eliminations.netProfit,
    comparison: cmp ? cmp.netProfit : null,
    cost: false,
  });
  return out;
}

/** Anything moved between outlets in this currency: else the column is dead. */
export function hasEliminations(c: HqPnlCurrency): boolean {
  return [
    c.eliminations.revenue,
    c.eliminations.costOfSales,
    c.eliminations.otherIncome,
    c.eliminations.expenses,
  ].some((v) => Number(v) !== 0);
}

/** Why an outlet's figures are shorter than the period, or missing: one sub-line. */
export function outletNote(d: HqPnl, o: HqPnlOutlet): string | null {
  const parts: string[] = [];
  if (o.from === null) parts.push(m.hq_pl_joined_after());
  else if (o.from !== d.from) parts.push(m.hq_pl_from({ date: formatDateKey(o.from) }));
  if (o.lockedThrough) parts.push(m.hq_pl_closed_through({ date: formatDateKey(o.lockedThrough) }));
  if (!o.booksOn) parts.push(m.hq_books_off_at_outlet());
  return parts.join(' · ') || null;
}

/** The outlets of one currency's block, in the server's column order. */
export function outletsIn(d: HqPnl, c: HqPnlCurrency): HqPnlOutlet[] {
  const by = new Map(d.outlets.map((o) => [o.businessId, o]));
  return c.outletIds.flatMap((id) => {
    const o = by.get(id);
    return o ? [o] : [];
  });
}
