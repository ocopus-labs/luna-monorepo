import { Prisma } from '@prisma/client';
import {
  balanceSheetLines,
  bsTotals,
  dec,
  paisa,
  ZERO,
  type BsLine,
  type BsSumRow,
  type BsTotals,
  type Dec,
} from 'src/modules/ledger';
import { generateCsv } from 'src/lib/common/utils/csv.util';
import type {
  HqBalanceSheetCurrencyDto,
  HqBalanceSheetOutletDto,
  HqBalanceSheetRowDto,
  HqBalanceSheetTotalsDto,
  HqOversightOutletDto,
} from './dto';

/**
 * RX-45 — the pure half of HQ's consolidated balance sheet. No I/O.
 *
 * **Outlet columns.** Each column is `balanceSheetLines` over that outlet's
 * own journal sums through the date (its currency, its financial year for
 * the current-year profit line): the very function its Books › Balance
 * sheet uses, so the two agree. An outlet is in the report once it had
 * joined the brand by the date (`firstBooksDay` ≤ asOf); a balance is a
 * position, so its column holds every balance to the date. Flows are
 * clipped at the join as RX-34 requires: the current-year profit line runs
 * from the later of the year's first day and the first whole books day in
 * the brand; anything earlier is only inside "profit brought forward" (a
 * single position figure), so an outlet's own sheet and its HQ column
 * agree on every total and differ only in that split for the joining year.
 *
 * **Brand total, per currency.** Outlets are grouped by currency and never
 * added across currencies. Heads merge by chart code; the consolidated
 * amount of every head is the outlets' sum.
 *
 * **Eliminations (the branch accounts).** Each outlet keeps one account per
 * counterpart outlet, `inter_branch.<other id>` (RX-29). When both outlets
 * are columns of the same currency block those balances are internal to
 * the brand: they are merged into one "Branch accounts" row whose
 * consolidated figure is their net. The source's debit (goods it sent) and
 * the destination's credit (goods it took in) cancel; `eliminated` reports
 * what cancelled, and the net left over (`interBranchDifference`) is goods
 * still in transit or a credit note not yet issued, zero once every transfer
 * between them is closed (RX-29, consistent with RX-44, which takes the same
 * transfers' sales and cost out of the brand's P&L). A branch account with
 * an outlet that isn't a column here (outside an area manager's scope, not
 * on Enterprise, console-only, another currency) stays as it is: a balance
 * with an outside party. Unrealised profit in stock moved at cost + 10 % is
 * not eliminated (a CA question; at WAC it is ~0).
 */

export interface HqBsSumRow {
  business_id: string;
  /** `all` = every head through the date; `year` = income/expense from the year start. */
  win: 'all' | 'year';
  id: string;
  code: string;
  name: string;
  type: string;
  group_code: string;
  debit: Prisma.Decimal | string | number | null;
  credit: Prisma.Decimal | string | number | null;
}

export interface HqBsOutletCtx extends HqOversightOutletDto {
  included: boolean;
  booksOn?: boolean;
  lockedThrough: string | null;
}

export const INTER_BRANCH_PREFIX = 'inter_branch.';
export const INTER_BRANCH_ROW = 'inter_branch';

const m2 = (d: Dec) => paisa(d).toFixed(2);

export function hqTotalsDto(t: BsTotals): HqBalanceSheetTotalsDto {
  return {
    assets: m2(t.assets),
    liabilities: m2(t.liabilities),
    equity: m2(t.equity),
    liabilitiesAndEquity: m2(t.liabilitiesAndEquity),
    balanced: t.balanced,
  };
}

/** The branch accounts' counterpart id (`inter_branch.<id>` → id), else null. */
export function interBranchCounterpart(code: string): string | null {
  return code.startsWith(INTER_BRANCH_PREFIX)
    ? code.slice(INTER_BRANCH_PREFIX.length)
    : null;
}

/**
 * Σ matched branch balances between the outlets of a block: for each pair,
 * the part of X's balance on Y's account that Y's balance on X's account
 * cancels (opposite signs), never more than either.
 */
export function matchedBranchBalances(
  ids: readonly string[],
  balanceOf: (outlet: string, counterpart: string) => Dec,
): Dec {
  let matched = ZERO();
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = balanceOf(ids[i], ids[j]);
      const b = balanceOf(ids[j], ids[i]);
      matched = matched.plus(cancelledPart(a, b));
    }
  }
  return paisa(matched);
}

/** What two opposite-signed balances cancel (the smaller size), else 0. */
function cancelledPart(a: Dec, b: Dec): Dec {
  if (a.isZero() || b.isZero()) return ZERO();
  if (a.isNegative() === b.isNegative()) return ZERO();
  return a.abs().lt(b.abs()) ? a.abs() : b.abs();
}

