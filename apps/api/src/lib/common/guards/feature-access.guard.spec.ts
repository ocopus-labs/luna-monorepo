import {
  ConflictException,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { FeatureAccessGuard } from './feature-access.guard';
import { BUSINESS_FEATURE_KEY } from '../decorators/require-business-feature.decorator';
import { ALLOW_GRACE_WRITES_KEY } from '../decorators/allow-grace-writes.decorator';

/**
 * Builds an ExecutionContext whose reflector metadata resolves to
 * `requiredFeature`, carrying the given request.
 */
/* eslint-disable @typescript-eslint/no-unsafe-return */
function makeCtx(req: any): ExecutionContext {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({ getRequest: () => req }),
  } as any;
}
/* eslint-enable @typescript-eslint/no-unsafe-return */

function guardRequiring(
  feature: string | string[] | undefined,
  graceWrites: boolean | 'after-lapse' = false,
): FeatureAccessGuard {
  const reflector = {
    getAllAndOverride: jest.fn((key: string) =>
      key === BUSINESS_FEATURE_KEY
        ? feature
        : key === ALLOW_GRACE_WRITES_KEY
          ? graceWrites
          : undefined,
    ),
  } as unknown as Reflector;
  return new FeatureAccessGuard(reflector);
}

const inFuture = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();
const inPast = () => new Date(Date.now() - 60 * 60 * 1000).toISOString();

