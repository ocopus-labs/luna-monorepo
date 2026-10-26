/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- thrown Nest exceptions are read loosely */
import { Prisma } from '@prisma/client';
import {
  availableCredit,
  buildReceivableStatement,
  daysBetween,
  invoiceOutstanding,
  planReceiptAllocations,
  receivableSummary,
  type OpenInvoice,
  type ReceivableInvoice,
} from './receivable-core';

const D = (v: number | string) => new Prisma.Decimal(v);
const codeOf = (fn: () => unknown) => {
  try {
    fn();
    return 'ok';
  } catch (e: any) {
    return e?.response?.code;
  }
};

const open = (
  orderId: string,
  dueDate: string,
  outstanding: number,
  docDate = dueDate,
): OpenInvoice => ({
  orderId,
  dueDate,
  docDate,
  label: orderId,
  outstanding: D(outstanding),
});

describe('RX-31 receipt allocation', () => {
  it('oldest due first, never more than an invoice owes; the rest is an advance', () => {
    const plan = planReceiptAllocations(
      D(1500),
      [
        open('b', '2026-10-20', 800),
        open('a', '2026-10-10', 500),
        open('c', '2026-10-25', 0),
      ],
      null,
    );
    expect(
      plan.allocations.map((a) => [a.orderId, a.amount.toFixed(2)]),
    ).toEqual([
      ['a', '500.00'],
      ['b', '800.00'],
    ]);
    expect(plan.allocated.toFixed(2)).toBe('1300.00');
    expect(plan.unallocated.toFixed(2)).toBe('200.00');
  });

  it('a partial receipt pays the oldest part way', () => {
    const plan = planReceiptAllocations(
      D(300),
      [open('a', '2026-10-10', 500)],
      null,
    );
    expect(plan.allocations).toEqual([{ orderId: 'a', amount: D(300) }]);
    expect(plan.unallocated.toFixed(2)).toBe('0.00');
  });

  it('named invoices: checked against what each owes, the total and duplicates', () => {
    const list = [open('a', '2026-10-10', 500), open('b', '2026-10-20', 800)];
    const plan = planReceiptAllocations(D(900), list, [
      { orderId: 'b', amount: D(800) },
      { orderId: 'a', amount: D(100) },
    ]);
    expect(plan.allocated.toFixed(2)).toBe('900.00');
    expect(
      codeOf(() =>
        planReceiptAllocations(D(900), list, [
          { orderId: 'a', amount: D(501) },
        ]),
      ),
    ).toBe('RECEIVABLE_OVER_ALLOCATED');
    expect(
      codeOf(() =>
        planReceiptAllocations(D(100), list, [
          { orderId: 'b', amount: D(200) },
        ]),
      ),
    ).toBe('RECEIVABLE_ALLOCATION_INVALID');
    expect(
      codeOf(() =>
        planReceiptAllocations(D(900), list, [
          { orderId: 'a', amount: D(10) },
          { orderId: 'a', amount: D(10) },
        ]),
      ),
    ).toBe('RECEIVABLE_ALLOCATION_INVALID');
    expect(
      codeOf(() =>
        planReceiptAllocations(D(900), list, [{ orderId: 'x', amount: D(10) }]),
      ),
    ).toBe('RECEIVABLE_ALLOCATION_INVALID');
    expect(
      codeOf(() =>
        planReceiptAllocations(D(900), list, [{ orderId: 'a', amount: D(0) }]),
      ),
    ).toBe('RECEIVABLE_ALLOCATION_INVALID');
  });
});

describe('RX-31 receivable and ageing', () => {
  const inv = (
    orderId: string,
    dueDate: string,
    charged: number,
    refunded = 0,
    allocated = 0,
  ): ReceivableInvoice => ({
    orderId,
    label: orderId,
    docDate: dueDate,
    dueDate,
    charged: D(charged),
    refunded: D(refunded),
    allocated: D(allocated),
  });

  it('buckets by days past due; credits are advances and invoices below zero; open − credit = balance', () => {
    const s = receivableSummary({
      invoices: [
        inv('a', '2026-10-26', 1000), // due today: 0–30
        inv('b', '2026-11-10', 400), // not due
        inv('c', '2026-08-01', 700, 0, 200), // 86 days: 61–90
        inv('d', '2026-10-01', 300, 300, 100), // returned after payment: credit 100
      ],
      received: D(500),
      advances: D(200),
      today: '2026-10-26',
    });
    expect(s.buckets.d0_30.toFixed(2)).toBe('1000.00');
    expect(s.buckets.not_due.toFixed(2)).toBe('400.00');
    expect(s.buckets.d61_90.toFixed(2)).toBe('500.00');
    expect(s.open.toFixed(2)).toBe('1900.00');
    expect(s.credit.toFixed(2)).toBe('300.00');
    expect(s.balance.toFixed(2)).toBe(s.open.sub(s.credit).toFixed(2));
    expect(s.balance.toFixed(2)).toBe('1600.00'); // 2400 − 300 − 500
    expect(s.overdue.toFixed(2)).toBe('1500.00');
    expect(s.oldestDue).toBe('2026-08-01');
  });

  it('outstanding, room under the limit, calendar days', () => {
    expect(invoiceOutstanding(D(1000), D(100), D(250)).toFixed(2)).toBe(
      '650.00',
    );
    expect(availableCredit(D(5000), D(1200)).toFixed(2)).toBe('3800.00');
    expect(availableCredit(D(5000), D(6000)).toFixed(2)).toBe('0.00');
    expect(availableCredit(D(5000), D(-300)).toFixed(2)).toBe('5300.00');
    expect(daysBetween('2026-03-31', '2026-04-01')).toBe(1);
    expect(daysBetween('2026-10-26', '2026-10-20')).toBe(-6);
  });
});

describe('RX-31 customer statement', () => {
  it('brought forward before `from`, running balance, closing = the receivable', () => {
    const st = buildReceivableStatement(
      [
        {
          kind: 'receipt',
          date: '2026-10-05',
          id: 'r1',
          reference: 'CR-0001',
          debit: D(0),
          credit: D(600),
          at: 3,
        },
        {
          kind: 'invoice',
          date: '2026-10-01',
          id: 'p1',
          reference: 'INV/1',
          debit: D(1000),
          credit: D(0),
          at: 1,
        },
        {
          kind: 'credit_note',
          date: '2026-10-05',
          id: 'n1',
          reference: 'CN/1',
          debit: D(0),
          credit: D(100),
          at: 2,
        },
        {
          kind: 'invoice',
          date: '2026-10-05',
          id: 'p2',
          reference: 'INV/2',
          debit: D(500),
          credit: D(0),
          at: 4,
        },
        {
          kind: 'invoice',
          date: '2026-11-01',
          id: 'p3',
          reference: 'INV/3',
          debit: D(50),
          credit: D(0),
          at: 5,
        },
      ],
      '2026-10-02',
      '2026-10-31',
    );
    expect(st.broughtForward.toFixed(2)).toBe('1000.00');
    expect(st.rows.map((r) => [r.id, r.balance.toFixed(2)])).toEqual([
      ['p2', '1500.00'],
      ['n1', '1400.00'],
      ['r1', '800.00'],
    ]);
    expect(st.closing.toFixed(2)).toBe('800.00');
    expect(st.totalDebit.toFixed(2)).toBe('500.00');
    expect(st.totalCredit.toFixed(2)).toBe('700.00');
  });
});
