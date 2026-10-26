/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unnecessary-type-assertion -- jest asymmetric matchers are `any`; `!` on fixtures */
// RX-07 vendor payments and payables: the pure arithmetic (allocation,
// payable, ageing, statement). Every amount is exact Decimal.
import { Prisma } from '@prisma/client';
import {
  billOutstanding,
  buildStatement,
  daysBetween,
  openingEntry,
  openingOutstanding,
  payableSummary,
  planAllocations,
  type OpenItem,
  type PayableBill,
  type StatementEntry,
} from './vendor-payment-core';

const d = (v: string | number) => new Prisma.Decimal(v);
const bill = (
  id: string,
  dueDate: string,
  outstanding: string,
  number = 1,
  docDate = dueDate,
): OpenItem => ({
  target: 'bill',
  billId: id,
  dueDate,
  docDate,
  number,
  outstanding: d(outstanding),
});
const opening = (on: string, outstanding: string): OpenItem => ({
  target: 'opening',
  billId: null,
  dueDate: on,
  docDate: on,
  number: 0,
  outstanding: d(outstanding),
});
const plain = (p: ReturnType<typeof planAllocations>) => ({
  allocations: p.allocations.map((a) => [
    a.target,
    a.billId,
    a.amount.toFixed(2),
  ]),
  allocated: p.allocated.toFixed(2),
  unallocated: p.unallocated.toFixed(2),
});

describe('planAllocations: oldest due first', () => {
  it('pays the oldest due first and keeps the rest as an advance', () => {
    const open = [
      bill('b2', '2026-10-20', '500.00', 2),
      bill('b1', '2026-09-30', '300.00', 1),
      bill('b3', '2026-11-05', '1000.00', 3),
    ];
    expect(plain(planAllocations(d('1000.00'), open, null))).toEqual({
      allocations: [
        ['bill', 'b1', '300.00'],
        ['bill', 'b2', '500.00'],
        ['bill', 'b3', '200.00'],
      ],
      allocated: '1000.00',
      unallocated: '0.00',
    });
    expect(plain(planAllocations(d('2000.50'), open, null))).toMatchObject({
      allocated: '1800.00',
      unallocated: '200.50',
    });
  });

  it('the opening payable goes first on its as-of date; ties by invoice date then number', () => {
    const open = [
      bill('b9', '2026-04-01', '10.00', 9, '2026-03-20'),
      bill('b8', '2026-04-01', '10.00', 8, '2026-03-20'),
      bill('b7', '2026-04-01', '10.00', 7, '2026-03-01'),
      opening('2026-04-01', '10.00'),
    ];
    expect(
      plain(planAllocations(d('40.00'), open, null)).allocations.map(
        (a) => a[1] ?? 'opening',
      ),
    ).toEqual(['opening', 'b7', 'b8', 'b9']);
  });

  it('skips targets that owe nothing or are below zero (debit notes after payment)', () => {
    const open = [
      bill('b1', '2026-01-01', '0.00'),
      bill('b2', '2026-01-02', '-50.00'),
      bill('b3', '2026-01-03', '75.25'),
    ];
    expect(plain(planAllocations(d('100.00'), open, null))).toEqual({
      allocations: [['bill', 'b3', '75.25']],
      allocated: '75.25',
      unallocated: '24.75',
    });
  });

  it('with nothing open the whole payment is an advance', () => {
    expect(plain(planAllocations(d('99.99'), [], null))).toEqual({
      allocations: [],
      allocated: '0.00',
      unallocated: '99.99',
    });
  });

  it('settles a full return’s round-off left on the bill to the paisa', () => {
    // RX-06: a bill of 1,000.40 returned in full by a note of 1,000.00.
    const out = billOutstanding(d('1000.40'), d('1000.00'), d('0'));
    expect(out.toFixed(2)).toBe('0.40');
    expect(
      plain(
        planAllocations(d('0.40'), [bill('b1', '2026-10-01', '0.40')], null),
      ),
    ).toEqual({
      allocations: [['bill', 'b1', '0.40']],
      allocated: '0.40',
      unallocated: '0.00',
    });
  });
});

