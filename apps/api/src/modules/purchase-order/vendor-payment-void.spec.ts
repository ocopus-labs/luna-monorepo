/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await, @typescript-eslint/no-base-to-string -- a hand-built prisma/tx mock */
// RX-07b: voiding a vendor payment through the service with a hand-built
// prisma/tx mock. What happens in the one transaction and in what order
// (supplier FOR UPDATE → payment FOR UPDATE → its allocations → bills FOR
// UPDATE in id order → drawer session → counters given back → drawer
// adjustment → marked voided → outbox v2 → audit), what is refused before
// anything is written (reason, role, tenant, already voided, a closed
// drawer), and that a counter that can't give back is never clamped.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
const order: string[] = [];
jest.mock('src/lib/accounting', () => ({
  enqueueAccounting: jest.fn(
    async (_tx: unknown, doc: { version?: number }) => {
      order.push(`outbox:v${doc.version ?? 1}`);
    },
  ),
}));

import { Prisma } from '@prisma/client';
import { USER_ROLES } from '@ocopus/domain';
import { enqueueAccounting } from 'src/lib/accounting';
import { releaseOf, VendorPaymentService } from './vendor-payment.service';

const D = (v: string | number) => new Prisma.Decimal(v);
const MGR = { userId: 'u-mgr', name: 'Meera', role: USER_ROLES.MANAGER };
const OWNER = {
  userId: 'u-own',
  name: 'Owen',
  role: USER_ROLES.RESTAURANT_OWNER,
};
const STAFF = { userId: 'u-st', name: 'Asha', role: USER_ROLES.STAFF };
const ACCT = { userId: 'u-ac', name: 'Anil', role: USER_ROLES.ACCOUNTANT };

function sqlText(a: unknown): string {
  if (Array.isArray(a)) return a.join('?');
  const s = a as { sql?: string; strings?: string[] };
  return s.sql ?? s.strings?.join('?') ?? '';
}

interface Seed {
  payment?: {
    amount: string;
    paidFrom?: string;
    drawerSessionId?: string | null;
    voidedAt?: Date | null;
  } | null;
  allocations?: Array<{
    target: 'bill' | 'opening';
    billId: string | null;
    amount: string;
  }>;
  /** The open drawer session now (null: none open). */
  openDrawer?: string | null;
  drawerRecords?: boolean;
  /** UPDATE row counts the counters return (default 1: enough to give back). */
  counterRows?: number;
}