describe('FeatureAccessGuard', () => {
  it('passes through when the handler requires no feature', async () => {
    const guard = guardRequiring(undefined);
    const req = { businessUser: { business: { enabledFeatures: [] } } };
    await expect(guard.canActivate(makeCtx(req))).resolves.toBe(true);
  });

  it('passes through on non-business routes (no restaurant context)', async () => {
    const guard = guardRequiring('inventory');
    const req = { businessUser: { role: 'business_owner' } }; // no .restaurant
    await expect(guard.canActivate(makeCtx(req))).resolves.toBe(true);
  });

  it('allows when the required feature is enabled', async () => {
    // A FREE-tier extra: granted on every plan, so the toggle decides.
    const guard = guardRequiring('tables');
    const req = {
      method: 'GET',
      businessUser: {
        business: {
          enabledFeatures: ['pos', 'orders', 'tables'],
          featureGraceExpiresAt: null,
        },
      },
    };
    await expect(guard.canActivate(makeCtx(req))).resolves.toBe(true);
  });

  describe('coveredBy alias (RX-01: inventory covers purchasing)', () => {
    const req = (enabledFeatures: string[], tier: string) => ({
      method: 'POST',
      businessUser: {
        business: { enabledFeatures, tier, featureGraceExpiresAt: null },
      },
    });

    it('opens purchasing for a business that only has inventory on', async () => {
      const guard = guardRequiring('purchasing');
      await expect(
        guard.canActivate(makeCtx(req(['pos', 'inventory'], 'GROWTH'))),
      ).resolves.toBe(true);
    });

    it("still checks purchasing's own tier", async () => {
      const guard = guardRequiring('purchasing');
      await expect(
        guard.canActivate(makeCtx(req(['pos', 'inventory'], 'STARTER'))),
      ).rejects.toMatchObject({
        response: { code: 'FEATURE_NOT_IN_PLAN', feature: 'purchasing' },
      });
    });

    it('is FEATURE_DISABLED with neither toggle on', async () => {
      const guard = guardRequiring('purchasing');
      await expect(
        guard.canActivate(makeCtx(req(['pos'], 'GROWTH'))),
      ).rejects.toMatchObject({
        response: { code: 'FEATURE_DISABLED', feature: 'purchasing' },
      });
    });
  });

  it('403s FEATURE_DISABLED when the feature is not enabled', async () => {
    const guard = guardRequiring('inventory');
    const req = {
      method: 'GET',
      businessUser: {
        business: {
          enabledFeatures: ['pos', 'orders', 'tables'],
          featureGraceExpiresAt: null,
        },
      },
    };
    await expect(guard.canActivate(makeCtx(req))).rejects.toMatchObject({
      response: { code: 'FEATURE_DISABLED', feature: 'inventory' },
    });
    await expect(guard.canActivate(makeCtx(req))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('blocks writes during the grace period (read-only)', async () => {
    const guard = guardRequiring('inventory');
    const req = {
      method: 'POST',
      businessUser: {
        business: {
          enabledFeatures: ['inventory'],
          featureGraceExpiresAt: inFuture(),
        },
      },
    };
    await expect(guard.canActivate(makeCtx(req))).rejects.toMatchObject({
      response: { code: 'FEATURE_GRACE_READONLY', feature: 'inventory' },
    });
  });

  it('allows reads during the grace period', async () => {
    const guard = guardRequiring('inventory');
    const req = {
      method: 'GET',
      businessUser: {
        business: {
          enabledFeatures: ['inventory'],
          featureGraceExpiresAt: inFuture(),
        },
      },
    };
    await expect(guard.canActivate(makeCtx(req))).resolves.toBe(true);
  });

  it('lets an @AllowGraceWrites route write during the grace period (clock in/out)', async () => {
    const guard = guardRequiring('team', true);
    const req = {
      method: 'POST',
      businessUser: {
        business: {
          enabledFeatures: ['team'],
          featureGraceExpiresAt: inFuture(),
        },
      },
    };
    await expect(guard.canActivate(makeCtx(req))).resolves.toBe(true);
  });

  it('still refuses an @AllowGraceWrites route when the feature is off', async () => {
    const guard = guardRequiring('team', true);
    const req = {
      method: 'POST',
      businessUser: { business: { enabledFeatures: [] } },
    };
    await expect(guard.canActivate(makeCtx(req))).rejects.toMatchObject({
      response: { code: 'FEATURE_DISABLED' },
    });
  });

  it('allows writes once the grace period has expired', async () => {
    const guard = guardRequiring('tables');
    const req = {
      method: 'POST',
      businessUser: {
        business: {
          enabledFeatures: ['tables'],
          featureGraceExpiresAt: inPast(),
        },
      },
    };
    await expect(guard.canActivate(makeCtx(req))).resolves.toBe(true);
  });

  describe('any-of (several slugs)', () => {
    const req = (enabledFeatures: string[], method = 'GET') => ({
      method,
      businessUser: {
        business: { enabledFeatures, featureGraceExpiresAt: null },
      },
    });

    it('allows when any one of the slugs is enabled', async () => {
      const guard = guardRequiring(['menu', 'services']);
      await expect(
        guard.canActivate(makeCtx(req(['pos', 'services']))),
      ).resolves.toBe(true);
      await expect(guard.canActivate(makeCtx(req(['menu'])))).resolves.toBe(
        true,
      );
    });

    it('403s FEATURE_DISABLED naming the first slug when none is enabled', async () => {
      const guard = guardRequiring(['menu', 'services']);
      const err = await guard
        .canActivate(makeCtx(req(['pos'])))
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ForbiddenException);
      expect((err as ForbiddenException).getResponse()).toMatchObject({
        code: 'FEATURE_DISABLED',
        feature: 'menu',
        anyOf: ['menu', 'services'],
      });
    });

    it('treats an empty list as no requirement', async () => {
      const guard = guardRequiring([]);
      await expect(guard.canActivate(makeCtx(req([])))).resolves.toBe(true);
    });
  });
});

/**
 * A plan grants, a toggle enables (platform-admin brief §3.4, D7): the
 * business's tier (cached with the features) must reach the feature's
 * registry `minimumTier`. This replaced SubscriptionGuard/@RequireFeature.
 */
describe('FeatureAccessGuard — plan grant', () => {
  const req = (
    tier: string | undefined,
    method = 'GET',
    grace: string | null = null,
  ) => ({
    method,
    businessUser: {
      business: {
        enabledFeatures: ['pos', 'orders', 'kds', 'api'],
        featureGraceExpiresAt: grace,
        tier,
      },
    },
  });

  it('a GROWTH feature on a PRO business passes', async () => {
    await expect(
      guardRequiring('kds').canActivate(makeCtx(req('PRO', 'POST'))),
    ).resolves.toBe(true);
  });

  it('a paid feature switched on but not granted is FEATURE_NOT_IN_PLAN with the required tier', async () => {
    const err = await guardRequiring('kds')
      .canActivate(makeCtx(req('FREE', 'GET')))
      .catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(err.getResponse()).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      // Pricing v4: the kitchen display is STARTER (one screen).
      details: { feature: 'kds', requiredTier: 'STARTER' },
    });
  });

  it('an entry without a tier (written by the previous release) is treated as FREE', async () => {
    const err = await guardRequiring('api')
      .canActivate(makeCtx(req(undefined)))
      .catch((e) => e);
    expect(err.getResponse()).toMatchObject({ code: 'FEATURE_NOT_IN_PLAN' });
  });

  it('after a downgrade the feature is read-only during grace, then refused', async () => {
    const graceOpen = guardRequiring('kds');
    await expect(
      graceOpen.canActivate(makeCtx(req('FREE', 'GET', inFuture()))),
    ).resolves.toBe(true);
    const write = await graceOpen
      .canActivate(makeCtx(req('FREE', 'POST', inFuture())))
      .catch((e) => e);
    expect(write.getResponse()).toMatchObject({
      code: 'FEATURE_GRACE_READONLY',
      requiredTier: 'STARTER',
    });
    const over = await graceOpen
      .canActivate(makeCtx(req('FREE', 'GET', inPast())))
      .catch((e) => e);
    expect(over.getResponse()).toMatchObject({ code: 'FEATURE_NOT_IN_PLAN' });
  });

  it('ENTERPRISE features need ENTERPRISE', async () => {
    const err = await guardRequiring('api')
      .canActivate(makeCtx(req('PRO')))
      .catch((e) => e);
    expect(err.getResponse()).toMatchObject({
      details: { requiredTier: 'ENTERPRISE' },
    });
    await expect(
      guardRequiring('api').canActivate(makeCtx(req('ENTERPRISE'))),
    ).resolves.toBe(true);
  });

  it('any-of prefers a slug that is both on and granted', async () => {
    await expect(
      guardRequiring(['api', 'kds']).canActivate(makeCtx(req('PRO'))),
    ).resolves.toBe(true);
  });

  it('a FREE-tier feature needs no plan', async () => {
    await expect(
      guardRequiring('pos').canActivate(makeCtx(req('FREE', 'POST'))),
    ).resolves.toBe(true);
  });
});

