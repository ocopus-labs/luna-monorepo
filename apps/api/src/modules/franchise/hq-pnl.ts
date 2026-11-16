import { Prisma } from '@prisma/client';
import {
  byTypeThenCode,
  dec,
  paisa,
  pnlAmount,
  pnlSection,
  pnlStatement,
  pnlTotals,
  shiftDateKey,
  ZERO,
  type Dec,
  type PnlSection,
  type PnlTotals,
} from 'src/modules/ledger';
import {
  formatDateOnlyInTz,
  startOfDayInTz,
} from 'src/lib/common/utils/date.util';
import { generateCsv } from 'src/lib/common/utils/csv.util';
import type {
  HqOversightOutletDto,
  HqPnlCurrencyDto,
  HqPnlOutletDto,
  HqPnlRowDto,
  HqPnlTotalsDto,
} from './dto';

/**
 * RX-44 — the pure half of HQ's consolidated P&L. No I/O.
 *
 * **Outlet columns.** Each outlet's column is `pnlStatement` over its own
 * journal sums (its currency, its books dates), the very function its own
 * Books P&L uses, so the two are equal for the same days. HQ never reads an
 * outlet's books before it joined the brand (RX-34): books are kept by day,
 * so the first day read is the join day when the outlet joined at the start
 * of its local day, else the day after (`firstBooksDay`). A period wholly
 * before that reads nothing for the outlet.
 *
 * **Brand total, per currency.** Outlets are grouped by their currency and
 * never added across currencies. Heads merge by chart code; expense
 * categories (`expense.cat.<category id>`, a different id at each outlet)
 * merge by name. The consolidated amount of a head is the outlets' sum less
 * the eliminations.
 *
 * **Eliminations.** A stock transfer between two outlets that are both
 * columns of the same currency block is internal to the group: its
 * `INTRA_GROUP_TRANSFER_HEADS` lines (branch transfer sales and credit
 * notes and the cost of the goods at the source, the transfer price
 * difference at the destination) are taken out. A transfer whose other
 * outlet isn't a column here (outside an area manager's scope, not on
 * Enterprise, console-only, another currency) stays as it is: from this
 * report's point of view it is a sale to, or a purchase from, outside.
 */

export interface HqPnlSumRow {
  business_id: string;
  win: 'cur' | 'cmp';
  code: string;
  name: string;
  type: string;
  group_code: string;
  debit: Prisma.Decimal | string | number | null;
  credit: Prisma.Decimal | string | number | null;
}

export interface HqPnlElimRow {
  business_id: string;
  win: 'cur' | 'cmp';
  from_id: string;
  to_id: string;
  code: string;
  type: string;
  group_code: string;
  debit: Prisma.Decimal | string | number | null;
  credit: Prisma.Decimal | string | number | null;
}

/** A per-day row as the statements return it, before windows are applied. */
export type HqPnlDaily<R extends { win: 'cur' | 'cmp' }> = Omit<R, 'win'> & {
  currency: string;
  entry_date: Date | string;
};
export type HqPnlDailyRow = HqPnlDaily<HqPnlSumRow>;
export type HqPnlElimDailyRow = HqPnlDaily<HqPnlElimRow>;

export interface HqPnlWindow {
  businessId: string;
  win: 'cur' | 'cmp';
  currency: string;
  from: string;
  to: string;
}

/**
 * Put each per-day row into every window of its outlet that holds it (same
 * outlet, same currency, books day inside the window) and add the days up
 * per window and head (and transfer pair). A row outside every window (an
 * outlet not in the report, a day before its join, another currency) is
 * dropped.
 *
 * A transfer row (one with `from_id`/`to_id`) also needs the day inside the
 * *other* outlet's window of the same kind: a transfer dated before the
 * other outlet joined the brand (or outside its clipped period) was a sale
 * to, or a purchase from, outside the group then, so it is not eliminated.
 */
