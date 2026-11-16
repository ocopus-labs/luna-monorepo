// Franchise F1 (franchise-plan B4, B9) against a REAL database (pos_test):
// the HQ analytics and compare read each outlet on the one definition of
// sales, in its own timezone and currency, and franchise delete unlinks the
// outlets so they can join another franchise.
//
// One franchise, two outlets: Mumbai (INR, Asia/Kolkata) and Dubai (AED,
// Asia/Dubai). Mumbai on 10 Mar has an invoice at 23:30 IST (18:00Z, counts),
// one at 05:00 IST (23:30Z on the 9th in UTC, still the 10th locally:
// counts), one at 00:30 IST on the 11th (19:00Z on the 10th in UTC: does
// NOT count), a cancelled order, an unpaid open order and a credit note.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/franchise-analytics.e2e-spec.ts
jest.mock('@thallesp/nestjs-better-auth', () => {
  const noopDecorator = () => () => undefined;
  return {
    AllowAnonymous: noopDecorator,
    OptionalAuth: noopDecorator,
    Session: noopDecorator,
    Roles: noopDecorator,
    AuthGuard: class {},
    AuthService: class {},
    AuthModule: class {},
  };
});
jest.mock('better-auth/node', () => ({
  fromNodeHeaders: () => new Headers(),
  toNodeHandler: () => () => undefined,
}));

import { randomUUID } from 'crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { FranchiseService } from 'src/modules/franchise';
import { recomputeSalesDay } from 'src/lib/reporting';
import {
  deleteTestAuditRows,
  deleteTestFranchiseAuditRows,
} from './helpers/audit-maintenance';
import { coverOutlets } from './helpers/franchise-coverage';

/** Joined (and, as ML-1 needs, created) at `iso`. */
const joinedSince = (iso: string) => ({
  franchiseJoinedAt: new Date(iso),
  createdAt: new Date(iso),
});

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

/** Two days after the range: every day is closed, nothing is cut at now. */
const NOW = new Date('2026-03-12T06:00:00Z');

