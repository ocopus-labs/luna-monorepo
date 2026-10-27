/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await, @typescript-eslint/no-base-to-string, @typescript-eslint/no-unnecessary-type-assertion -- a hand-built prisma/tx mock */
// Vendor payments (RX-07) through the service with a hand-built prisma/tx
// mock: what happens in the one transaction and in what order (advisory
// number lock → supplier FOR UPDATE → bills FOR UPDATE → drawer session →
// payment, allocations, counters, drawer payout, accounting outbox, audit),
// what is refused before anything is written, idempotent retries, roles,
// tenant scoping, and applying an advance.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
const order: string[] = [];
jest.mock('src/lib/accounting', () => ({
  enqueueAccounting: jest.fn(async () => {
    order.push('outbox');
  }),
  // RX-45: nothing is closed in these tests.
  assertBooksOpen: jest.fn(async () => undefined),
}));

import { Prisma } from '@prisma/client';
import { USER_ROLES } from '@ocopus/domain';
import { enqueueAccounting } from 'src/lib/accounting';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { VendorPaymentService } from './vendor-payment.service';

const D = (v: string | number) => new Prisma.Decimal(v);
const MGR = { userId: 'u-mgr', name: 'Meera', role: USER_ROLES.MANAGER };
const STAFF = { userId: 'u-st', name: 'Asha', role: USER_ROLES.STAFF };
const ACCT = { userId: 'u-ac', name: 'Anil', role: USER_ROLES.ACCOUNTANT };
const TODAY = formatDateOnlyInTz(new Date(), 'Asia/Kolkata');

function sqlText(a: unknown): string {
  if (Array.isArray(a)) return a.join('?');
  const s = a as { sql?: string; strings?: string[] };
  return s.sql ?? s.strings?.join('?') ?? '';
}

interface Seed {
  bills?: Array<{
    id: string;
    number: number;
    due: string;
    total: string;
    paid?: string;
    returned?: string;
  }>;
  opening?: string;
  openingPaid?: string;
  drawerOpen?: boolean;
  drawerRecords?: boolean;
  priorKey?: { id: string; requestHash: string } | null;
  payment?: { amount: string; allocated: string; voidedAt?: Date } | null;
}

