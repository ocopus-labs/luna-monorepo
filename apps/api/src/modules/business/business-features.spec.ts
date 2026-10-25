// `business.service.ts` imports `src/lib/common`, whose decorator barrel
// re-exports ESM-only Better Auth packages ts-jest cannot load (see
// business.service.spec.ts). The decorators are unreachable from these paths.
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

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  FREE_PICK_SLUGS,
  getDependents,
  getFeatureTypeConfig,
  getFeatureBySlug,
} from '@ocopus/domain';
import { BusinessService } from './business.service';

/**
 * Feature toggles (PRD 16 §5.13, BE-SET-07).
 *
 * Contracts: every toggle writes inside a transaction after taking the
 * business row lock (two owners toggling at once used to drop one change),
 * every change is audit-logged through `tx`, every refusal is coded, and a
 * swap is atomic: on a full FREE plan, disabling A frees the slot for B, and
 * a failed enable leaves A on.
 */

const LOCK_SQL = 'SELECT id FROM "businesses" WHERE id = $1 FOR UPDATE';
const CORE = getFeatureTypeConfig('restaurant').coreFeatures;
const FREE_SLOTS = getFeatureTypeConfig('restaurant').freeExtraSlots;

const makeMocks = (
  enabledFeatures: string[],
  opts: { plan?: string; type?: string; kind?: string } = {},
) => {
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    business: {
      findUnique: jest.fn().mockResolvedValue({
        enabledFeatures,
        type: opts.type ?? 'restaurant',
        businessKind: opts.kind ?? 'store',
        slug: 'acme',
      }),
      update: jest.fn().mockResolvedValue({}),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    campaign: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
  };
  const prisma = {
    business: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    // The business's own live row (per-business billing, resolveEntitlement).
    subscription: {
      findMany: jest.fn().mockResolvedValue(
        opts.plan
          ? [
              {
                id: 's-1',
                status: 'active',
                source: opts.plan === 'free' ? 'free' : 'dodo',
                dodoSubscriptionId: opts.plan === 'free' ? null : 'sub_1',
                cancelAtPeriodEnd: false,
                plan: {
                  id: `p-${opts.plan}`,
                  slug: opts.plan,
                  displayName: opts.plan,
                  maxTeamMembers: -1,
                  maxOrdersPerMonth: -1,
                },
                pendingPlan: null,
              },
            ]
          : [],
      ),
    },
    subscriptionPlan: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const cache = {
    get: jest.fn().mockResolvedValue(undefined),
    set: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockResolvedValue(undefined),
  };
  const service = new BusinessService(
    prisma as any,
    {} as any,
    {} as any,
    { create: jest.fn() } as any,
    cache as any,
  );
  return { service, prisma, tx };
};

/** The lock was taken before the read, and both ran on `tx`. */
const expectLockedRead = (tx: ReturnType<typeof makeMocks>['tx']) => {
  expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(LOCK_SQL, 'biz-1');
  expect(tx.$queryRawUnsafe.mock.invocationCallOrder[0]).toBeLessThan(
    tx.business.findUnique.mock.invocationCallOrder[0],
  );
};

const writtenFeatures = (tx: ReturnType<typeof makeMocks>['tx']) => {
  expect(tx.business.update).toHaveBeenCalledTimes(1);
  const call = tx.business.update.mock.calls[0][0];
  expect(call.where).toEqual({ id: 'biz-1' });
  return call.data.enabledFeatures as string[];
};

const codeOf = async (p: Promise<unknown>) => {
  const err = await p.then(
    () => {
      throw new Error('expected a refusal');
    },
    (e) => e,
  );
  return {
    err,
    body: (err as BadRequestException).getResponse() as Record<string, any>,
  };
};

const expectNothingWritten = (
  m: Pick<ReturnType<typeof makeMocks>, 'tx' | 'prisma'>,
) => {
  expect(m.tx.business.update).not.toHaveBeenCalled();
  expect(m.tx.auditLog.create).not.toHaveBeenCalled();
  expect(m.prisma.business.update).not.toHaveBeenCalled();
};

// Pick features from the real registry so the test tracks it.
const PARENT = 'tables';
const DEPENDENTS = getDependents(PARENT);
// The Free plan's module picks (plans v2): the only slot-limited extras.
// Independent ones first; `reservations` (needs `tables`) comes last, so the
// slot tests keep `tables` on (FREE-tier extras don't use a slot).
const EXTRAS = [...FREE_PICK_SLUGS]
  .filter((f) =>
    getFeatureTypeConfig('restaurant').availableFeatures.includes(f),
  )
  .sort(
    (a, b) =>
      (getFeatureBySlug(a)?.dependsOn?.length ?? 0) -
      (getFeatureBySlug(b)?.dependsOn?.length ?? 0),
  );

describe('registry assumptions', () => {
  it('has a restaurant feature with enabled-able dependents and enough independent extras', () => {
    expect(DEPENDENTS.length).toBeGreaterThan(0);
    expect(EXTRAS.length).toBeGreaterThan(FREE_SLOTS);
  });
});

describe('BusinessService.enableFeature', () => {
  it('writes inside the transaction after the row lock and audit-logs through tx', async () => {
    const m = makeMocks([...CORE]);
    const res = await m.service.enableFeature('biz-1', 'u-1', EXTRAS[0]);

    expect(m.prisma.$transaction).toHaveBeenCalledTimes(1);
    expectLockedRead(m.tx);
    expect(writtenFeatures(m.tx)).toEqual([...CORE, EXTRAS[0]]);
    expect(m.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: 'biz-1',
        userId: 'u-1',
        action: 'business.feature_enabled',
        details: { feature: EXTRAS[0], enabled: [EXTRAS[0]] },
      }),
    });
    expect(m.prisma.business.update).not.toHaveBeenCalled();
    expect(res.enabled).toEqual([EXTRAS[0]]);
    expect(res.disabled).toEqual([]);
    expect(res.enabledFeatures).toEqual([...CORE, EXTRAS[0]]);
  });

  it('turns on missing dependencies with the feature', async () => {
    const child = DEPENDENTS[0];
    const m = makeMocks([...CORE]);
    const res = await m.service.enableFeature('biz-1', 'u-1', child);
    expect(res.enabled).toEqual([child, PARENT]);
    expect(writtenFeatures(m.tx)).toEqual([...CORE, child, PARENT]);
  });

  it('refuses an unknown slug with FEATURE_UNKNOWN', async () => {
    const m = makeMocks([...CORE]);
    const { err, body } = await codeOf(
      m.service.enableFeature('biz-1', 'u-1', 'teleportation'),
    );
    expect(err).toBeInstanceOf(BadRequestException);
    expect(body.code).toBe('FEATURE_UNKNOWN');
    expectNothingWritten(m);
  });

  it('refuses an already-enabled feature with FEATURE_ALREADY_ENABLED', async () => {
    const m = makeMocks([...CORE, EXTRAS[0]]);
    const { body } = await codeOf(
      m.service.enableFeature('biz-1', 'u-1', EXTRAS[0]),
    );
    expect(body.code).toBe('FEATURE_ALREADY_ENABLED');
    expectNothingWritten(m);
  });

  it('refuses a feature the business type does not offer with FEATURE_UNAVAILABLE_FOR_TYPE', async () => {
    const offered = [
      ...CORE,
      ...getFeatureTypeConfig('restaurant').availableFeatures,
    ];
    expect(offered).not.toContain('appointments');
    const m = makeMocks([...CORE]);
    const { body } = await codeOf(
      m.service.enableFeature('biz-1', 'u-1', 'appointments'),
    );
    expect(body).toMatchObject({
      code: 'FEATURE_UNAVAILABLE_FOR_TYPE',
      details: { feature: 'appointments', businessType: 'restaurant' },
    });
    expectNothingWritten(m);
  });

  it('refuses past the FREE extra-slot limit with 403 FEATURE_SLOTS_EXHAUSTED', async () => {
    const full = EXTRAS.slice(0, FREE_SLOTS);
    const m = makeMocks([...CORE, PARENT, ...full]);
    const { err, body } = await codeOf(
      m.service.enableFeature('biz-1', 'u-1', EXTRAS[FREE_SLOTS]),
    );
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(body.code).toBe('FEATURE_SLOTS_EXHAUSTED');
    expectNothingWritten(m);
  });
});

