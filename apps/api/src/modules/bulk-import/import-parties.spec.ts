import { randomBytes } from 'crypto';
import { readRecords } from './import-records';
import {
  planCustomerRows,
  planSupplierRows,
  prepareCustomerRows,
  prepareSupplierRows,
  signedBalance,
  type ExistingSupplier,
} from './import-parties';

/** RX-16 suppliers (+ opening payables) and customers (+ receivables). Pure. */
const SUP = {
  name: 0,
  code: 1,
  phone: 2,
  gstin: 3,
  city: 4,
  creditDays: 5,
  openingBalance: 6,
  balanceSide: 7,
};
const CUS = { name: 0, phone: 1, email: 2, openingBalance: 3, balanceSide: 4 };
const GSTIN = '27AAACS1234A1Z2';

const sup = (rows: string[][]) => {
  const r = readRecords(
    'suppliers',
    rows.map((cells, i) => ({ line: i + 2, cells })),
    SUP,
  );
  prepareSupplierRows(r);
  return r;
};
const cus = (rows: string[][]) => {
  const r = readRecords(
    'customers',
    rows.map((cells, i) => ({ line: i + 2, cells })),
    CUS,
  );
  prepareCustomerRows(r);
  return r;
};

const existing = (over: Partial<ExistingSupplier> = {}): ExistingSupplier => ({
  id: 's-1',
  name: 'Shree Textiles',
  nameKey: 'shree textiles',
  code: 'SHREE',
  contactPerson: null,
  phone: '+919820012345',
  email: null,
  taxId: GSTIN,
  address: null,
  city: 'Mumbai',
  pincode: null,
  creditDays: 30,
  openingBalance: '125000',
  openingBalanceOn: '2026-11-01',
  openingLocked: false,
  ...over,
});

describe('signedBalance (RX-16)', () => {
  it('reads Dr/Cr from the amount cell, the Dr/Cr column or the words', () => {
    const [a, b, c, d] = sup([
      ['A', '', '', '', '', '', '1,25,000.00 Cr', ''],
      ['B', '', '', '', '', '', '4,500', 'Dr'],
      ['C', '', '', '', '', '', '700', 'debit'],
      ['D', '', '', '', '', '', '900', ''],
    ]);
    // Suppliers owe on the credit side: a Dr balance is an advance (negative).
    expect(signedBalance(a, 'cr')).toBe(125000);
    expect(signedBalance(b, 'cr')).toBe(-4500);
    expect(signedBalance(c, 'cr')).toBe(-700);
    expect(signedBalance(d, 'cr')).toBe(900);
  });
});

describe('planSupplierRows (RX-16)', () => {
  it('creates, matches by code before name, skips an unchanged row', () => {
    const plan = planSupplierRows(
      sup([
        ['Om Garments', '', '', '', 'Surat', '', '4,500', 'Cr'],
        [
          'Shree Textiles Pvt',
          'shree',
          '98200 12345',
          GSTIN,
          'Mumbai',
          '30',
          '1,25,000',
          'Cr',
        ],
        ['Shree Textiles', '', '', '', '', '', '', ''],
      ]),
      [existing()],
      '2026-11-01',
    );
    expect(plan.outcomes.map((o) => o.action)).toEqual([
      'create',
      'skip',
      'skip',
    ]);
    expect(plan.steps).toEqual([
      {
        line: 2,
        fields: {
          name: 'Om Garments',
          city: 'Surat',
          openingBalance: 4500,
          openingBalanceOn: '2026-11-01',
        },
      },
    ]);
    expect(plan.balance).toBe('4500.00');
  });

  it('updates only what changed; a changed opening on a locked supplier is an error', () => {
    const rows = sup([
      ['Shree Textiles', 'SHREE', '', '', 'Thane', '45', '1,30,000', 'Cr'],
    ]);
    const plan = planSupplierRows(rows, [existing()], '2026-11-01');
    expect(plan.outcomes[0]).toMatchObject({
      action: 'update',
      changes: ['city', 'creditDays', 'openingBalance'],
    });
    expect(plan.steps[0]).toEqual({
      line: 2,
      supplierId: 's-1',
      fields: {
        city: 'Thane',
        creditDays: 45,
        openingBalance: 130000,
        openingBalanceOn: '2026-11-01',
      },
    });
    const locked = planSupplierRows(
      rows,
      [existing({ openingLocked: true })],
      '2026-11-01',
    );
    expect(locked.outcomes[0]).toMatchObject({
      action: 'error',
      issues: [{ code: 'opening_locked', field: 'openingBalance' }],
    });
  });

  it('row errors: bad GSTIN, PIN, email, a name or code twice in the file', () => {
    const plan = planSupplierRows(
      sup([
        ['Bad GSTIN Co', '', '', 'NOTAGSTIN', '', '', '', ''],
        ['Twice', 'T1', '', '', '', '', '', ''],
        ['twice', 'T2', '', '', '', '', '', ''],
        ['Other', 't1', '', '', '', '', '', ''],
      ]),
      [],
      '2026-11-01',
    );
    expect(plan.outcomes.map((o) => o.issues.map((i) => i.code))).toEqual([
      ['gstin_invalid'],
      [],
      ['duplicate_in_file'],
      ['duplicate_in_file'],
    ]);
  });
});

