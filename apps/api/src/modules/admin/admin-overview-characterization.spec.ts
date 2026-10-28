import { NotFoundException } from '@nestjs/common';
import { maskGstin } from './admin.service';
import {
  type Where,
  type Row,
  CTX,
  HOUR,
  DAY,
  NOW,
  at,
  makeService,
  argOf,
  expectHttp,
  platformRow,
  quietLogs,
  subscriptionRow,
} from './admin-characterization.harness-spec';

/** CH-4a characterisation (see admin-characterization.harness-spec.ts). */

quietLogs();

const mrrEvent = (id: string, businessId: string, mrr: number, t: Date) => ({
  id,
  businessId,
  subscriptionId: `s-${businessId}`,
  mrrAfterPaise: mrr,
  occurredAt: t,
  createdAt: t,
  cause: 'webhook',
});

const OVERVIEW = {
  mrr: [
    mrrEvent('e1', 'b-1', 49900, at(-10 * DAY)),
    mrrEvent('e2', 'b-2', 99900, at(-5 * DAY)),
    mrrEvent('e3', 'b-2', 0, at(-DAY)),
    mrrEvent('e4', 'b-3', 20000, NOW),
  ],
  onHold: [
    {
      id: 's-h',
      updatedAt: at(-2 * HOUR),
      businessId: 'b-3',
      business: { name: 'Hold Cafe' },
      plan: { displayName: 'Pro' },
    },
  ],
  ending: [
    {
      id: 's-p',
      pastDueEndsAt: at(HOUR),
      businessId: 'b-4',
      business: null,
      plan: { displayName: 'Growth' },
    },
  ],
  pastDueRows: [
    {
      status: 'past_due',
      source: 'dodo',
      recurringAmountPaise: 120000,
      billingInterval: 'year',
    },
    {
      status: 'past_due',
      source: 'razorpay',
      recurringAmountPaise: 30000,
      billingInterval: 'month',
    },
    {
      status: 'past_due',
      source: 'admin',
      recurringAmountPaise: 99999,
      billingInterval: 'month',
    },
  ],
  webhooks: [
    {
      id: 'wh-1',
      eventType: 'payment.failed',
      status: 'failed',
      createdAt: at(-3 * HOUR),
      businessId: 'b-1',
    },
    {
      id: 'wh-2',
      eventType: 'subscription.renewed',
      status: 'needs_attention',
      createdAt: at(-4 * HOUR),
      businessId: null,
    },
  ],
  drifts: [
    {
      id: 'd-1',
      field: 'period_end',
      lastSeenAt: at(-5 * HOUR),
      businessId: 'b-2',
      subscriptionId: 's-9',
    },
    {
      id: 'd-2',
      field: 'weird_field',
      lastSeenAt: at(-6 * HOUR),
      businessId: 'b-unknown',
      subscriptionId: null,
    },
  ],
  recentBusinesses: [{ id: 'b-9', name: 'New' }],
  recentUsers: [{ id: 'u-9', name: 'Newbie' }],
  names: [
    { id: 'b-1', name: 'Cafe One' },
    { id: 'b-2', name: 'Bistro' },
  ],
};

function overviewService() {
  const h = makeService();
  const p = h.prisma;
  p.subscriptionMrrEvent.findMany.mockResolvedValue(OVERVIEW.mrr);
  const counts: Record<string, number> = {
    trialing: 4,
    past_due: 2,
    on_hold: 1,
  };
  p.subscription.count.mockImplementation(({ where }: Where) =>
    Promise.resolve(counts[where.status as string]),
  );
  p.subscription.findMany.mockImplementation(({ where }: Where) =>
    Promise.resolve(
      where.status === 'on_hold'
        ? OVERVIEW.onHold
        : where.pastDueEndsAt
          ? OVERVIEW.ending
          : OVERVIEW.pastDueRows,
    ),
  );
  p.webhookEvent.count.mockResolvedValue(3);
  p.webhookEvent.findMany.mockResolvedValue(OVERVIEW.webhooks);
  p.business.findMany.mockImplementation(({ where }: Partial<Where>) =>
    Promise.resolve(where ? OVERVIEW.names : OVERVIEW.recentBusinesses),
  );
  p.user.findMany.mockResolvedValue(OVERVIEW.recentUsers);
  p.billingDrift.findMany.mockResolvedValue(OVERVIEW.drifts);
  return h;
}

function modelCallCounts(model: string, methods: unknown): [string, number][] {
  if (typeof methods !== 'object') return [];
  return Object.entries(methods as Record<string, jest.Mock>)
    .filter(([, m]) => m.mock.calls.length > 0)
    .map(([name, m]) => [`${model}.${name}`, m.mock.calls.length]);
}