function setup(seed: Seed = {}) {
  order.length = 0;
  (enqueueAccounting as jest.Mock).mockClear();
  const payment =
    seed.payment === undefined ? { amount: '1000.00' } : seed.payment;
  const audits: any[] = [];
  const marks: any[] = [];
  const drawerCalls: any[] = [];
  const tx: any = {
    $executeRaw: jest.fn(async (strings: unknown, ...values: unknown[]) => {
      const text = sqlText(strings);
      if (/UPDATE "purchase_bills"/.test(text)) {
        order.push(`bill:${String(values[2])}-${String(values[0])}`);
        expect(text).toMatch(/"paid_amount" >= /);
      } else if (/UPDATE "suppliers"/.test(text)) {
        order.push(`opening-${String(values[0])}`);
        expect(text).toMatch(/"opening_paid" >= /);
      }
      return seed.counterRows ?? 1;
    }),
    $queryRaw: jest.fn(async (strings: unknown, ...values: unknown[]) => {
      const text = sqlText(strings);
      if (/FROM "suppliers"/.test(text)) {
        order.push(`supplier:${String(values[0])}:${String(values[1])}`);
        return [
          {
            id: 'sup-1',
            name: 'Silk Route',
            opening_balance: D(0),
            opening_paid: D(0),
            opening_balance_on: null,
            created_at: new Date('2026-04-01T00:00:00Z'),
          },
        ];
      }
      if (/FROM "vendor_payments"/.test(text)) {
        order.push(`payment-lock:${String(values[0])}:${String(values[1])}`);
        expect(text).toMatch(/FOR UPDATE/);
        return payment
          ? [
              {
                number: 7,
                amount: D(payment.amount),
                paid_from: payment.paidFrom ?? 'bank',
                drawer_session_id: payment.drawerSessionId ?? null,
                voided_at: payment.voidedAt ?? null,
              },
            ]
          : [];
      }
      if (/FROM "purchase_bills"/.test(text)) {
        const ids = (values.find((v) => (v as any)?.values) as any)?.values;
        order.push(`bills-lock:${(ids ?? []).join(',')}`);
        expect(text).toMatch(/ORDER BY "id" FOR UPDATE/);
        return [];
      }
      if (/FROM "cash_drawer_sessions"/.test(text)) {
        order.push('drawer-lock');
        return seed.openDrawer ? [{ id: seed.openDrawer }] : [];
      }
      return [];
    }),
    vendorPaymentAllocation: {
      findMany: jest.fn(async ({ where }: any) => {
        order.push('allocations');
        expect(where).toEqual({ businessId: 'biz-1', paymentId: 'vp-1' });
        return (seed.allocations ?? []).map((a) => ({
          ...a,
          amount: D(a.amount),
        }));
      }),
    },
    vendorPayment: {
      updateMany: jest.fn(async (args: any) => {
        order.push('mark');
        marks.push(args);
        return { count: 1 };
      }),
    },
    auditLog: {
      create: jest.fn(async ({ data }: any) => {
        order.push('audit');
        audits.push(data);
        return data;
      }),
    },
  };
  const prisma: any = {
    $transaction: jest.fn(async (fn: any) => fn(tx)),
    vendorPayment: {
      findFirst: jest.fn(async ({ where, select }: any) => {
        if (where.businessId !== 'biz-1' || where.id !== 'vp-1' || !payment)
          return null;
        if (select?.supplierId) return { id: 'vp-1', supplierId: 'sup-1' };
        const voided = marks.length > 0;
        return {
          id: 'vp-1',
          number: 7,
          supplierId: 'sup-1',
          paidOn: new Date('2026-10-01T00:00:00Z'),
          method:
            payment.paidFrom === 'bank' || !payment.paidFrom ? 'upi' : 'cash',
          paidFrom: payment.paidFrom ?? 'bank',
          reference: null,
          amount: D(payment.amount),
          allocatedAmount: D(
            (seed.allocations ?? []).reduce((s, a) => s + Number(a.amount), 0),
          ),
          currency: 'INR',
          note: null,
          createdByName: 'Meera',
          supplier: { id: 'sup-1', name: 'Silk Route' },
          allocations: [],
          createdAt: new Date('2026-10-01T10:00:00Z'),
          voidedAt: voided ? marks[0].data.voidedAt : null,
          voidedByName: voided ? marks[0].data.voidedByName : null,
          voidReason: voided ? marks[0].data.voidReason : null,
        };
      }),
    },
  };
  const drawers: any = {
    recordTransaction: jest.fn(async (_b: string, t: any) => {
      order.push('drawer-adjustment');
      drawerCalls.push(t);
      return seed.drawerRecords ?? true;
    }),
  };
  const service = new VendorPaymentService(prisma, drawers);
  return { service, prisma, tx, audits, marks, drawerCalls };
}

