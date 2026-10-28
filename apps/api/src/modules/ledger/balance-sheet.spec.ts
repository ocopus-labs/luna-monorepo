import { Prisma } from '@prisma/client';
import {
  CHART_TEMPLATE,
  expenseAccount,
  salesAccount,
} from './chart-of-accounts';
import {
  balanceSheetLines,
  bsTotals,
  financialYearStart,
  groupBalanceSheet,
  netProfitOf,
  type BsSumRow,
} from './balance-sheet';
import { buildLines, paisa, type SignedLine } from './journal-math';
import { balanceSheetCsv } from './ledger-csv';

const D = (v: number | string) => new Prisma.Decimal(v);

function rng(seed: number) {
  let s = seed;
  const next = () => (s = (s * 48271) % 2147483647) / 2147483647;
  return {
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)],
  };
}

const HEADS = [
  ...CHART_TEMPLATE,
  salesAccount(5),
  salesAccount(18),
  expenseAccount('0a0a0a0a-0000-4000-8000-00000000000a', 'Rent'),
];

interface Entry {
  date: string;
  lines: ReturnType<typeof buildLines>;
}

/** Random balanced entries over every kind of head, on random days of 2026. */
function randomJournal(seed: number, n: number): Entry[] {
  const r = rng(seed);
  const out: Entry[] = [];
  for (let i = 0; i < n; i++) {
    const legs = r.int(2, 5);
    const signed: SignedLine[] = [];
    let sum = D(0);
    for (let k = 0; k < legs - 1; k++) {
      const amount = D(r.int(-500000, 500000)).dividedBy(100);
      sum = sum.plus(paisa(amount));
      signed.push({ account: r.pick(HEADS), amount });
    }
    signed.push({ account: r.pick(HEADS), amount: sum.negated() });
    let lines: ReturnType<typeof buildLines>;
    try {
      lines = buildLines(signed);
    } catch {
      continue;
    }
    if (lines.length < 2) continue;
    const m = String(r.int(1, 12)).padStart(2, '0');
    const d = String(r.int(1, 28)).padStart(2, '0');
    out.push({ date: `2026-${m}-${d}`, lines });
  }
  return out;
}

const inRange = (date: string, to: string, from?: string) =>
  date <= to && !(from && date < from);

/** What `LedgerService.sums` returns, over `[from, to]`. */
function sums(entries: Entry[], to: string, from?: string): BsSumRow[] {
  const by = new Map<string, BsSumRow>();
  for (const e of entries) {
    if (!inRange(e.date, to, from)) continue;
    for (const l of e.lines) {
      const cur = by.get(l.account.code) ?? {
        id: `id-${l.account.code}`,
        code: l.account.code,
        name: l.account.name,
        type: l.account.type,
        group_code: l.account.group,
        debit: D(0),
        credit: D(0),
      };
      cur.debit = cur.debit.plus(l.debit);
      cur.credit = cur.credit.plus(l.credit);
      by.set(l.account.code, cur);
    }
  }
  return [...by.values()];
}

const CSV_TOTALS = {
  assets: 100,
  liabilities: 0,
  equity: 100,
  liabilitiesAndEquity: 100,
  balanced: true,
};