describe('FeatureAccessGuard — plans v2 tiers and Free picks', () => {
  const req = (
    tier: string | undefined,
    enabledFeatures: string[],
    method = 'GET',
  ) => ({
    method,
    businessUser: {
      business: { enabledFeatures, featureGraceExpiresAt: null, tier },
    },
  });
  const refusal = (slug: string, r: ReturnType<typeof req>) =>
    guardRequiring(slug)
      .canActivate(makeCtx(r))
      .then(
        () => null,
        (e: ForbiddenException) => e.getResponse() as Record<string, unknown>,
      );

  it('Free grants the first two picks and refuses the third (FEATURE_NOT_IN_PLAN)', async () => {
    const on = ['pos', 'tables', 'coupons', 'expenses', 'reservations'];
    await expect(
      guardRequiring('coupons').canActivate(makeCtx(req('FREE', on, 'POST'))),
    ).resolves.toBe(true);
    await expect(
      guardRequiring('expenses').canActivate(makeCtx(req('FREE', on, 'POST'))),
    ).resolves.toBe(true);
    expect(await refusal('reservations', req('FREE', on))).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      details: { feature: 'reservations', requiredTier: 'STARTER' },
    });
  });

  it('Starter grants all three picks, QR ordering and (pricing v4) KDS and simple stock, not full loyalty', async () => {
    const on = [
      'coupons',
      'expenses',
      'reservations',
      'qr-ordering',
      'kds',
      'simple-stock',
      'loyalty',
    ];
    for (const slug of [
      'coupons',
      'expenses',
      'reservations',
      'qr-ordering',
      'kds',
      'simple-stock',
    ]) {
      await expect(
        guardRequiring(slug).canActivate(makeCtx(req('STARTER', on, 'POST'))),
      ).resolves.toBe(true);
    }
    expect(await refusal('loyalty', req('STARTER', on))).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      requiredTier: 'GROWTH',
    });
  });

  it('pricing v4: simple stock is on Free for retail only, read from the cached type', async () => {
    const state = ({ type }: { type?: string } = {}) => ({
      method: 'POST',
      businessUser: {
        business: {
          enabledFeatures: ['pos', 'inventory'],
          featureGraceExpiresAt: null,
          tier: 'FREE',
          ...(type && { type }),
        },
      },
    });
    // `inventory` covers `simple-stock`, so the old toggle opens it.
    await expect(
      guardRequiring('simple-stock').canActivate(
        makeCtx(state({ type: 'retail' })),
      ),
    ).resolves.toBe(true);
    expect(
      await refusal('simple-stock', state({ type: 'cafe' }) as never),
    ).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      requiredTier: 'STARTER',
    });
    // No type on the entry: the feature's own tier (fail closed).
    expect(await refusal('simple-stock', state() as never)).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      requiredTier: 'STARTER',
    });
    // Full inventory stays Growth even for retail.
    expect(
      await refusal('inventory', state({ type: 'retail' }) as never),
    ).toMatchObject({
      requiredTier: 'GROWTH',
    });
  });

  it('PD-31: the day close is on Free with no toggle', async () => {
    await expect(
      guardRequiring('day-close').canActivate(
        makeCtx({
          method: 'GET',
          businessUser: {
            business: {
              enabledFeatures: [],
              featureGraceExpiresAt: null,
              tier: 'FREE',
            },
          },
        }),
      ),
    ).resolves.toBe(true);
  });

  it('Growth grants inventory, loyalty, KDS and the assistant taster, not campaigns', async () => {
    const on = ['inventory', 'loyalty', 'kds', 'campaigns', 'ai-assistant'];
    // Pricing v3: the assistant is GROWTH (50 messages); the allowance limits it.
    for (const slug of ['inventory', 'loyalty', 'kds', 'ai-assistant']) {
      await expect(
        guardRequiring(slug).canActivate(makeCtx(req('GROWTH', on))),
      ).resolves.toBe(true);
    }
    expect(await refusal('campaigns', req('GROWTH', on))).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      requiredTier: 'PRO',
    });
    expect(await refusal('ai-assistant', req('STARTER', on))).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      requiredTier: 'GROWTH',
    });
  });

  it('full analytics is plan-only: no toggle, GROWTH and above', async () => {
    // Not in enabledFeatures, yet granted on GROWTH.
    await expect(
      guardRequiring('full-analytics').canActivate(makeCtx(req('GROWTH', []))),
    ).resolves.toBe(true);
    // Below GROWTH it is not "disabled" (there is no switch) but not in plan.
    expect(await refusal('full-analytics', req('STARTER', []))).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      requiredTier: 'GROWTH',
    });
    expect(await refusal('full-analytics', req('FREE', []))).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
    });
  });

  it('an open grace window never opens full analytics below Growth', async () => {
    const r = {
      method: 'GET',
      businessUser: {
        business: {
          enabledFeatures: ['pos', 'inventory'],
          featureGraceExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          tier: 'FREE',
        },
      },
    };
    expect(await refusal('full-analytics', r)).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      requiredTier: 'GROWTH',
    });
    // ...while a toggled feature the plan dropped stays readable in grace.
    await expect(
      guardRequiring('inventory').canActivate(makeCtx(r)),
    ).resolves.toBe(true);
  });

  it('a toggle is still required for a granted feature', async () => {
    expect(
      await refusal('inventory', req('ENTERPRISE', ['pos'])),
    ).toMatchObject({
      code: 'FEATURE_DISABLED',
    });
  });

  describe('per-business grants (pricing v3 §2.2)', () => {
    const req = (restaurant: Record<string, unknown>, method = 'POST') => ({
      method,
      businessUser: {
        business: {
          enabledFeatures: ['pos', 'orders', 'inventory'],
          featureGraceExpiresAt: null,
          tier: 'FREE',
          ...restaurant,
        },
      },
    });

    it('a feature grant opens a toggle the tier does not grant', async () => {
      const guard = guardRequiring('inventory');
      await expect(guard.canActivate(makeCtx(req({})))).rejects.toMatchObject({
        response: { code: 'FEATURE_NOT_IN_PLAN' },
      });
      await expect(
        guard.canActivate(makeCtx(req({ grants: ['inventory'] }))),
      ).resolves.toBe(true);
    });

    it('a tier grant opens a plan-only feature (no toggle needed)', async () => {
      const guard = guardRequiring('lan-hub');
      await expect(
        guard.canActivate(makeCtx(req({ grants: ['tier:PRO'] }))),
      ).resolves.toBe(true);
      await expect(
        guard.canActivate(makeCtx(req({ grants: ['tier:GROWTH'] }))),
      ).rejects.toMatchObject({ response: { code: 'FEATURE_NOT_IN_PLAN' } });
    });

    it('a grant for another feature opens nothing', async () => {
      const guard = guardRequiring('inventory');
      await expect(
        guard.canActivate(makeCtx(req({ grants: ['attendance'] }))),
      ).rejects.toMatchObject({ response: { code: 'FEATURE_NOT_IN_PLAN' } });
    });

    it('a grant does not switch a toggle on: FEATURE_DISABLED still applies', async () => {
      const guard = guardRequiring('kds');
      await expect(
        guard.canActivate(makeCtx(req({ grants: ['kds'] }))),
      ).rejects.toMatchObject({ response: { code: 'FEATURE_DISABLED' } });
    });
  });

  describe('pricing v3 §3.7: attendance and @AllowGraceWrites({ afterLapse })', () => {
    const lapsed = (grace: string | null) => ({
      method: 'POST',
      businessUser: {
        business: {
          tier: 'STARTER',
          grants: [],
          enabledFeatures: ['team'],
          featureGraceExpiresAt: grace,
        },
      },
    });

    it('clock-out (after-lapse) finishes while the grace window is open, even plan-only', async () => {
      const guard = guardRequiring('attendance', 'after-lapse');
      await expect(
        guard.canActivate(makeCtx(lapsed(inFuture()))),
      ).resolves.toBe(true);
    });

    it('clock-out is refused FEATURE_NOT_IN_PLAN once the window has closed', async () => {
      const guard = guardRequiring('attendance', 'after-lapse');
      await expect(
        guard.canActivate(makeCtx(lapsed(inPast()))),
      ).rejects.toMatchObject({
        response: { code: 'FEATURE_NOT_IN_PLAN', requiredTier: 'GROWTH' },
      });
    });

    it('clock-in (plain grace writes) is refused below GROWTH, grace or not', async () => {
      const guard = guardRequiring('attendance', true);
      await expect(
        guard.canActivate(makeCtx(lapsed(inFuture()))),
      ).rejects.toMatchObject({
        response: { code: 'FEATURE_NOT_IN_PLAN' },
      });
    });

    it('a grandfather grant keeps clocking open on Starter', async () => {
      const guard = guardRequiring('attendance', true);
      const req = lapsed(null);
      req.businessUser.business.grants = ['attendance'] as never;
      await expect(guard.canActivate(makeCtx(req))).resolves.toBe(true);
    });

    it('a planDecides toggle below its tier: reads pass in grace, writes are read-only', async () => {
      const req = {
        method: 'GET',
        businessUser: {
          business: {
            tier: 'FREE',
            grants: [],
            enabledFeatures: ['reviews'],
            featureGraceExpiresAt: inFuture(),
          },
        },
      };
      await expect(
        guardRequiring('reviews').canActivate(makeCtx(req)),
      ).resolves.toBe(true);
      await expect(
        guardRequiring('reviews').canActivate(
          makeCtx({ ...req, method: 'POST' }),
        ),
      ).rejects.toMatchObject({ response: { code: 'FEATURE_GRACE_READONLY' } });
    });
  });
});

