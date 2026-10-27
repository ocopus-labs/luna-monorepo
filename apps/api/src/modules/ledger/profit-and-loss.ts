import { Prisma } from '@prisma/client';
import { ZERO, paisa, shiftDateKey, type Dec } from './journal-math';

/**
 * RX-44: the profit and loss arithmetic shared by an outlet's own Books P&L
 * (`LedgerService.profitAndLoss`) and the HQ consolidated P&L, so an HQ
 * outlet column is the outlet's own statement by construction. Pure: no I/O.
 *
 * Sections follow the Tally primary groups of the chart (`group`):
 *
 * - **Revenue** — income heads in `sales` / `direct_incomes` (sales by rate
 *   net of returns, delivery charges, branch transfer sales).
 * - **Cost of sales** — expense heads in `direct_expenses` / `purchase`
 *   (cost of goods sold at WAC, purchase price variance, blocked input tax,
 *   stock write-offs and shrinkage, transit loss, branch transfer price
 *   difference, non-stocked purchases).
 * - **Other income** — any other income head (none in the template today).
 * - **Expenses** — every other expense head (expenses by category, discount
 *   allowed, round off).
 *
 * Gross profit = revenue − cost of sales; gross margin = gross profit ÷
 * revenue (none when revenue is not positive). Net profit = all income − all
 * expenses, as RX-30 always computed it.
 */

export type PnlSection =
  'revenue' | 'other_income' | 'cost_of_sales' | 'expenses';

export const PNL_SECTIONS: readonly PnlSection[] = [
  'revenue',
  'cost_of_sales',
  'other_income',
  'expenses',
];

export const PNL_COMPARE_MODES = ['previous', 'last_year'] as const;
export type PnlCompareMode = (typeof PNL_COMPARE_MODES)[number];

const REVENUE_GROUPS = new Set(['sales', 'direct_incomes']);
const COST_OF_SALES_GROUPS = new Set(['direct_expenses', 'purchase']);

/** The P&L section of a head, or null for balance-sheet heads. */
export function pnlSection(type: string, group: string): PnlSection | null {
  if (type === 'income')
    return REVENUE_GROUPS.has(group) ? 'revenue' : 'other_income';
  if (type === 'expense')
    return COST_OF_SALES_GROUPS.has(group) ? 'cost_of_sales' : 'expenses';
  return null;
}

/** Income as credit − debit (net of returns), an expense as debit − credit. */
export function pnlAmount(type: string, debit: Dec, credit: Dec): Dec {
  return type === 'income' ? credit.minus(debit) : debit.minus(credit);
}

export interface PnlTotals {
  revenue: Dec;
  otherIncome: Dec;
  costOfSales: Dec;
  expenses: Dec;
  totalIncome: Dec;
  totalExpenses: Dec;
  grossProfit: Dec;
  netProfit: Dec;
  /** Gross profit ÷ revenue × 100 to one decimal; null when revenue ≤ 0. */
  grossMarginPct: number | null;
}

export function emptyPnlTotals(): PnlTotals {
  return {
    revenue: ZERO(),
    otherIncome: ZERO(),
    costOfSales: ZERO(),
    expenses: ZERO(),
    totalIncome: ZERO(),
    totalExpenses: ZERO(),
    grossProfit: ZERO(),
    netProfit: ZERO(),
    grossMarginPct: null,
  };
}

export function grossMarginPct(gross: Dec, revenue: Dec): number | null {
  // Decimal.isPositive() is true for 0: compare instead.
  if (!revenue.gt(0)) return null;
  return gross
    .times(100)
    .dividedBy(revenue)
    .toDecimalPlaces(1, Prisma.Decimal.ROUND_HALF_UP)
    .toNumber();
}

/** Section totals over signed P&L amounts (each already rounded to the paisa). */
export function pnlTotals(
  lines: Iterable<{ section: PnlSection; amount: Dec }>,
): PnlTotals {
  const t = emptyPnlTotals();
  for (const l of lines) {
    const a = paisa(l.amount);
    if (l.section === 'revenue') t.revenue = t.revenue.plus(a);
    else if (l.section === 'other_income')
      t.otherIncome = t.otherIncome.plus(a);
    else if (l.section === 'cost_of_sales')
      t.costOfSales = t.costOfSales.plus(a);
    else t.expenses = t.expenses.plus(a);
  }
  t.totalIncome = t.revenue.plus(t.otherIncome);
  t.totalExpenses = t.costOfSales.plus(t.expenses);
  t.grossProfit = t.revenue.minus(t.costOfSales);
  t.netProfit = t.totalIncome.minus(t.totalExpenses);
  t.grossMarginPct = grossMarginPct(t.grossProfit, t.revenue);
  return t;
}

// ── Consolidation (RX-44, HQ) ──────────────────────────────────────────

/**
 * The P&L heads a stock transfer between two outlets of one brand posts
 * (`transfer-projection.ts`) that are income or expense only *inside* the
 * group, eliminated from a consolidated P&L when both outlets are columns
 * of it:
 *
 * - `sales.branch_transfer` / `sales_returns.branch_transfer`: the source's
 *   deemed sale to another GSTIN of the same entity (RX-11) and its credit
 *   note;
 * - `cogs` posted by that same transfer entry at the source (the goods left
 *   its stock, but not the group's);
 * - `branch_transfer_margin` at the destination (the transfer price less
 *   the stock it took in at the source's cost).
 *
 * Only lines of `transfer_invoice` / `transfer_challan` entries are
 * candidates, so a sale's own COGS is never touched. Short pieces on an
 * invoice transfer are the exception inside it: the source's cost of goods
 * counted them and its credit note took back only their transfer price, so
 * their cost (`stock_transfers.value_short`, at the source's cost) stays in
 * the brand's cost of sales from the credit note's books day (HQ adds it
 * back as a negative cost elimination). With that, a closed transfer moves
 * the brand's profit only by the short pieces lost (cost of sales), damaged
 * goods (`transit_loss`) and the paisa rounding. `transit_loss` stays:
 * goods damaged or short on the road are a loss to the group too. The
 * branch accounts (`inter_branch.<id>`) are balance-sheet heads, never on a
 * P&L; across a pair they net to zero once a transfer is closed (and an
 * invoice transfer's credit note issued), which RX-29's golden asserts.
 */