describe('VendorPaymentService.voidPayment (RX-07b)', () => {
  it('gives back every bill and the opening, marks it voided, outbox v2 and audit, in lock order', async () => {
    const t = setup({
      allocations: [
        { target: 'bill', billId: 'b-2', amount: '300.00' },
        { target: 'bill', billId: 'b-1', amount: '250.00' },
        // a later apply on b-2 (two rows for one bill are summed)
        { target: 'bill', billId: 'b-2', amount: '100.00' },
        { target: 'opening', billId: null, amount: '150.00' },
      ],
    });
    const res = await t.service.voidPayment(
      'biz-1',
      'vp-1',
      '  Entered twice  ',
      MGR,
    );
    expect(order).toEqual([
      'supplier:biz-1:sup-1',
      'payment-lock:biz-1:vp-1',
      'allocations',
      'bills-lock:b-1,b-2',
      'bill:b-1-250.00',
      'bill:b-2-400.00',
      'opening-150.00',
      'mark',
      'outbox:v2',
      'audit',
    ]);
    expect(t.marks[0]).toMatchObject({
      where: { id: 'vp-1', businessId: 'biz-1', voidedAt: null },
      data: {
        voidedBy: 'u-mgr',
        voidedByName: 'Meera',
        voidReason: 'Entered twice',
      },
    });
    expect(enqueueAccounting).toHaveBeenCalledWith(t.tx, {
      businessId: 'biz-1',
      docType: 'vendor_payment',
      docId: 'vp-1',
      version: 2,
    });
    // ids and amounts only: no reason text, no name.
    expect(t.audits[0]).toMatchObject({
      businessId: 'biz-1',
      action: 'UPDATE',
      resource: 'vendor_payment',
      resourceId: 'vp-1',
      details: {
        action: 'vendor_payment_voided',
        paymentNumber: 'VP-0007',
        amount: '1000.00',
        released: '800.00',
        bills: 2,
        opening: '150.00',
      },
    });
    expect(JSON.stringify(t.audits[0].details)).not.toMatch(/Entered|Meera/);
    expect(t.drawerCalls).toHaveLength(0);
    expect(res.payment).toMatchObject({
      status: 'voided',
      voidReason: 'Entered twice',
      voidedByName: 'Meera',
      // a voided payment leaves no advance
      unallocatedAmount: '0.00',
    });
  });

  it('a pure advance: nothing to give back, still voided and reversed', async () => {
    const t = setup({ allocations: [] });
    await t.service.voidPayment('biz-1', 'vp-1', 'Wrong supplier', OWNER);
    expect(order).toEqual([
      'supplier:biz-1:sup-1',
      'payment-lock:biz-1:vp-1',
      'allocations',
      'mark',
      'outbox:v2',
      'audit',
    ]);
  });

  it('a drawer payout goes back into the same open session as an adjustment', async () => {
    const t = setup({
      payment: {
        amount: '500.00',
        paidFrom: 'cash_drawer',
        drawerSessionId: 'drawer-1',
      },
      openDrawer: 'drawer-1',
      allocations: [{ target: 'bill', billId: 'b-1', amount: '500.00' }],
    });
    await t.service.voidPayment('biz-1', 'vp-1', 'Paid by bank instead', MGR);
    expect(order).toEqual([
      'supplier:biz-1:sup-1',
      'payment-lock:biz-1:vp-1',
      'allocations',
      'bills-lock:b-1',
      'drawer-lock',
      'bill:b-1-500.00',
      'drawer-adjustment',
      'mark',
      'outbox:v2',
      'audit',
    ]);
    expect(t.drawerCalls[0]).toMatchObject({
      type: 'adjustment',
      amount: 500,
      vendorPaymentId: 'vp-1',
      description: 'Supplier payment VP-0007 voided',
      performedBy: 'u-mgr',
    });
    expect(t.audits[0].details.drawerSessionId).toBe('drawer-1');
  });

  it.each([
    ['no drawer is open', null],
    ['another session is open now', 'drawer-2'],
  ])(
    'a drawer payout whose session closed is refused (%s): nothing written',
    async (_label, openDrawer) => {
      const t = setup({
        payment: {
          amount: '500.00',
          paidFrom: 'cash_drawer',
          drawerSessionId: 'drawer-1',
        },
        openDrawer,
        allocations: [{ target: 'bill', billId: 'b-1', amount: '500.00' }],
      });
      await expect(
        t.service.voidPayment('biz-1', 'vp-1', 'Mistake', MGR),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'VENDOR_PAYMENT_VOID_DRAWER_CLOSED' },
      });
      expect(order.some((o) => /^bill:|^mark|^outbox|^audit/.test(o))).toBe(
        false,
      );
      expect(t.drawerCalls).toHaveLength(0);
    },
  );

  it('voiding twice is a 409 and writes nothing', async () => {
    const at = new Date('2026-10-20T05:00:00Z');
    const t = setup({
      payment: { amount: '1000.00', voidedAt: at },
      allocations: [{ target: 'bill', billId: 'b-1', amount: '1000.00' }],
    });
    await expect(
      t.service.voidPayment('biz-1', 'vp-1', 'Again', MGR),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'VENDOR_PAYMENT_ALREADY_VOIDED',
        details: { voidedAt: at.toISOString() },
      },
    });
    expect(order).toEqual(['supplier:biz-1:sup-1', 'payment-lock:biz-1:vp-1']);
    expect(enqueueAccounting).not.toHaveBeenCalled();
  });

  it.each(['', '   ', undefined])(
    'a reason is required (%p): 422 before any read',
    async (reason) => {
      const t = setup();
      await expect(
        t.service.voidPayment('biz-1', 'vp-1', reason, MGR),
      ).rejects.toMatchObject({
        status: 422,
        response: {
          code: 'VENDOR_PAYMENT_VOID_REASON_REQUIRED',
          details: { field: 'reason' },
        },
      });
      expect(t.prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['staff', STAFF],
    ['accountant', ACCT],
  ])('a %s may not void (403)', async (_l, actor) => {
    const t = setup();
    await expect(
      t.service.voidPayment('biz-1', 'vp-1', 'x', actor),
    ).rejects.toMatchObject({ status: 403 });
    expect(t.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('another business’s payment is not found (404), nothing locked', async () => {
    const t = setup();
    await expect(
      t.service.voidPayment('biz-2', 'vp-1', 'x', MGR),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'VENDOR_PAYMENT_NOT_FOUND' },
    });
    expect(t.prisma.vendorPayment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'vp-1', businessId: 'biz-2' } }),
    );
    expect(t.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a counter that can’t give back is an invariant break, never clamped (rolled back)', async () => {
    const t = setup({
      allocations: [{ target: 'bill', billId: 'b-1', amount: '1000.00' }],
      counterRows: 0,
    });
    await expect(
      t.service.voidPayment('biz-1', 'vp-1', 'Mistake', MGR),
    ).rejects.toThrow(/VENDOR_PAYMENT_VOID_INVARIANT/);
    expect(order).not.toContain('mark');
    expect(enqueueAccounting).not.toHaveBeenCalled();
  });
});

