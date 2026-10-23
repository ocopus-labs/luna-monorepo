import { describe, expect, it } from 'vitest';
import {
  LAUNCH_CONFIG,
  NAV_ITEMS,
  ROUTE_CAPABILITIES,
  bottomNavItems,
  can,
  resolveNav,
  resolveRoute,
  type CapabilityContext,
} from '../src';

const base: CapabilityContext = {
  role: 'staff',
  businessType: 'restaurant',
  businessStatus: 'active',
  enabledFeatures: ['pos', 'orders', 'customers', 'tables', 'menu'],
  planFeatures: null,
};

const ids = (ctx: CapabilityContext) =>
  resolveNav(ctx).flatMap((g) => g.items.map((i) => i.id));

describe('nav list ↔ capability manifest', () => {
  it('every nav item points at a mounted API route', () => {
    for (const item of NAV_ITEMS) {
      const route = resolveRoute(item.route);
      expect(
        route,
        `${item.id} → ${item.route.method} ${item.route.path}`,
      ).toBeDefined();
      expect(route?.path).toBe(item.route.path);
      expect(ROUTE_CAPABILITIES).toContain(route);
    }
  });

  it('nav ids are unique', () => {
    expect(new Set(NAV_ITEMS.map((i) => i.id)).size).toBe(NAV_ITEMS.length);
  });
});

describe('can() (PRD 00 §4.2)', () => {
  it('hides deferred features even when enabled (FND-FR-114)', () => {
    const ctx = {
      ...base,
      role: 'restaurant_owner',
      enabledFeatures: [...base.enabledFeatures, 'appointments'],
    };
    expect(can(ctx, { features: ['appointments'] })).toEqual({
      allowed: false,
      reason: 'deferred',
      feature: 'appointments',
    });
    expect(ids(ctx)).not.toContain('appointments');
    // Removing the slug from deferredFeatures restores it with no other change.
    const undeferred = {
      ...ctx,
      launch: { ...LAUNCH_CONFIG, deferredFeatures: [] },
    };
    expect(
      can(undeferred, {
        route: NAV_ITEMS.find((i) => i.id === 'appointments')!.route,
      }),
    ).toEqual({
      allowed: false,
      reason: 'feature_unavailable_for_type',
      feature: 'appointments',
    });
  });

  it("treats a route's feature list as any-of, ignoring deferred slugs (catalog: menu | services)", () => {
    const items = {
      method: 'GET',
      path: '/api/v1/business/:businessId/menu/items',
    } as const;
    expect(resolveRoute(items)?.features).toEqual(['menu', 'services']);
    // `services` is deferred at launch: a restaurant is judged on `menu` alone.
    expect(can(base, { route: items })).toEqual({ allowed: true });
    expect(
      can(
        { ...base, enabledFeatures: ['pos', 'orders', 'customers'] },
        { route: items },
      ),
    ).toEqual({ allowed: false, reason: 'feature_disabled', feature: 'menu' });
    // Once undeferred, a salon opens it through `services`.
    const salon: CapabilityContext = {
      ...base,
      businessType: 'salon',
      enabledFeatures: ['pos', 'orders', 'customers', 'services'],
      launch: { ...LAUNCH_CONFIG, deferredFeatures: [] },
    };
    expect(can(salon, { route: items })).toEqual({ allowed: true });
    // At launch the salon's only offered slug is deferred.
    expect(
      can({ ...salon, launch: LAUNCH_CONFIG }, { route: items }),
    ).toMatchObject({ allowed: false, reason: 'feature_unavailable_for_type' });
  });

  it('treats empty enabledFeatures as none enabled', () => {
    const ctx = { ...base, enabledFeatures: [] };
    expect(can(ctx, { features: ['orders'] })).toMatchObject({
      allowed: false,
      reason: 'feature_disabled',
    });
  });

  it('applies the route @BusinessRoles list exactly', () => {
    const coupons = NAV_ITEMS.find((i) => i.id === 'coupons')!;
    expect(
      can({ ...base, role: 'staff' }, { route: coupons.route }),
    ).toMatchObject({ reason: 'role' });
    // The route is gated on the opt-in `coupons` feature (BE-CUS-25).
    // Coupons is a STARTER feature that Free may take as one of its two
    // picks (plans v2): the plan data says it's granted.
    const withCoupons = {
      ...base,
      enabledFeatures: [...(base.enabledFeatures ?? []), 'coupons'],
      planFeatures: { coupons: true },
    };
    expect(can({ ...withCoupons, role: 'manager' }, { route: coupons.route })).toEqual(
      { allowed: true },
    );
    expect(can({ ...base, role: 'manager' }, { route: coupons.route })).toMatchObject({
      allowed: false,
      reason: 'feature_disabled',
    });
  });

  it('blocks a suspended business except @AllowInactiveBusiness routes', () => {
    const ctx = {
      ...base,
      role: 'restaurant_owner',
      businessStatus: 'suspended',
    };
    expect(
      can(ctx, {
        route: { method: 'GET', path: '/api/v1/business/:businessId/orders' },
      }),
    ).toMatchObject({
      reason: 'business_blocked',
    });
    expect(
      can(ctx, {
        route: { method: 'GET', path: '/api/v1/business/:businessId/features' },
      }),
    ).toEqual({ allowed: true });
  });

  it('plan-gated items are locked for owners and hidden for others', () => {
    const ctx = { ...base, enabledFeatures: [...base.enabledFeatures, 'kds'] };
    const owner = resolveNav({ ...ctx, role: 'restaurant_owner' }).flatMap(
      (g) => g.items,
    );
    expect(owner.find((i) => i.id === 'kds')?.visibility).toBe('locked');
    expect(ids({ ...ctx, role: 'manager' })).not.toContain('kds');
    expect(
      ids({ ...ctx, role: 'manager', planFeatures: { kds: true } }),
    ).toContain('kds');
  });

  it('grace read-only blocks feature-gated writes only', () => {
    const ctx = { ...base, role: 'manager', graceActive: true };
    expect(can(ctx, { features: ['tables'], write: true })).toMatchObject({
      reason: 'grace_readonly',
    });
    expect(can(ctx, { features: ['tables'] })).toEqual({ allowed: true });
  });

  it('unbacked surfaces are never offered', () => {
    expect(can(base, { backed: false })).toMatchObject({ reason: 'unbacked' });
    expect(
      can(base, { route: { method: 'GET', path: '/api/v1/nope' } }),
    ).toMatchObject({ reason: 'unbacked' });
  });
});

