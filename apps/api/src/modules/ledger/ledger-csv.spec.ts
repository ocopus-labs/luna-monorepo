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

  it('profit and loss: sections, totals, net profit', () => {
    const rows = profitAndLossCsv({
      currency: 'INR',
      from: '2026-10-01',
      to: '2026-10-31',
      income: [
        {
          account: account('sales.gst.5', 'Sales @ 5%', 'income'),
          amount: 1000,
        },
      ],
      expenses: [
        { account: account('expense.cat.x', 'Rent', 'expense'), amount: 400 },
      ],
      totalIncome: 1000,
      totalExpenses: 400,
      netProfit: 600,
    }).split('\n');
    expect(rows.slice(1)).toEqual([
      'Income,sales.gst.5,Sales @ 5%,INR,1000.00',
      'Income,,Total income,INR,1000.00',
      'Expenses,expense.cat.x,Rent,INR,400.00',
      'Expenses,,Total expenses,INR,400.00',
      'Result,,Net profit 2026-10-01 to 2026-10-31,INR,600.00',
    ]);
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
