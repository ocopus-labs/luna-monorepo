import { NotFoundException } from '@nestjs/common';
import { SyncReviewService, reviewFigures } from './sync-review.service';

/**
 * OFF-04 (offline-write-brief §4.8, §12.4, BE-OFF-09): the manager review
 * queue. Tenant scope on every query, open vs resolved by acknowledged
 * flags, names only from this business, figures (never text) from the
 * audit notes, and acknowledging merges flags and is audited.
 */

const BIZ = 'biz-1';
const NOW = new Date('2026-10-15T12:00:00.000Z');

function order(over: Record<string, unknown> = {}) {
  return {
    id: 'o-1',
    orderNumber: 'ORD-1',
    dailyNumber: 7,
    offlineRef: 'A1-0001',
    callLabel: 'A1',
    status: 'completed',
    paymentStatus: 'paid',
    pricing: { total: 210 },
    balanceDue: 0,
    clientCapturedAt: new Date('2026-10-15T09:00:00.000Z'),
    createdAt: new Date('2026-10-15T10:00:00.000Z'),
    offlineDeviceId: 'dev-1',
    offlineFlags: ['repriced', 'oversold'],
    offlineReviewedFlags: [] as string[],
    offlineReviewedAt: null,
    offlineReviewedBy: null,
    ...over,
  };
}