describe('BusinessService.disableFeature', () => {
  it('cascades to enabled dependents, under the lock, audit-logged through tx', async () => {
    const enabled = [...CORE, PARENT, ...DEPENDENTS, EXTRAS[0]];
    const m = makeMocks(enabled);
    const res = await m.service.disableFeature('biz-1', 'u-1', PARENT);

    expectLockedRead(m.tx);
    expect(res.disabled).toEqual([PARENT, ...DEPENDENTS]);
    expect(res.enabled).toEqual([]);
    expect(writtenFeatures(m.tx)).toEqual([...CORE, EXTRAS[0]]);
    expect(m.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: 'biz-1',
        action: 'business.feature_disabled',
        details: { feature: PARENT, disabled: [PARENT, ...DEPENDENTS] },
      }),
    });
    expect(m.prisma.business.update).not.toHaveBeenCalled();
  });

  it('only cascades to dependents that are actually on', async () => {
    const m = makeMocks([...CORE, PARENT]);
    const res = await m.service.disableFeature('biz-1', 'u-1', PARENT);
    expect(res.disabled).toEqual([PARENT]);
  });

  it('turning campaigns off pauses scheduled/sending campaigns in the same transaction (D17)', async () => {
    const m = makeMocks([...CORE, 'campaigns']);
    await m.service.disableFeature('biz-1', 'u-1', 'campaigns');
    expect(m.tx.campaign.updateMany).toHaveBeenCalledWith({
      where: {
        businessId: 'biz-1',
        status: { in: ['scheduled', 'sending', 'paused'] },
      },
      data: {
        status: 'paused',
        pausedReason: 'FEATURE_DISABLED',
        resumeAt: null,
      },
    });
  });

  it('turning another feature off leaves campaigns alone', async () => {
    const m = makeMocks([...CORE, PARENT]);
    await m.service.disableFeature('biz-1', 'u-1', PARENT);
    expect(m.tx.campaign.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a core feature with FEATURE_CORE', async () => {
    const m = makeMocks([...CORE]);
    const { body } = await codeOf(
      m.service.disableFeature('biz-1', 'u-1', CORE[0]),
    );
    expect(body.code).toBe('FEATURE_CORE');
    expectNothingWritten(m);
  });

  it('refuses a feature that is off with FEATURE_NOT_ENABLED', async () => {
    const m = makeMocks([...CORE]);
    const { body } = await codeOf(
      m.service.disableFeature('biz-1', 'u-1', EXTRAS[0]),
    );
    expect(body.code).toBe('FEATURE_NOT_ENABLED');
    expectNothingWritten(m);
  });

  it('refuses an unknown slug with FEATURE_UNKNOWN', async () => {
    const m = makeMocks([...CORE]);
    const { body } = await codeOf(
      m.service.disableFeature('biz-1', 'u-1', 'teleportation'),
    );
    expect(body.code).toBe('FEATURE_UNKNOWN');
    expectNothingWritten(m);
  });
});