function prismaCallCounts(prisma: object): Record<string, number> {
  return Object.fromEntries(
    Object.entries(prisma).flatMap(([model, methods]) =>
      modelCallCounts(model, methods),
    ),
  );
}

describe('getOverview', () => {
  it('computes the figures as of `now`', async () => {
    const h = overviewService();
    const overview = await h.svc.getOverview(NOW);
    expect(overview.asOf).toBe(NOW);
    expect(overview.figures).toEqual({
      mrrPaise: 69900,
      payingBusinesses: 2,
      activeTrials: 4,
      pastDue: 2,
      onHold: 1,
      atRiskMrrPaise: 40000,
      activeBusinesses: 7,
      webhooksNeedingAttention: 3,
    });
    expect(h.metrics.activeBusinesses).toHaveBeenCalledWith(NOW);
  });

  it('builds the attention list in order, with business names', async () => {
    const overview = await overviewService().svc.getOverview(NOW);
    expect(overview.attention).toEqual([
      {
        kind: 'on_hold',
        id: 'sub:s-h',
        label: 'Pro on hold',
        businessId: 'b-3',
        businessName: 'Hold Cafe',
        at: at(-2 * HOUR),
        targetId: 's-h',
      },
      {
        kind: 'past_due_ending',
        id: 'sub:s-p',
        label: 'Growth payment grace ends',
        businessId: 'b-4',
        businessName: null,
        at: at(HOUR),
        targetId: 's-p',
      },
      {
        kind: 'webhook',
        id: 'wh:wh-1',
        label: 'payment.failed failed',
        businessId: 'b-1',
        businessName: 'Cafe One',
        at: at(-3 * HOUR),
        targetId: 'wh-1',
      },
      {
        kind: 'webhook',
        id: 'wh:wh-2',
        label: 'subscription.renewed needs attention',
        businessId: null,
        businessName: null,
        at: at(-4 * HOUR),
        targetId: 'wh-2',
      },
      {
        kind: 'billing_drift',
        id: 'drift:d-1',
        label: 'Dodo disagrees: renewal date',
        businessId: 'b-2',
        businessName: 'Bistro',
        at: at(-5 * HOUR),
        targetId: 's-9',
      },
      {
        kind: 'billing_drift',
        id: 'drift:d-2',
        label: 'Dodo disagrees: weird_field',
        businessId: 'b-unknown',
        businessName: null,
        at: at(-6 * HOUR),
        targetId: 'd-2',
      },
    ]);
  });

  it('passes recent businesses and users through', async () => {
    const overview = await overviewService().svc.getOverview(NOW);
    expect(overview.recentBusinesses).toEqual(OVERVIEW.recentBusinesses);
    expect(overview.recentUsers).toEqual(OVERVIEW.recentUsers);
  });

  it('looks up names once for webhook and drift businesses', async () => {
    const h = overviewService();
    await h.svc.getOverview(NOW);
    expect(h.prisma.business.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['b-1', 'b-2', 'b-unknown'] } },
      select: { id: true, name: true },
    });
  });

  it('scopes the ledger and the grace window to `now`', async () => {
    const h = overviewService();
    await h.svc.getOverview(NOW);
    expect(h.prisma.subscriptionMrrEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { currency: 'INR', occurredAt: { lte: NOW } },
      }),
    );
    expect(h.prisma.subscription.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'past_due', pastDueEndsAt: { lte: at(48 * HOUR) } },
      }),
    );
  });

  it('keeps the same number of queries', async () => {
    const h = overviewService();
    await h.svc.getOverview(NOW);
    expect(prismaCallCounts(h.prisma)).toEqual({
      'subscriptionMrrEvent.findMany': 1,
      'subscription.count': 3,
      'subscription.findMany': 3,
      'webhookEvent.count': 1,
      'webhookEvent.findMany': 1,
      'business.findMany': 2,
      'user.findMany': 1,
      'billingDrift.findMany': 1,
    });
    expect(h.metrics.activeBusinesses).toHaveBeenCalledTimes(1);
  });
});

// ── 13. getSubscriptionDetail ────────────────────────────────────────────

const payment = (
  id: string,
  paidAt: Date | null,
  createdAt: Date,
  invoiceUrl: string | null,
) => ({
  id,
  amountPaise: 49900,
  taxPaise: 8982,
  refundedPaise: 0,
  status: 'succeeded',
  paidAt,
  invoiceUrl,
  createdAt,
});

function subDetailService(sub: Row | null = subscriptionRow()) {
  const h = makeService();
  h.prisma.subscription.findUnique.mockResolvedValue(sub);
  return h;
}