export const INTRA_GROUP_TRANSFER_HEADS = [
  'sales.branch_transfer',
  'sales_returns.branch_transfer',
  'cogs',
  'branch_transfer_margin',
] as const;

export const TRANSFER_SOURCE_TYPES = [
  'transfer_invoice',
  'transfer_challan',
] as const;

// ── Comparison periods (books dates, `YYYY-MM-DD`) ─────────────────────

const day = (key: string) => Number(key.slice(8, 10));
function monthEndKey(key: string): string {
  const y = Number(key.slice(0, 4));
  const m = Number(key.slice(5, 7));
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
function addMonthsKey(key: string, months: number): string {
  const y = Number(key.slice(0, 4));
  const m = Number(key.slice(5, 7)) - 1 + months;
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
}
/** Days in a books range, both ends included. */
export function pnlSpanDays(from: string, to: string): number {
  return (
    Math.round(
      (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
        86_400_000,
    ) + 1
  );
}

/** The same day a year earlier; 29 February becomes the 28th. */
export function lastYearKey(key: string): string {
  const y = Number(key.slice(0, 4)) - 1;
  const md = key.slice(5);
  if (md === '02-29') return `${y}-02-28`;
  return `${y}-${md}`;
}

/**
 * The comparison window of a books range:
 *
 * - `previous`: whole months → the same number of whole months before; a
 *   month to date (the 1st to day d) → the previous month's 1st to day d
 *   (clamped to its end); any other range → the same number of days just
 *   before it.
 * - `last_year`: the same dates a year earlier (29 February → the 28th; a
 *   range ending on a month end ends on that month's end a year earlier).
 */
export function comparisonRange(
  from: string,
  to: string,
  mode: PnlCompareMode,
): { from: string; to: string } {
  if (mode === 'last_year') {
    const t =
      monthEndKey(to) === to ? monthEndKey(lastYearKey(to)) : lastYearKey(to);
    return { from: lastYearKey(from), to: t };
  }
  if (day(from) === 1) {
    const sameMonth = from.slice(0, 7) === to.slice(0, 7);
    if (monthEndKey(to) === to) {
      const months =
        (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 +
        Number(to.slice(5, 7)) -
        Number(from.slice(5, 7)) +
        1;
      const start = addMonthsKey(from, -months);
      return { from: start, to: shiftDateKey(from, -1) };
    }
    if (sameMonth) {
      const start = addMonthsKey(from, -1);
      const end = monthEndKey(start);
      const want = `${start.slice(0, 8)}${String(day(to)).padStart(2, '0')}`;
      return { from: start, to: want > end ? end : want };
    }
  }
  const span = pnlSpanDays(from, to);
  const end = shiftDateKey(from, -1);
  return { from: shiftDateKey(end, 1 - span), to: end };
}

// ── One business's statement ───────────────────────────────────────────

/** A head as the journal query returns it (`ledger_accounts` columns). */
export interface PnlAccountRow {
  code: string;
  type: string;
  group_code: string;
}

export interface PnlStatementLine<A extends PnlAccountRow> {
  account: A;
  section: PnlSection;
  amount: Dec;
  /** The head in the comparison period (0 when absent there); null without one. */
  comparison: Dec | null;
}

export interface PnlStatement<A extends PnlAccountRow> {
  /** Income and expense heads with a line in either period, by type then code. */
  lines: PnlStatementLine<A>[];
  totals: PnlTotals;
  comparison: PnlTotals | null;
}

/** Heads in a stable order: income before expense, then by code. */
export function byTypeThenCode(a: PnlAccountRow, b: PnlAccountRow): number {
  if (a.type !== b.type) return a.type < b.type ? -1 : 1;
  return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
}

/**
 * A P&L from per-head debit/credit sums of one business, one currency, one
 * period (and optionally the comparison period's sums). Balance-sheet heads
 * are ignored.
 */
export function pnlStatement<A extends PnlAccountRow>(
  rows: ReadonlyArray<A & { debit: Dec; credit: Dec }>,
  before: ReadonlyArray<A & { debit: Dec; credit: Dec }> | null,
): PnlStatement<A> {
  const lines = new Map<string, PnlStatementLine<A>>();
  for (const r of rows) {
    const section = pnlSection(r.type, r.group_code);
    if (!section) continue;
    lines.set(r.code, {
      account: r,
      section,
      amount: paisa(pnlAmount(r.type, r.debit, r.credit)),
      comparison: before ? ZERO() : null,
    });
  }
  const prior: Array<{ section: PnlSection; amount: Dec }> = [];
  for (const r of before ?? []) {
    const section = pnlSection(r.type, r.group_code);
    if (!section) continue;
    const amount = paisa(pnlAmount(r.type, r.debit, r.credit));
    prior.push({ section, amount });
    const cur = lines.get(r.code);
    if (cur) cur.comparison = amount;
    else
      lines.set(r.code, {
        account: r,
        section,
        amount: ZERO(),
        comparison: amount,
      });
  }
  const list = [...lines.values()].sort((a, b) =>
    byTypeThenCode(a.account, b.account),
  );
  return {
    lines: list,
    totals: pnlTotals(list),
    comparison: before ? pnlTotals(prior) : null,
  };
}
