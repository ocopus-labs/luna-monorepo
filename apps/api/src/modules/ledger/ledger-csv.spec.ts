import {
  dayBookCsv,
  profitAndLossCsv,
  statementCsv,
  trialBalanceCsv,
} from './ledger-csv';
import { documentRef } from './ledger.service';

const account = (code: string, name: string, type = 'asset') => ({
  id: `a-${code}`,
  code,
  name,
  type,
  group: 'g',
});

describe('ledger CSV (RX-30)', () => {
  it('day book: one row per journal line, one currency, numeric amounts', () => {
    const csv = dayBookCsv('INR', [
      {
        entryId: 'e1',
        entryDate: '2026-10-20',
        documentDate: '2026-10-19',
        kind: 'posting',
        sourceType: 'sales_invoice',
        narration: 'Sales invoice INV2627/000001',
        accountCode: 'debtors',
        accountName: 'Sundry debtors',
        partyType: 'customer',
        debit: 1050,
        credit: 0,
      },
      {
        entryId: 'e1',
        entryDate: '2026-10-20',
        documentDate: '2026-10-19',
        kind: 'posting',
        sourceType: 'sales_invoice',
        narration: 'Sales invoice INV2627/000001',
        accountCode: 'sales.gst.5',
        accountName: 'Sales @ 5%',
        partyType: null,
        debit: 0,
        credit: 1000,
      },
    ]).split('\n');
    expect(csv[0]).toBe(
      'Date,Document date,Entry,Kind,Document type,Narration,Account code,Account,Party,Currency,Debit,Credit',
    );
    expect(csv[1]).toBe(
      '2026-10-20,2026-10-19,e1,posting,sales_invoice,Sales invoice INV2627/000001,debtors,Sundry debtors,customer,INR,1050.00,0.00',
    );
    expect(csv[2]).toContain(',INR,0.00,1000.00');
    expect(csv).toHaveLength(3);
  });

  it('a narration that looks like a formula is neutralised', () => {
    const csv = dayBookCsv('INR', [
      {
        entryId: 'e',
        entryDate: '2026-10-20',
        documentDate: '2026-10-20',
        kind: 'posting',
        sourceType: 'expense',
        narration: '=HYPERLINK("x")',
        accountCode: 'cash',
        accountName: 'Cash in hand',
        partyType: null,
        debit: 1,
        credit: 0,
      },
    ]);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
  });

  it('statement: opening, lines with running balance, closing', () => {
    const rows = statementCsv({
      account: account('cash', 'Cash in hand'),
      currency: 'INR',
      from: '2026-10-01',
      to: '2026-10-31',
      opening: 100,
      closing: -50,
      truncated: false,
      lines: [
        {
          entryId: 'e',
          entryDate: '2026-10-02',
          narration: 'Refund',
          sourceType: 'refund',
          sourceId: 'r',
          document: { kind: 'order', id: 'o' },
          debit: 0,
          credit: 150,
          partyType: null,
          partyId: null,
          balance: -50,
        },
      ],
    }).split('\n');
    expect(rows[1]).toBe('2026-10-01,Opening balance,,,INR,,,100.00');
    expect(rows[2]).toBe('2026-10-02,Refund,refund,,INR,0.00,150.00,-50.00');
    expect(rows[3]).toBe('2026-10-31,Closing balance,,,INR,,,-50.00');
  });

  it('trial balance: rows and the closing totals line', () => {
    const rows = trialBalanceCsv({
      currency: 'USD',
      asOf: '2026-10-31',
      rows: [
        {
          account: account('cash', 'Cash in hand'),
          debit: 10,
          credit: 0,
          closingDebit: 10,
          closingCredit: 0,
        },
        {
          account: account('sales', 'Sales', 'income'),
          debit: 0,
          credit: 10,
          closingDebit: 0,
          closingCredit: 10,
        },
      ],
      totalDebit: 10,
      totalCredit: 10,
      balanced: true,
    }).split('\n');
    expect(rows).toHaveLength(4);
    expect(rows[3]).toBe(',Total as of 2026-10-31,,,USD,,,10.00,10.00');
  });

  const totals = (
    from: string,
    to: string,
    o: { revenue: number; cos: number; exp: number },
  ) => ({
    from,
    to,
    revenue: o.revenue,
    costOfSales: o.cos,
    grossProfit: o.revenue - o.cos,
    grossMarginPct:
      o.revenue > 0
        ? Math.round(((o.revenue - o.cos) * 1000) / o.revenue) / 10
        : null,
    otherIncome: 0,
    expenses: o.exp,
    totalIncome: o.revenue,
    totalExpenses: o.cos + o.exp,
    netProfit: o.revenue - o.cos - o.exp,
  });
  const pnl = (compare: boolean) => ({
    currency: 'INR',
    from: '2026-10-01',
    to: '2026-10-31',
    income: [
      {
        account: account('sales.gst.5', 'Sales @ 5%', 'income'),
        section: 'revenue' as const,
        amount: 1000,
        comparison: compare ? 800 : null,
      },
    ],
    expenses: [
      {
        account: {
          ...account('cogs', 'Cost of goods sold', 'expense'),
          group: 'direct_expenses',
        },
        section: 'cost_of_sales' as const,
        amount: 300,
        comparison: compare ? 0 : null,
      },
      {
        account: account('expense.cat.x', 'Rent', 'expense'),
        section: 'expenses' as const,
        amount: 400,
        comparison: compare ? 400 : null,
      },
    ],
    totalIncome: 1000,
    totalExpenses: 700,
    netProfit: 300,
    totals: totals('2026-10-01', '2026-10-31', {
      revenue: 1000,
      cos: 300,
      exp: 400,
    }),
    compare: compare ? ('previous' as const) : null,
    comparison: compare
      ? totals('2026-09-01', '2026-09-30', { revenue: 800, cos: 0, exp: 400 })
      : null,
    lockedThrough: null,
  });

  it('profit and loss: sections, gross profit and margin, net profit', () => {
    const rows = profitAndLossCsv(pnl(false)).split('\n');
    expect(rows[0]).toBe(
      'Section,Account code,Account,Currency,Amount 2026-10-01 to 2026-10-31',
    );
    expect(rows.slice(1)).toEqual([
      'Revenue,sales.gst.5,Sales @ 5%,INR,1000.00',
      'Revenue,,Total revenue,INR,1000.00',
      'Cost of sales,cogs,Cost of goods sold,INR,300.00',
      'Cost of sales,,Total cost of sales,INR,300.00',
      'Result,,Gross profit,INR,700.00',
      'Result,,Gross margin %,INR,70.0',
      'Expenses,expense.cat.x,Rent,INR,400.00',
      'Expenses,,Total expenses,INR,400.00',
      'Result,,Net profit 2026-10-01 to 2026-10-31,INR,300.00',
    ]);
  });

  it('profit and loss with a comparison: a second amount column (RX-44)', () => {
    const rows = profitAndLossCsv(pnl(true)).split('\n');
    expect(rows[0]).toBe(
      'Section,Account code,Account,Currency,Amount 2026-10-01 to 2026-10-31,Amount 2026-09-01 to 2026-09-30',
    );
    expect(rows[1]).toBe('Revenue,sales.gst.5,Sales @ 5%,INR,1000.00,800.00');
    expect(rows[5]).toBe('Result,,Gross profit,INR,700.00,800.00');
    expect(rows[6]).toBe('Result,,Gross margin %,INR,70.0,100.0');
    expect(rows[9]).toBe(
      'Result,,Net profit 2026-10-01 to 2026-10-31,INR,300.00,400.00',
    );
  });
});

describe('documentRef', () => {
  it('reads the projection unit', () => {
    expect(documentRef('order:abc-1')).toEqual({ kind: 'order', id: 'abc-1' });
    expect(documentRef('expense:e')).toEqual({ kind: 'expense', id: 'e' });
    expect(documentRef('none')).toBeNull();
    expect(documentRef('none:row')).toBeNull();
    expect(documentRef('order:')).toBeNull();
    expect(documentRef(':x')).toBeNull();
  });
});
