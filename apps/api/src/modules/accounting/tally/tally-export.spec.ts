import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma } from '@prisma/client';
import {
  buildTallyBook,
  docKey,
  voucherTotalsByAccount,
  WALK_IN_LEDGER,
  type DocRef,
  type JournalEntryIn,
  type JournalLineIn,
  type MappingInput,
  type PartyIn,
} from './tally-mapping';
import { renderTallyXml } from './tally-xml';
import {
  all,
  childText,
  parseXml,
  walk,
  type XmlNode,
} from './tally-xml.testing';
import { TallyJournalExport } from './tally-export';

/**
 * RX-32: the Tally file built from the journal. Golden fixture of a retail
 * month (B2B + walk-in sales with round off, receipts, a credit note, an
 * exchange, an app payment, an expense approved then paid, a purchase bill,
 * a debit note, a supplier payment, a branch transfer, corrections), the
 * TallyPrime reference sample for structure, and the round-trip property:
 * Σ voucher amounts = journal totals per account.
 */

const D = (v: string | number) => new Prisma.Decimal(v);

const ACCOUNTS: Record<string, [name: string, group: string, type: string]> = {
  debtors: ['Sundry debtors', 'sundry_debtors', 'asset'],
  creditors: ['Sundry creditors', 'sundry_creditors', 'liability'],
  cash: ['Cash in hand', 'cash', 'asset'],
  bank: ['Bank account', 'bank', 'asset'],
  upi_clearing: ['UPI settlements (clearing)', 'current_assets', 'asset'],
  aggregator_receivable: ['Delivery app receivable', 'current_assets', 'asset'],
  inventory: ['Stock in hand', 'stock_in_hand', 'asset'],
  stock_in_transit: ['Stock in transit', 'stock_in_hand', 'asset'],
  cogs: ['Cost of goods sold', 'direct_expenses', 'expense'],
  round_off: ['Round off', 'indirect_expenses', 'expense'],
  grni: ['Goods received, not invoiced', 'current_liabilities', 'liability'],
  return_credit_liability: [
    'Return credit (customers)',
    'current_liabilities',
    'liability',
  ],
  expenses_payable: ['Expenses payable', 'current_liabilities', 'liability'],
  'expense.cat.c1': ['Courier', 'indirect_expenses', 'expense'],
  'sales.gst.18': ['Sales @ 18%', 'sales', 'income'],
  'sales.gst.5': ['Sales @ 5%', 'sales', 'income'],
  'sales_returns.gst.18': ['Sales returns @ 18%', 'sales', 'income'],
  'sales_returns.gst.5': ['Sales returns @ 5%', 'sales', 'income'],
  'tax.output.cgst.9': ['Output CGST @ 9%', 'duties_taxes', 'liability'],
  'tax.output.sgst.9': ['Output SGST @ 9%', 'duties_taxes', 'liability'],
  'tax.output.cgst.2.5': ['Output CGST @ 2.5%', 'duties_taxes', 'liability'],
  'tax.output.sgst.2.5': ['Output SGST @ 2.5%', 'duties_taxes', 'liability'],
  'tax.input.igst.18': ['Input IGST @ 18%', 'duties_taxes', 'asset'],
  'inter_branch.b2': ['Branch: Pune store', 'branch_divisions', 'liability'],
};

const line = (
  code: string,
  amount: number | string,
  party?: { type: 'customer' | 'supplier'; id: string | null },
): JournalLineIn => {
  const [name, group, type] = ACCOUNTS[code];
  const a = D(amount);
  return {
    accountCode: code,
    accountName: name,
    accountGroup: group,
    accountType: type,
    debit: a.isPositive() ? a : D(0),
    credit: a.isNegative() ? a.negated() : D(0),
    partyType: party?.type ?? null,
    partyId: party ? party.id : null,
  };
};