describe('planAllocations: named targets', () => {
  const open = [
    bill('b1', '2026-09-30', '300.00'),
    bill('b2', '2026-10-20', '500.00'),
    opening('2026-04-01', '120.00'),
  ];

  it('takes exactly the named amounts; the rest is an advance', () => {
    expect(
      plain(
        planAllocations(d('700.00'), open, [
          { target: 'bill', billId: 'b2', amount: d('500.00') },
          { target: 'opening', amount: d('20.00') },
        ]),
      ),
    ).toEqual({
      allocations: [
        ['bill', 'b2', '500.00'],
        ['opening', null, '20.00'],
      ],
      allocated: '520.00',
      unallocated: '180.00',
    });
  });

  it('an empty list keeps it all as an advance', () => {
    expect(plain(planAllocations(d('50.00'), open, []))).toMatchObject({
      allocated: '0.00',
      unallocated: '50.00',
    });
  });

  it('never more than a bill still owes (with what it owes)', () => {
    expect(() =>
      planAllocations(d('400.00'), open, [
        { target: 'bill', billId: 'b1', amount: d('300.01') },
      ]),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          code: 'VENDOR_PAYMENT_OVER_ALLOCATED',
          details: { index: 0, outstanding: '300.00' },
        }),
      }),
    );
    expect(() =>
      planAllocations(
        d('10'),
        [bill('b0', '2026-01-01', '-5')],
        [{ target: 'bill', billId: 'b0', amount: d('1') }],
      ),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          details: { index: 0, outstanding: '0.00' },
        }),
      }),
    );
  });

  it.each([
    [
      'the same bill twice',
      [
        { target: 'bill' as const, billId: 'b1', amount: d('1') },
        { target: 'bill' as const, billId: 'b1', amount: d('1') },
      ],
      'duplicate',
    ],
    [
      'a bill that is not open to this payment',
      [{ target: 'bill' as const, billId: 'other', amount: d('1') }],
      'bill',
    ],
    [
      'a zero amount',
      [{ target: 'bill' as const, billId: 'b1', amount: d('0') }],
      'zero',
    ],
    [
      'more than the payment in total',
      [
        { target: 'bill' as const, billId: 'b1', amount: d('300') },
        { target: 'bill' as const, billId: 'b2', amount: d('200.01') },
      ],
      'exceeds_payment',
    ],
  ])('refuses %s', (_label, requested, reason) => {
    expect(() => planAllocations(d('500.00'), open, requested)).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          code: 'VENDOR_PAYMENT_ALLOCATION_INVALID',
          details: expect.objectContaining({ reason }),
        }),
      }),
    );
  });

  it('refuses the opening when there is none left', () => {
    expect(() =>
      planAllocations(
        d('5'),
        [bill('b1', '2026-01-01', '5')],
        [{ target: 'opening', amount: d('5') }],
      ),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          details: expect.objectContaining({ reason: 'no_opening' }),
        }),
      }),
    );
  });
});

describe('payableSummary and ageing (business calendar)', () => {
  const pb = (
    billId: string,
    dueDate: string,
    total: string,
    returned = '0',
    paid = '0',
  ): PayableBill => ({
    billId,
    number: 1,
    docDate: dueDate,
    dueDate,
    total: d(total),
    returned: d(returned),
    paid: d(paid),
  });
  const base = {
    opening: d(0),
    openingPaid: d(0),
    openingOn: '2026-04-01',
    billed: d(0),
    bills: [] as PayableBill[],
    unbilledNotes: d(0),
    advances: d(0),
    payments: d(0),
    notes: d(0),
    today: '2026-10-26',
  };

  it('buckets by days past due: due later, 0–30 (incl. today), 31–60, 61–90, over 90', () => {
    const bills = [
      pb('nd', '2026-10-27', '1'), // due tomorrow
      pb('t0', '2026-10-26', '2'), // due today: 0 days
      pb('t30', '2026-09-26', '4'), // 30 days
      pb('t31', '2026-09-25', '8'), // 31
      pb('t60', '2026-08-27', '16'), // 60
      pb('t61', '2026-08-26', '32'), // 61
      pb('t90', '2026-07-28', '64'), // 90
      pb('t91', '2026-07-27', '128'), // 91
    ];
    const s = payableSummary({ ...base, billed: d(255), bills });
    expect(
      Object.fromEntries(
        Object.entries(s.buckets).map(([k, v]) => [k, v.toFixed(2)]),
      ),
    ).toEqual({
      not_due: '1.00',
      d0_30: '6.00',
      d31_60: '24.00',
      d61_90: '96.00',
      d90_plus: '128.00',
    });
    expect(s.overdue.toFixed(2)).toBe('254.00');
    expect(s.oldestDue).toBe('2026-07-27');
    expect(s.balance.toFixed(2)).toBe('255.00');
  });

  it('credits: an advance, a note without a bill, a bill below zero, a negative opening', () => {
    const s = payableSummary({
      ...base,
      opening: d('-100.00'),
      billed: d('1000.00'),
      bills: [pb('b1', '2026-10-01', '1000.00', '600.00', '1000.00')],
      unbilledNotes: d('50.00'),
      advances: d('25.00'),
      payments: d('1025.00'),
      notes: d('650.00'),
    });
    // bill: 1000 − 600 − 1000 = −600 (paid, then returned)
    expect(s.credit.toFixed(2)).toBe('775.00');
    expect(s.open.toFixed(2)).toBe('0.00');
    expect(s.balance.toFixed(2)).toBe('-775.00');
    expect(s.oldestDue).toBeNull();
  });

  it('a positive opening ages from its as-of date, less what was paid on it', () => {
    const s = payableSummary({
      ...base,
      opening: d('5000.00'),
      openingPaid: d('1200.00'),
      payments: d('1200.00'),
    });
    expect(s.buckets.d90_plus.toFixed(2)).toBe('3800.00');
    expect(s.balance.toFixed(2)).toBe('3800.00');
  });

  it('a negative round-off left after a full return is a small credit', () => {
    const s = payableSummary({
      ...base,
      billed: d('999.70'),
      bills: [pb('b1', '2026-10-01', '999.70', '1000.00')],
      notes: d('1000.00'),
    });
    expect(s.credit.toFixed(2)).toBe('0.30');
    expect(s.balance.toFixed(2)).toBe('-0.30');
  });

  it('open − credit = opening + bills − notes − payments, for any mix (property)', () => {
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    const paise = (n: number) => d(n).div(100);
    for (let run = 0; run < 400; run++) {
      const openingP = rnd(200000) - 50000;
      const opening = paise(openingP);
      const openingPaid = openingP > 0 ? paise(rnd(openingP + 1)) : d(0);
      const bills: PayableBill[] = [];
      let billed = d(0);
      let returnedOnBills = d(0);
      let paidOnBills = d(0);
      for (let i = 0; i < rnd(6); i++) {
        const totalP = rnd(500000) + 1;
        const total = paise(totalP);
        const returned = paise(rnd(totalP + 1));
        const paid = paise(rnd(totalP + 1));
        billed = billed.add(total);
        returnedOnBills = returnedOnBills.add(returned);
        paidOnBills = paidOnBills.add(paid);
        bills.push({
          billId: `b${i}`,
          number: i,
          docDate: '2026-06-01',
          dueDate: `2026-${String(rnd(12) + 1).padStart(2, '0')}-01`,
          total,
          returned,
          paid,
        });
      }
      const unbilledNotes = paise(rnd(10000));
      const advances = paise(rnd(10000));
      const s = payableSummary({
        ...base,
        opening,
        openingPaid,
        billed,
        bills,
        unbilledNotes,
        advances,
        payments: paidOnBills.add(openingPaid).add(advances),
        notes: returnedOnBills.add(unbilledNotes),
      });
      expect(s.open.sub(s.credit).toFixed(2)).toBe(s.balance.toFixed(2));
    }
  });
});