d('Franchise analytics on pos_test (F1 B4/B9)', () => {
  let prisma: PrismaService;
  let service: FranchiseService;

  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const franchiseId = randomUUID();
  const otherFranchiseId = randomUUID();
  const mumbai = randomUUID();
  const dubai = randomUUID();
  const businesses = [mumbai, dubai];
  let n = 0;

  async function order(opts: {
    businessId: string;
    currency: string;
    total: number;
    status: string;
    paymentStatus: string;
    createdAt: string;
    invoicedAt?: string;
  }): Promise<string> {
    const row = await prisma.order.create({
      data: {
        orderNumber: `FRA-${run}-${++n}`,
        status: opts.status,
        paymentStatus: opts.paymentStatus,
        businessId: opts.businessId,
        orderType: 'takeaway',
        orderChannel: 'pos',
        customerInfo: {},
        items: [],
        pricing: { subtotal: opts.total, taxAmount: 0, total: opts.total },
        timestamps: {},
        currency: opts.currency,
        createdAt: new Date(opts.createdAt),
        invoicedAt: opts.invoicedAt ? new Date(opts.invoicedAt) : null,
      } as never,
    });
    return row.id;
  }

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new FranchiseService(
      prisma,
      {} as never,
      {
        // RX-36: a brand with no outlet yet follows the create rule.
        checkMultiLocationAccess: () => Promise.resolve({ allowed: true }),
      } as never,
      {} as never,
    );
    await prisma.user.create({
      data: { id: ownerId, email: `fra-${run}@example.test`, name: 'HQ' },
    });
    for (const id of [franchiseId, otherFranchiseId]) {
      await prisma.franchise.create({
        data: {
          id,
          name: `Brand ${run} ${id.slice(0, 4)}`,
          slug: `brand-${run}-${id.slice(0, 8)}`,
          ownerId,
        },
      });
      await prisma.franchiseUser.create({
        data: {
          franchiseId: id,
          userId: ownerId,
          role: 'franchise_owner',
          status: 'active',
        },
      });
    }
    for (const [id, name, currency, timezone] of [
      [mumbai, 'Mumbai', 'INR', 'Asia/Kolkata'],
      [dubai, 'Dubai', 'AED', 'Asia/Dubai'],
    ] as const) {
      await prisma.business.create({
        data: {
          id,
          name: `${name} ${run}`,
          slug: `fra-${id.slice(0, 8)}-${run}`,
          ownerId,
          address: {},
          contact: {},
          businessInfo: {},
          settings: {},
          currency,
          timezone,
          franchiseId,
          configSource: 'hybrid',
          // RX-34: HQ reads nothing from before an outlet joined; these
          // outlets joined long before the fixture's orders.
          franchiseRelation: 'company',
          hqAccess: 'manager',
          ...joinedSince('2026-01-01T00:00:00Z'),
        } as never,
      });
    }
    // RX-36: HQ reports only outlets on Enterprise.
    await coverOutlets(prisma, businesses);

    // Mumbai, 10 Mar IST = [2026-03-09T18:30Z, 2026-03-10T18:30Z).
    const late = await order({
      businessId: mumbai,
      currency: 'INR',
      total: 1000,
      status: 'completed',
      paymentStatus: 'paid',
      createdAt: '2026-03-10T17:50:00Z',
      invoicedAt: '2026-03-10T18:00:00Z', // 23:30 IST on the 10th
    });
    await order({
      businessId: mumbai,
      currency: 'INR',
      total: 50,
      status: 'completed',
      paymentStatus: 'paid',
      createdAt: '2026-03-09T23:20:00Z',
      invoicedAt: '2026-03-09T23:30:00Z', // 05:00 IST on the 10th
    });
    await order({
      businessId: mumbai,
      currency: 'INR',
      total: 200,
      status: 'completed',
      paymentStatus: 'paid',
      createdAt: '2026-03-10T18:55:00Z',
      invoicedAt: '2026-03-10T19:00:00Z', // 00:30 IST on the 11th
    });
    await order({
      businessId: mumbai,
      currency: 'INR',
      total: 500,
      status: 'cancelled',
      paymentStatus: 'pending',
      createdAt: '2026-03-10T06:00:00Z',
    });
    await order({
      businessId: mumbai,
      currency: 'INR',
      total: 700,
      status: 'pending',
      paymentStatus: 'pending',
      createdAt: '2026-03-10T07:00:00Z',
    });
    // The previous day (9 Mar IST) for the comparison.
    await order({
      businessId: mumbai,
      currency: 'INR',
      total: 400,
      status: 'completed',
      paymentStatus: 'paid',
      createdAt: '2026-03-09T09:50:00Z',
      invoicedAt: '2026-03-09T10:00:00Z',
    });
    // A credit note of 100 on the 23:30 invoice, issued on the 10th.
    const payment = await prisma.payment.create({
      data: {
        businessId: mumbai,
        orderId: late,
        orderNumber: `FRA-${run}-1`,
        paymentNumber: `FRAP-${run}-1`,
        amount: 1000,
        method: 'cash',
        status: 'completed',
        customerInfo: {},
        taxDetails: {},
      } as never,
    });
    await prisma.refund.create({
      data: {
        paymentId: payment.id,
        businessId: mumbai,
        amount: 100,
        reason: 'f1 e2e',
        method: 'cash',
        refundedBy: ownerId,
        refundedAt: new Date('2026-03-10T12:00:00Z'),
        status: 'completed',
      } as never,
    });
    // Last week, for the open-range comparison: 2 Mar (120, rolled up),
    // 3 Mar at 10:30 IST (80) and at 19:30 IST (999, after the cut), 4 Mar
    // (777, a whole day after the cut).
    for (const [total, at] of [
      [120, '2026-03-02T06:00:00Z'],
      [80, '2026-03-03T05:00:00Z'],
      [999, '2026-03-03T14:00:00Z'],
      [777, '2026-03-04T06:00:00Z'],
    ] as const) {
      await order({
        businessId: mumbai,
        currency: 'INR',
        total,
        status: 'completed',
        paymentStatus: 'paid',
        createdAt: at,
        invoicedAt: at,
      });
    }
    // Dubai, 10 Mar GST (+04): one invoice of 300 AED.
    await order({
      businessId: dubai,
      currency: 'AED',
      total: 300,
      status: 'completed',
      paymentStatus: 'paid',
      createdAt: '2026-03-10T07:50:00Z',
      invoicedAt: '2026-03-10T08:00:00Z',
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await deleteTestAuditRows(prisma, businesses);
    await deleteTestFranchiseAuditRows(prisma, [franchiseId, otherFranchiseId]);
    for (const table of [
      'sales_daily_items',
      'sales_daily',
      'sales_daily_days',
      'sales_daily_events',
    ]) {
      await prisma.$executeRawUnsafe(
        `DELETE FROM "${table}" WHERE business_id = ANY($1::text[])`,
        businesses,
      );
    }
    await prisma.refund.deleteMany({
      where: { businessId: { in: businesses } },
    });
    await prisma.payment.deleteMany({
      where: { businessId: { in: businesses } },
    });
    await prisma.order.deleteMany({
      where: { businessId: { in: businesses } },
    });
    await prisma.business.deleteMany({ where: { id: { in: businesses } } });
    await prisma.franchiseUser.deleteMany({
      where: { franchiseId: { in: [franchiseId, otherFranchiseId] } },
    });
    await prisma.franchise.deleteMany({
      where: { id: { in: [franchiseId, otherFranchiseId] } },
    });
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  it('reads each outlet on its own local date, in its own currency, never summed', async () => {
    const a = await service.getAggregatedAnalytics(
      franchiseId,
      ownerId,
      { from: '2026-03-10', to: '2026-03-10' },
      NOW,
    );

    expect(a.money).toBe(true);
    const m = a.outlets.find((o) => o.businessId === mumbai)!;
    const dx = a.outlets.find((o) => o.businessId === dubai)!;
    expect(m).toMatchObject({
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      from: '2026-03-10',
      to: '2026-03-10',
    });
    // 23:30 IST (1000) and 05:00 IST (50) count; 00:30 IST on the 11th,
    // the cancelled and the unpaid order don't; the credit note does.
    expect(m.sales).toMatchObject({
      grossSales: 1050,
      refunds: 100,
      netSales: 950,
      bills: 2,
      creditNotes: 1,
      averageBill: 525,
    });
    // Orders placed: the two invoices and the open one (not the cancelled,
    // not the one placed on the 11th locally).
    expect(m.orders).toBe(3);
    expect(dx.sales).toMatchObject({ netSales: 300, bills: 1 });

    expect(a.byCurrency).toEqual([
      expect.objectContaining({
        currency: 'AED',
        outlets: 1,
        sales: expect.objectContaining({ netSales: 300 }),
      }),
      expect.objectContaining({
        currency: 'INR',
        outlets: 1,
        sales: expect.objectContaining({ netSales: 950 }),
      }),
    ]);
    // Never 1250 (rupees + dirhams) anywhere.
    expect(JSON.stringify(a)).not.toContain('1250');
  });

  it('the next local day holds the 00:30 IST invoice', async () => {
    const a = await service.getAggregatedAnalytics(
      franchiseId,
      ownerId,
      { from: '2026-03-11', to: '2026-03-11' },
      NOW,
    );
    const m = a.outlets.find((o) => o.businessId === mumbai)!;
    expect(m.sales).toMatchObject({ grossSales: 200, bills: 1, refunds: 0 });
  });

  it('compares with the previous period per currency (changeOf)', async () => {
    const c = await service.getLocationComparison(
      franchiseId,
      ownerId,
      { from: '2026-03-10', to: '2026-03-10' },
      NOW,
    );

    expect(c.mode).toBe('previous_period');
    expect(c.partial).toBe(false);
    const inr = c.currencies.find((x) => x.currency === 'INR')!;
    const aed = c.currencies.find((x) => x.currency === 'AED')!;
    expect(inr.change!.netSales).toEqual({
      previous: 400,
      change: 550,
      changePct: 137.5,
    });
    expect(inr.outlets[0]).toMatchObject({
      businessId: mumbai,
      previousFrom: '2026-03-09',
      previousTo: '2026-03-09',
      sharePct: 100,
      rank: 1,
    });
    // Nothing before: "new", not a division by zero.
    expect(aed.change!.netSales.changePct).toBeNull();
  });

  it('refuses a range over 366 days', async () => {
    await expect(
      service.getAggregatedAnalytics(
        franchiseId,
        ownerId,
        { from: '2025-01-01', to: '2026-03-10' },
        NOW,
      ),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_RANGE_INVALID' } });
  });

  it('an open range ("this week") reads rolled-up days + live up to now, and last week stops at the same time', async () => {
    // 2 and 9 Mar are closed and rolled up: the reads use sales_daily.
    await prisma.$transaction(async (tx) => {
      await recomputeSalesDay(tx, mumbai, '2026-03-02', 'Asia/Kolkata');
      await recomputeSalesDay(tx, mumbai, '2026-03-09', 'Asia/Kolkata');
    });
    const days = await prisma.$queryRaw<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM sales_daily_days
      WHERE business_id = ${mumbai}`;
    expect(days[0].n).toBe(2);

    // Tue 10 Mar 18:00 IST; the range runs to Sun 15 Mar.
    const open = new Date('2026-03-10T12:30:00Z');
    const c = await service.getLocationComparison(
      franchiseId,
      ownerId,
      { from: '2026-03-09', to: '2026-03-15', compare: 'week' },
      open,
    );

    expect(c.mode).toBe('previous_week');
    const inr = c.currencies.find((x) => x.currency === 'INR')!;
    const m = inr.outlets[0];
    expect(m.partial).toBe(true);
    // Now: 9 Mar (400, rolled) + 10 Mar up to 18:00 IST (50; the credit
    // note of 100 at 17:30 IST; the 23:30 IST invoice hasn't happened yet).
    expect(m.sales).toMatchObject({
      grossSales: 450,
      refunds: 100,
      netSales: 350,
      bills: 2,
    });
    // Last week, up to Tue 3 Mar 18:00 IST: 120 (rolled) + 80. Not the 999
    // at 19:30 IST, not the 777 on 4 Mar.
    expect(m.change!.netSales).toEqual({
      previous: 200,
      change: 150,
      changePct: 75,
    });
    expect(m.change!.bills.previous).toBe(2);
  });

  it('deleting the franchise unlinks its outlets, audits them, and frees them to join another', async () => {
    const res = await service.delete(franchiseId, ownerId);
    expect(res).toEqual({ unlinked: 2 });

    const rows = await prisma.business.findMany({
      where: { id: { in: businesses } },
      select: { franchiseId: true, configSource: true },
    });
    expect(rows).toEqual([
      { franchiseId: null, configSource: 'local' },
      { franchiseId: null, configSource: 'local' },
    ]);
    const audits = await prisma.auditLog.findMany({
      where: {
        businessId: { in: businesses },
        action: 'franchise.outlet_unlinked',
      },
    });
    expect(audits).toHaveLength(2);
    expect(audits[0].details).toEqual({
      franchiseId,
      reason: 'franchise_deleted',
    });

    await service.addBusiness(
      otherFranchiseId,
      { businessId: mumbai },
      ownerId,
    );
    const moved = await prisma.business.findUnique({
      where: { id: mumbai },
      select: { franchiseId: true },
    });
    expect(moved?.franchiseId).toBe(otherFranchiseId);
  });
});