type Section = BsLine<BsSumRow>['section'];
type OutletLines = Map<string, Array<BsLine<BsSumRow>>>;

export function aggregateHqBalanceSheet(input: {
  outlets: readonly HqBsOutletCtx[];
  sums: readonly HqBsSumRow[];
  money: boolean;
}): {
  outlets: HqBalanceSheetOutletDto[];
  currencies: HqBalanceSheetCurrencyDto[];
} {
  const linesOf = outletLines(input.outlets, input.sums);
  const outlets = input.outlets.map((o) =>
    outletColumn(o, input.money, linesOf),
  );
  if (!input.money) return { outlets, currencies: [] };
  const currencies = currencyBlocks(input.outlets).map(([currency, cols]) =>
    currencyBlock(
      currency,
      cols.map((o) => o.businessId),
      linesOf,
    ),
  );
  return { outlets, currencies };
}

/** Each included outlet's balance sheet lines (its own figures only). */
function outletLines(
  outlets: readonly HqBsOutletCtx[],
  sums: readonly HqBsSumRow[],
): OutletLines {
  const rowsOf = new Map(
    outlets
      .filter((o) => o.included)
      .map((o) => [
        o.businessId,
        { all: [] as BsSumRow[], year: [] as BsSumRow[] },
      ]),
  );
  for (const r of sums) {
    const s = rowsOf.get(r.business_id);
    if (!s) continue; // never a figure for an outlet outside the report
    s[r.win === 'year' ? 'year' : 'all'].push(sumRow(r));
  }
  const linesOf: OutletLines = new Map();
  for (const [id, s] of rowsOf) {
    linesOf.set(id, balanceSheetLines(s.all, s.year));
  }
  return linesOf;
}

const sumRow = (r: HqBsSumRow): BsSumRow => ({
  id: r.id,
  code: r.code,
  name: r.name,
  type: r.type,
  group_code: r.group_code,
  debit: dec(r.debit),
  credit: dec(r.credit),
});

function outletColumn(
  o: HqBsOutletCtx,
  money: boolean,
  linesOf: OutletLines,
): HqBalanceSheetOutletDto {
  return {
    businessId: o.businessId,
    name: o.name,
    kind: o.kind,
    currency: o.currency,
    coverage: o.coverage,
    graceUntil: o.graceUntil,
    link: o.link,
    included: o.included,
    booksOn: o.booksOn ?? true,
    lockedThrough: o.lockedThrough,
    totals: money && o.included ? outletTotals(linesOf, o.businessId) : null,
  };
}

const outletTotals = (linesOf: OutletLines, id: string) =>
  hqTotalsDto(bsTotals(linesOf.get(id) ?? []));

/** Included outlets by currency, currencies in code order. */
function currencyBlocks(
  outlets: readonly HqBsOutletCtx[],
): Array<[string, HqBsOutletCtx[]]> {
  const byCurrency = new Map<string, HqBsOutletCtx[]>();
  for (const o of outlets) {
    if (!o.included) continue;
    byCurrency.set(o.currency, [...(byCurrency.get(o.currency) ?? []), o]);
  }
  return [...byCurrency].sort(([a], [b]) => a.localeCompare(b));
}

/** One consolidated row being built: a head, or the merged branch accounts. */
interface BlockRow {
  key: string;
  code: string;
  name: string;
  section: Section;
  group: string;
  kind: string;
  amounts: Dec[];
}

/** A currency block's rows, branch balances and every line (for the totals). */
interface BlockAcc {
  ids: readonly string[];
  index: ReadonlyMap<string, number>;
  rows: Map<string, BlockRow>;
  /** `${outlet}|${counterpart}` → the outlet's balance on that branch account. */
  branch: Map<string, Dec>;
  all: Array<{ section: Section; amount: Dec }>;
}

function currencyBlock(
  currency: string,
  ids: string[],
  linesOf: OutletLines,
): HqBalanceSheetCurrencyDto {
  const acc: BlockAcc = {
    ids,
    index: new Map(ids.map((id, i) => [id, i])),
    rows: new Map(),
    branch: new Map(),
    all: [],
  };
  const inBlock = new Set(ids);
  for (const id of ids) {
    for (const l of linesOf.get(id) ?? []) addBlockLine(acc, id, l, inBlock);
  }
  const eliminated = matchedBranchBalances(
    ids,
    (a, b) => acc.branch.get(`${a}|${b}`) ?? ZERO(),
  );
  const difference = paisa(
    [...acc.branch.values()].reduce((t, v) => t.plus(v), ZERO()),
  );
  const rows = [...acc.rows.values()]
    .filter(isShownRow)
    .map((r) => rowDto(r, eliminated))
    .sort(compareRows);
  return {
    currency,
    outletIds: ids,
    rows,
    consolidated: hqTotalsDto(bsTotals(acc.all)),
    eliminated: m2(eliminated),
    interBranchDifference: m2(difference),
  };
}