describe('balance sheet (RX-45)', () => {
  it('A = L + E on random journals, at any date, with the year split', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const journal = randomJournal(seed * 7919, 40);
      for (const asOf of ['2026-03-31', '2026-06-15', '2026-12-31']) {
        const yearStart = financialYearStart(asOf, 4);
        const lines = balanceSheetLines(
          sums(journal, asOf),
          sums(journal, asOf, yearStart),
        );
        const t = bsTotals(lines);
        expect(t.balanced).toBe(true);
        expect(t.assets.toFixed(2)).toBe(t.liabilitiesAndEquity.toFixed(2));
        // Brought forward + current year = every income − expense to the date.
        const profit = lines
          .filter((l) => l.kind !== 'account')
          .reduce((s, l) => s.plus(l.amount), D(0));
        expect(profit.toFixed(2)).toBe(
          netProfitOf(sums(journal, asOf)).toFixed(2),
        );
        // The grouped report keeps the same totals.
        const grouped = groupBalanceSheet(lines, null);
        const assets = grouped.find((s) => s.section === 'assets')!;
        expect(paisa(assets.total).toFixed(2)).toBe(t.assets.toFixed(2));
      }
    }
  });

  it('current year profit = the P&L from the year start; earlier years brought forward', () => {
    const cash = CHART_TEMPLATE.find((a) => a.code === 'cash')!;
    const rent = expenseAccount('0a0a0a0a-0000-4000-8000-00000000000a', 'Rent');
    const journal: Entry[] = [
      {
        date: '2026-02-10',
        lines: buildLines([
          { account: cash, amount: D(1000) },
          { account: salesAccount(5), amount: D(-1000) },
        ]),
      },
      {
        date: '2026-05-10',
        lines: buildLines([
          { account: cash, amount: D(500) },
          { account: salesAccount(5), amount: D(-500) },
        ]),
      },
      {
        date: '2026-05-11',
        lines: buildLines([
          { account: rent, amount: D(200) },
          { account: cash, amount: D(-200) },
        ]),
      },
    ];
    const lines = balanceSheetLines(
      sums(journal, '2026-06-30'),
      sums(journal, '2026-06-30', '2026-04-01'),
    );
    const of = (k: string) =>
      lines.find((l) => l.kind === k)!.amount.toFixed(2);
    expect(of('profit_brought_forward')).toBe('1000.00');
    expect(of('current_year_profit')).toBe('300.00');
    expect(lines.find((l) => l.key === 'cash')!.amount.toFixed(2)).toBe(
      '1300.00',
    );
  });

  it('signs: a liability head with a debit balance is negative; groups in Tally order; comparison merges', () => {
    const cash = CHART_TEMPLATE.find((a) => a.code === 'cash')!;
    const creditors = CHART_TEMPLATE.find((a) => a.code === 'creditors')!;
    const cur = balanceSheetLines(
      [
        {
          id: '1',
          code: 'cash',
          name: cash.name,
          type: 'asset',
          group_code: 'cash',
          debit: D(100),
          credit: D(0),
        },
        {
          id: '2',
          code: 'creditors',
          name: creditors.name,
          type: 'liability',
          group_code: 'sundry_creditors',
          debit: D(30),
          credit: D(0),
        },
        {
          id: '3',
          code: 'capital',
          name: 'Capital',
          type: 'equity',
          group_code: 'capital',
          debit: D(0),
          credit: D(130),
        },
      ],
      [],
    );
    const before = balanceSheetLines(
      [
        {
          id: '4',
          code: 'bank',
          name: 'Bank',
          type: 'asset',
          group_code: 'bank',
          debit: D(50),
          credit: D(0),
        },
        {
          id: '3',
          code: 'capital',
          name: 'Capital',
          type: 'equity',
          group_code: 'capital',
          debit: D(0),
          credit: D(50),
        },
      ],
      [],
    );
    const g = groupBalanceSheet(cur, before);
    const assets = g.find((s) => s.section === 'assets')!;
    expect(assets.groups.map((x) => x.group)).toEqual(['cash', 'bank']);
    expect(assets.groups[1].total.toFixed(2)).toBe('0.00');
    expect(assets.groups[1].comparison!.toFixed(2)).toBe('50.00');
    const liab = g.find((s) => s.section === 'liabilities')!;
    expect(liab.total.toFixed(2)).toBe('-30.00');
    expect(bsTotals(cur).balanced).toBe(true);
    expect(bsTotals(before).balanced).toBe(true);
  });

  it('financial year start (April and January years)', () => {
    expect(financialYearStart('2026-03-31', 4)).toBe('2025-04-01');
    expect(financialYearStart('2026-04-01', 4)).toBe('2026-04-01');
    expect(financialYearStart('2026-10-27', 1)).toBe('2026-01-01');
  });

  it('CSV: a row per head, section totals and the identity line', () => {
    const csv = balanceSheetCsv({
      currency: 'INR',
      asOf: '2026-10-31',
      compareAsOf: null,
      yearStart: '2026-04-01',
      sections: [
        {
          section: 'assets',
          total: 100,
          comparison: null,
          groups: [
            {
              group: 'cash',
              total: 100,
              comparison: null,
              lines: [
                {
                  kind: 'account',
                  account: {
                    id: '1',
                    code: 'cash',
                    name: 'Cash in hand',
                    type: 'asset',
                    group: 'cash',
                  },
                  amount: 100,
                  comparison: null,
                },
              ],
            },
          ],
        },
        {
          section: 'equity',
          total: 100,
          comparison: null,
          groups: [
            {
              group: 'profit_and_loss',
              total: 100,
              comparison: null,
              lines: [
                {
                  kind: 'current_year_profit',
                  account: null,
                  amount: 100,
                  comparison: null,
                },
              ],
            },
          ],
        },
      ],
      totals: CSV_TOTALS,
      comparisonTotals: null,
      checks: [],
      pending: 0,
      lockedThrough: null,
    });
    expect(csv).toContain('Cash in hand');
    expect(csv).toContain('Current year profit');
    expect(csv).toContain('Liabilities and equity');
    expect(csv).toContain('100.00');
  });
});
