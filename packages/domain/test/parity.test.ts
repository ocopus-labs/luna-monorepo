import { describe, expect, it } from 'vitest';
import {
  AGGREGATOR_CHANNELS,
  AGGREGATOR_CHANNEL_INFO,
  ASSIGNABLE_ROLES,
  DEFAULT_AGGREGATOR_SETTINGS,
  BUSINESS_TYPES,
  BUSINESS_TYPE_CONFIG,
  BUSINESS_TYPE_CONFIGS,
  FEATURE_REGISTRY,
  LAUNCH_CONFIG,
  ORDER_PAYMENT_METHODS,
  ORDER_SOURCES,
  ORDER_SOURCE_LABELS,
  ORDER_TAX_REGIMES,
  OWNER_ROLES,
  SELF_REPORT_PAYMENT_METHODS,
  SETTINGS_SECTIONS,
  PERMISSIONS,
  RESOURCE_LABELS,
  ROLE_PERMISSIONS,
  ROLE_RANK,
  SCOPE_FEATURES,
  TAX_REGIMES,
  USER_ROLES,
  VALID_PERMISSIONS,
  VALID_SCOPES,
  isValidBusinessType,
  orderTaxRegimeFor,
} from '../src';

/**
 * The cross-table checks that used to be split between the API's
 * `business-types.spec.ts`/`feature-registry.spec.ts` and the old frontend's
 * `scripts/check-business-types.mjs`. Every table lives in this package now,
 * so one suite proves they agree, and every consumer (API, web, marketing)
 * imports the same values.
 */
const types = Object.values(BUSINESS_TYPES);
const registrySlugs = new Set(FEATURE_REGISTRY.map((f) => f.slug));
const allRolePermissions = new Set(Object.values(ROLE_PERMISSIONS).flat());

describe('business types', () => {
  it('is a unique, non-empty list', () => {
    expect(types.length).toBeGreaterThan(0);
    expect(new Set(types).size).toBe(types.length);
  });

  it.each([
    ['BUSINESS_TYPE_CONFIG', BUSINESS_TYPE_CONFIG],
    ['BUSINESS_TYPE_CONFIGS (feature registry)', BUSINESS_TYPE_CONFIGS],
    ['RESOURCE_LABELS', RESOURCE_LABELS],
  ] as const)('%s is keyed by exactly BUSINESS_TYPES', (_name, table) => {
    expect(Object.keys(table).sort()).toEqual([...types].sort());
  });

  it('every type has a label for every generic resource', () => {
    const resources = Object.keys(RESOURCE_LABELS.restaurant).sort();
    for (const type of types) {
      expect(Object.keys(RESOURCE_LABELS[type]).sort()).toEqual(resources);
    }
  });
});

describe('feature registry', () => {
  it('has unique slugs', () => {
    expect(registrySlugs.size).toBe(FEATURE_REGISTRY.length);
  });

  it('every per-type core/available/default slug is registered', () => {
    for (const [type, config] of Object.entries(BUSINESS_TYPE_CONFIGS)) {
      const slugs = [
        ...config.coreFeatures,
        ...config.availableFeatures,
        ...config.defaultExtras,
      ];
      const unknown = slugs.filter((s) => !registrySlugs.has(s));
      expect({ type, unknown }).toEqual({ type, unknown: [] });
    }
  });

  it('default extras are a subset of the available features', () => {
    for (const [type, config] of Object.entries(BUSINESS_TYPE_CONFIGS)) {
      const extra = config.defaultExtras.filter(
        (s) => !config.availableFeatures.includes(s),
      );
      expect({ type, extra }).toEqual({ type, extra: [] });
    }
  });

  it('every dependsOn points at a registered feature', () => {
    for (const f of FEATURE_REGISTRY) {
      for (const dep of f.dependsOn ?? []) expect(registrySlugs.has(dep)).toBe(true);
    }
  });

  it('per-type label overrides only name real business types', () => {
    for (const f of FEATURE_REGISTRY) {
      for (const key of Object.keys(f.labels)) {
        if (key !== 'default') expect(isValidBusinessType(key)).toBe(true);
      }
    }
  });
});

describe('roles and permissions', () => {
  const roles = Object.values(USER_ROLES);

  it('ROLE_PERMISSIONS and ROLE_RANK cover every role', () => {
    expect(Object.keys(ROLE_PERMISSIONS).sort()).toEqual([...roles].sort());
    expect(Object.keys(ROLE_RANK).sort()).toEqual([...roles].sort());
  });

  it('every role permission is a declared PERMISSIONS value', () => {
    const declared = new Set<string>(
      Object.values(PERMISSIONS).flatMap((group) => Object.values(group)),
    );
    expect([...allRolePermissions].filter((p) => !declared.has(p))).toEqual([]);
  });

  it('assignable roles are real, non-owner roles', () => {
    for (const r of ASSIGNABLE_ROLES) {
      expect(roles).toContain(r);
      expect(OWNER_ROLES).not.toContain(r);
    }
  });

  it('owner roles outrank every assignable role', () => {
    const lowestOwner = Math.min(...OWNER_ROLES.map((r) => ROLE_RANK[r]));
    for (const r of ASSIGNABLE_ROLES) expect(ROLE_RANK[r]).toBeLessThan(lowestOwner);
  });
});