/** One of each timeline source, at different times. */
function seedTimeline(h: ReturnType<typeof subDetailService>) {
  h.prisma.subscriptionMrrEvent.findMany.mockResolvedValue([
    {
      id: 'm-1',
      occurredAt: at(-3 * DAY),
      kind: 'new',
      mrrBeforePaise: 0,
      mrrAfterPaise: 49900,
    },
  ]);
  h.prisma.webhookEvent.findMany.mockResolvedValue([
    {
      id: 'w-1',
      eventType: 'subscription.active',
      status: 'processed',
      errorMessage: null,
      createdAt: at(-2 * DAY),
    },
  ]);
  h.prisma.subscriptionPayment.findMany.mockResolvedValue([
    payment('p-1', at(-DAY), at(-4 * DAY), 'https://invoice'),
    payment('p-2', null, at(-5 * DAY), null),
  ]);
  h.prisma.platformAuditLog.findMany.mockResolvedValue([
    {
      id: 'a-1',
      action: 'admin.subscription.comp',
      actorUserId: 'admin-1',
      reason: 'goodwill',
      createdAt: at(-HOUR),
    },
  ]);
}

const TIMELINE_MONEY = { amountPaise: 49900, taxPaise: 8982, refundedPaise: 0 };

/** The merged timeline `seedTimeline` gives, newest first. */
const EXPECTED_TIMELINE = [
  {
    at: at(-HOUR),
    kind: 'admin',
    id: 'a-1',
    label: 'admin.subscription.comp',
    actorUserId: 'admin-1',
    reason: 'goodwill',
  },
  {
    at: at(-DAY),
    kind: 'payment',
    id: 'p-1',
    label: 'succeeded',
    status: 'succeeded',
    ...TIMELINE_MONEY,
    hasInvoice: true,
  },
  {
    at: at(-2 * DAY),
    kind: 'webhook',
    id: 'w-1',
    label: 'subscription.active',
    status: 'processed',
    error: null,
  },
  {
    at: at(-3 * DAY),
    kind: 'mrr',
    id: 'm-1',
    label: 'new',
    mrrBeforePaise: 0,
    mrrAfterPaise: 49900,
  },
  {
    at: at(-5 * DAY),
    kind: 'payment',
    id: 'p-2',
    label: 'succeeded',
    status: 'succeeded',
    ...TIMELINE_MONEY,
    hasInvoice: false,
  },
];

describe('getSubscriptionDetail', () => {
  it('throws NotFound for a missing subscription', async () => {
    await expectHttp(
      subDetailService(null).svc.getSubscriptionDetail('s-x', CTX),
      NotFoundException,
      { message: 'Subscription not found' },
    );
  });

  it.each([
    ['a Dodo row', subscriptionRow(), 'sub_dodo'],
    [
      'a Razorpay row',
      subscriptionRow({
        source: 'razorpay',
        razorpaySubscriptionId: 'sub_rzp',
      }),
      'sub_rzp',
    ],
    ['a trial row', subscriptionRow({ source: 'trial' }), null],
  ])('webhook lookup for %s', async (_label, sub, gatewayId) => {
    const h = subDetailService(sub);
    await h.svc.getSubscriptionDetail('s-1', CTX);
    if (gatewayId === null) {
      expect(h.prisma.webhookEvent.findMany).not.toHaveBeenCalled();
      return;
    }
    expect(argOf(h.prisma.webhookEvent.findMany)).toMatchObject({
      where: { gatewaySubscriptionId: gatewayId },
      take: 100,
    });
  });

  it('merges the timeline newest first', async () => {
    const h = subDetailService();
    seedTimeline(h);
    const { timeline } = await h.svc.getSubscriptionDetail('s-1', CTX);
    expect(timeline).toEqual(EXPECTED_TIMELINE);
  });

  it('caps the timeline at 100 entries', async () => {
    const h = subDetailService();
    const many = (n: number, step: number) =>
      Array.from({ length: n }, (_, i) =>
        payment(`p-${step}-${i}`, null, at(-(i * 2 + step) * HOUR), null),
      );
    h.prisma.subscriptionPayment.findMany.mockResolvedValue(many(60, 0));
    h.prisma.platformAuditLog.findMany.mockResolvedValue(
      many(60, 1).map((p) => ({
        id: p.id,
        action: 'admin.x',
        actorUserId: null,
        reason: null,
        createdAt: p.createdAt,
      })),
    );
    const { timeline } = await h.svc.getSubscriptionDetail('s-1', CTX);
    const times = timeline.map((t) => (t.at as Date).getTime());
    expect(timeline).toHaveLength(100);
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });

  it('timeline audit query skips admin reads and covers the business', async () => {
    const h = subDetailService();
    await h.svc.getSubscriptionDetail('s-1', CTX);
    const notRead = { NOT: { action: { startsWith: 'admin.read.' } } };
    expect(argOf(h.prisma.platformAuditLog.findMany).where).toEqual({
      ...notRead,
      OR: [
        { targetType: 'subscription', targetId: 's-1' },
        { businessId: 'b-1', action: { startsWith: 'admin.' }, ...notRead },
      ],
    });
  });

  it.each([
    [
      subscriptionRow(),
      { legalName: 'on file', gstinMasked: maskGstin('27ABCDE1234F1Z5') },
    ],
    [
      subscriptionRow({ billingLegalName: null, taxId: null }),
      { legalName: null, gstinMasked: null },
    ],
  ])('billing details are masked (%#)', async (sub, expected) => {
    const { subscription } = await subDetailService(
      sub,
    ).svc.getSubscriptionDetail('s-1', CTX);
    expect(subscription.billingDetails).toEqual({
      ...expected,
      stateCode: '27',
      pincode: '411001',
    });
  });

  it('returns the masked row and audits the read', async () => {
    const h = subDetailService();
    const { subscription } = await h.svc.getSubscriptionDetail('s-1', CTX);
    expect(subscription).toMatchObject({
      payerEmailMasked: 'p•••@example.test',
      mrrPaise: 49900,
      businessName: 'Cafe',
    });
    expect(h.prisma.platformAuditLog.create).toHaveBeenCalledWith(
      platformRow({
        action: 'admin.read.subscription',
        targetType: 'subscription',
        targetId: 's-1',
        businessId: 'b-1',
      }),
    );
  });
});