describe('BusinessService.swapFeatures', () => {
  const full = EXTRAS.slice(0, FREE_SLOTS);
  const incoming = EXTRAS[FREE_SLOTS];

  it('on a full FREE plan, disabling A frees the slot for B (where enable alone 403s)', async () => {
    const alone = makeMocks([...CORE, PARENT, ...full]);
    const { body } = await codeOf(
      alone.service.enableFeature('biz-1', 'u-1', incoming),
    );
    expect(body.code).toBe('FEATURE_SLOTS_EXHAUSTED');

    const m = makeMocks([...CORE, PARENT, ...full]);
    const res = await m.service.swapFeatures('biz-1', 'u-1', full[0], incoming);

    expect(m.prisma.$transaction).toHaveBeenCalledTimes(1);
    expectLockedRead(m.tx);
    expect(writtenFeatures(m.tx)).toEqual([
      ...CORE,
      PARENT,
      ...full.slice(1),
      incoming,
    ]);
    expect(m.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: 'biz-1',
        action: 'business.feature_swapped',
        details: { disabled: [full[0]], enabled: [incoming] },
      }),
    });
    expect(res.enabled).toEqual([incoming]);
    expect(res.disabled).toEqual([full[0]]);
  });

  it('refuses the same slug on both sides with FEATURE_SWAP_INVALID same_feature, before any read', async () => {
    const m = makeMocks([...CORE, PARENT, ...full]);
    const { body } = await codeOf(
      m.service.swapFeatures('biz-1', 'u-1', full[0], full[0]),
    );
    expect(body).toMatchObject({
      code: 'FEATURE_SWAP_INVALID',
      details: { reason: 'same_feature' },
    });
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
    expectNothingWritten(m);
  });

  it.each([
    ['disabling', () => [CORE[0], EXTRAS[FREE_SLOTS]]],
    ['enabling', () => [EXTRAS[0], CORE[0]]],
  ])(
    'refuses a core feature (%s side) with FEATURE_SWAP_INVALID core_feature',
    async (_side, pair) => {
      const [off, on] = pair();
      const m = makeMocks([...CORE, PARENT, ...full]);
      const { body } = await codeOf(
        m.service.swapFeatures('biz-1', 'u-1', off, on),
      );
      expect(body).toMatchObject({
        code: 'FEATURE_SWAP_INVALID',
        details: { reason: 'core_feature' },
      });
      expectNothingWritten(m);
    },
  );

  it('a failed enable inside the swap writes nothing (A stays on)', async () => {
    // A PRO feature on a FREE plan: the disable half succeeds in memory, the
    // enable half refuses, and the whole swap must leave no write behind.
    const proFeature = getFeatureTypeConfig(
      'restaurant',
    ).availableFeatures.find((f) => getFeatureBySlug(f)?.minimumTier === 'PRO');
    expect(proFeature).toBeDefined();
    const m = makeMocks([...CORE, PARENT, ...full]);
    const { err, body } = await codeOf(
      m.service.swapFeatures('biz-1', 'u-1', full[0], proFeature),
    );
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(body.code).toBe('PLAN_FEATURE_REQUIRED');
    expectNothingWritten(m);
  });

  it('a swap whose enable is unavailable for the type writes nothing', async () => {
    const m = makeMocks([...CORE, PARENT, ...full]);
    const { body } = await codeOf(
      m.service.swapFeatures('biz-1', 'u-1', full[0], 'appointments'),
    );
    expect(body.code).toBe('FEATURE_UNAVAILABLE_FOR_TYPE');
    expectNothingWritten(m);
  });

  it('refuses to enable a feature whose dependency the swap turns off', async () => {
    const child = DEPENDENTS[0];
    const m = makeMocks([...CORE, PARENT]);
    const { body } = await codeOf(
      m.service.swapFeatures('biz-1', 'u-1', PARENT, child),
    );
    expect(body).toMatchObject({
      code: 'FEATURE_SWAP_INVALID',
      details: { reason: 'dependency_removed' },
    });
    expectNothingWritten(m);
  });
});