describe('MCP scopes', () => {
  it('every API-key permission exists in some role default', () => {
    // ApiKeyService.generate rejects a permission no role grants, so a value
    // here that is not in ROLE_PERMISSIONS would be a dead tool gate.
    expect(VALID_PERMISSIONS.filter((p) => !allRolePermissions.has(p))).toEqual([]);
  });

  it('every scope→feature mapping names a real scope and feature', () => {
    for (const [scope, feature] of Object.entries(SCOPE_FEATURES)) {
      expect(VALID_SCOPES).toContain(scope);
      expect(registrySlugs.has(feature as string)).toBe(true);
    }
  });
});

describe('launch config', () => {
  it('launch business types are real types', () => {
    for (const t of LAUNCH_CONFIG.launchBusinessTypes) expect(types).toContain(t);
  });

  it('deferred features are registered slugs', () => {
    for (const s of LAUNCH_CONFIG.deferredFeatures) expect(registrySlugs.has(s)).toBe(true);
  });

  it('launch tax regimes are known regimes', () => {
    for (const r of LAUNCH_CONFIG.launchTaxRegimes) expect(TAX_REGIMES).toContain(r);
  });

  it('defaults are among the offered values', () => {
    expect(LAUNCH_CONFIG.launchCountries).toContain(LAUNCH_CONFIG.defaultCountry);
    expect(LAUNCH_CONFIG.launchCurrencies).toContain(LAUNCH_CONFIG.defaultCurrency);
  });
});

describe('capability manifest', () => {
  it('only gates on registered features and real roles', async () => {
    const { CAPABILITY_MANIFEST } = await import('../src');
    const roles = new Set<string>(Object.values(USER_ROLES));
    for (const r of CAPABILITY_MANIFEST.routes) {
      // A slug not in the registry is a permanent 403 (FeatureAccessGuard).
      for (const f of r.features) expect(registrySlugs.has(f)).toBe(true);
      for (const role of r.roles ?? []) expect(roles.has(role)).toBe(true);
    }
  });

  it('resolves concrete paths, literal segments first', async () => {
    const { findRouteCapability } = await import('../src');
    expect(findRouteCapability('POST', '/api/v1/business/b1/orders')?.handler).toBe('createOrder');
    expect(findRouteCapability('GET', '/api/v1/business/b1/orders/active')?.handler).toBe(
      'getActiveOrders',
    );
    expect(findRouteCapability('GET', '/health/ready')?.public).toBe(true);
  });
});

describe('aggregator orders (AG-01)', () => {
  it('aggregator is an order source, with a label', () => {
    expect(ORDER_SOURCES).toContain('aggregator');
    for (const s of ORDER_SOURCES) expect(ORDER_SOURCE_LABELS[s]).toBeTruthy();
  });

  it('"paid to the app" is an order payment method customers can never self-report', () => {
    expect(ORDER_PAYMENT_METHODS).toContain('aggregator');
    expect(SELF_REPORT_PAYMENT_METHODS as readonly string[]).not.toContain('aggregator');
  });

  it('every channel has its display info and one default settings row', () => {
    expect(new Set(AGGREGATOR_CHANNELS).size).toBe(AGGREGATOR_CHANNELS.length);
    for (const c of AGGREGATOR_CHANNELS) expect(AGGREGATOR_CHANNEL_INFO[c].label).toBeTruthy();
    expect(DEFAULT_AGGREGATOR_SETTINGS.channels.map((c) => c.channel)).toEqual([
      ...AGGREGATOR_CHANNELS,
    ]);
    expect(SETTINGS_SECTIONS).toContain('aggregators');
  });

  it('the order tax regimes cover what orderTaxRegimeFor returns, apart from the country regimes', () => {
    expect(ORDER_TAX_REGIMES).toEqual(['regular', 'ecom_9_5']);
    for (const source of ORDER_SOURCES) {
      for (const channel of [...AGGREGATOR_CHANNELS, null]) {
        expect(ORDER_TAX_REGIMES).toContain(orderTaxRegimeFor(source, channel));
      }
    }
    expect(TAX_REGIMES as readonly string[]).not.toContain('ecom_9_5');
  });
});