describe('FeatureAccessGuard — warehouse (RX-08)', () => {
  const req = (kind: string, method: string, path: string) => ({
    method,
    route: { path },
    businessUser: {
      business: {
        businessKind: kind,
        enabledFeatures: ['analytics', 'menu', 'inventory'],
        tier: 'ENTERPRISE',
        featureGraceExpiresAt: null,
      },
    },
  });

  it.each([
    ['POST', '/api/v1/business/:businessId/orders'],
    ['PATCH', '/api/v1/business/:businessId/orders/:id/status'],
    ['POST', '/api/v1/business/:businessId/payments'],
    ['POST', '/api/v1/business/:businessId/cash-drawer/open'],
    ['POST', '/api/v1/business/:businessId/returns'],
    ['POST', '/api/v1/business/:businessId/customers'],
  ])('refuses %s %s with 409 WAREHOUSE_NO_SALES', async (method, path) => {
    const guard = guardRequiring(undefined);
    const err = await guard
      .canActivate(makeCtx(req('warehouse', method, path)))
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({ code: 'WAREHOUSE_NO_SALES' });
  });

  it('lets a warehouse read those routes (an empty list, never an error)', async () => {
    const guard = guardRequiring(undefined);
    await expect(
      guard.canActivate(
        makeCtx(
          req('warehouse', 'GET', '/api/v1/business/:businessId/orders/counts'),
        ),
      ),
    ).resolves.toBe(true);
  });

  it('lets a warehouse write stock', async () => {
    const guard = guardRequiring('inventory');
    await expect(
      guard.canActivate(
        makeCtx(
          req(
            'warehouse',
            'POST',
            '/api/v1/business/:businessId/inventory/adjust',
          ),
        ),
      ),
    ).resolves.toBe(true);
  });

  it('a store (or an entry without a kind) still sells', async () => {
    const guard = guardRequiring(undefined);
    await expect(
      guard.canActivate(
        makeCtx(req('store', 'POST', '/api/v1/business/:businessId/orders')),
      ),
    ).resolves.toBe(true);
    const old = req('store', 'POST', '/api/v1/business/:businessId/orders');
    delete (old.businessUser.business as { businessKind?: string })
      .businessKind;
    await expect(guard.canActivate(makeCtx(old))).resolves.toBe(true);
  });

  it('a warehouse with a stray pos toggle still has no pos route', async () => {
    // The toggle can't be set through the API (planEnable refuses it); the
    // route stays closed by the store-only check where it is ungated.
    const guard = guardRequiring(undefined);
    const r = req('warehouse', 'POST', '/api/v1/business/:businessId/orders');
    r.businessUser.business.enabledFeatures.push('pos');
    await expect(guard.canActivate(makeCtx(r))).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});