// ── 14. getActivityFeed ──────────────────────────────────────────────────

describe('getActivityFeed', () => {
  it.each([
    [0, 1],
    [-5, 1],
    [20, 20],
    [80, 50],
  ])('limit %i → take %i', async (limit, take) => {
    const h = makeService();
    await h.svc.getActivityFeed(limit);
    expect(argOf(h.prisma.auditLog.findMany)).toMatchObject({
      take,
      orderBy: { createdAt: 'desc' },
    });
  });

  it.each([
    [
      'a valid date',
      '2026-10-01T00:00:00.000Z',
      { createdAt: { gt: new Date('2026-10-01T00:00:00.000Z') } },
    ],
    ['an invalid date', 'not-a-date', {}],
    ['no date', undefined, {}],
  ])('since as %s', async (_label, since, where) => {
    const h = makeService();
    await h.svc.getActivityFeed(20, since);
    expect(argOf(h.prisma.auditLog.findMany).where).toEqual(where);
  });

  it('maps rows with a known description and the default one', async () => {
    const h = makeService();
    h.prisma.auditLog.findMany.mockResolvedValue([
      {
        id: 'l-1',
        action: 'business.status_update',
        resource: 'business',
        resourceId: 'b-1',
        user: { name: null, email: 'a@x.test', image: null },
        business: { name: 'Cafe' },
        createdAt: NOW,
        details: { status: 'suspended' },
      },
      {
        id: 'l-2',
        action: 'custom.thing',
        resource: 'widget',
        resourceId: null,
        user: null,
        business: null,
        createdAt: NOW,
        details: null,
      },
    ]);
    await expect(h.svc.getActivityFeed()).resolves.toEqual([
      {
        id: 'l-1',
        action: 'business.status_update',
        resource: 'business',
        resourceId: 'b-1',
        // CH-4c: masked (was the full address in all three)
        description: 'a•••@x.test changed status of "Cafe" to suspended',
        userName: 'a•••@x.test',
        userEmail: 'a•••@x.test',
        userImage: null,
        businessName: 'Cafe',
        timestamp: NOW,
        details: { status: 'suspended' },
      },
      {
        id: 'l-2',
        action: 'custom.thing',
        resource: 'widget',
        resourceId: null,
        description: 'System performed custom.thing on widget',
        userName: 'System',
        userEmail: null,
        userImage: null,
        businessName: null,
        timestamp: NOW,
        details: null,
      },
    ]);
  });

  // CH-4c: the feed returned emails unmasked, in the row and the text.
  it('CH-4c: masks emails in userEmail, the name fallback, details and the description', async () => {
    const h = makeService();
    h.prisma.auditLog.findMany.mockResolvedValue([
      {
        id: 'l-1',
        action: 'admin.ban_user',
        resource: 'user',
        resourceId: 'u-2',
        user: { name: 'Asha', email: 'asha@example.test', image: null },
        business: null,
        createdAt: NOW,
        details: { targetEmail: 'ravi@example.test', email: 'r@x.test' },
      },
    ]);
    const [row] = (await h.svc.getActivityFeed()) as Row[];
    expect(row).toMatchObject({
      userName: 'Asha',
      userEmail: 'a•••@example.test',
      description: 'Admin banned user [redacted]',
      details: { targetEmail: '[redacted]', email: '[redacted]' },
    });
    expect(JSON.stringify(row)).not.toMatch(/(asha|ravi)@example\.test/);
  });
});

// ── 15. Batch exports ────────────────────────────────────────────────────