describe('bottom nav (FND-FR-118)', () => {
  it('STAFF with tables enabled gets POS, Orders, Tables', () => {
    expect(bottomNavItems(resolveNav(base), 'staff').map((i) => i.id)).toEqual([
      'pos',
      'orders',
      'tables',
    ]);
  });

  it('skips a hidden item and takes the next allowed one', () => {
    const ctx = {
      ...base,
      enabledFeatures: ['pos', 'orders', 'customers', 'menu'],
    };
    expect(bottomNavItems(resolveNav(ctx), 'staff').map((i) => i.id)).toEqual([
      'pos',
      'orders',
      'menu',
    ]);
  });

  it('MANAGER gets Dashboard, Orders, POS', () => {
    const ctx = { ...base, role: 'manager' };
    expect(bottomNavItems(resolveNav(ctx), 'manager').map((i) => i.id)).toEqual(
      ['dashboard', 'orders', 'pos'],
    );
  });

  it('never exceeds three slots and never shows what the sidebar hides', () => {
    for (const role of [
      'staff',
      'manager',
      'restaurant_owner',
      'accountant',
    ]) {
      for (const enabledFeatures of [
        [],
        base.enabledFeatures,
        ['pos', 'orders', 'kds', 'tables', 'analytics', 'expenses'],
      ]) {
        const groups = resolveNav({ ...base, role, enabledFeatures });
        const sidebar = new Set(
          groups.flatMap((g) =>
            g.items.filter((i) => i.visibility === 'shown').map((i) => i.id),
          ),
        );
        const slots = bottomNavItems(groups, role);
        expect(slots.length).toBeLessThanOrEqual(3);
        for (const slot of slots) expect(sidebar.has(slot.id)).toBe(true);
      }
    }
  });

  it('labels feature items per business type', () => {
    const cafe = resolveNav({ ...base, businessType: 'cafe' }).flatMap(
      (g) => g.items,
    );
    expect(cafe.find((i) => i.id === 'tables')?.label).toBe('Seating');
  });
});

describe('nav entries with no page are never reachable (QA: Reviews and Appointments 404)', () => {
  it('Appointments stays hidden for every launch type, even switched on', () => {
    for (const businessType of LAUNCH_CONFIG.launchBusinessTypes) {
      for (const role of ['restaurant_owner', 'manager', 'staff']) {
        const ctx: CapabilityContext = {
          ...base,
          role,
          businessType,
          enabledFeatures: [...base.enabledFeatures, 'appointments'],
        };
        expect(ids(ctx), `${businessType}/${role}`).not.toContain('appointments');
      }
    }
  });

  it('Reviews shows for owners and managers (it has a page now), not STAFF', () => {
    const paid = {
      ...base,
      enabledFeatures: [...base.enabledFeatures, 'reviews'],
      planFeatures: { reviews: true },
    };
    expect(ids({ ...paid, role: 'restaurant_owner' })).toContain('reviews');
    expect(ids({ ...paid, role: 'manager' })).toContain('reviews');
    expect(ids({ ...paid, role: 'staff' })).not.toContain('reviews');
  });
});
