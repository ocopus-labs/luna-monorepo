import { describe, expect, it } from 'vitest';
import {
  BUSINESS_TYPE_CONFIGS,
  CAPABILITY_MANIFEST,
  STORE_ONLY_ROUTE_SEGMENTS,
  WAREHOUSE_EXCLUDED_SCOPES,
  filterScopesByFeatures,
  VALID_SCOPES,
  NAV_ITEMS,
  WAREHOUSE_FEATURES,
  businessKindOf,
  can,
  evaluateUiCapabilities,
  getAvailableFeatures,
  getCoreFeatures,
  getDefaultFeatures,
  getFeatureTypeConfig,
  isStoreOnlyRoute,
  navCapabilityId,
  planFeaturesForTier,
  setupCapabilities,
  type CapabilityContext,
} from '../src';

/** RX-08 (retail-erp-plan §6 Lane S): the warehouse business kind. */

const SELLING = [
  'pos',
  'orders',
  'customers',
  'tables',
  'qr-ordering',
  'online-ordering',
  'online-bookings',
  'reservations',
  'kds',
  'delivery',
  'reviews',
  'loyalty',
  'coupons',
  'campaigns',
  'promotions',
  'alterations',
];

describe('business kind', () => {
  it('reads anything unknown as a store', () => {
    expect(businessKindOf('warehouse')).toBe('warehouse');
    expect(businessKindOf('store')).toBe('store');
    expect(businessKindOf(undefined)).toBe('store');
    expect(businessKindOf('depot')).toBe('store');
  });

  it('a store keeps its type config exactly', () => {
    for (const type of Object.keys(BUSINESS_TYPE_CONFIGS)) {
      expect(getFeatureTypeConfig(type, 'store')).toBe(BUSINESS_TYPE_CONFIGS[type]);
      expect(getFeatureTypeConfig(type)).toBe(BUSINESS_TYPE_CONFIGS[type]);
    }
  });

  it('a warehouse is offered no selling feature, for every type', () => {
    for (const type of Object.keys(BUSINESS_TYPE_CONFIGS)) {
      const cfg = getFeatureTypeConfig(type, 'warehouse');
      const all = [...cfg.coreFeatures, ...cfg.availableFeatures, ...cfg.defaultExtras];
      for (const slug of all) expect(WAREHOUSE_FEATURES).toContain(slug);
      for (const slug of SELLING) expect(all).not.toContain(slug);
      // Never more than the type itself offers.
      const base = BUSINESS_TYPE_CONFIGS[type];
      const offered = [...base.coreFeatures, ...base.availableFeatures];
      for (const slug of all) expect(offered).toContain(slug);
    }
  });

  it('a retail warehouse starts with analytics, catalog and stock', () => {
    expect(getCoreFeatures('retail', 'warehouse')).toEqual(['analytics']);
    expect(getDefaultFeatures('retail', 'warehouse').sort()).toEqual(
      ['analytics', 'inventory', 'menu'].sort(),
    );
    const toggles = getAvailableFeatures('ENTERPRISE', 'retail', [], 'warehouse').map(
      (f) => f.slug,
    );
    expect(toggles).toContain('inventory');
    expect(toggles).not.toContain('pos');
    expect(toggles).not.toContain('loyalty');
  });

  it('store-only routes are the ungated selling segments', () => {
    expect(isStoreOnlyRoute('/api/v1/business/:businessId/orders')).toBe(true);
    expect(isStoreOnlyRoute('/api/v1/business/:businessId/orders/:id/status')).toBe(true);
    expect(isStoreOnlyRoute('business/:businessId/payments/summary')).toBe(true);
    expect(isStoreOnlyRoute('/api/v1/business/:businessId/cash-drawer/current')).toBe(true);
    expect(isStoreOnlyRoute('/api/v1/business/:businessId/inventory')).toBe(false);
    expect(isStoreOnlyRoute('/api/v1/business/:businessId/purchase-orders')).toBe(false);
    expect(isStoreOnlyRoute('/api/v1/business/:businessId/ordersx')).toBe(false);
    expect(isStoreOnlyRoute('/api/v1/public/order/:slug')).toBe(false);
  });
});