describe('releaseOf', () => {
  it('sums the stored allocations per bill and on the opening', () => {
    const r = releaseOf([
      { target: 'bill', billId: 'b-1', amount: '100.10' },
      { target: 'bill', billId: 'b-1', amount: D('0.20') },
      { target: 'bill', billId: 'b-2', amount: 50 },
      { target: 'opening', billId: null, amount: '25.00' },
    ]);
    expect([...r.bills].map(([k, v]) => [k, v.toFixed(2)])).toEqual([
      ['b-1', '100.30'],
      ['b-2', '50.00'],
    ]);
    expect(r.opening.toFixed(2)).toBe('25.00');
    expect(r.total.toFixed(2)).toBe('175.30');
  });

  it('nothing allocated gives nothing back', () => {
    const r = releaseOf([]);
    expect(r.bills.size).toBe(0);
    expect(r.total.toFixed(2)).toBe('0.00');
  });
});

describe('VendorPaymentService.list with voids', () => {
  function listSetup() {
    const wheres: any[] = [];
    const prisma: any = {
      $transaction: jest.fn(async (ops: any[]) => Promise.all(ops)),
      vendorPayment: {
        fields: { amount: 'amount-field' },
        findMany: jest.fn(async ({ where }: any) => {
          wheres.push(where);
          return [];
        }),
        count: jest.fn(async () => 0),
      },
    };
    return { service: new VendorPaymentService(prisma, {} as any), wheres };
  }

  it('“advances only” never lists a voided payment', async () => {
    const t = listSetup();
    await t.service.list('biz-1', { advance: true, limit: 25, offset: 0 });
    expect(t.wheres[0]).toMatchObject({
      businessId: 'biz-1',
      voidedAt: null,
      allocatedAmount: { lt: 'amount-field' },
    });
  });

  it('status filters active or voided; none lists both', async () => {
    const t = listSetup();
    await t.service.list('biz-1', { status: 'active', limit: 25, offset: 0 });
    await t.service.list('biz-1', { status: 'voided', limit: 25, offset: 0 });
    await t.service.list('biz-1', { limit: 25, offset: 0 });
    expect(t.wheres[0].voidedAt).toBeNull();
    expect(t.wheres[1].voidedAt).toEqual({ not: null });
    expect(t.wheres[2]).not.toHaveProperty('voidedAt');
  });
});