function makePrisma(
  orders: ReturnType<typeof order>[],
  later: { resourceId: string; createdAt: Date; details: unknown }[] = [],
) {
  const tx: any = {
    order: {
      findFirst: jest.fn(
        async ({ where }: { where: { id: string; businessId: string } }) =>
          orders.find((o) => o.id === where.id && where.businessId === BIZ) ??
          null,
      ),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    auditLog: { create: jest.fn(async () => ({})) },
    $queryRaw: jest.fn(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const o = orders.find((x) => values.includes(x.id))!;
        const add = values[0] as string[];
        return [
          {
            offline_reviewed_flags: [
              ...new Set([...o.offlineReviewedFlags, ...add]),
            ].sort(),
          },
        ];
      },
    ),
  };
  const prisma: any = {
    order: { findMany: jest.fn(async () => orders) },
    syncCommand: {
      findMany: jest.fn(async () => [
        {
          orderId: 'o-1',
          kind: 'order.create',
          deviceId: 'dev-1',
          actorUserId: 'u-staff',
          capturedAt: new Date('2026-10-15T09:00:00.000Z'),
        },
        {
          orderId: 'o-1',
          kind: 'payment.record',
          deviceId: 'dev-1',
          actorUserId: 'u-other',
          capturedAt: new Date('2026-10-15T09:10:00.000Z'),
        },
      ]),
    },
    auditLog: {
      findMany: jest.fn(async (args: { where: { createdAt?: unknown } }) =>
        args.where.createdAt
          ? later
          : [
              {
                resourceId: 'o-1',
                details: {
                  kind: 'order.create',
                  capturedAt: '2026-10-15T09:00:00.000Z',
                  flags: ['repriced', 'not_a_flag'],
                  notes: {
                    deviceTotal: 200,
                    serverTotal: 210.004,
                    itemName: 'Masala dosa',
                    phone: '+91 98765 43210',
                    nested: { excess: 5, deeper: { x: 1 } },
                  },
                },
              },
              { resourceId: 'o-1', details: { kind: 'order.kot', flags: [] } },
            ],
      ),
    },
    device: {
      findMany: jest.fn(async () => [
        { id: 'dev-1', name: 'Counter 1', lastSeenAt: NOW, revokedAt: null },
      ]),
    },
    deviceSyncState: {
      findMany: jest.fn(async () => [
        { deviceId: 'dev-1', lastSeq: 42, chainBrokenAt: null, updatedAt: NOW },
      ]),
    },
    syncCommandFailure: {
      findMany: jest.fn(async () => [
        {
          commandId: 'c-9',
          deviceId: 'dev-1',
          kind: 'payment.record',
          attempts: 3,
          lastAt: NOW,
        },
      ]),
    },
    businessUser: {
      findMany: jest.fn(async () => [
        { userId: 'u-staff', user: { name: 'Asha' } },
      ]),
    },
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  return { prisma, tx };
}

describe('SyncReviewService', () => {
  it('lists open flagged orders, tenant-scoped, with device, actor and figures', async () => {
    const { prisma } = makePrisma([
      order(),
      order({
        id: 'o-2',
        offlineFlags: ['late_cash'],
        offlineReviewedFlags: ['late_cash'],
      }),
    ]);
    const svc = new SyncReviewService(prisma as never);
    const res = await svc.list(BIZ, {}, NOW);

    const where = prisma.order.findMany.mock.calls[0]![0].where;
    expect(where.businessId).toBe(BIZ);
    expect(where.deletedAt).toBeNull();
    expect(where.createdAt.gte.toISOString()).toBe('2026-09-15T12:00:00.000Z');
    for (const m of [
      prisma.syncCommand.findMany,
      prisma.auditLog.findMany,
      prisma.deviceSyncState.findMany,
      prisma.syncCommandFailure.findMany,
      prisma.businessUser.findMany,
    ]) {
      expect(m.mock.calls[0]![0].where.businessId).toBe(BIZ);
    }
    // Devices: this business's shared devices, and (OFF-04b) personal
    // devices only through a grant issued for this business.
    expect(prisma.device.findMany.mock.calls[0]![0].where).toEqual({
      OR: [
        { businessId: BIZ, kind: 'shared' },
        { kind: 'personal', offlineGrants: { some: { businessId: BIZ } } },
      ],
    });

    expect(res.open).toBe(1);
    expect(res.items).toHaveLength(1);
    const item = res.items[0]!;
    expect(item).toMatchObject({
      orderId: 'o-1',
      offlineRef: 'A1-0001',
      total: 210,
      deviceName: 'Counter 1',
      actorName: 'Asha',
      flags: ['oversold', 'repriced'],
      openFlags: ['oversold', 'repriced'],
    });
    // Unknown flags are dropped; only numbers survive from the notes.
    expect(item.details).toEqual([
      {
        kind: 'order.create',
        capturedAt: '2026-10-15T09:00:00.000Z',
        flags: ['repriced'],
        figures: { deviceTotal: 200, serverTotal: 210, 'nested.excess': 5 },
      },
    ]);
    expect(res.devices).toEqual([
      expect.objectContaining({
        deviceId: 'dev-1',
        name: 'Counter 1',
        lastSeq: 42,
      }),
    ]);
    expect(res.stuck).toEqual([
      expect.objectContaining({
        commandId: 'c-9',
        deviceName: 'Counter 1',
        attempts: 3,
      }),
    ]);
  });

  it('a flag added after an acknowledgement re-opens the order; resolved lists the rest', async () => {
    const { prisma } = makePrisma([
      order({
        offlineFlags: ['repriced', 'overpaid_offline'],
        offlineReviewedFlags: ['repriced'],
      }),
      order({
        id: 'o-2',
        offlineFlags: ['late_cash'],
        offlineReviewedFlags: ['late_cash'],
      }),
    ]);
    const svc = new SyncReviewService(prisma as never);
    const open = await svc.list(BIZ, { status: 'open' }, NOW);
    expect(open.items.map((i) => [i.orderId, i.openFlags])).toEqual([
      ['o-1', ['overpaid_offline']],
    ]);
    const resolved = await svc.list(BIZ, { status: 'resolved', days: 99 }, NOW);
    expect(resolved.items.map((i) => i.orderId)).toEqual(['o-2']);
    // days is clamped to 30.
    const where = prisma.order.findMany.mock.calls[1]![0].where;
    expect(where.createdAt.gte.toISOString()).toBe('2026-09-15T12:00:00.000Z');
  });

  it('acknowledges only flags the order carries, merges, audits', async () => {
    const { prisma, tx } = makePrisma([
      order({ offlineReviewedFlags: ['oversold'] }),
    ]);
    const svc = new SyncReviewService(prisma as never);
    const res = await svc.resolve(
      BIZ,
      'o-1',
      ['repriced', 'late_cash'],
      'u-mgr',
    );
    expect(res.reviewedFlags).toEqual(['oversold', 'repriced']);
    expect(res.openFlags).toEqual([]);
    // Merged in SQL, scoped to the business.
    const [strings, ...values] = tx.$queryRaw.mock.calls[0]!;
    expect((strings as unknown as string[]).join('?')).toMatch(
      /UPDATE "orders"[\s\S]*"business_id"/,
    );
    expect(values).toEqual([
      ['repriced'],
      expect.any(Date),
      'u-mgr',
      'o-1',
      BIZ,
    ]);
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: BIZ,
        userId: 'u-mgr',
        action: 'sync.review_resolved',
        resourceId: 'o-1',
        details: { flags: ['repriced'], newly: ['repriced'] },
      }),
    });
  });

  it("404s another business's order and an order with nothing to review", async () => {
    const { prisma, tx } = makePrisma([order({ id: 'o-3', offlineFlags: [] })]);
    const svc = new SyncReviewService(prisma as never);
    await expect(
      svc.resolve('biz-other', 'o-3', ['repriced'], 'u'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      svc.resolve(BIZ, 'o-3', ['repriced'], 'u'),
    ).rejects.toMatchObject({
      response: { code: 'OFFLINE_REVIEW_NOT_FOUND' },
    });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('asking for flags the order does not carry writes nothing', async () => {
    const { prisma, tx } = makePrisma([order()]);
    const svc = new SyncReviewService(prisma as never);
    const res = await svc.resolve(BIZ, 'o-1', ['late_cash'], 'u-mgr');
    expect(res.openFlags).toEqual(['oversold', 'repriced']);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('the same flag raised again after the acknowledgement re-opens the order', async () => {
    const reviewedAt = new Date('2026-10-15T11:00:00.000Z');
    const { prisma } = makePrisma(
      [
        order({
          offlineFlags: ['overpaid_offline', 'repriced'],
          offlineReviewedFlags: ['overpaid_offline', 'repriced'],
          offlineReviewedAt: reviewedAt,
        }),
        order({
          id: 'o-2',
          offlineFlags: ['late_cash'],
          offlineReviewedFlags: ['late_cash'],
          offlineReviewedAt: reviewedAt,
        }),
      ],
      [
        // Before the acknowledgement: no effect.
        {
          resourceId: 'o-1',
          createdAt: new Date('2026-10-15T10:59:00.000Z'),
          details: { flags: ['repriced'] },
        },
        // After it: a second over-payment on o-1.
        {
          resourceId: 'o-1',
          createdAt: new Date('2026-10-15T11:30:00.000Z'),
          details: { flags: ['overpaid_offline'] },
        },
        {
          resourceId: 'o-2',
          createdAt: new Date('2026-10-15T11:30:00.000Z'),
          details: { flags: [] },
        },
      ],
    );
    const svc = new SyncReviewService(prisma as never);
    const res = await svc.list(BIZ, {}, NOW);
    expect(res.items.map((i) => [i.orderId, i.openFlags])).toEqual([
      ['o-1', ['overpaid_offline']],
    ]);
    const laterCall = prisma.auditLog.findMany.mock.calls.find(
      (c: [{ where: { createdAt?: unknown } }]) => c[0].where.createdAt,
    )!;
    expect(laterCall[0].where).toMatchObject({
      businessId: BIZ,
      createdAt: { gt: reviewedAt },
    });
  });

  it('reviewFigures keeps numbers only, bounded', () => {
    expect(reviewFigures(null)).toBeUndefined();
    expect(reviewFigures({ a: 'x' })).toBeUndefined();
    const many = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`k${i}`, i]),
    );
    expect(Object.keys(reviewFigures(many)!)).toHaveLength(12);
  });
});