function setup(seed: Seed = {}) {
  order.length = 0;
  (enqueueAccounting as jest.Mock).mockClear();
  const executed: string[] = [];
  const created: Record<string, any[]> = {
    payment: [],
    allocations: [],
    audit: [],
  };
  const drawerCalls: any[] = [];
  const bills = seed.bills ?? [];
  const tx: any = {
    $executeRaw: jest.fn(async (strings: unknown, ...values: unknown[]) => {
      const text = sqlText(strings);
      if (/pg_advisory_xact_lock/.test(text)) order.push('advisory');
      else if (/UPDATE "purchase_bills"/.test(text))
        order.push(`paid:${String(values[2])}+${String(values[0])}`);
      else if (/UPDATE "suppliers"/.test(text))
        order.push(`opening+${String(values[0])}`);
      else if (/UPDATE "vendor_payments"/.test(text))
        order.push(`allocated+${String(values[0])}`);
      executed.push(text);
      return 1;
    }),
    $queryRaw: jest.fn(async (strings: unknown, ...values: unknown[]) => {
      const text = sqlText(strings);
      if (/FROM "suppliers"/.test(text)) {
        order.push(`supplier:${String(values[0])}:${String(values[1])}`);
        if (values[0] !== 'biz-1' || values[1] !== 'sup-1') return [];
        return [
          {
            id: 'sup-1',
            name: 'Silk Route',
            opening_balance: D(seed.opening ?? '0'),
            opening_paid: D(seed.openingPaid ?? '0'),
            opening_balance_on: new Date('2026-04-01T00:00:00Z'),
            created_at: new Date('2026-04-01T00:00:00Z'),
          },
        ];
      }
      if (/FROM "purchase_bills"/.test(text)) {
        const named = /"id" IN/.test(text);
        order.push(named ? 'bills:named' : 'bills:open');
        const ids = values.find((v) => (v as any)?.values) as any;
        const pick = named
          ? bills.filter((b) => (ids?.values ?? []).includes(b.id))
          : bills.filter((b) => D(b.paid ?? 0).lt(D(b.total)));
        return [...pick]
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((b) => ({
            id: b.id,
            number: b.number,
            supplier_invoice_date: new Date(`${b.due}T00:00:00Z`),
            due_date: new Date(`${b.due}T00:00:00Z`),
            total_amount: D(b.total),
            paid_amount: D(b.paid ?? 0),
          }));
      }
      if (/FROM "purchase_returns"/.test(text)) {
        return bills
          .filter((b) => b.returned)
          .map((b) => ({ bill_id: b.id, total: D(b.returned!) }));
      }
      if (/FROM "cash_drawer_sessions"/.test(text)) {
        order.push('drawer');
        return seed.drawerOpen ? [{ id: 'drawer-1' }] : [];
      }
      if (/max\("number"\)/.test(text)) return [{ next: 4 }];
      if (/FROM "vendor_payments"/.test(text)) {
        order.push('payment-lock');
        return seed.payment
          ? [
              {
                amount: D(seed.payment.amount),
                allocated_amount: D(seed.payment.allocated),
                voided_at: seed.payment.voidedAt ?? null,
              },
            ]
          : [];
      }
      return [];
    }),
    vendorPayment: {
      create: jest.fn(async ({ data }: any) => {
        order.push('payment');
        created.payment.push(data);
        return { id: data.id };
      }),
    },
    vendorPaymentAllocation: {
      createMany: jest.fn(async ({ data }: any) => {
        order.push('allocations');
        created.allocations.push(...data);
        return { count: data.length };
      }),
      findFirst: jest.fn(async () => seed.priorKey ?? null),
    },
    auditLog: {
      create: jest.fn(async ({ data }: any) => {
        order.push('audit');
        created.audit.push(data);
        return data;
      }),
    },
  };
  const loaded = () => {
    const p = created.payment.at(-1);
    return p
      ? {
          ...p,
          amount: D(p.amount),
          allocatedAmount: D(p.allocatedAmount),
          supplier: { id: 'sup-1', name: 'Silk Route' },
          allocations: [],
          createdAt: new Date(),
        }
      : null;
  };
  const prisma: any = {
    $transaction: jest.fn(async (arg: any) =>
      typeof arg === 'function' ? arg(tx) : Promise.all(arg),
    ),
    business: {
      findUnique: jest.fn(async ({ where }: any) =>
        where.id === 'biz-1'
          ? { timezone: 'Asia/Kolkata', currency: 'INR' }
          : null,
      ),
    },
    supplier: {
      findFirst: jest.fn(async ({ where }: any) =>
        where.businessId === 'biz-1' && where.id === 'sup-1'
          ? { id: 'sup-1' }
          : null,
      ),
    },
    vendorPayment: {
      findFirst: jest.fn(async ({ where, select }: any) => {
        if (where.businessId !== 'biz-1') return null;
        if (where.idempotencyKey) return seed.priorKey ?? null;
        if (select?.supplierId)
          return seed.payment ? { id: where.id, supplierId: 'sup-1' } : null;
        return (
          loaded() ?? {
            id: where.id,
            number: 1,
            supplierId: 'sup-1',
            paidOn: new Date('2026-10-01T00:00:00Z'),
            method: 'upi',
            paidFrom: 'bank',
            reference: null,
            amount: D(seed.payment?.amount ?? 1),
            allocatedAmount: D(seed.payment?.allocated ?? 0),
            currency: 'INR',
            note: null,
            createdByName: 'Meera',
            supplier: { id: 'sup-1', name: 'Silk Route' },
            allocations: [],
            createdAt: new Date(),
          }
        );
      }),
    },
  };
  const drawers: any = {
    recordTransaction: jest.fn(async (_b: string, t: any) => {
      order.push('payout');
      drawerCalls.push(t);
      return seed.drawerRecords ?? true;
    }),
  };
  const service = new VendorPaymentService(prisma, drawers);
  return { service, prisma, tx, created, drawerCalls, executed };
}