let seq = 0;
const entry = (
  sourceType: string,
  sourceId: string,
  date: string,
  lines: JournalLineIn[],
  extra: Partial<JournalEntryIn> = {},
): JournalEntryIn => ({
  id: extra.id ?? `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
  entryDate: date,
  kind: 'posting',
  sourceType,
  sourceId,
  narration: `${sourceType} ${sourceId}`,
  reversesEntryId: null,
  lines,
  ...extra,
});

const reversal = (
  of: JournalEntryIn,
  date: string,
  id: string,
): JournalEntryIn => ({
  ...of,
  id,
  entryDate: date,
  kind: 'reversal',
  narration: `Reversal: ${of.narration}`,
  reversesEntryId: of.id,
  lines: of.lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit })),
});

const ACME = { type: 'customer' as const, id: 'cust-acme' };
const ACME_LEDGER = 'Acme Traders (27AAPFU0939F1ZV)';
const RAVI = { type: 'customer' as const, id: 'cust-ravi' };
const WALK = { type: 'customer' as const, id: null };
const SUP = { type: 'supplier' as const, id: 'sup-1' };

function fixture(): MappingInput {
  seq = 0;
  const expenseApproved = entry('expense', 'exp-1', '2026-10-14', [
    line('expense.cat.c1', 500),
    line('expenses_payable', -500),
  ]);
  const oldPosting = entry('sales_invoice', 'ord-old', '2026-09-30', [
    line('debtors', 105, WALK),
    line('sales.gst.5', -100),
    line('tax.output.cgst.2.5', -2.5),
    line('tax.output.sgst.2.5', -2.5),
  ]);
  const movedPosting = entry('sales_payment', 'pay-moved', '2026-10-02', [
    line('cash', 50),
    line('debtors', -50, WALK),
  ]);
  const entries: JournalEntryIn[] = [
    // B2B sale, intra-state 18 %, its UPI receipt and COGS.
    entry('sales_invoice', 'ord-1', '2026-10-12', [
      line('debtors', 1180, ACME),
      line('sales.gst.18', -1000),
      line('tax.output.cgst.9', -90),
      line('tax.output.sgst.9', -90),
    ]),
    entry('sales_payment', 'pay-1', '2026-10-12', [
      line('upi_clearing', 1180),
      line('debtors', -1180, ACME),
    ]),
    entry('sales_invoice', 'ord-1', '2026-10-12', [
      line('cogs', 600),
      line('inventory', -600),
    ]),
    // Walk-in cash sale with round off; Ravi has no GSTIN (stays walk-in).
    entry('sales_invoice', 'ord-2', '2026-10-12', [
      line('debtors', 105, RAVI),
      line('sales.gst.5', -99.9),
      line('tax.output.cgst.2.5', -2.5),
      line('tax.output.sgst.2.5', -2.5),
      line('round_off', -0.1),
    ]),
    entry('sales_payment', 'pay-2', '2026-10-12', [
      line('cash', 105),
      line('debtors', -105, RAVI),
    ]),
    // Credit note on the B2B invoice, refunded by UPI.
    entry('refund', 'ref-1', '2026-10-13', [
      line('sales_returns.gst.18', 100),
      line('tax.output.cgst.9', 9),
      line('tax.output.sgst.9', 9),
      line('upi_clearing', -118),
    ]),
    // ORD-5 exchange: goods back as credit, then the credit spent.
    entry('return_credit', 'ref-2', '2026-10-13', [
      line('sales_returns.gst.5', 95.24),
      line('tax.output.cgst.2.5', 2.38),
      line('tax.output.sgst.2.5', 2.38),
      line('return_credit_liability', -100),
    ]),
    entry('sales_payment', 'pay-3', '2026-10-13', [
      line('return_credit_liability', 100),
      line('debtors', -100, WALK),
    ]),
    // AG-02: an app payment is a receivable from the app, not cash.
    entry('sales_payment', 'pay-4', '2026-10-13', [
      line('aggregator_receivable', 600),
      line('debtors', -600, WALK),
    ]),
    // Expense approved, then paid the same day: approved posting reversed.
    expenseApproved,
    reversal(
      expenseApproved,
      '2026-10-14',
      '00000000-0000-4000-8000-0000000000e1',
    ),
    entry('expense', 'exp-1', '2026-10-14', [
      line('expense.cat.c1', 500),
      line('cash', -500),
    ]),
    // Purchase bill, inter-state IGST, a debit note, a supplier payment.
    entry('purchase_bill', 'bill-1', '2026-10-15', [
      line('grni', 1000),
      line('tax.input.igst.18', 180),
      line('creditors', -1180, SUP),
    ]),
    entry('debit_note', 'dn-1', '2026-10-16', [
      line('creditors', 118, SUP),
      line('inventory', -100),
      line('tax.input.igst.18', -18),
    ]),
    entry('vendor_payment', 'vp-1', '2026-10-17', [
      line('creditors', 1062, SUP),
      line('bank', -1062),
    ]),
    // Branch transfer by challan: dispatch, then receipt at the store.
    entry('transfer_challan', 'trf-1', '2026-10-18', [
      line('stock_in_transit', 400),
      line('inventory', -400),
    ]),
    entry('transfer_challan', 'trf-1', '2026-10-19', [
      line('inter_branch.b2', 400),
      line('stock_in_transit', -400),
    ]),
    // A September invoice corrected after September was closed: the
    // reversal is on 1 Oct (its posting isn't in this export).
    reversal(oldPosting, '2026-10-01', '00000000-0000-4000-8000-0000000000e2'),
    // A posting reversed on another day inside the period.
    movedPosting,
    reversal(
      movedPosting,
      '2026-10-20',
      '00000000-0000-4000-8000-0000000000e3',
    ),
  ];
  const reversalDates = new Map<string, string>();
  for (const e of entries)
    if (e.reversesEntryId) reversalDates.set(e.reversesEntryId, e.entryDate);

  const parties = new Map<string, PartyIn>([
    [
      'customer:cust-acme',
      {
        kind: 'customer',
        id: 'cust-acme',
        name: 'Acme Traders',
        gstin: '27AAPFU0939F1ZV',
        stateCode: '27',
      },
    ],
    // The loader never passes an unregistered buyer; if one reached the
    // mapping it must still stay walk-in.
    [
      'customer:cust-ravi',
      {
        kind: 'customer',
        id: 'cust-ravi',
        name: 'Ravi Kumar',
        gstin: null,
        stateCode: null,
      },
    ],
    [
      'supplier:sup-1',
      {
        kind: 'supplier',
        id: 'sup-1',
        name: 'Loom & Co',
        gstin: '29AAACL1234F1Z5',
        stateCode: '29',
      },
    ],
  ]);
  const docs = new Map<string, DocRef>([
    [docKey('sales_invoice', 'ord-1'), { number: 'INV2627/000012' }],
    [docKey('sales_invoice', 'ord-2'), { number: 'INV2627/000013' }],
    [docKey('sales_invoice', 'ord-old'), { number: 'INV2627/000009' }],
    [
      docKey('sales_payment', 'pay-1'),
      { number: 'PAY-000123', againstRef: 'INV2627/000012' },
    ],
    [
      docKey('sales_payment', 'pay-2'),
      { number: 'PAY-000124', againstRef: 'INV2627/000013' },
    ],
    [
      docKey('refund', 'ref-1'),
      { number: 'INV2627/C000001', againstRef: 'INV2627/000012' },
    ],
    [
      docKey('return_credit', 'ref-2'),
      { number: 'INV2627/C000002', againstRef: 'INV2627/000010' },
    ],
    [
      docKey('purchase_bill', 'bill-1'),
      { number: 'LC/778', partyGstin: '29AAACL1234F1Z5', placeOfSupply: '27' },
    ],
    [
      docKey('debit_note', 'dn-1'),
      {
        number: 'D/2627/0001',
        againstRef: 'LC/778',
        partyGstin: '29AAACL1234F1Z5',
        placeOfSupply: '27',
      },
    ],
    [docKey('vendor_payment', 'vp-1'), { number: 'VP-0001' }],
    [docKey('transfer_challan', 'trf-1'), { number: 'DC2627/0004' }],
  ]);
  return {
    company: { gstin: '27AAACT2727Q1ZW', stateCode: '27', defaultHsn: null },
    entries,
    reversalDates,
    parties,
    docs,
  };
}

const voucherNodes = (root: XmlNode) => all(root, 'VOUCHER');
const amountsOf = (v: XmlNode) =>
  v.children
    .filter((c) => c.tag === 'ALLLEDGERENTRIES.LIST')
    .map((c) => ({
      ledger: childText(c, 'LEDGERNAME'),
      amount: D(childText(c, 'AMOUNT')),
      deemedPositive: childText(c, 'ISDEEMEDPOSITIVE'),
      bill: c.children.find((x) => x.tag === 'BILLALLOCATIONS.LIST'),
    }));

describe('RX-32 Tally export from the journal', () => {
  const input = fixture();
  const book = buildTallyBook(input);
  const xml = renderTallyXml(book);
  const root = parseXml(xml);
  const byNumber = (n: string) =>
    voucherNodes(root).filter((v) => childText(v, 'VOUCHERNUMBER') === n);

  it('maps each journal entry to the right voucher type and number', () => {
    expect(book.vouchers.map((v) => [v.type, v.number, v.cancelled])).toEqual([
      ['Journal', 'REV-INV2627/000009', false],
      ['Receipt', 'J-PAYMOVED', false],
      ['Sales', 'INV2627/000012', false],
      ['Receipt', 'PAY-000123', false],
      ['Journal', 'COGS-INV2627/000012', false],
      ['Sales', 'INV2627/000013', false],
      ['Receipt', 'PAY-000124', false],
      ['Credit Note', 'INV2627/C000001', false],
      ['Credit Note', 'INV2627/C000002', false],
      ['Journal', 'J-PAY3', false],
      ['Journal', 'J-PAY4', false],
      ['Journal', 'EXP-EXP1', true],
      ['Payment', 'EXP-EXP1', false],
      ['Purchase', 'LC/778', false],
      ['Debit Note', 'D/2627/0001', false],
      ['Payment', 'VP-0001', false],
      ['Journal', 'DC2627/0004', false],
      ['Journal', 'DC2627/0004', false],
      ['Journal', 'REV-J-PAYMOVED', false],
    ]);
  });

  it('a bill’s stock revaluation booked on a later day is a journal numbered apart (REVAL-), not a second purchase', () => {
    const pending: JournalLineIn = {
      ...line('upi_clearing', -40),
      accountCode: 'stock_revaluation_pending',
      accountName: 'Stock revaluation pending (bills)',
    };
    const base = fixture();
    const reval = entry('purchase_bill', 'bill-1', '2026-11-02', [
      line('inventory', 40),
      pending,
    ]);
    const vouchers = buildTallyBook({
      ...base,
      entries: [...base.entries, reval],
    }).vouchers.filter((v) => v.remoteId === reval.id || v.number === 'LC/778');
    expect(vouchers.map((v) => [v.type, v.number, v.partyLedger])).toEqual([
      ['Purchase', 'LC/778', expect.any(String)],
      ['Journal', 'REVAL-LC/778', null],
    ]);
  });

  it('every voucher balances to the paisa (debits negative, credits positive)', () => {
    for (const v of voucherNodes(root)) {
      const rows = amountsOf(v);
      const sum = rows.reduce((s, r) => s.plus(r.amount), D(0));
      expect(sum.toFixed(2)).toBe('0.00');
      for (const r of rows) {
        expect(r.deemedPositive).toBe(r.amount.isNegative() ? 'Yes' : 'No');
        expect(childText(v, 'AMOUNT')).toBeUndefined();
        expect(/^-?\d+\.\d{2}$/.test(r.amount.toFixed(2))).toBe(true);
      }
      if (childText(v, 'ISCANCELLED') === 'Yes') expect(rows).toEqual([]);
      else expect(rows.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('round trip: Σ voucher amounts = the journal per account for the period', () => {
    const journal = new Map<string, Prisma.Decimal>();
    for (const e of input.entries)
      for (const l of e.lines)
        journal.set(
          l.accountCode,
          (journal.get(l.accountCode) ?? D(0)).plus(l.debit).minus(l.credit),
        );
    const tally = voucherTotalsByAccount(book);
    for (const [code, v] of journal)
      expect([code, (tally.get(code) ?? D(0)).toFixed(2)]).toEqual([
        code,
        v.toFixed(2),
      ]);
    // …and by the file itself: ledger names back to the totals.
    const fileTotals = new Map<string, Prisma.Decimal>();
    for (const v of voucherNodes(root))
      for (const r of amountsOf(v))
        fileTotals.set(
          r.ledger,
          (fileTotals.get(r.ledger) ?? D(0)).minus(r.amount),
        );
    expect(fileTotals.get('Cash in hand')?.toFixed(2)).toBe(
      journal.get('cash').toFixed(2),
    );
    expect(fileTotals.get(ACME_LEDGER)?.toFixed(2)).toBe('0.00');
    expect(fileTotals.get('Loom & Co')?.toFixed(2)).toBe('0.00');
  });

  it('GST sales voucher: party GSTIN, state, place of supply, rate split', () => {
    const [sale] = byNumber('INV2627/000012');
    expect(sale.attrs).toMatchObject({ VCHTYPE: 'Sales', ACTION: 'Create' });
    expect(childText(sale, 'GSTREGISTRATIONTYPE')).toBe('Regular');
    expect(childText(sale, 'PARTYGSTIN')).toBe('27AAPFU0939F1ZV');
    expect(childText(sale, 'STATENAME')).toBe('Maharashtra');
    expect(childText(sale, 'PLACEOFSUPPLY')).toBe('Maharashtra');
    expect(childText(sale, 'CMPGSTIN')).toBe('27AAACT2727Q1ZW');
    expect(childText(sale, 'PARTYLEDGERNAME')).toBe(ACME_LEDGER);
    const rows = amountsOf(sale);
    expect(rows[0]).toMatchObject({ ledger: ACME_LEDGER });
    expect(childText(rows[0].bill, 'BILLTYPE')).toBe('New Ref');
    expect(childText(rows[0].bill, 'NAME')).toBe('INV2627/000012');
    const salesLine = sale.children.find(
      (c) =>
        c.tag === 'ALLLEDGERENTRIES.LIST' &&
        childText(c, 'LEDGERNAME') === 'Sales @ 18%',
    );
    expect(
      salesLine.children
        .filter((c) => c.tag === 'RATEDETAILS.LIST')
        .map((c) => [childText(c, 'GSTRATEDUTYHEAD'), childText(c, 'GSTRATE')]),
    ).toEqual([
      ['CGST', '9'],
      ['SGST/UTGST', '9'],
    ]);
    // The receipt settles the invoice bill-wise.
    const [receipt] = byNumber('PAY-000123');
    const party = amountsOf(receipt).find((r) => r.ledger === ACME_LEDGER);
    expect(childText(party.bill, 'BILLTYPE')).toBe('Agst Ref');
    expect(childText(party.bill, 'NAME')).toBe('INV2627/000012');
  });

  it('walk-in sales go to one walk-in ledger; no unregistered name, phone or email', () => {
    const [sale] = byNumber('INV2627/000013');
    expect(childText(sale, 'PARTYLEDGERNAME')).toBe(WALK_IN_LEDGER);
    expect(childText(sale, 'GSTREGISTRATIONTYPE')).toBe('Consumer');
    expect(childText(sale, 'PARTYGSTIN')).toBeUndefined();
    expect(amountsOf(sale).some((r) => r.bill)).toBe(false);
    expect(xml).not.toContain('Ravi');
    expect(xml).not.toMatch(/@[a-z0-9-]+\.[a-z]/i);
    expect(xml).not.toMatch(/\+?91[\s-]?\d{10}|\b\d{10}\b/);
    expect(xml).not.toMatch(/PHONE|MOBILE|EMAIL|ADDRESS/);
  });

  it('expense narrations lose anything that looks like a phone or an email', () => {
    const f = fixture();
    (f.entries as JournalEntryIn[]).push(
      entry(
        'expense',
        'exp-pii',
        '2026-10-21',
        [line('expense.cat.c1', 10), line('cash', -10)],
        {
          narration:
            'Expense: Advance to Ramesh 98765 43210 ramesh@example.com',
        },
      ),
    );
    const v = buildTallyBook(f).vouchers.find((x) =>
      x.narration.includes('Ramesh'),
    );
    expect(v.narration).toBe('Expense: Advance to Ramesh [number] [email]');
  });

  it('round off posts to its own ledger and the sale still balances', () => {
    const [sale] = byNumber('INV2627/000013');
    expect(
      amountsOf(sale)
        .find((r) => r.ledger === 'Round off')
        ?.amount.toFixed(2),
    ).toBe('0.10');
  });

  it('purchase: supplier ledger with GSTIN/state, inter-state IGST, POS; debit note against the bill', () => {
    const [bill] = byNumber('LC/778');
    expect(bill.attrs.VCHTYPE).toBe('Purchase');
    expect(childText(bill, 'PARTYGSTIN')).toBe('29AAACL1234F1Z5');
    expect(childText(bill, 'STATENAME')).toBe('Karnataka');
    expect(childText(bill, 'PLACEOFSUPPLY')).toBe('Maharashtra');
    const [dn] = byNumber('D/2627/0001');
    const party = amountsOf(dn).find((r) => r.ledger === 'Loom & Co');
    expect(childText(party.bill, 'BILLTYPE')).toBe('Agst Ref');
    expect(childText(party.bill, 'NAME')).toBe('LC/778');
  });

  it('return credit and app money never touch cash (ORD-5, AG-02)', () => {
    for (const n of ['INV2627/C000002', 'J-PAY3', 'J-PAY4']) {
      const ledgers = amountsOf(byNumber(n)[0]).map((r) => r.ledger);
      expect(ledgers).not.toContain('Cash in hand');
    }
    expect(
      amountsOf(byNumber('INV2627/C000002')[0]).map((r) => r.ledger),
    ).toContain('Return credit (customers)');
    expect(amountsOf(byNumber('J-PAY4')[0]).map((r) => r.ledger)).toContain(
      'Delivery app receivable',
    );
  });

  it('corrections: same-day reversal cancels the original (same REMOTEID); later reversal is a journal', () => {
    const cancelled = book.vouchers.find((v) => v.cancelled);
    expect(cancelled.remoteId).toBe(
      input.entries.find((e) => e.sourceId === 'exp-1').id,
    );
    expect(
      book.vouchers.some(
        (v) => v.remoteId === '00000000-0000-4000-8000-0000000000e1',
      ),
    ).toBe(false);
    expect(book.vouchers.find((v) => v.remoteId.endsWith('e3'))?.type).toBe(
      'Journal',
    );
  });

  it('masters: groups, GST duty heads, party details, branch ledgers', () => {
    const ledgers = new Map(
      all(root, 'LEDGER').map((l) => [l.attrs.NAME, l] as const),
    );
    const parent = (n: string) => childText(ledgers.get(n), 'PARENT');
    expect(parent(ACME_LEDGER)).toBe('Sundry Debtors');
    expect(parent('Loom & Co')).toBe('Sundry Creditors');
    expect(parent(WALK_IN_LEDGER)).toBe('Sundry Debtors');
    expect(parent('Cash in hand')).toBe('Cash-in-Hand');
    expect(parent('Bank account')).toBe('Bank Accounts');
    expect(parent('UPI settlements (clearing)')).toBe('Bank Accounts');
    expect(parent('Delivery app receivable')).toBe('Sundry Debtors');
    expect(parent('Stock in hand')).toBe('Stock-in-Hand');
    expect(parent('Sales @ 18%')).toBe('Sales Accounts');
    expect(parent('Courier')).toBe('Indirect Expenses');
    expect(parent('Branch: Pune store')).toBe('Branch / Divisions');
    const cgst = ledgers.get('Output CGST @ 9%');
    expect(childText(cgst, 'PARENT')).toBe('Duties & Taxes');
    expect(childText(cgst, 'TAXTYPE')).toBe('GST');
    expect(childText(cgst, 'GSTDUTYHEAD')).toBe('Central Tax');
    expect(childText(cgst, 'RATEOFTAXCALCULATION')).toBe('9');
    expect(childText(ledgers.get('Input IGST @ 18%'), 'GSTDUTYHEAD')).toBe(
      'Integrated Tax',
    );
    const acme = ledgers.get(ACME_LEDGER);
    expect(childText(acme, 'PARTYGSTIN')).toBe('27AAPFU0939F1ZV');
    expect(childText(acme, 'LEDSTATENAME')).toBe('Maharashtra');
    expect(childText(acme, 'ISBILLWISEON')).toBe('Yes');
    const sales = ledgers.get('Sales @ 18%');
    expect(childText(sales, 'GSTAPPLICABLE')).toBe('\u0004 Applicable');
    // Only ledgers the vouchers use; the debtors/creditors control heads never.
    expect(ledgers.has('Sundry debtors')).toBe(false);
    expect(ledgers.has('Ravi Kumar')).toBe(false);
    // Masters come before vouchers.
    const messages = all(root, 'TALLYMESSAGE').map((m) => m.children[0].tag);
    expect(messages.lastIndexOf('LEDGER')).toBeLessThan(
      messages.indexOf('VOUCHER'),
    );
  });

  it('idempotent: the same journal gives the same file; REMOTEID = GUID = entry id, unique', () => {
    expect(renderTallyXml(buildTallyBook(fixture()))).toBe(xml);
    const ids = voucherNodes(root).map((v) => v.attrs.REMOTEID);
    expect(new Set(ids).size).toBe(ids.length);
    for (const v of voucherNodes(root))
      expect(childText(v, 'GUID')).toBe(v.attrs.REMOTEID);
  });

  it('matches the TallyPrime reference sample: every element under a parent it uses, required tags present', () => {
    const ref = parseXml(
      readFileSync(
        join(__dirname, '__fixtures__', 'tallyprime-reference.xml'),
        'utf-8',
      ),
    );
    const allowed = new Set([...walk(ref)].map(([p, n]) => `${p}>${n.tag}`));
    const ours = new Set([...walk(root)].map(([p, n]) => `${p}>${n.tag}`));
    expect([...ours].filter((k) => !allowed.has(k))).toEqual([]);
    const attrsOf = (tree: XmlNode, tag: string) =>
      new Set(all(tree, tag).flatMap((n) => Object.keys(n.attrs)));
    for (const tag of ['VOUCHER', 'LEDGER', 'TALLYMESSAGE', 'NAME.LIST'])
      expect(
        [...attrsOf(root, tag)].filter((a) => !attrsOf(ref, tag).has(a)),
      ).toEqual([]);
    expect(childText(root.children[0], 'TALLYREQUEST')).toBe('Import Data');
    for (const v of voucherNodes(root)) {
      for (const tag of [
        'DATE',
        'GUID',
        'VOUCHERTYPENAME',
        'VOUCHERNUMBER',
        'ISCANCELLED',
      ])
        expect([tag, !!childText(v, tag)]).toEqual([tag, true]);
      expect(childText(v, 'DATE')).toMatch(/^\d{8}$/);
      expect(childText(v, 'VOUCHERTYPENAME')).toBe(v.attrs.VCHTYPE);
    }
    for (const l of all(root, 'LEDGER')) {
      expect(childText(l, 'PARENT')).toBeTruthy();
      expect(
        l.children.find((c) => c.tag === 'NAME.LIST')?.children[0].text,
      ).toBe(l.attrs.NAME);
    }
  });

  it('a party name that clashes with a head keeps both apart (stable suffix)', () => {
    const f = fixture();
    (f.parties as Map<string, PartyIn>).set('supplier:sup-1', {
      kind: 'supplier',
      id: 'sup-1',
      name: 'Cash in hand',
      gstin: '29AAACL1234F1Z5',
      stateCode: '29',
    });
    const b = buildTallyBook(f);
    expect(b.ledgers.map((l) => l.name)).toEqual(
      expect.arrayContaining([
        'Cash in hand',
        'Cash in hand (29AAACL1234F1Z5)',
      ]),
    );
  });

  it('ledger names never depend on the period: same names when the party set differs', () => {
    const chart = Object.entries(ACCOUNTS).map(([code, [name]]) => ({
      code,
      name,
    }));
    // A supplier named like a head the period never touches.
    const parties = new Map<string, PartyIn>([
      [
        'supplier:sup-r',
        {
          kind: 'supplier',
          id: 'sup-r',
          name: 'Courier',
          gstin: null,
          stateCode: '27',
        },
      ],
      [
        'customer:cust-acme',
        {
          kind: 'customer',
          id: 'cust-acme',
          name: 'Acme Traders',
          gstin: '27AAPFU0939F1ZV',
          stateCode: '27',
        },
      ],
      [
        'customer:cust-acme2',
        {
          kind: 'customer',
          id: 'cust-acme2',
          name: 'Acme Traders',
          gstin: '29AAPFU0939F1ZT',
          stateCode: '29',
        },
      ],
    ]);
    const SUP_R = { type: 'supplier' as const, id: 'sup-r' };
    const ACME2 = { type: 'customer' as const, id: 'cust-acme2' };
    const names = (entries: JournalEntryIn[]) =>
      buildTallyBook({
        company: {
          gstin: '27AAACT2727Q1ZW',
          stateCode: '27',
          defaultHsn: null,
        },
        entries,
        reversalDates: new Map(),
        parties,
        docs: new Map(),
        chart,
      }).ledgers.map((l) => l.name);
    const october = names([
      entry('vendor_payment', 'v1', '2026-10-02', [
        line('creditors', 50, SUP_R),
        line('cash', -50),
      ]),
      entry('sales_payment', 'p1', '2026-10-02', [
        line('cash', 10),
        line('debtors', -10, ACME2),
      ]),
    ]);
    const november = names([
      entry('vendor_payment', 'v2', '2026-11-02', [
        line('creditors', 50, SUP_R),
        line('cash', -50),
      ]),
      entry('expense', 'e2', '2026-11-02', [
        line('expense.cat.c1', 5),
        line('cash', -5),
      ]),
      entry('sales_payment', 'p2', '2026-11-02', [
        line('cash', 10),
        line('debtors', -10, ACME),
      ]),
      entry('sales_payment', 'p3', '2026-11-02', [
        line('cash', 10),
        line('debtors', -10, ACME2),
      ]),
    ]);
    expect(october).toContain('Courier (SUPR)');
    expect(november).toContain('Courier (SUPR)');
    expect(november).toContain('Courier');
    expect(october).toContain('Acme Traders (29AAPFU0939F1ZT)');
    expect(november).toEqual(
      expect.arrayContaining([
        'Acme Traders (29AAPFU0939F1ZT)',
        'Acme Traders (27AAPFU0939F1ZV)',
      ]),
    );
  });

  it('RX-07b: a voided vendor payment: cancelled voucher while its day is open, REV- journal after a period lock; Σ = journal', () => {
    seq = 200;
    const f = fixture();
    const paid = entry('vendor_payment', 'vp-9', '2026-10-21', [
      line('creditors', 2500, SUP),
      line('bank', -2500),
    ]);
    const docs = new Map(f.docs).set(docKey('vendor_payment', 'vp-9'), {
      number: 'VP-0009',
    });
    const totalsMatch = (entries: JournalEntryIn[], b: typeof book) => {
      const journal = new Map<string, Prisma.Decimal>();
      for (const e of entries)
        for (const l of e.lines)
          journal.set(
            l.accountCode,
            (journal.get(l.accountCode) ?? D(0)).plus(l.debit).minus(l.credit),
          );
      const tally = voucherTotalsByAccount(b);
      for (const [code, v] of journal)
        expect([code, (tally.get(code) ?? D(0)).toFixed(2)]).toEqual([
          code,
          v.toFixed(2),
        ]);
    };

    // Period open: the projector dates the reversal beside the posting.
    const sameDay = reversal(
      paid,
      '2026-10-21',
      '00000000-0000-4000-8000-0000000000a9',
    );
    const open = buildTallyBook({
      ...f,
      entries: [paid, sameDay],
      reversalDates: new Map([[paid.id, '2026-10-21']]),
      docs,
    });
    expect(open.vouchers.map((v) => [v.type, v.number, v.cancelled])).toEqual([
      ['Payment', 'VP-0009', true],
    ]);
    // Same REMOTEID as the posting: an earlier import is cancelled in place;
    // the reversal itself is not a voucher.
    expect(open.vouchers[0].remoteId).toBe(paid.id);
    expect(open.vouchers.some((v) => v.remoteId === sameDay.id)).toBe(false);
    totalsMatch([paid, sameDay], open);

    // October locked before the void: the reversal lands on 1 Nov, a journal
    // in November's export (the posting went out with October's).
    const later = reversal(
      paid,
      '2026-11-01',
      '00000000-0000-4000-8000-0000000000b9',
    );
    const nov = buildTallyBook({
      ...f,
      entries: [later],
      reversalDates: new Map(),
      docs,
    });
    expect(nov.vouchers.map((v) => [v.type, v.number, v.cancelled])).toEqual([
      ['Journal', 'REV-VP-0009', false],
    ]);
    const supplierLine = nov.vouchers[0].entries.find(
      (x) => x.ledger === 'Loom & Co',
    );
    expect(supplierLine).toBeDefined();
    totalsMatch([later], nov);
    // And October's export, run again after the void, still shows it paid.
    const oct = buildTallyBook({
      ...f,
      entries: [paid],
      reversalDates: new Map([[paid.id, '2026-11-01']]),
      docs,
    });
    expect(oct.vouchers.map((v) => [v.type, v.number, v.cancelled])).toEqual([
      ['Payment', 'VP-0009', false],
    ]);
  });

  it('a reversal on a later day settles against the bill its posting opened', () => {
    seq = 100;
    const sale = entry('sales_invoice', 'ord-9', '2026-09-30', [
      line('debtors', 1180, ACME),
      line('sales.gst.18', -1000),
      line('tax.output.cgst.9', -90),
      line('tax.output.sgst.9', -90),
    ]);
    const book = buildTallyBook({
      ...fixture(),
      entries: [
        reversal(sale, '2026-10-01', '00000000-0000-4000-8000-0000000000f1'),
      ],
      reversalDates: new Map(),
      docs: new Map([
        [docKey('sales_invoice', 'ord-9'), { number: 'INV2627/000099' }],
      ]),
    });
    const v = book.vouchers[0];
    expect(v.type).toBe('Journal');
    expect(v.entries.find((x) => x.ledger === ACME_LEDGER)?.bill).toEqual({
      type: 'Agst Ref',
      name: 'INV2627/000099',
    });
  });

  it('an unregistered business sends no GST tags', () => {
    const f = fixture();
    f.company = { gstin: null, stateCode: null, defaultHsn: null };
    const x = parseXml(renderTallyXml(buildTallyBook(f)));
    for (const v of all(x, 'VOUCHER'))
      for (const tag of [
        'PARTYGSTIN',
        'CMPGSTIN',
        'PLACEOFSUPPLY',
        'GSTREGISTRATIONTYPE',
      ])
        expect(childText(v, tag)).toBeUndefined();
    expect(all(x, 'RATEDETAILS.LIST')).toEqual([]);
    expect(all(x, 'GSTDUTYHEAD')).toEqual([]);
  });

  it('food service: sales heads carry the default SAC as services', () => {
    const f = fixture();
    f.company = { ...f.company, defaultHsn: '996331' };
    const x = parseXml(renderTallyXml(buildTallyBook(f)));
    const sales = all(x, 'LEDGER').find((l) => l.attrs.NAME === 'Sales @ 5%');
    expect(childText(sales, 'GSTTYPEOFSUPPLY')).toBe('Services');
    expect(childText(all(sales, 'GSTDETAILS.LIST')[0], 'HSNCODE')).toBe(
      '996331',
    );
  });

  it('refuses an unbalanced entry (a bug, never input)', () => {
    const f = fixture();
    (f.entries as JournalEntryIn[]).push(
      entry('expense', 'bad', '2026-10-21', [
        line('cash', 10),
        line('bank', -9),
      ]),
    );
    expect(() => buildTallyBook(f)).toThrow(/TALLY_VOUCHER_UNBALANCED/);
  });
});

describe('RX-32 property: random journals round-trip and balance', () => {
  // Deterministic PRNG (mulberry32).
  const rng = (seed: number) => () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const codes = Object.keys(ACCOUNTS);
  const parties = [ACME, RAVI, WALK, SUP];

  it('300 random periods (window slices, reversals inside and outside): Σ vouchers per account = journal, each voucher sums to 0', () => {
    for (let run = 0; run < 300; run++) {
      const r = rng(run + 1);
      const entries: JournalEntryIn[] = [];
      const n = 1 + Math.floor(r() * 25);
      for (let i = 0; i < n; i++) {
        const k = 2 + Math.floor(r() * 4);
        const lines: JournalLineIn[] = [];
        let net = D(0);
        for (let j = 0; j < k - 1; j++) {
          const code = codes[Math.floor(r() * codes.length)];
          const cents = Math.floor(r() * 2_000_000) - 1_000_000 || 1;
          const amt = D(cents).dividedBy(100);
          const party =
            code === 'debtors'
              ? parties[Math.floor(r() * 3)]
              : code === 'creditors'
                ? SUP
                : undefined;
          lines.push(line(code, amt.toFixed(2), party));
          net = net.plus(amt);
        }
        if (net.isZero()) continue;
        lines.push(
          line(codes[Math.floor(r() * codes.length)], net.negated().toFixed(2)),
        );
        const dayNo = 1 + Math.floor(r() * 28);
        const day = `2026-10-${String(dayNo).padStart(2, '0')}`;
        const types = [
          'sales_invoice',
          'sales_payment',
          'refund',
          'expense',
          'purchase_bill',
          'debit_note',
          'vendor_payment',
          'goods_receipt',
        ];
        const e = entry(
          types[Math.floor(r() * types.length)],
          `doc-${run}-${i}`,
          day,
          lines,
        );
        entries.push(e);
        if (r() < 0.25) {
          const sameDay = r() < 0.5;
          entries.push(
            reversal(
              e,
              sameDay
                ? day
                : `2026-10-${String(Math.min(31, dayNo + 1 + Math.floor(r() * 10))).padStart(2, '0')}`,
              `11111111-0000-4000-8000-${String(run * 100 + i).padStart(12, '0')}`,
            ),
          );
        }
      }
      // A window inside the month: postings and reversals on either side.
      const lo = `2026-10-${String(1 + Math.floor(r() * 10)).padStart(2, '0')}`;
      const hi = `2026-10-${String(15 + Math.floor(r() * 14)).padStart(2, '0')}`;
      const inWindow = (e: JournalEntryIn) =>
        e.entryDate >= lo && e.entryDate <= hi;
      const reversalDates = new Map<string, string>();
      for (const e of entries)
        if (e.reversesEntryId)
          reversalDates.set(e.reversesEntryId, e.entryDate);
      const windowEntries = entries.filter(inWindow);
      const input: MappingInput = {
        company: {
          gstin: '27AAACT2727Q1ZW',
          stateCode: '27',
          defaultHsn: null,
        },
        entries: windowEntries,
        reversalDates,
        parties: fixture().parties,
        docs: new Map(),
      };
      const book = buildTallyBook(input);
      const journal = new Map<string, Prisma.Decimal>();
      for (const e of windowEntries)
        for (const l of e.lines)
          journal.set(
            l.accountCode,
            (journal.get(l.accountCode) ?? D(0)).plus(l.debit).minus(l.credit),
          );
      const tally = voucherTotalsByAccount(book);
      for (const [code, v] of journal)
        expect([run, code, (tally.get(code) ?? D(0)).toFixed(2)]).toEqual([
          run,
          code,
          v.toFixed(2),
        ]);
      const root = parseXml(renderTallyXml(book));
      for (const v of all(root, 'VOUCHER')) {
        const sum = amountsOf(v).reduce((s, x) => s.plus(x.amount), D(0));
        expect(sum.toFixed(2)).toBe('0.00');
      }
    }
  });
});

describe('RX-32 loader refusals', () => {
  const prismaWith = (over: Record<string, unknown>) =>
    ({
      business: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ currency: 'INR', settings: {}, type: 'retail' }),
      },
      accountingOutbox: { count: jest.fn().mockResolvedValue(0) },
      journalEntry: { findMany: jest.fn().mockResolvedValue([]) },
      journalLine: { count: jest.fn().mockResolvedValue(0) },
      ledgerAccount: { findMany: jest.fn().mockResolvedValue([]) },
      ...over,
    }) as never;

  it('refuses a business that keeps its books in another currency', async () => {
    const prisma = prismaWith({
      business: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ currency: 'USD', settings: {}, type: 'retail' }),
      },
    });
    await expect(
      new TallyJournalExport(prisma).build('b-1', {
        from: '2026-10-01',
        to: '2026-10-31',
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: {
        code: 'TALLY_CURRENCY_UNSUPPORTED',
        details: { currencies: ['USD'] },
      },
    });
  });

  it('refuses when the period holds entries in another currency', async () => {
    const findMany = jest.fn().mockResolvedValueOnce([{ currency: 'AED' }]);
    await expect(
      new TallyJournalExport(prismaWith({ journalEntry: { findMany } })).build(
        'b-1',
        {
          from: '2026-10-01',
          to: '2026-10-31',
        },
      ),
    ).rejects.toMatchObject({
      response: { code: 'TALLY_CURRENCY_UNSUPPORTED' },
    });
    const firstCall = findMany.mock.calls[0] as [
      { where: { businessId: string } },
    ];
    expect(firstCall[0].where.businessId).toBe('b-1');
  });

  it('refuses while a document keeps failing to post (the file would be incomplete)', async () => {
    const count = jest.fn().mockResolvedValue(2);
    await expect(
      new TallyJournalExport(prismaWith({ accountingOutbox: { count } })).build(
        'b-1',
        {
          from: '2026-10-01',
          to: '2026-10-31',
        },
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'LEDGER_POSTING_FAILED' },
    });
    const countCall = count.mock.calls[0] as [
      { where: Record<string, unknown> },
    ];
    expect(countCall[0].where).toMatchObject({
      businessId: 'b-1',
      projectedAt: null,
    });
  });

  it('refuses while documents are still waiting to be posted (after posting what it could)', async () => {
    const count = jest.fn().mockResolvedValueOnce(0).mockResolvedValueOnce(3);
    await expect(
      new TallyJournalExport(prismaWith({ accountingOutbox: { count } })).build(
        'b-1',
        { from: '2026-10-01', to: '2026-10-31' },
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'LEDGER_POSTING_PENDING', details: { pending: 3 } },
    });
  });

  it('refuses more than the export line cap before reading any entry', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    await expect(
      new TallyJournalExport(
        prismaWith({
          journalLine: { count: jest.fn().mockResolvedValue(50_001) },
          journalEntry: { findMany },
        }),
      ).build('b-1', { from: '2026-10-01', to: '2026-10-31' }),
    ).rejects.toMatchObject({
      status: 413,
      response: { code: 'EXPORT_TOO_LARGE' },
    });
    // Only the currency probe ran; the entries were never read.
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('an empty period is a valid file with no vouchers; every query is scoped to the business', async () => {
    const prisma = prismaWith({});
    const out = await new TallyJournalExport(prisma).build('b-1', {
      from: '2026-10-01',
      to: '2026-10-31',
    });
    expect(out.vouchers).toBe(0);
    expect(parseXml(out.xml).tag).toBe('ENVELOPE');
    type Call = [{ where: { businessId: string; entry?: unknown } }];
    const p = prisma as unknown as {
      journalLine: { count: jest.Mock<unknown, Call> };
      journalEntry: { findMany: jest.Mock<unknown, Call> };
    };
    expect(p.journalLine.count.mock.calls[0][0].where).toMatchObject({
      businessId: 'b-1',
      entry: { businessId: 'b-1' },
    });
    for (const call of p.journalEntry.findMany.mock.calls)
      expect(call[0].where.businessId).toBe('b-1');
  });
});
