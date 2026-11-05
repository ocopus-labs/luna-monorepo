import { describe, expect, it } from 'vitest';
import {
  NAV_ITEMS,
  ROUTE_CAPABILITIES,
  UI_CAPABILITIES,
  can,
  evaluateUiCapabilities,
  navCapabilityId,
  resolveNav,
  resolveNavFrom,
  resolveRoute,
  uiCapabilities,
  uiCapabilityDefinitions,
  USER_ROLES,
  type CapabilityContext,
} from '../src';

/**
 * The UI capability map (TAURI-01): every id names a route the API serves,
 * the evaluated set answers exactly what `can()` answers, and the browser
 * entry's import graph never reaches the manifest.
 */

declare global {
  interface ImportMeta {
    glob(
      pattern: string,
      options: { query: string; import: string; eager: true },
    ): Record<string, string>;
  }
}

const sources = import.meta.glob('../src/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
});

const ROLES = Object.values(USER_ROLES);
const ALL = [
  'pos',
  'orders',
  'customers',
  'analytics',
  'tables',
  'menu',
  'kds',
  'reservations',
  'inventory',
  'expenses',
  'loyalty',
  'qr-ordering',
  'team',
  'coupons',
  'campaigns',
  'ai-assistant',
];

const contexts: CapabilityContext[] = ROLES.flatMap((role) => [
  {
    role,
    businessType: 'restaurant',
    businessStatus: 'active',
    enabledFeatures: ALL,
    planFeatures: null,
  },
  {
    role,
    businessType: 'restaurant',
    businessStatus: 'active',
    enabledFeatures: ALL,
    planFeatures: Object.fromEntries(ALL.map((f) => [f, true])),
  },
  {
    role,
    businessType: 'restaurant',
    businessStatus: 'active',
    enabledFeatures: ALL,
    planFeatures: Object.fromEntries(ALL.map((f) => [f, false])),
    graceActive: true,
  },
  {
    role,
    businessType: 'restaurant',
    businessStatus: 'suspended',
    enabledFeatures: ALL,
    planFeatures: null,
  },
]);

describe('UI capability map', () => {
  it('every id points at a mounted API route', () => {
    for (const [id, def] of uiCapabilityDefinitions()) {
      const route = def.route ? resolveRoute(def.route) : undefined;
      expect(
        route,
        `${id} → ${def.route?.method} ${def.route?.path}`,
      ).toBeDefined();
      expect(route?.path, id).toBe(def.route?.path);
      expect(ROUTE_CAPABILITIES).toContain(route);
    }
  });

  it('ids are unique, and every nav item has one', () => {
    const ids = uiCapabilityDefinitions().map(([id]) => id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const item of NAV_ITEMS) expect(ids).toContain(navCapabilityId(item));
    for (const id of Object.keys(UI_CAPABILITIES))
      expect(id.startsWith('nav.')).toBe(false);
  });

  it('the evaluated set gives can() the same answers, role denials omitted', () => {
    for (const ctx of contexts) {
      const set = evaluateUiCapabilities(ctx, { tier: 'GROWTH' });
      const caps = uiCapabilities(set);
      for (const [id, def] of uiCapabilityDefinitions()) {
        if (def.explainPlan) continue;
        const expected = can(ctx, def);
        expect(caps.result(id), `${ctx.role} ${id}`).toEqual(
          expected.allowed
            ? expected
            : { allowed: false, reason: expected.reason },
        );
      }
      expect(Object.values(set.denied)).not.toContain('role');
    }
  });

  it('explainPlan ids name the plan when the tier could not grant the feature', () => {
    const ctx: CapabilityContext = {
      role: USER_ROLES.RESTAURANT_OWNER,
      businessType: 'restaurant',
      businessStatus: 'active',
      enabledFeatures: [
        'pos',
        'orders',
        'customers',
        'analytics',
        'tables',
        'menu',
      ],
      planFeatures: null,
    };
    expect(can(ctx, UI_CAPABILITIES['inventory.list'])).toMatchObject({
      reason: 'feature_disabled',
    });
    const free = uiCapabilities(evaluateUiCapabilities(ctx, { tier: 'FREE' }));
    expect(free.reason('inventory.list')).toBe('plan');
    // Coupons are a Free pick: switched off, not missing from the plan.
    expect(free.reason('coupons.list')).toBe('feature_disabled');
    const growth = uiCapabilities(
      evaluateUiCapabilities(ctx, { tier: 'GROWTH' }),
    );
    expect(growth.reason('inventory.list')).toBe('feature_disabled');
  });

  it('the nav resolved from the set is the nav resolved with can()', () => {
    for (const ctx of contexts) {
      const caps = uiCapabilities(
        evaluateUiCapabilities(ctx, { tier: 'GROWTH' }),
      );
      expect(
        resolveNavFrom(
          (item) => caps.result(navCapabilityId(item)),
          ctx.role,
          ctx.businessType,
        ),
      ).toEqual(resolveNav(ctx));
    }
  });

  it('an id the server does not know is denied (fail closed)', () => {
    const caps = uiCapabilities({ allowed: [], denied: {} });
    expect(caps.allowed('nav.something-new')).toBe(false);
    expect(caps.reason('nav.something-new')).toBe('role');
  });
});

describe('@ocopus/domain/browser', () => {
  const SERVER_ONLY = [
    'capabilities',
    'can',
    'nav-capabilities',
    'onboarding-capabilities',
    'ui-capabilities',
  ];
  const source = (name: string) => sources[`../src/${name}.ts`];
  /** Runtime (non-type) imports of a module, by file name. */
  const runtimeImports = (text: string) =>
    [
      ...text.matchAll(
        /^(?:import|export)\s+(?!type\b)[^;]*?from\s+'\.\/([\w-]+)'/gms,
      ),
    ].map((m) => m[1]);

  it('reaches no server-only module and no generated manifest', () => {
    const seen = new Set<string>();
    const walk = (name: string) => {
      if (seen.has(name)) return;
      seen.add(name);
      const text = source(name);
      expect(text, name).toBeTypeOf('string');
      expect(text, `${name} imports the manifest`).not.toMatch(
        /from\s+'\.\.\/generated\//,
      );
      for (const dep of runtimeImports(text)) walk(dep);
    };
    walk('browser');
    for (const name of SERVER_ONLY) expect([...seen], name).not.toContain(name);
  });

  it('exports every main-entry module except the server-only ones', () => {
    const main = runtimeImports(source('index'));
    const browser = runtimeImports(source('browser'));
    // RX-71: the starter library's item data is its own entry
    // (`@ocopus/domain/starter-library`), loaded only by the picker; the
    // browser entry carries just its data-free `starter-library/offer`.
    const OWN_ENTRY = ['starter-library'];
    expect(
      main.filter((m) => !SERVER_ONLY.includes(m) && !OWN_ENTRY.includes(m)).sort(),
    ).toEqual(
      [...browser].sort(),
    );
  });
});