const pay = (over: Record<string, unknown> = {}) => ({
  supplierId: 'sup-1',
  amount: 1000,
  method: 'upi' as const,
  ...over,
});

describe('VendorPaymentService.create', () => {
  it('locks in order, pays oldest due first, writes counters, outbox and audit in one transaction', async () => {
    const t = setup({
      bills: [
        { id: 'b-2', number: 2, due: '2026-10-20', total: '800.00' },
        {
          id: 'b-1',
          number: 1,
          due: '2026-09-30',
          total: '500.00',
          returned: '100.00',
        },
      ],
    });
    const res = await t.service.create('biz-1', pay(), MGR);
    expect(order).toEqual([
      'advisory',
      'supplier:biz-1:sup-1',
      'bills:open',
      'payment',
      'allocations',
      'paid:b-1+400.00',
      'paid:b-2+600.00',
      'outbox',
      'audit',
    ]);
    expect(t.created.payment[0]).toMatchObject({
      businessId: 'biz-1',
      number: 4,
      method: 'upi',
      paidFrom: 'bank',
      amount: '1000.00',
      allocatedAmount: '1000.00',
      currency: 'INR',
      drawerSessionId: null,
      paidOn: new Date(`${TODAY}T00:00:00.000Z`),
    });
    expect(t.created.allocations.map((a) => [a.billId, a.amount])).toEqual([
      ['b-1', '400.00'],
      ['b-2', '600.00'],
    ]);
    expect(enqueueAccounting).toHaveBeenCalledWith(t.tx, {
      businessId: 'biz-1',
      docType: 'vendor_payment',
      docId: t.created.payment[0].id,
    });
    // The audit row has ids and amounts, never a name or bank detail.
    expect(t.created.audit[0].details).toMatchObject({
      action: 'vendor_paid',
      supplierId: 'sup-1',
      amount: '1000.00',
    });
    expect(JSON.stringify(t.created.audit[0].details)).not.toMatch(/Silk/);
    expect(res.payment.paymentNumber).toBe('VP-0004');
  });

  it('what is left after every open bill and the opening is an advance', async () => {
    const t = setup({
      opening: '250.00',
      openingPaid: '50.00',
      bills: [{ id: 'b-1', number: 1, due: '2026-09-30', total: '300.00' }],
    });
    await t.service.create('biz-1', pay({ amount: 900 }), MGR);
    expect(order).toContain('opening+200.00');
    expect(order).toContain('paid:b-1+300.00');
    expect(t.created.payment[0].allocatedAmount).toBe('500.00');
  });

  it('named allocations lock only those bills; an empty list is all advance', async () => {
    const t = setup({
      bills: [
        { id: 'b-1', number: 1, due: '2026-09-30', total: '300.00' },
        { id: 'b-2', number: 2, due: '2026-10-30', total: '700.00' },
      ],
    });
    await t.service.create(
      'biz-1',
      pay({ allocations: [{ target: 'bill', billId: 'b-2', amount: 700 }] }),
      MGR,
    );
    expect(order).toContain('bills:named');
    expect(t.created.allocations.map((a) => a.billId)).toEqual(['b-2']);

    const t2 = setup({
      bills: [{ id: 'b-1', number: 1, due: '2026-09-30', total: '300.00' }],
    });
    await t2.service.create('biz-1', pay({ allocations: [] }), MGR);
    expect(t2.created.allocations).toHaveLength(0);
    expect(t2.created.payment[0].allocatedAmount).toBe('0.00');
    expect(order).not.toContain('bills:open');
  });

  it('an over-allocation (debit notes counted) is refused before anything is written', async () => {
    const t = setup({
      bills: [
        {
          id: 'b-1',
          number: 1,
          due: '2026-09-30',
          total: '500.00',
          returned: '200.00',
          paid: '100.00',
        },
      ],
    });
    await expect(
      t.service.create(
        'biz-1',
        pay({
          amount: 300,
          allocations: [{ target: 'bill', billId: 'b-1', amount: 200.01 }],
        }),
        MGR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'VENDOR_PAYMENT_OVER_ALLOCATED',
        details: { index: 0, outstanding: '200.00' },
      },
    });
    expect(t.created.payment).toHaveLength(0);
    expect(enqueueAccounting).not.toHaveBeenCalled();
  });

  it('cash from the drawer is a payout in the open session, in the same transaction', async () => {
    const t = setup({ drawerOpen: true });
    await t.service.create(
      'biz-1',
      pay({ method: 'cash', paidFrom: 'cash_drawer', amount: 1234.5 }),
      MGR,
    );
    expect(order.indexOf('drawer')).toBeLessThan(order.indexOf('payment'));
    expect(order.indexOf('payout')).toBeLessThan(order.indexOf('outbox'));
    expect(t.created.payment[0]).toMatchObject({
      paidFrom: 'cash_drawer',
      drawerSessionId: 'drawer-1',
    });
    expect(t.drawerCalls[0]).toMatchObject({
      type: 'payout',
      amount: 1234.5,
      description: 'Supplier payment VP-0004',
      vendorPaymentId: t.created.payment[0].id,
      performedBy: 'u-mgr',
    });
  });

  it('no open drawer: 409 and nothing written', async () => {
    const t = setup({ drawerOpen: false });
    await expect(
      t.service.create(
        'biz-1',
        pay({ method: 'cash', paidFrom: 'cash_drawer' }),
        MGR,
      ),
    ).rejects.toMatchObject({
      response: { code: 'VENDOR_PAYMENT_DRAWER_CLOSED' },
    });
    expect(t.created.payment).toHaveLength(0);
  });

  it('cash in hand and the bank move no drawer', async () => {
    const t = setup({ drawerOpen: true });
    await t.service.create('biz-1', pay({ method: 'cash' }), MGR);
    expect(t.created.payment[0].paidFrom).toBe('cash_in_hand');
    expect(order).not.toContain('drawer');
    expect(t.drawerCalls).toHaveLength(0);
  });

  it.each([
    [{ method: 'cash', paidFrom: 'bank' }, 'paidFrom'],
    [{ method: 'upi', paidFrom: 'cash_drawer' }, 'paidFrom'],
    [{ method: 'cheque' }, 'reference'],
    [{ method: 'cheque', reference: '   ' }, 'reference'],
    [{ paidOn: '2999-01-01' }, 'paidOn'],
    [{ paidOn: '2026-02-30' }, 'paidOn'],
    [
      { method: 'cash', paidFrom: 'cash_drawer', paidOn: '2026-01-01' },
      'paidOn',
    ],
  ])('refuses %j before the transaction (%s)', async (over, field) => {
    const t = setup({ drawerOpen: true });
    await expect(
      t.service.create('biz-1', pay(over), MGR),
    ).rejects.toMatchObject({
      response: { code: 'VENDOR_PAYMENT_INVALID', details: { field } },
    });
    expect(t.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a cheque with its number and a past date is fine', async () => {
    const t = setup();
    await t.service.create(
      'biz-1',
      pay({ method: 'cheque', reference: ' 004512 ', paidOn: '2026-09-01' }),
      MGR,
    );
    expect(t.created.payment[0]).toMatchObject({
      reference: '004512',
      paidOn: new Date('2026-09-01T00:00:00.000Z'),
    });
  });

  it('another business’s supplier is refused (tenant scope)', async () => {
    const t = setup();
    await expect(t.service.create('biz-2', pay(), MGR)).rejects.toThrow();
    await expect(
      t.service.create('biz-1', pay({ supplierId: 'sup-x' }), MGR),
    ).rejects.toMatchObject({ response: { code: 'SUPPLIER_INVALID' } });
    expect(t.created.payment).toHaveLength(0);
  });

  it('STAFF and ACCOUNTANT can’t record a payment', async () => {
    for (const who of [STAFF, ACCT]) {
      const t = setup();
      await expect(t.service.create('biz-1', pay(), who)).rejects.toMatchObject(
        {
          response: { code: 'ROLE_REQUIRED' },
        },
      );
    }
  });

  it('the same key replays; a different body under it is a 409', async () => {
    const t = setup();
    const first = await t.service.create(
      'biz-1',
      pay({ idempotencyKey: 'k-1' }),
      MGR,
    );
    const hash = t.created.payment[0].requestHash;
    const replay = setup({
      priorKey: { id: first.payment.id, requestHash: hash },
    });
    const again = await replay.service.create(
      'biz-1',
      pay({ idempotencyKey: 'k-1' }),
      MGR,
    );
    expect(again.idempotentReplay).toBe(true);
    expect(replay.prisma.$transaction).not.toHaveBeenCalled();
    await expect(
      replay.service.create(
        'biz-1',
        pay({ amount: 5, idempotencyKey: 'k-1' }),
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
  });
});

describe('VendorPaymentService.apply (an advance)', () => {
  it('locks supplier → payment → bills and allocates what is left, without a new outbox row', async () => {
    const t = setup({
      payment: { amount: '1000.00', allocated: '600.00' },
      bills: [{ id: 'b-9', number: 9, due: '2026-10-01', total: '1500.00' }],
    });
    await t.service.apply('biz-1', 'vp-1', { idempotencyKey: 'a-1' }, MGR);
    expect(order).toEqual([
      'supplier:biz-1:sup-1',
      'payment-lock',
      'bills:open',
      'allocations',
      'paid:b-9+400.00',
      'allocated+400.00',
      'audit',
    ]);
    expect(t.created.allocations[0]).toMatchObject({
      paymentId: 'vp-1',
      idempotencyKey: 'a-1',
    });
    expect(enqueueAccounting).not.toHaveBeenCalled();
  });

  it('a same-key retry applies once; a different body under the key is a 409', async () => {
    const t = setup({
      payment: { amount: '1000.00', allocated: '1000.00' },
      priorKey: { id: 'x', requestHash: 'nope' },
    });
    await expect(
      t.service.apply('biz-1', 'vp-1', { idempotencyKey: 'a-1' }, MGR),
    ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
  });

  it('nothing left (fully allocated, or no open bill) is a 422', async () => {
    const t = setup({ payment: { amount: '10.00', allocated: '10.00' } });
    await expect(
      t.service.apply('biz-1', 'vp-1', {}, MGR),
    ).rejects.toMatchObject({
      response: {
        code: 'VENDOR_PAYMENT_ALLOCATION_INVALID',
        details: { reason: 'nothing' },
      },
    });
    const t2 = setup({ payment: { amount: '10.00', allocated: '0.00' } });
    await expect(
      t2.service.apply('biz-1', 'vp-1', {}, MGR),
    ).rejects.toMatchObject({
      response: { details: { reason: 'nothing' } },
    });
  });

  it('never more than the advance left', async () => {
    const t = setup({
      payment: { amount: '100.00', allocated: '60.00' },
      bills: [{ id: 'b-9', number: 9, due: '2026-10-01', total: '1500.00' }],
    });
    await expect(
      t.service.apply(
        'biz-1',
        'vp-1',
        { allocations: [{ target: 'bill', billId: 'b-9', amount: 40.01 }] },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'VENDOR_PAYMENT_ALLOCATION_INVALID',
        details: { reason: 'exceeds_payment' },
      },
    });
  });

  it('RX-07b: a voided payment has no advance to apply (409, nothing written)', async () => {
    const t = setup({
      payment: {
        amount: '100.00',
        allocated: '0.00',
        voidedAt: new Date('2026-10-20T05:00:00Z'),
      },
      bills: [{ id: 'b-9', number: 9, due: '2026-10-01', total: '1500.00' }],
    });
    await expect(
      t.service.apply('biz-1', 'vp-1', {}, MGR),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'VENDOR_PAYMENT_ALREADY_VOIDED' },
    });
    expect(t.created.allocations).toHaveLength(0);
    expect(order).not.toContain('bills:open');
  });

  it('another business’s payment is not found', async () => {
    const t = setup({ payment: { amount: '10.00', allocated: '0.00' } });
    await expect(
      t.service.apply('biz-2', 'vp-1', {}, MGR),
    ).rejects.toMatchObject({
      response: { code: 'VENDOR_PAYMENT_NOT_FOUND' },
    });
  });
});
