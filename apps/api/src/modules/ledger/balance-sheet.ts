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

/**
 * Sections → groups → lines, current figures beside an optional comparison
 * (merged by `key`). A head with nothing on either date is left out; the two
 * profit lines always show.
 */
export function groupBalanceSheet<A>(
  current: ReadonlyArray<BsLine<A>>,
  comparison: ReadonlyArray<BsLine<A>> | null,
): Array<BsGrouped<A>> {
  const cmpBy = new Map((comparison ?? []).map((l) => [l.key, l]));
  const all = new Map<string, BsLine<A>>();
  for (const l of current) all.set(l.key, l);
  for (const l of comparison ?? []) {
    if (!all.has(l.key)) all.set(l.key, { ...l, amount: ZERO() });
  }
  const curBy = new Map(current.map((l) => [l.key, l]));
  const out: Array<BsGrouped<A>> = [];
  for (const section of ['assets', 'liabilities', 'equity'] as const) {
    const byGroup = new Map<string, BsGrouped<A>['groups'][number]>();
    for (const [key, l] of all) {
      if (l.section !== section) continue;
      const amount = curBy.get(key)?.amount ?? ZERO();
      const cmp = comparison ? (cmpBy.get(key)?.amount ?? ZERO()) : null;
      if (
        l.kind === 'account' &&
        amount.isZero() &&
        (cmp === null || cmp.isZero())
      )
        continue;
      const g = byGroup.get(l.group) ?? {
        group: l.group,
        total: ZERO(),
        comparison: comparison ? ZERO() : null,
        lines: [],
      };
      g.total = g.total.plus(amount);
      if (g.comparison && cmp) g.comparison = g.comparison.plus(cmp);
      g.lines.push({
        kind: l.kind,
        account: l.account,
        amount,
        comparison: cmp,
      });
      byGroup.set(l.group, g);
    }
    const groups = [...byGroup.values()].sort(
      (a, b) =>
        groupRank(section, a.group) - groupRank(section, b.group) ||
        a.group.localeCompare(b.group),
    );
    for (const g of groups) {
      g.lines.sort((a, b) => {
        // Computed lines: brought forward, then the current year.
        if (a.kind !== 'account' || b.kind !== 'account') {
          const r = (k: BsLineKind) =>
            k === 'account' ? 0 : k === 'profit_brought_forward' ? 1 : 2;
          return r(a.kind) - r(b.kind);
        }
        const ca = (a.account as { code?: string } | null)?.code ?? '';
        const cb = (b.account as { code?: string } | null)?.code ?? '';
        return ca.localeCompare(cb);
      });
    }
    out.push({
      section,
      total: groups.reduce((t, g) => t.plus(g.total), ZERO()),
      comparison: comparison
        ? groups.reduce((t, g) => t.plus(g.comparison ?? ZERO()), ZERO())
        : null,
      groups,
    });
  }
  return out;
}

/** First day of the financial year `date` (`YYYY-MM-DD`) falls in. */
export function financialYearStart(date: string, startMonth: number): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const sm = Math.min(12, Math.max(1, Math.trunc(startMonth) || 1));
  const year = m >= sm ? y : y - 1;
  return `${year}-${String(sm).padStart(2, '0')}-01`;
}
