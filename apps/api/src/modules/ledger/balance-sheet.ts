import { ZERO, paisa, type Dec } from './journal-math';
import { pnlAmount, pnlSection, pnlTotals } from './profit-and-loss';

/**
 * RX-45: the balance sheet arithmetic shared by an outlet's Books › Balance
 * sheet and HQ's consolidated one. Pure: no I/O.
 *
 * Every head of type asset, liability or equity is listed with its balance
 * from the journal as at the end of the day (all entries dated on or before
 * it), in its chart group: an asset as debit − credit, a liability or equity
 * head as credit − debit (so a branch account the outlet is owed shows as a
 * negative liability, an input-tax refund due as an asset). Income and
 * expense heads are never closed into an account (Luna keeps no year-end
 * closing entry), so equity carries two computed lines:
 *
 * - **Current year profit**: this financial year's net profit from its first
 *   day to the date (exactly the Books P&L for that range), and
 * - **Profit brought forward**: every earlier year's.
 *
 * Because each journal entry balances, Σ assets = Σ liabilities + Σ equity
 * (with those two lines) to the paisa: the identity the report asserts.
 */

export interface BsSumRow {
  id: string;
  code: string;
  name: string;
  type: string;
  group_code: string;
  debit: Dec;
  credit: Dec;
}

export type BsSection = 'assets' | 'liabilities' | 'equity';
export type BsLineKind =
  'account' | 'current_year_profit' | 'profit_brought_forward';

export interface BsLine<A> {
  /** Merge key: the account's (or the computed line's) identity. */
  key: string;
  section: BsSection;
  group: string;
  kind: BsLineKind;
  account: A | null;
  amount: Dec;
}

/** Chart group order inside each section (Tally's), others after, by name. */
const GROUP_ORDER: Record<BsSection, readonly string[]> = {
  assets: [
    'cash',
    'bank',
    'current_assets',
    'sundry_debtors',
    'stock_in_hand',
    'duties_taxes',
  ],
  liabilities: [
    'sundry_creditors',
    'duties_taxes',
    'current_liabilities',
    'branch_divisions',
    'suspense',
  ],
  equity: ['capital', 'reserves_surplus', 'profit_and_loss'],
};

/** The group the computed profit lines sit in. */
export const PROFIT_GROUP = 'profit_and_loss';

export function bsSection(type: string): BsSection | null {
  if (type === 'asset') return 'assets';
  if (type === 'liability') return 'liabilities';
  if (type === 'equity') return 'equity';
  return null;
}

/** An asset as debit − credit; a liability or equity head as credit − debit. */
export function bsAmount(type: string, debit: Dec, credit: Dec): Dec {
  return paisa(type === 'asset' ? debit.minus(credit) : credit.minus(debit));
}

/** Net profit over income and expense sums (the P&L's own arithmetic). */
export function netProfitOf(rows: readonly BsSumRow[]): Dec {
  return pnlTotals(
    rows.flatMap((r) => {
      const section = pnlSection(r.type, r.group_code);
      return section
        ? [{ section, amount: pnlAmount(r.type, r.debit, r.credit) }]
        : [];
    }),
  ).netProfit;
}

/**
 * The lines of one balance sheet. `toDate` = every head's sums through the
 * date; `thisYear` = the income/expense sums from the year's first day
 * through the date.
 */
export function balanceSheetLines(
  toDate: readonly BsSumRow[],
  thisYear: readonly BsSumRow[],
): Array<BsLine<BsSumRow>> {
  const lines: Array<BsLine<BsSumRow>> = [];
  for (const r of toDate) {
    const section = bsSection(r.type);
    if (!section) continue;
    lines.push({
      key: r.code,
      section,
      group: r.group_code,
      kind: 'account',
      account: r,
      amount: bsAmount(r.type, r.debit, r.credit),
    });
  }
  const total = netProfitOf(toDate);
  const current = netProfitOf(thisYear);
  lines.push(
    {
      key: ':profit_brought_forward',
      section: 'equity',
      group: PROFIT_GROUP,
      kind: 'profit_brought_forward',
      account: null,
      amount: paisa(total.minus(current)),
    },
    {
      key: ':current_year_profit',
      section: 'equity',
      group: PROFIT_GROUP,
      kind: 'current_year_profit',
      account: null,
      amount: paisa(current),
    },
  );
  return lines;
}

export interface BsTotals {
  assets: Dec;
  liabilities: Dec;
  equity: Dec;
  liabilitiesAndEquity: Dec;
  balanced: boolean;
}

export function bsTotals(
  lines: Iterable<{ section: BsSection; amount: Dec }>,
): BsTotals {
  let assets = ZERO();
  let liabilities = ZERO();
  let equity = ZERO();
  for (const l of lines) {
    if (l.section === 'assets') assets = assets.plus(l.amount);
    else if (l.section === 'liabilities')
      liabilities = liabilities.plus(l.amount);
    else equity = equity.plus(l.amount);
  }
  const le = liabilities.plus(equity);
  return {
    assets: paisa(assets),
    liabilities: paisa(liabilities),
    equity: paisa(equity),
    liabilitiesAndEquity: paisa(le),
    balanced: paisa(assets).equals(paisa(le)),
  };
}

export interface BsGrouped<A> {
  section: BsSection;
  total: Dec;
  comparison: Dec | null;
  groups: Array<{
    group: string;
    total: Dec;
    comparison: Dec | null;
    lines: Array<{
      kind: BsLineKind;
      account: A | null;
      amount: Dec;
      comparison: Dec | null;
    }>;
  }>;
}

