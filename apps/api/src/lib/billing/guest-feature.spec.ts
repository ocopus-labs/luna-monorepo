import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ERROR_CODES } from '@ocopus/domain';
import {
  GUEST_FEATURE_REFUSALS,
  assertBusinessFeatureGranted,
  assertStaffPlanFeature,
  businessFeatureGranted,
  businessInFeatureGrace,
  guestFeatureRefusal,
  loadGuestFeatureState,
  storefrontPlanOf,
  type GuestFeatureSlug,
} from './guest-feature';
import { freeGuestAccess, grantedGuestAccess } from './guest-feature.testing';

const NOW = new Date('2026-10-24T10:00:00Z');
const LATER = new Date('2026-10-30T10:00:00Z');
const EARLIER = new Date('2026-10-20T10:00:00Z');
const SLUGS = Object.keys(GUEST_FEATURE_REFUSALS) as GuestFeatureSlug[];

const caught = (fn: () => void): unknown => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return null;
};
const bodyOf = (e: unknown) =>
  (e as ConflictException).getResponse() as { code: string; message: string };

describe('businessFeatureGranted (pricing v3 §0: a plan grants, a toggle enables)', () => {
  it('needs the plan and the toggle for a toggle feature', () => {
    const starter = freeGuestAccess({ tier: 'STARTER' });
    expect(businessFeatureGranted(starter, 'online-ordering')).toBe(true);
    expect(businessFeatureGranted(freeGuestAccess(), 'online-ordering')).toBe(
      false,
    );
    expect(
      businessFeatureGranted(
        { ...starter, enabledFeatures: ['menu'] },
        'online-ordering',
      ),
    ).toBe(false);
  });

  it('a feature grant or a tier grant covers the plan; the toggle still counts', () => {
    expect(
      businessFeatureGranted(
        freeGuestAccess({ grants: ['online-ordering'] }),
        'online-ordering',
      ),
    ).toBe(true);
    expect(
      businessFeatureGranted(
        freeGuestAccess({ grants: ['tier:PRO'] }),
        'lan-hub',
      ),
    ).toBe(true);
    expect(
      businessFeatureGranted(
        freeGuestAccess({ grants: ['online-ordering'], enabledFeatures: [] }),
        'online-ordering',
      ),
    ).toBe(false);
  });

  it('a plan-only feature needs no toggle', () => {
    expect(
      businessFeatureGranted(
        freeGuestAccess({ tier: 'PRO', enabledFeatures: [] }),
        'lan-hub',
      ),
    ).toBe(true);
    expect(
      businessFeatureGranted(freeGuestAccess({ tier: 'GROWTH' }), 'lan-hub'),
    ).toBe(false);
  });

  it('fails closed: no state, no tier, unknown slug', () => {
    expect(businessFeatureGranted(null, 'reviews')).toBe(false);
    expect(
      businessFeatureGranted(
        { enabledFeatures: ['reviews'], featureGraceExpiresAt: null },
        'reviews',
      ),
    ).toBe(false);
    expect(
      businessFeatureGranted(grantedGuestAccess(), 'no-such-feature'),
    ).toBe(false);
  });
});

describe('assertBusinessFeatureGranted (guest paths)', () => {
  it.each(SLUGS)(
    '%s: a guest-safe code in ERROR_CODES, never plan language',
    (slug) => {
      const e = caught(() =>
        assertBusinessFeatureGranted(freeGuestAccess(), slug),
      );
      const r = GUEST_FEATURE_REFUSALS[slug];
      expect(e).toBeInstanceOf(
        r.status === 404 ? NotFoundException : ConflictException,
      );
      const body = bodyOf(e);
      expect(body.code).toBe(r.code);
      expect(ERROR_CODES).toHaveProperty(body.code);
      expect(
        ERROR_CODES[body.code as keyof typeof ERROR_CODES].httpStatus,
      ).toBe(r.status);
      expect(JSON.stringify(body)).not.toMatch(
        /FEATURE_NOT_IN_PLAN|plan|tier|upgrade|starter|pro\b/i,
      );
    },
  );

  it('passes when granted', () => {
    for (const slug of SLUGS)
      expect(() =>
        assertBusinessFeatureGranted(grantedGuestAccess(), slug),
      ).not.toThrow();
  });

  it('grace: refused by default (a new order or booking is a write)', () => {
    const lapsed = freeGuestAccess({ featureGraceExpiresAt: LATER });
    expect(() =>
      assertBusinessFeatureGranted(lapsed, 'online-ordering', { now: NOW }),
    ).toThrow(ConflictException);
  });

  it('grace: allowDuringGrace lets reads through while the window is open and the toggle is on', () => {
    const lapsed = freeGuestAccess({ featureGraceExpiresAt: LATER });
    expect(() =>
      assertBusinessFeatureGranted(lapsed, 'online-ordering', {
        allowDuringGrace: true,
        now: NOW,
      }),
    ).not.toThrow();
    // Window closed.
    expect(() =>
      assertBusinessFeatureGranted(
        { ...lapsed, featureGraceExpiresAt: EARLIER },
        'online-ordering',
        { allowDuringGrace: true, now: NOW },
      ),
    ).toThrow(ConflictException);
    // Toggle off.
    expect(() =>
      assertBusinessFeatureGranted(
        { ...lapsed, enabledFeatures: [] },
        'online-ordering',
        { allowDuringGrace: true, now: NOW },
      ),
    ).toThrow(ConflictException);
  });

  it('businessInFeatureGrace reads the window', () => {
    expect(businessInFeatureGrace({ featureGraceExpiresAt: LATER }, NOW)).toBe(
      true,
    );
    expect(
      businessInFeatureGrace(
        { featureGraceExpiresAt: EARLIER.toISOString() },
        NOW,
      ),
    ).toBe(false);
    expect(businessInFeatureGrace(null, NOW)).toBe(false);
  });

  it('guestFeatureRefusal builds the same body', () => {
    expect(bodyOf(guestFeatureRefusal('online-bookings')).code).toBe(
      'ONLINE_BOOKINGS_UNAVAILABLE',
    );
  });
});