describe('plans v2: the Free plan’s two module picks', () => {
  it('Free-tier extras (tables, menu, team) never use a pick', async () => {
    const m = makeMocks([...CORE, 'tables', 'menu', 'coupons', 'expenses']);
    const res = await m.service.enableFeature('biz-1', 'u-1', 'team');
    expect(res.enabled).toEqual(['team']);
  });

  it('a third pick on Free is FEATURE_SLOTS_EXHAUSTED with the pick count', async () => {
    const m = makeMocks([...CORE, 'tables', 'coupons', 'expenses']);
    const { err, body } = await codeOf(
      m.service.enableFeature('biz-1', 'u-1', 'reservations'),
    );
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(body).toMatchObject({
      code: 'FEATURE_SLOTS_EXHAUSTED',
      details: { needed: 3, available: 2 },
    });
    expectNothingWritten(m);
  });

  it('a Starter-only feature that is not a pick is refused on Free', async () => {
    const m = makeMocks([...CORE, 'tables']);
    const { body } = await codeOf(
      m.service.enableFeature('biz-1', 'u-1', 'qr-ordering'),
    );
    expect(body).toMatchObject({
      code: 'PLAN_FEATURE_REQUIRED',
      details: { feature: 'qr-ordering', minimumTier: 'STARTER' },
    });
    expectNothingWritten(m);
  });

  it('a paid plan has no slot limit', async () => {
    const m = makeMocks([...CORE, 'tables', 'coupons', 'expenses'], {
      plan: 'starter',
    });
    const res = await m.service.enableFeature('biz-1', 'u-1', 'reservations');
    expect(res.enabled).toEqual(['reservations']);
  });

  it('getFeatures reports picks used and remaining on Free', async () => {
    const m = makeMocks([]);
    m.prisma.business.findFirst.mockResolvedValue({
      enabledFeatures: [...CORE, 'tables', 'menu', 'coupons'],
      type: 'restaurant',
      featureGraceExpiresAt: null,
    });
    const res = await m.service.getFeatures('biz-1');
    expect(res).toMatchObject({
      tier: 'FREE',
      extraSlots: 2,
      extraSlotsUsed: 1,
      extraSlotsRemaining: 1,
    });
    const coupons = res.availableFeatures.find((f) => f.slug === 'coupons');
    expect(coupons).toMatchObject({ minimumTier: 'STARTER', freePick: true });
    // Not offered on Free at all: needs Starter and is not a pick.
    expect(res.availableFeatures.map((f) => f.slug)).not.toContain(
      'qr-ordering',
    );
  });
});