describe('warehouse capabilities', () => {
  const owner = (kind: string): CapabilityContext => {
    const enabled =
      kind === 'warehouse'
        ? [...WAREHOUSE_FEATURES]
        : ['pos', 'orders', 'customers', 'analytics', 'menu', 'inventory', 'loyalty'];
    return {
      role: 'restaurant_owner',
      businessType: 'retail',
      businessKind: kind,
      businessStatus: 'active',
      enabledFeatures: enabled,
      planFeatures: planFeaturesForTier('ENTERPRISE', enabled, []),
    };
  };

  it('denies the till, orders, payments and drawer; keeps stock', () => {
    const ctx = owner('warehouse');
    const route = (method: 'GET' | 'POST', path: string) =>
      can(ctx, { route: { method, path: `/api/v1/business/:businessId/${path}` } });
    expect(route('POST', 'orders')).toEqual({
      allowed: false,
      reason: 'feature_unavailable_for_type',
    });
    expect(route('GET', 'payments/summary').allowed).toBe(false);
    expect(route('GET', 'cash-drawer/current').allowed).toBe(false);
    expect(route('GET', 'inventory').allowed).toBe(true);
    // Even a stray `pos` in enabledFeatures can't open a gated route.
    const stray = { ...ctx, enabledFeatures: [...ctx.enabledFeatures, 'pos', 'tables'] };
    expect(
      can(stray, { route: { method: 'GET', path: '/api/v1/business/:businessId/tables' } }),
    ).toMatchObject({ allowed: false, reason: 'feature_unavailable_for_type' });
  });

  it('the nav keeps no selling entry', () => {
    const { allowed } = evaluateUiCapabilities(owner('warehouse'), { tier: 'ENTERPRISE' });
    const nav = NAV_ITEMS.filter((i) => allowed.includes(navCapabilityId(i))).map((i) => i.id);
    for (const id of ['pos', 'orders', 'tables', 'customers', 'payments', 'cash-drawer', 'loyalty']) {
      expect(nav).not.toContain(id);
    }
    expect(nav).toContain('inventory');
    expect(nav).toContain('menu');
    expect(nav).toContain('settings');
  });

  it('a store with the same features is unchanged', () => {
    const store = owner('store');
    const withoutKind = { ...store, businessKind: undefined };
    expect(evaluateUiCapabilities(store, { tier: 'ENTERPRISE' })).toEqual(
      evaluateUiCapabilities(withoutKind, { tier: 'ENTERPRISE' }),
    );
  });

  it('the setup wizard offers no tables step at a warehouse', () => {
    const base = {
      role: 'restaurant_owner',
      businessType: 'retail',
      businessStatus: 'active',
      enabledFeatures: ['analytics', 'menu', 'inventory'],
    };
    expect(setupCapabilities({ ...base, businessKind: 'warehouse' }).createTables).toBe(false);
  });
});

/**
 * Every business-scoped write a warehouse can still reach, by segment. A new
 * segment fails here until someone decides: store-only
 * (`STORE_ONLY_ROUTE_SEGMENTS`), gated by a non-warehouse feature, or listed
 * here because a warehouse may use it. Order-keyed writes listed here
 * (`tax/einvoice/…/:orderId`, `manager-approvals`) find nothing: a warehouse
 * has no orders.
 */
const WAREHOUSE_WRITE_SEGMENTS = [
  'accounting',
  'agent',
  'analytics',
  'api-keys',
  'billing',
  // RX-35 outlet Settings › Brand: leave and franchisee transfer refuse a
  // warehouse in the service (WAREHOUSE_STAYS_IN_BRAND).
  'brand',
  'catalog',
  'devices',
  'expenses',
  'features',
  // RX-04: the warehouse is where central purchasing receives goods.
  'goods-receipts',
  // RX-16: a warehouse imports its items, opening stock and suppliers
  // (a customer import is refused there: WAREHOUSE_NO_SALES).
  'imports',
  'inventory',
  // RX-28: a warehouse keeps books too (stock adjustments, transfers, purchase bills).
  'ledger',
  'logo',
  'manager-approvals',
  'manager-pin',
  'menu',
  'notifications',
  'offline',
  'onboarding',
  'privacy-requests',
  // RX-05: central purchasing enters the supplier's bills where it receives.
  'purchase-bills',
  // RX-07: central purchasing pays its suppliers and sends them statements.
  'payables',
  'purchase-orders',
  // RX-06: central purchasing sends back to the supplier what it received.
  'purchase-returns',
  'push',
  // RX-47: a warehouse reorders from suppliers (draft POs) on its own levels.
  'replenishment',
  'restore',
  'schedule',
  'settings',
  'suppliers',
  'tax',
  'team',
  // RX-07: central purchasing pays its suppliers (and applies advances).
  'vendor-payments',
];

describe('warehouse write surface (RX-08)', () => {
  it('every reachable write segment is a decision, not an accident', () => {
    const reachable = new Set<string>();
    for (const r of CAPABILITY_MANIFEST.routes) {
      if (!r.mounted || r.method === 'GET') continue;
      const m = /^\/api\/v1\/business\/:businessId\/([^/]+)/.exec(r.path);
      if (!m || isStoreOnlyRoute(r.path)) continue;
      if (r.features.length > 0 && r.features.every((f) => !WAREHOUSE_FEATURES.includes(f)))
        continue;
      reachable.add(m[1]);
    }
    expect([...reachable].sort()).toEqual([...WAREHOUSE_WRITE_SEGMENTS].sort());
  });

  it('no allow-listed segment is also store-only', () => {
    for (const seg of WAREHOUSE_WRITE_SEGMENTS) {
      expect(STORE_ONLY_ROUTE_SEGMENTS).not.toContain(seg);
    }
  });
});

describe('warehouse tool scopes (RX-08)', () => {
  const all = [...VALID_SCOPES];
  it('a warehouse loses the selling scopes even with every toggle on', () => {
    const kept = filterScopesByFeatures(all, [...WAREHOUSE_FEATURES, 'pos', 'loyalty'], 'warehouse');
    for (const scope of ['orders', 'payments', 'cash-drawer', 'customers', 'receipts', 'qr']) {
      expect(kept).not.toContain(scope);
    }
    expect(kept).toContain('inventory');
    expect(kept).toContain('menu');
    expect(kept).toContain('purchase-orders');
  });

  it('every excluded scope is a real scope', () => {
    for (const s of WAREHOUSE_EXCLUDED_SCOPES) expect(all).toContain(s);
  });

  it('a store keeps them', () => {
    const kept = filterScopesByFeatures(all, ['pos', 'orders'], 'store');
    expect(kept).toContain('orders');
    expect(kept).toContain('cash-drawer');
    expect(filterScopesByFeatures(all, ['pos'])).toEqual(kept);
  });
});