describe('storefrontPlanOf (§3.5–3.6)', () => {
  it('themes at STARTER, the mark switch at PRO, grants included', () => {
    expect(storefrontPlanOf(freeGuestAccess())).toEqual({
      themes: false,
      poweredByRemovable: false,
    });
    expect(storefrontPlanOf(freeGuestAccess({ tier: 'STARTER' }))).toEqual({
      themes: true,
      poweredByRemovable: false,
    });
    expect(storefrontPlanOf(freeGuestAccess({ tier: 'PRO' }))).toEqual({
      themes: true,
      poweredByRemovable: true,
    });
    expect(
      storefrontPlanOf(freeGuestAccess({ grants: ['guest-page-themes'] }))
        .themes,
    ).toBe(true);
    expect(storefrontPlanOf(null)).toEqual({
      themes: false,
      poweredByRemovable: false,
    });
  });
});

describe('assertStaffPlanFeature', () => {
  it('throws the guard-shaped FEATURE_NOT_IN_PLAN with extra details', () => {
    const e = caught(() =>
      assertStaffPlanFeature(
        freeGuestAccess({ tier: 'GROWTH' }),
        'accounting-integrations',
        {
          provider: 'tally',
        },
      ),
    );
    expect(e).toBeInstanceOf(ForbiddenException);
    expect((e as ForbiddenException).getResponse()).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      feature: 'accounting-integrations',
      requiredTier: 'PRO',
      details: {
        feature: 'accounting-integrations',
        requiredTier: 'PRO',
        provider: 'tally',
      },
    });
    expect(() =>
      assertStaffPlanFeature(
        freeGuestAccess({ tier: 'PRO' }),
        'accounting-integrations',
      ),
    ).not.toThrow();
  });
});

describe('loadGuestFeatureState', () => {
  it('reads the cached biz-features entry when present (no database read)', async () => {
    const state = { ...grantedGuestAccess(), status: 'active' };
    const cache = {
      get: jest.fn(() => Promise.resolve(state)),
      set: jest.fn(),
    };
    const prisma = { restaurant: { findUnique: jest.fn() } };
    await expect(
      loadGuestFeatureState(cache as never, prisma as never, 'r-1'),
    ).resolves.toBe(state);
    expect(cache.get).toHaveBeenCalledWith('biz-features:v3:r-1');
    expect(prisma.restaurant.findUnique).not.toHaveBeenCalled();
  });

  it('without a cache resolves from the database, keyed on the business id', async () => {
    const prisma = {
      restaurant: {
        findUnique: jest.fn(() =>
          Promise.resolve({
            enabledFeatures: ['online-ordering'],
            featureGraceExpiresAt: null,
            status: 'active',
            closingPurgeAfter: null,
            piiErasedAt: null,
            type: 'restaurant',
          }),
        ),
      },
      subscription: { findMany: jest.fn(() => Promise.resolve([])) },
      subscriptionPlan: {
        findUnique: jest.fn(() => Promise.resolve(null)),
        findFirst: jest.fn(() => Promise.resolve(null)),
      },
      businessFeatureGrant: {
        findMany: jest.fn(() =>
          Promise.resolve([{ slug: 'online-ordering', expiresAt: null }]),
        ),
      },
    };
    const state = await loadGuestFeatureState(
      undefined,
      prisma as never,
      'r-1',
    );
    expect(state).toMatchObject({ tier: 'FREE', grants: ['online-ordering'] });
    expect(businessFeatureGranted(state, 'online-ordering')).toBe(true);
    expect(prisma.restaurant.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'r-1' } }),
    );
    expect(prisma.subscription.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ restaurantId: 'r-1' }),
      }),
    );
  });

  it('a cache that throws reads as a miss and never fails the gate', async () => {
    const cache = {
      get: jest.fn(() => Promise.reject(new Error('redis down'))),
      set: jest.fn(() => Promise.reject(new Error('redis down'))),
    };
    const prisma = {
      restaurant: {
        findUnique: jest.fn(() =>
          Promise.resolve({
            enabledFeatures: [],
            featureGraceExpiresAt: null,
            status: 'active',
            closingPurgeAfter: null,
            piiErasedAt: null,
            type: 'cafe',
          }),
        ),
      },
      subscription: { findMany: jest.fn(() => Promise.resolve([])) },
      subscriptionPlan: {
        findUnique: jest.fn(() => Promise.resolve(null)),
        findFirst: jest.fn(() => Promise.resolve(null)),
      },
      businessFeatureGrant: { findMany: jest.fn(() => Promise.resolve([])) },
    };
    await expect(
      loadGuestFeatureState(cache as never, prisma as never, 'r-1'),
    ).resolves.toMatchObject({ tier: 'FREE', status: 'active' });
  });
});