export function placeInWindows<R extends HqPnlSumRow | HqPnlElimRow>(
  rows: ReadonlyArray<HqPnlDaily<R>>,
  windows: readonly HqPnlWindow[],
): R[] {
  const byOutlet = new Map<string, HqPnlWindow[]>();
  for (const w of windows) {
    const list = byOutlet.get(w.businessId) ?? [];
    list.push(w);
    byOutlet.set(w.businessId, list);
  }
  const holds = (id: string, win: string, currency: string, day: string) =>
    (byOutlet.get(id) ?? []).some(
      (w) =>
        w.win === win &&
        w.currency === currency &&
        day >= w.from &&
        day <= w.to,
    );
  const out = new Map<
    string,
    { debit: Dec; credit: Dec } & Record<string, unknown>
  >();
  for (const r of rows) {
    const day =
      typeof r.entry_date === 'string'
        ? r.entry_date.slice(0, 10)
        : r.entry_date.toISOString().slice(0, 10);
    const t = r as unknown as { from_id?: string; to_id?: string };
    const other =
      t.from_id === undefined
        ? null
        : t.from_id === r.business_id
          ? (t.to_id ?? '')
          : t.from_id;
    for (const w of byOutlet.get(r.business_id) ?? []) {
      if (w.currency !== r.currency || day < w.from || day > w.to) continue;
      if (other !== null && !holds(other, w.win, w.currency, day)) continue;
      const pair =
        t.from_id === undefined ? '' : `${t.from_id}\u0000${t.to_id ?? ''}`;
      const key = `${r.business_id}\u0000${w.win}\u0000${r.code}\u0000${pair}`;
      const prev = out.get(key);
      if (prev) {
        prev.debit = prev.debit.plus(dec(r.debit));
        prev.credit = prev.credit.plus(dec(r.credit));
      } else {
        const { currency: _c, entry_date: _d, ...rest } = r;
        void _c;
        void _d;
        out.set(key, {
          ...rest,
          win: w.win,
          debit: dec(r.debit),
          credit: dec(r.credit),
        });
      }
    }
  }
  return [...out.values()] as unknown as R[];
}

export interface HqPnlOutletCtx extends HqOversightOutletDto {
  /** RX-45: the outlet's Books feature is on (its Books link can open). */
  booksOn?: boolean;
  timeZone: string;
  /** Clipped first day of the period, or null when nothing is readable. */
  from: string | null;
  comparisonFrom: string | null;
  lockedThrough: string | null;
}

const m2 = (d: Dec) => paisa(d).toFixed(2);

export function totalsDto(t: PnlTotals): HqPnlTotalsDto {
  return {
    revenue: m2(t.revenue),
    costOfSales: m2(t.costOfSales),
    grossProfit: m2(t.grossProfit),
    grossMarginPct: t.grossMarginPct,
    otherIncome: m2(t.otherIncome),
    expenses: m2(t.expenses),
    totalIncome: m2(t.totalIncome),
    totalExpenses: m2(t.totalExpenses),
    netProfit: m2(t.netProfit),
  };
}

/**
 * The first books day HQ may read for an outlet: its local join day when it
 * joined at the very start of that day, else the next day.
 */
export function firstBooksDay(joinedAt: Date, timeZone: string): string {
  const day = formatDateOnlyInTz(joinedAt, timeZone);
  return startOfDayInTz(joinedAt, timeZone).getTime() === joinedAt.getTime()
    ? day
    : shiftDateKey(day, 1);
}

/**
 * ML-1: the first books day HQ may read for an outlet of its scope. An
 * outlet HQ reads from before its join back to its creation has nothing
 * before that, so its creation day counts whole; any other (clipped at its
 * join) starts at `firstBooksDay(visibleFrom)`, as before.
 */
export function firstBooksDayOf(o: {
  visibleFrom: Date;
  joinedAt: Date;
  createdAt: Date;
  timeZone: string;
}): string {
  const fromCreation =
    o.visibleFrom < o.joinedAt && o.visibleFrom <= o.createdAt;
  return fromCreation
    ? formatDateOnlyInTz(o.createdAt, o.timeZone)
    : firstBooksDay(o.visibleFrom, o.timeZone);
}

/** `from` raised to `first`, or null when the window ends before it. */
export function clipFrom(
  from: string,
  to: string,
  first: string,
): string | null {
  const f = from < first ? first : from;
  return f > to ? null : f;
}

/** The merge key of a head across outlets. */
export function rowKey(r: { code: string; name: string }): string {
  return r.code.startsWith('expense.cat.')
    ? `expense.cat:${r.name.trim().toLowerCase()}`
    : r.code;
}

type Sums = Array<{
  code: string;
  name: string;
  type: string;
  group_code: string;
  debit: Dec;
  credit: Dec;
}>;