/**
 * Pricing v3 P1: online ordering and reviews are default extras for a
 * restaurant although they are STARTER (`planDecides`). On Free they sit
 * switched on without using a pick slot, and nothing about the existing
 * toggles changes.
 */
describe('pricing v3 default-on guest channels', () => {
  const FREE_RESTAURANT = [
    ...CORE,
    'tables',
    'menu',
    'online-ordering',
    'reviews',
  ];

  it('a new restaurant starts with them on', () => {
    expect(getFeatureTypeConfig('restaurant').defaultExtras).toEqual(
      expect.arrayContaining(['online-ordering', 'reviews']),
    );
  });

  it('they use no Free pick slot: two picks still fit', async () => {
    const m = makeMocks([...FREE_RESTAURANT, 'coupons'], { plan: 'free' });
    await m.service.enableFeature('biz-1', 'u-1', 'expenses');
    expect(writtenFeatures(m.tx)).toEqual([
      ...FREE_RESTAURANT,
      'coupons',
      'expenses',
    ]);
  });

  it('Free may switch one off, but not back on (STARTER)', async () => {
    const off = makeMocks(FREE_RESTAURANT, { plan: 'free' });
    await off.service.disableFeature('biz-1', 'u-1', 'online-ordering');
    expect(writtenFeatures(off.tx)).not.toContain('online-ordering');

    const on = makeMocks(
      FREE_RESTAURANT.filter((s) => s !== 'online-ordering'),
      { plan: 'free' },
    );
    const { err, body } = await codeOf(
      on.service.enableFeature('biz-1', 'u-1', 'online-ordering'),
    );
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(body).toMatchObject({
      code: 'PLAN_FEATURE_REQUIRED',
      details: { feature: 'online-ordering', minimumTier: 'STARTER' },
    });
    expectNothingWritten(on);
  });

  it('Starter switches online bookings on with its reservations dependency', async () => {
    const m = makeMocks([...CORE, 'tables', 'menu'], { plan: 'starter' });
    await m.service.enableFeature('biz-1', 'u-1', 'online-bookings');
    expect(writtenFeatures(m.tx)).toEqual([
      ...CORE,
      'tables',
      'menu',
      'online-bookings',
      'reservations',
    ]);
  });

  it('a plan-only slug can never be switched on', async () => {
    const m = makeMocks([...CORE], { plan: 'enterprise' });
    const { body } = await codeOf(
      m.service.enableFeature('biz-1', 'u-1', 'white-label'),
    );
    expect(body.code).toBe('FEATURE_UNAVAILABLE_FOR_TYPE');
    expectNothingWritten(m);
  });
});

describe('warehouse feature set (RX-08)', () => {
  const WAREHOUSE_CORE = getFeatureTypeConfig(
    'retail',
    'warehouse',
  ).coreFeatures;

  it.each(['pos', 'loyalty', 'coupons', 'campaigns'])(
    'refuses %s at a warehouse even on Enterprise',
    async (slug) => {
      const m = makeMocks([...WAREHOUSE_CORE, 'menu', 'inventory'], {
        plan: 'enterprise',
        type: 'retail',
        kind: 'warehouse',
      });
      const { err, body } = await codeOf(
        m.service.enableFeature('biz-1', 'u-1', slug),
      );
      expect(err).toBeInstanceOf(BadRequestException);
      expect(body.code).toBe('FEATURE_UNAVAILABLE_FOR_TYPE');
      expectNothingWritten(m);
    },
  );

  it('switches on a warehouse feature (expenses)', async () => {
    const m = makeMocks([...WAREHOUSE_CORE, 'menu', 'inventory'], {
      plan: 'enterprise',
      type: 'retail',
      kind: 'warehouse',
    });
    await m.service.enableFeature('biz-1', 'u-1', 'expenses');
    expect(writtenFeatures(m.tx)).toEqual([
      ...WAREHOUSE_CORE,
      'menu',
      'inventory',
      'expenses',
    ]);
  });

  it('the same slug is still offered at a retail store', async () => {
    const m = makeMocks([...getFeatureTypeConfig('retail').coreFeatures], {
      plan: 'enterprise',
      type: 'retail',
    });
    await m.service.enableFeature('biz-1', 'u-1', 'loyalty');
    expect(writtenFeatures(m.tx)).toContain('loyalty');
  });
});
