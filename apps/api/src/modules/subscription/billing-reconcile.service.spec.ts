/* eslint-disable @typescript-eslint/require-await -- hand-built Prisma mocks are untyped */
/**
 * The daily Dodo reconcile, against a mocked gateway (never Dodo). It
 * reports drift and never touches money state: no subscription row is
 * updated, whatever Dodo says.
 */
import type { GatewaySubscriptionSnapshot } from './billing-gateway';
import {
  BillingReconcileService,
  compareWithDodo,
  type ReconcileRow,
} from './billing-reconcile.service';

const NOW = new Date('2026-10-20T22:00:00Z');

const row = (over: Partial<ReconcileRow> = {}): ReconcileRow => ({
  id: 'sub-row-1',
  restaurantId: 'biz-1',
  status: 'active',
  source: 'dodo',
  billingInterval: 'month',
  recurringAmountPaise: 249900,
  currency: 'INR',
  cancelAtPeriodEnd: false,
  currentPeriodEnd: new Date('2026-11-01T00:00:00Z'),
  dodoSubscriptionId: 'sub_dodo_1',
  plan: { slug: 'pro', dodoProductId: 'prod_pro' },
  pendingPlan: null,
  ...over,
});

const snap = (
  over: Partial<GatewaySubscriptionSnapshot> = {},
): GatewaySubscriptionSnapshot => ({
  subscriptionId: 'sub_dodo_1',
  status: 'active',
  productId: 'prod_pro',
  nextBillingDate: '2026-11-01T05:00:00Z',
  previousBillingDate: '2026-10-01T00:00:00Z',
  recurringPreTaxAmount: 249900,
  currency: 'INR',
  cancelAtNextBillingDate: false,
  scheduledChange: null,
  metadata: {},
  ...over,
});

const plans = (id: string) =>
  ({ prod_pro: 'pro', prod_ent: 'enterprise', prod_starter: 'starter' })[id] ??
  null;

describe('compareWithDodo', () => {
  it('agreeing rows have no findings (period ends a few hours apart are the same renewal)', () => {
    expect(compareWithDodo(row(), snap(), plans)).toEqual([]);
    // Dodo keeps a retrying subscription `active` while we say past due.
    expect(compareWithDodo(row({ status: 'past_due' }), snap(), plans)).toEqual(
      [],
    );
    expect(
      compareWithDodo(
        row({ status: 'on_hold' }),
        snap({ status: 'on_hold' }),
        plans,
      ),
    ).toEqual([]);
  });

  it('names every field that disagrees', () => {
    const out = compareWithDodo(
      row({ pendingPlan: { slug: 'starter', dodoProductId: 'prod_starter' } }),
      snap({
        productId: 'prod_ent',
        recurringPreTaxAmount: 849900,
        cancelAtNextBillingDate: true,
        nextBillingDate: '2026-12-01T00:00:00Z',
        scheduledChange: null,
      }),
      plans,
    );
    expect(out).toEqual([
      { field: 'plan', ours: 'pro', theirs: 'enterprise' },
      { field: 'amount', ours: 'INR 2499.00', theirs: 'INR 8499.00' },
      { field: 'cancel_at_period_end', ours: 'false', theirs: 'true' },
      {
        field: 'period_end',
        ours: '2026-11-01T00:00:00.000Z',
        theirs: '2026-12-01T00:00:00.000Z',
      },
      { field: 'scheduled_change', ours: 'starter', theirs: null },
    ]);
  });

  it('we say cancelled but Dodo is still billing: a status finding', () => {
    expect(compareWithDodo(row({ status: 'canceled' }), snap(), plans)).toEqual(
      [{ field: 'status', ours: 'canceled', theirs: 'active' }],
    );
  });

  it('an unknown product is shown by id', () => {
    expect(
      compareWithDodo(row(), snap({ productId: 'prod_mystery' }), plans),
    ).toEqual([{ field: 'plan', ours: 'pro', theirs: 'prod_mystery' }]);
  });
});

function world(opts: {
  rows: Array<Record<string, unknown>>;
  open?: Array<{ id: string; subscriptionId: string; field: string }>;
  ledger?: Array<{ restaurant_id: string; mrr_after_paise: number }>;
  dodo: Record<string, GatewaySubscriptionSnapshot | Error>;
}) {
  const drifts: Array<{
    id: string;
    subscriptionId: string;
    field: string;
    resolvedAt: Date | null;
    resolution: string | null;
  }> = (opts.open ?? []).map((o) => ({
    ...o,
    resolvedAt: null,
    resolution: null,
  }));
  const created: Array<Record<string, unknown>> = [];
  const audits: Array<Record<string, unknown>> = [];
  const tx = {
    billingDrift: {
      findMany: jest.fn(
        async ({ where }: { where: { subscriptionId: string } }) =>
          drifts.filter(
            (d) => d.subscriptionId === where.subscriptionId && !d.resolvedAt,
          ),
      ),
      update: jest.fn(async () => ({})),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return data;
      }),
      updateMany: jest.fn(
        async ({
          where,
          data,
        }: {
          where: { id: { in: string[] } };
          data: { resolvedAt: Date; resolution: string };
        }) => {
          for (const d of drifts)
            if (where.id.in.includes(d.id)) Object.assign(d, data);
          return { count: where.id.in.length };
        },
      ),
    },
    platformAuditLog: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) =>
        audits.push(data),
      ),
    },
  };
  const prisma = {
    subscription: {
      findMany: jest.fn().mockResolvedValue(opts.rows),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    subscriptionPlan: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'plan-pro', slug: 'pro', dodoProductId: 'prod_pro' },
        { id: 'plan-ent', slug: 'enterprise', dodoProductId: 'prod_ent' },
      ]),
    },
    $queryRaw: jest.fn().mockResolvedValue(opts.ledger ?? []),
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const gateway = {
    getSubscription: jest.fn(async (id: string) => {
      const r = opts.dodo[id];
      if (r instanceof Error) throw r;
      return r;
    }),
  };
  const svc = new BillingReconcileService(prisma as never, gateway as never);
  return { svc, prisma, gateway, drifts, created, audits, tx };
}