describe('statement', () => {
  const e = (
    kind: StatementEntry['kind'],
    date: string,
    credit: string,
    debit: string,
    at = 0,
    id: string | null = `${kind}-${date}-${at}`,
  ): StatementEntry => ({
    kind,
    date,
    id,
    reference: id ?? '',
    credit: d(credit),
    debit: d(debit),
    at,
  });

  it('brings forward what came before `from`, runs the balance, and stops at `to`', () => {
    const entries = [
      openingEntry(d('1000'), '2026-04-01', 0)!,
      e('bill', '2026-05-10', '5000', '0'),
      e('payment', '2026-06-01', '0', '3000'),
      e('debit_note', '2026-07-02', '0', '500'),
      e('bill', '2026-07-02', '200', '0'),
      e('payment', '2026-07-02', '0', '100'),
      e('bill', '2026-08-15', '999', '0'),
    ];
    const st = buildStatement(entries, '2026-06-15', '2026-07-31');
    expect(st.broughtForward.toFixed(2)).toBe('3000.00');
    expect(st.rows.map((r) => [r.kind, r.balance.toFixed(2)])).toEqual([
      // within a day: bills, then notes, then payments
      ['bill', '3200.00'],
      ['debit_note', '2700.00'],
      ['payment', '2600.00'],
    ]);
    expect(st.totalCredit.toFixed(2)).toBe('200.00');
    expect(st.totalDebit.toFixed(2)).toBe('600.00');
    expect(st.closing.toFixed(2)).toBe('2600.00');
  });

  it('with no `from` everything is a row; a negative opening is a debit', () => {
    const st = buildStatement(
      [
        openingEntry(d('-250.50'), '2026-04-01', 0)!,
        e('bill', '2026-04-03', '250.50', '0'),
      ],
      null,
      '2026-12-31',
    );
    expect(st.broughtForward.toFixed(2)).toBe('0.00');
    expect(
      st.rows.map((r) => [r.debit.toFixed(2), r.balance.toFixed(2)]),
    ).toEqual([
      ['250.50', '-250.50'],
      ['0.00', '0.00'],
    ]);
    expect(openingEntry(d(0), '2026-04-01', 0)).toBeNull();
  });

  it('same day, same kind: in the order they were entered', () => {
    const st = buildStatement(
      [
        e('payment', '2026-07-01', '0', '2', 20, 'p2'),
        e('payment', '2026-07-01', '0', '1', 10, 'p1'),
      ],
      null,
      '2026-07-01',
    );
    expect(st.rows.map((r) => r.id)).toEqual(['p1', 'p2']);
  });
});

describe('helpers', () => {
  it('daysBetween counts calendar days (month and year edges)', () => {
    expect(daysBetween('2026-02-28', '2026-03-01')).toBe(1);
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1);
    expect(daysBetween('2026-10-26', '2026-10-26')).toBe(0);
    expect(daysBetween('2026-10-27', '2026-10-26')).toBe(-1);
  });

  it('openingOutstanding: only a positive opening is owed', () => {
    expect(openingOutstanding(d('100'), d('40')).toFixed(2)).toBe('60.00');
    expect(openingOutstanding(d('-100'), d('0')).toFixed(2)).toBe('0.00');
  });
});