/** Adds one outlet line to its row (a branch account between columns merges). */
function addBlockLine(
  acc: BlockAcc,
  id: string,
  l: BsLine<BsSumRow>,
  inBlock: ReadonlySet<string>,
): void {
  acc.all.push(l);
  const other = l.account ? interBranchCounterpart(l.account.code) : null;
  const merged = other !== null && inBlock.has(other);
  if (merged) {
    const k = `${id}|${other}`;
    acc.branch.set(k, (acc.branch.get(k) ?? ZERO()).plus(l.amount));
  }
  const key = merged ? INTER_BRANCH_ROW : l.key;
  const row = acc.rows.get(key) ?? newBlockRow(key, l, merged, acc.ids);
  const i = acc.index.get(id);
  row.amounts[i] = row.amounts[i].plus(l.amount);
  acc.rows.set(key, row);
}

function newBlockRow(
  key: string,
  l: BsLine<BsSumRow>,
  merged: boolean,
  ids: readonly string[],
): BlockRow {
  const head = merged
    ? {
        code: '',
        name: 'Branch accounts (between these outlets)',
        kind: INTER_BRANCH_ROW,
      }
    : {
        code: l.account?.code ?? '',
        name: l.account?.name ?? '',
        kind: l.kind as string,
      };
  return {
    key,
    code: head.code,
    name: head.name,
    section: l.section,
    group: l.group,
    kind: head.kind,
    amounts: ids.map(() => ZERO()),
  };
}

/** A head with nothing at any outlet is left out (computed rows always show). */
const isShownRow = (r: BlockRow) =>
  r.kind !== 'account' || r.amounts.some((a) => !a.isZero());

function rowDto(r: BlockRow, eliminated: Dec): HqBalanceSheetRowDto {
  const total = r.amounts.reduce((t, a) => t.plus(a), ZERO());
  return {
    key: r.key,
    code: r.code,
    name: r.name,
    section: r.section,
    group: r.group,
    kind: r.kind,
    amounts: r.amounts.map(m2),
    outletTotal: m2(total),
    eliminated: r.key === INTER_BRANCH_ROW ? m2(eliminated) : '0.00',
  };
}

const compareRows = (a: HqBalanceSheetRowDto, b: HqBalanceSheetRowDto) =>
  sectionRank(a.section) - sectionRank(b.section) ||
  a.group.localeCompare(b.group) ||
  kindRank(a.kind) - kindRank(b.kind) ||
  a.code.localeCompare(b.code);

const SECTION_RANK = new Map([
  ['assets', 0],
  ['liabilities', 1],
]);
const sectionRank = (s: string) => SECTION_RANK.get(s) ?? 2;
const KIND_RANK = new Map([
  ['current_year_profit', 3],
  ['profit_brought_forward', 2],
  [INTER_BRANCH_ROW, 1],
]);
const kindRank = (k: string) => KIND_RANK.get(k) ?? 0;

/** The report as CSV: one block per currency, a column per outlet. */
export function hqBalanceSheetCsv(report: {
  asOf: string;
  outlets: ReadonlyArray<{ businessId: string; name: string }>;
  currencies: readonly HqBalanceSheetCurrencyDto[];
}): string {
  const nameOf = new Map(report.outlets.map((o) => [o.businessId, o.name]));
  const lines: string[] = [];
  const LABEL: Record<string, string> = {
    current_year_profit: 'Current year profit',
    profit_brought_forward: 'Profit brought forward',
  };
  for (const c of report.currencies) {
    const head = [
      'Section',
      'Group',
      'Account code',
      'Account',
      'Currency',
      ...c.outletIds.map((id) => nameOf.get(id) ?? id),
      'Brand total',
      'Eliminated',
    ];
    const rows = c.rows.map((r) => [
      r.section,
      r.group,
      r.code,
      LABEL[r.kind] ?? r.name,
      c.currency,
      ...r.amounts,
      r.outletTotal,
      r.eliminated,
    ]);
    rows.push(
      [
        '',
        '',
        '',
        `Total assets as of ${report.asOf}`,
        c.currency,
        ...c.outletIds.map(() => ''),
        c.consolidated.assets,
        '',
      ],
      [
        '',
        '',
        '',
        'Liabilities and equity',
        c.currency,
        ...c.outletIds.map(() => ''),
        c.consolidated.liabilitiesAndEquity,
        '',
      ],
      [
        '',
        '',
        '',
        'Inter-branch difference (in transit)',
        c.currency,
        ...c.outletIds.map(() => ''),
        c.interBranchDifference,
        '',
      ],
    );
    lines.push(generateCsv(head, rows));
  }
  return lines.join('\n');
}