const dbRow = (
  id: string,
  biz: string,
  dodoId: string,
  over: Record<string, unknown> = {},
) => ({
  id,
  restaurantId: biz,
  status: 'active',
  source: 'dodo',
  billingInterval: 'month',
  recurringAmountPaise: 249900,
  currency: 'INR',
  cancelAtPeriodEnd: false,
  currentPeriodEnd: new Date('2026-11-01T00:00:00Z'),
  dodoSubscriptionId: dodoId,
  plan: { slug: 'pro', dodoProductId: 'prod_pro' },
  pendingPlanId: null,
  ...over,
});

describe('BillingReconcileService.run', () => {
  it('records drift, clears what agrees again, skips what Dodo can’t answer, and never writes a subscription', async () => {
    const w = world({
      rows: [
        dbRow('r1', 'b1', 'd1'), // Dodo now on Enterprise: plan + amount drift
        dbRow('r2', 'b2', 'd2'), // agrees again: its old finding clears
        dbRow('r3', 'b3', 'd3'), // Dodo 503: skipped, finding left alone
        dbRow('r4', 'b4', 'd4'), // 404 at Dodo
      ],
      open: [
        { id: 'old-2', subscriptionId: 'r2', field: 'amount' },
        { id: 'old-3', subscriptionId: 'r3', field: 'status' },
      ],
      ledger: [
        { restaurant_id: 'b1', mrr_after_paise: 249900 },
        { restaurant_id: 'b2', mrr_after_paise: 249900 },
        { restaurant_id: 'b4', mrr_after_paise: 249900 },
      ],
      dodo: {
        d1: snap({
          subscriptionId: 'd1',
          productId: 'prod_ent',
          recurringPreTaxAmount: 849900,
        }),
        d2: snap({ subscriptionId: 'd2' }),
        d3: Object.assign(new Error('unavailable'), { status: 503 }),
        d4: Object.assign(new Error('not found'), { status: 404 }),
      },
    });
    const r = await w.svc.run(null, NOW);
    expect(r).toMatchObject({ checked: 3, skipped: 1, cleared: 1 });
    expect(w.created.map((c) => [c.subscriptionId, c.field])).toEqual([
      ['r1', 'plan'],
      ['r1', 'amount'],
      ['r4', 'missing_at_dodo'],
    ]);
    expect(w.drifts.find((d) => d.id === 'old-2')).toMatchObject({
      resolution: 'cleared',
    });
    expect(w.drifts.find((d) => d.id === 'old-3')).toMatchObject({
      resolvedAt: null,
    });
    // Money state is never auto-fixed.
    expect(w.prisma.subscription.update).not.toHaveBeenCalled();
    expect(w.prisma.subscription.updateMany).not.toHaveBeenCalled();
    expect(w.audits[0]).toMatchObject({
      action: 'system.billing_reconcile',
      actorUserId: null,
    });
  });

  it('flags a ledger that disagrees with the row it should mirror', async () => {
    const w = world({
      rows: [dbRow('r1', 'b1', 'd1')],
      ledger: [{ restaurant_id: 'b1', mrr_after_paise: 0 }],
      dodo: { d1: snap({ subscriptionId: 'd1' }) },
    });
    await w.svc.run('admin-1', NOW);
    expect(w.created).toEqual([
      expect.objectContaining({
        subscriptionId: 'r1',
        field: 'ledger_mrr',
        ours: 'INR 2499.00',
        theirs: 'INR 0.00',
      }),
    ]);
    expect(w.audits[0]).toMatchObject({ actorUserId: 'admin-1' });
  });

  it('a re-run refreshes an open finding instead of opening a second', async () => {
    const w = world({
      rows: [dbRow('r1', 'b1', 'd1')],
      open: [{ id: 'f1', subscriptionId: 'r1', field: 'cancel_at_period_end' }],
      ledger: [{ restaurant_id: 'b1', mrr_after_paise: 249900 }],
      dodo: {
        d1: snap({ subscriptionId: 'd1', cancelAtNextBillingDate: true }),
      },
    });
    await w.svc.run(null, NOW);
    expect(w.created).toEqual([]);
    expect(w.tx.billingDrift.update).toHaveBeenCalledWith({
      where: { id: 'f1' },
      data: { ours: 'false', theirs: 'true', lastSeenAt: NOW },
    });
  });
});