export function aggregateHqPnl(input: {
  outlets: readonly HqPnlOutletCtx[];
  sums: readonly HqPnlSumRow[];
  elims: readonly HqPnlElimRow[];
  /** The report's `to` (for the lock marker). */
  to: string;
  compare: boolean;
  money: boolean;
}): { outlets: HqPnlOutletDto[]; currencies: HqPnlCurrencyDto[] } {
  const { compare, money } = input;
  const sumsOf = new Map<string, { cur: Sums; cmp: Sums }>();
  for (const o of input.outlets) sumsOf.set(o.businessId, { cur: [], cmp: [] });
  for (const r of input.sums) {
    const s = sumsOf.get(r.business_id);
    if (!s) continue; // never a figure for an outlet outside the report
    s[r.win === 'cmp' ? 'cmp' : 'cur'].push({
      code: r.code,
      name: r.name,
      type: r.type,
      group_code: r.group_code,
      debit: dec(r.debit),
      credit: dec(r.credit),
    });
  }

  const statements = new Map(
    input.outlets.map((o) => {
      const s = sumsOf.get(o.businessId);
      return [o.businessId, pnlStatement(s.cur, compare ? s.cmp : null)];
    }),
  );

  const outlets = input.outlets.map((o): HqPnlOutletDto => {
    const st = statements.get(o.businessId);
    return {
      businessId: o.businessId,
      name: o.name,
      kind: o.kind,
      currency: o.currency,
      coverage: o.coverage,
      graceUntil: o.graceUntil,
      link: o.link,
      booksOn: o.booksOn ?? true,
      from: o.from,
      comparisonFrom: compare ? o.comparisonFrom : null,
      lockedThrough: o.lockedThrough,
      locked: !!o.lockedThrough && input.to <= o.lockedThrough,
      totals: money ? totalsDto(st.totals) : null,
      comparison:
        money && compare && st.comparison ? totalsDto(st.comparison) : null,
    };
  });
  if (!money) return { outlets, currencies: [] };

  // ── Per currency ──
  const byCurrency = new Map<string, HqPnlOutletCtx[]>();
  for (const o of input.outlets) {
    const list = byCurrency.get(o.currency) ?? [];
    list.push(o);
    byCurrency.set(o.currency, list);
  }
  const currencyOf = new Map(
    input.outlets.map((o) => [o.businessId, o.currency]),
  );

  const currencies: HqPnlCurrencyDto[] = [];
  for (const [currency, cols] of [...byCurrency.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const index = new Map(cols.map((o, i) => [o.businessId, i]));
    interface Acc {
      key: string;
      code: string;
      name: string;
      type: string;
      group: string;
      section: PnlSection;
      amounts: Dec[];
      eliminated: Dec;
      comparison: Dec;
      comparisonEliminated: Dec;
    }
    const rows = new Map<string, Acc>();
    const acc = (r: {
      code: string;
      name: string;
      type: string;
      group_code: string;
    }) => {
      const key = rowKey(r);
      let a = rows.get(key);
      if (!a) {
        a = {
          key,
          code: r.code,
          name: r.name,
          type: r.type,
          group: r.group_code,
          section: pnlSection(r.type, r.group_code),
          amounts: cols.map(() => ZERO()),
          eliminated: ZERO(),
          comparison: ZERO(),
          comparisonEliminated: ZERO(),
        };
        rows.set(key, a);
      }
      return a;
    };
    for (const o of cols) {
      const st = statements.get(o.businessId);
      const i = index.get(o.businessId);
      for (const l of st.lines) {
        const a = acc(l.account);
        a.amounts[i] = a.amounts[i].plus(l.amount);
        if (l.comparison) a.comparison = a.comparison.plus(l.comparison);
      }
    }

    const elimCur: Array<{ section: PnlSection; amount: Dec }> = [];
    for (const e of input.elims) {
      if (!index.has(e.business_id)) continue;
      // Both ends must be columns of this currency block.
      if (
        currencyOf.get(e.from_id) !== currency ||
        currencyOf.get(e.to_id) !== currency
      )
        continue;
      if (!index.has(e.from_id) || !index.has(e.to_id)) continue;
      const section = pnlSection(e.type, e.group_code);
      if (!section) continue;
      const amount = paisa(pnlAmount(e.type, dec(e.debit), dec(e.credit)));
      const a = acc({
        code: e.code,
        name: e.code,
        type: e.type,
        group_code: e.group_code,
      });
      if (e.win === 'cmp') {
        if (!compare) continue;
        a.comparisonEliminated = a.comparisonEliminated.plus(amount);
      } else {
        a.eliminated = a.eliminated.plus(amount);
        elimCur.push({ section, amount });
      }
    }

    const list = [...rows.values()].sort((x, y) =>
      byTypeThenCode(
        { code: x.key, type: x.type, group_code: x.group },
        { code: y.key, type: y.type, group_code: y.group },
      ),
    );
    const outletLines = list.flatMap((r) =>
      r.amounts.map((amount) => ({ section: r.section, amount })),
    );
    const consolidatedLines = list.map((r) => ({
      section: r.section,
      amount: r.amounts.reduce((s, x) => s.plus(x), ZERO()).minus(r.eliminated),
    }));
    const comparisonLines = list.map((r) => ({
      section: r.section,
      amount: r.comparison.minus(r.comparisonEliminated),
    }));
    currencies.push({
      currency,
      outletIds: cols.map((o) => o.businessId),
      rows: list.map((r): HqPnlRowDto => {
        const total = r.amounts.reduce((s, x) => s.plus(x), ZERO());
        return {
          key: r.key,
          code: r.code,
          name: r.name,
          type: r.type,
          group: r.group,
          section: r.section,
          amounts: r.amounts.map(m2),
          outletTotal: m2(total),
          eliminated: m2(r.eliminated),
          consolidated: m2(total.minus(r.eliminated)),
          comparison: compare
            ? m2(r.comparison.minus(r.comparisonEliminated))
            : null,
        };
      }),
      outletTotal: totalsDto(pnlTotals(outletLines)),
      eliminations: totalsDto(pnlTotals(elimCur)),
      consolidated: totalsDto(pnlTotals(consolidatedLines)),
      comparison: compare ? totalsDto(pnlTotals(comparisonLines)) : null,
    });
  }
  return { outlets, currencies };
}

// ── CSV ────────────────────────────────────────────────────────────────

const SECTION_LABEL: Record<PnlSection, string> = {
  revenue: 'Revenue',
  cost_of_sales: 'Cost of sales',
  other_income: 'Other income',
  expenses: 'Expenses',
};

const TOTAL_KEY: Record<PnlSection, keyof HqPnlTotalsDto> = {
  revenue: 'revenue',
  cost_of_sales: 'costOfSales',
  other_income: 'otherIncome',
  expenses: 'expenses',
};

/**
 * The HQ P&L as CSV: one block per currency (never summed across them),
 * one column per outlet, then the outlets' total, the eliminations and the
 * brand total (and the comparison period's brand total). Section totals,
 * gross profit, gross margin and net profit as in the outlet's own Books
 * CSV. Every figure is the server's, never recomputed here.
 */
export function hqPnlCsv(report: {
  from: string;
  to: string;
  comparisonFrom: string | null;
  comparisonTo: string | null;
  outlets: ReadonlyArray<{
    businessId: string;
    name: string;
    totals: HqPnlTotalsDto | null;
  }>;
  currencies: readonly HqPnlCurrencyDto[];
}): string {
  const name = new Map(report.outlets.map((o) => [o.businessId, o.name]));
  const totalsOf = new Map(report.outlets.map((o) => [o.businessId, o.totals]));
  const cmp = !!(report.comparisonFrom && report.comparisonTo);
  // Money comes as 2 dp strings; the only number is a margin (one decimal).
  const s = (v: string | number | null | undefined) =>
    v === null || v === undefined
      ? ''
      : typeof v === 'number'
        ? v.toFixed(1)
        : v;
  const blocks = report.currencies.map((c) => {
    const headers = [
      'Section',
      'Account code',
      'Account',
      'Currency',
      ...c.outletIds.map((id) => name.get(id) ?? id),
      'Outlets total',
      'Eliminated (inter-branch)',
      `Brand total ${report.from} to ${report.to}`,
      ...(cmp
        ? [`Brand total ${report.comparisonFrom} to ${report.comparisonTo}`]
        : []),
    ];
    const total = (label: string, section: string, k: keyof HqPnlTotalsDto) => [
      section,
      '',
      label,
      c.currency,
      ...c.outletIds.map((id) => s(totalsOf.get(id)?.[k])),
      s(c.outletTotal[k]),
      // A margin of the eliminations means nothing: left blank.
      k === 'grossMarginPct' ? '' : s(c.eliminations[k]),
      s(c.consolidated[k]),
      ...(cmp ? [s(c.comparison?.[k])] : []),
    ];
    const block = (section: PnlSection) => {
      const rows = c.rows.filter((r) => r.section === section);
      if (!rows.length) return [];
      const label = SECTION_LABEL[section];
      return [
        ...rows.map((r) => [
          label,
          r.code,
          r.name,
          c.currency,
          ...r.amounts,
          r.outletTotal,
          r.eliminated,
          r.consolidated,
          ...(cmp ? [s(r.comparison)] : []),
        ]),
        total(`Total ${label.toLowerCase()}`, label, TOTAL_KEY[section]),
      ];
    };
    return generateCsv(headers, [
      ...block('revenue'),
      ...block('cost_of_sales'),
      total('Gross profit', 'Result', 'grossProfit'),
      total('Gross margin %', 'Result', 'grossMarginPct'),
      ...block('other_income'),
      ...block('expenses'),
      total('Net profit', 'Result', 'netProfit'),
    ]);
  });
  return blocks.join('\n\n');
}