const groupRank = (section: BsSection, group: string) => {
  const i = GROUP_ORDER[section].indexOf(group);
  return i < 0 ? GROUP_ORDER[section].length : i;
};

const SECTIONS = ['assets', 'liabilities', 'equity'] as const;

type BsGroup<A> = BsGrouped<A>['groups'][number];
type BsGroupLine<A> = BsGroup<A>['lines'][number];

/** One shown line with where it goes. */
interface BsRow<A> {
  section: BsSection;
  group: string;
  line: BsGroupLine<A>;
}

/**
 * Sections → groups → lines, current figures beside an optional comparison
 * (merged by `key`). A head with nothing on either date is left out; the two
 * profit lines always show.
 */
export function groupBalanceSheet<A>(
  current: ReadonlyArray<BsLine<A>>,
  comparison: ReadonlyArray<BsLine<A>> | null,
): Array<BsGrouped<A>> {
  const rows = mergedRows(current, comparison);
  return SECTIONS.map((section) =>
    groupSection(section, rows, comparison !== null),
  );
}

/** Every line on either date, current amount beside the comparison's. */
function mergedRows<A>(
  current: ReadonlyArray<BsLine<A>>,
  comparison: ReadonlyArray<BsLine<A>> | null,
): Array<BsRow<A>> {
  const curBy = byKey(current);
  const cmpBy = comparison ? byKey(comparison) : null;
  const rows: Array<BsRow<A>> = [];
  for (const [key, l] of unionByKey(current, comparison ?? [])) {
    const amount = amountAt(curBy, key);
    const cmp = cmpBy ? amountAt(cmpBy, key) : null;
    if (isEmptyHead(l.kind, amount, cmp)) continue;
    rows.push({
      section: l.section,
      group: l.group,
      line: { kind: l.kind, account: l.account, amount, comparison: cmp },
    });
  }
  return rows;
}

const byKey = <A>(lines: ReadonlyArray<BsLine<A>>) =>
  new Map(lines.map((l) => [l.key, l]));

const amountAt = <A>(by: ReadonlyMap<string, BsLine<A>>, key: string) =>
  by.get(key)?.amount ?? ZERO();

/** Current lines, then the comparison's lines the current date doesn't have. */
function unionByKey<A>(
  current: ReadonlyArray<BsLine<A>>,
  comparison: ReadonlyArray<BsLine<A>>,
): Map<string, BsLine<A>> {
  const all = new Map<string, BsLine<A>>();
  for (const l of current) all.set(l.key, l);
  for (const l of comparison) {
    if (!all.has(l.key)) all.set(l.key, { ...l, amount: ZERO() });
  }
  return all;
}

/** A head with nothing on either date (the profit lines always show). */
function isEmptyHead(kind: BsLineKind, amount: Dec, cmp: Dec | null): boolean {
  if (kind !== 'account' || !amount.isZero()) return false;
  return cmp === null || cmp.isZero();
}

/** One section's groups (chart order) and lines (by code), with totals. */
function groupSection<A>(
  section: BsSection,
  rows: ReadonlyArray<BsRow<A>>,
  hasComparison: boolean,
): BsGrouped<A> {
  const byGroup = new Map<string, BsGroup<A>>();
  for (const r of rows) {
    if (r.section !== section) continue;
    const g = byGroup.get(r.group) ?? {
      group: r.group,
      total: ZERO(),
      comparison: hasComparison ? ZERO() : null,
      lines: [],
    };
    addLine(g, r.line);
    byGroup.set(r.group, g);
  }
  const groups = [...byGroup.values()].sort(
    (a, b) =>
      groupRank(section, a.group) - groupRank(section, b.group) ||
      a.group.localeCompare(b.group),
  );
  for (const g of groups) g.lines.sort(compareLines);
  return {
    section,
    total: groups.reduce((t, g) => t.plus(g.total), ZERO()),
    comparison: hasComparison
      ? groups.reduce((t, g) => t.plus(g.comparison ?? ZERO()), ZERO())
      : null,
    groups,
  };
}

function addLine<A>(g: BsGroup<A>, line: BsGroupLine<A>): void {
  g.total = g.total.plus(line.amount);
  if (g.comparison && line.comparison) {
    g.comparison = g.comparison.plus(line.comparison);
  }
  g.lines.push(line);
}

/** Computed lines after the heads: brought forward, then the current year. */
const LINE_RANK: Record<BsLineKind, number> = {
  account: 0,
  profit_brought_forward: 1,
  current_year_profit: 2,
};

const accountCode = (account: unknown) =>
  (account as { code?: string } | null)?.code ?? '';

/** Heads by code; the computed lines after them in `LINE_RANK` order. */
function compareLines<A>(a: BsGroupLine<A>, b: BsGroupLine<A>): number {
  if (a.kind !== 'account' || b.kind !== 'account') {
    return LINE_RANK[a.kind] - LINE_RANK[b.kind];
  }
  return accountCode(a.account).localeCompare(accountCode(b.account));
}

/** First day of the financial year `date` (`YYYY-MM-DD`) falls in. */
export function financialYearStart(date: string, startMonth: number): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const sm = Math.min(12, Math.max(1, Math.trunc(startMonth) || 1));
  const year = m >= sm ? y : y - 1;
  return `${year}-${String(sm).padStart(2, '0')}-01`;
}