describe('planCustomerRows (RX-16)', () => {
  const env = { ...process.env };
  beforeAll(() => {
    process.env.BLIND_INDEX_KEY = randomBytes(32).toString('hex');
  });
  afterAll(() => {
    process.env = env;
  });

  const none = {
    existing: new Map<string, string>(),
    draftOpenings: new Map<string, number>(),
    balancesBlocked: null,
  };

  it('new customers with their receivables; a label never carries the phone', () => {
    const plan = planCustomerRows(
      cus([
        ['Asha Patil', '98765 43210', 'Asha@Example.test', '4,500.00 Dr', ''],
        ['Ravi', '+91 98765 43211', '', '', ''],
      ]),
      none,
    );
    expect(plan.outcomes.map((o) => [o.action, o.label])).toEqual([
      ['create', 'Asha Patil'],
      ['create', 'Ravi'],
    ]);
    expect(plan.creates[0]).toMatchObject({
      phoneE164: '+919876543210',
      email: 'asha@example.test',
    });
    expect(plan.balances).toEqual([
      { line: 2, phoneE164: '+919876543210', amount: 4500 },
    ]);
    expect(plan.balance).toBe('4500.00');
    expect(JSON.stringify(plan.outcomes)).not.toMatch(/98765/);
  });

  it('an existing customer: the same balance is a skip, a new one an update, 0 clears it', () => {
    const lookups = {
      existing: new Map([['+919876543210', 'c-1']]),
      draftOpenings: new Map([['c-1', 4500]]),
      balancesBlocked: null,
    };
    const same = planCustomerRows(
      cus([['Asha', '9876543210', '', '4500', '']]),
      lookups,
    );
    expect(same.outcomes[0].action).toBe('skip');
    const changed = planCustomerRows(
      cus([['Asha', '9876543210', '', '5000', '']]),
      lookups,
    );
    expect(changed.outcomes[0]).toMatchObject({
      action: 'update',
      changes: ['openingBalance'],
    });
    const cleared = planCustomerRows(
      cus([['Asha', '9876543210', '', '0', '']]),
      lookups,
    );
    expect(cleared.outcomes[0].action).toBe('update');
    expect(cleared.balances).toEqual([
      { line: 2, phoneE164: '+919876543210', amount: 0 },
    ]);
  });

  it('row errors: phone missing or invalid, a Cr balance, the same phone twice, books off, opening posted', () => {
    const rows = cus([
      ['No Phone', '', '', '', ''],
      ['Bad', '12345', '', '', ''],
      ['Advance', '9876543213', '', '300', 'Cr'],
      ['First', '9876543214', '', '', ''],
      ['Again', '+91 98765 43214', '', '', ''],
      ['Owes', '9876543215', '', '100', ''],
    ]);
    const plan = planCustomerRows(rows, {
      ...none,
      balancesBlocked: 'books_off',
    });
    expect(plan.outcomes.map((o) => o.issues.map((i) => i.code))).toEqual([
      ['required'],
      ['phone_invalid'],
      ['balance_side'],
      [],
      ['duplicate_in_file'],
      ['books_off'],
    ]);
    const posted = planCustomerRows(
      cus([['Owes', '9876543215', '', '100', '']]),
      {
        ...none,
        balancesBlocked: 'opening_posted',
      },
    );
    expect(posted.outcomes[0].issues[0].code).toBe('opening_posted');
  });
});
