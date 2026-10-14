import { describe, expect, it } from 'vitest';
import * as core from '../src/index';
import { assertPersistable, readClassOf, readPolicyOf } from '../src/query/classes';

/**
 * READ-00 deny-by-default (read-layer-brief §4.2, §4.8): walk every exported
 * key builder with fixture ids and prove that only the brief's class-A
 * families can be persisted, and that no money, Customer PII or admin family
 * ever is.
 */

type Builder = (...args: unknown[]) => unknown;

/** Every `xxxKeys` object exported by client-core, flattened to builders. */
function allBuilders(): [string, Builder][] {
  const out: [string, Builder][] = [];
  for (const [exportName, value] of Object.entries(core)) {
    if (!/Keys$/.test(exportName) || !value || typeof value !== 'object') continue;
    const walk = (obj: object, path: string) => {
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === 'function') out.push([`${path}.${k}`, v as Builder]);
        else if (v && typeof v === 'object') walk(v, `${path}.${k}`);
      }
    };
    walk(value, exportName);
  }
  return out;
}

const FIXTURE_ARGS: unknown[] = ['biz-1', 'id-2', 'id-3', 'id-4', 'id-5'];

function allKeys(): [string, readonly unknown[]][] {
  const keys: [string, readonly unknown[]][] = [];
  for (const [name, build] of allBuilders()) {
    let key: unknown;
    try {
      key = build(...FIXTURE_ARGS);
    } catch {
      continue;
    }
    if (Array.isArray(key)) keys.push([name, key]);
  }
  return keys;
}

const EXPECTED_A = [
  'posKeys.menu',
  'catalogKeys.menu',
  'posKeys.favorites',
  'posKeys.tables',
  'posKeys.openOrders',
  'ordersKeys.stations',
  'floorKeys.areas',
  'tablesKeys.list',
  'inventoryKeys.stockStates',
  'shellKeys.context',
  'shellKeys.capabilities',
].sort();

/** Families that must never persist, whatever the table says (brief §9.6). */
const MUST_BE_C = [
  'posKeys.quote',
  'posKeys.customer',
  'ordersKeys.summary',
  'ordersKeys.stats',
  'ordersKeys.payments',
  'ordersKeys.refunds',
  'ordersKeys.einvoice',
  'inventoryKeys.recipe',
  'inventoryKeys.costing',
  'inventoryKeys.recipeSummary',
  'billingKeys.subscription',
  'billingKeys.invoices',
];

/** Prefixes of whole money / PII / admin families. */
const C_FAMILY_PREFIXES = [
  'financeKeys.',
  'expenseKeys.',
  'taxKeys.',
  'analyticsKeys.',
  'reportKeys.',
  'customerKeys.',
  'loyaltyKeys.',
  'billingKeys.',
  'adminKeys.',
  'adminConsoleKeys.',
  'adminRevenueKeys.',
  'adminInvoiceKeys.',
  'agentKeys.',
  'ownerKeys.',
  'dailySummaryKeys.',
];

describe('read classes (READ-00)', () => {
  const keys = allKeys();

  it('finds the key builders', () => {
    expect(keys.length).toBeGreaterThan(100);
  });

  it('class A is exactly the brief’s persisted families', () => {
    const a = keys.filter(([, k]) => readClassOf(k) === 'A').map(([n]) => n);
    expect([...new Set(a)].sort()).toEqual(EXPECTED_A);
  });

  it('money, Customer PII and admin families are class C', () => {
    const byName = new Map(keys);
    for (const name of MUST_BE_C) {
      const key = byName.get(name);
      expect(key, name).toBeDefined();
      expect(readClassOf(key!), name).toBe('C');
    }
    for (const [name, key] of keys) {
      if (!C_FAMILY_PREFIXES.some((p) => name.startsWith(p))) continue;
      // A family's own `all` prefix key is a parent used for invalidation only.
      if (name.endsWith('.all')) continue;
      expect(readClassOf(key), name).not.toBe('A');
    }
  });

  it('nothing outside the class-A list can be persisted', () => {
    for (const [name, key] of keys) {
      if (EXPECTED_A.includes(name)) {
        expect(() => assertPersistable(key), name).not.toThrow();
      } else {
        expect(() => assertPersistable(key), name).toThrow(/only class A/);
      }
    }
  });

  it('unlisted keys default to memory-only B', () => {
    expect(readClassOf(['biz', 'b', 'something-new'])).toBe('B');
    expect(readClassOf(['session'])).toBe('B');
  });

  it('class-A rows carry a maxAge and the projections the brief requires', () => {
    expect(readPolicyOf(['biz', 'b', 'menu'])).toMatchObject({
      maxAgeMs: 72 * 3_600_000,
      projection: 'menuForRole',
    });
    expect(readPolicyOf(['biz', 'b', 'pos', 'open-orders'])).toMatchObject({
      projection: 'orderNoPii',
    });
    // The KDS board (an inline key in KitchenDisplay) persists as a projection;
    // the orders workspace list, with QR approvals and guest contact, never does.
    expect(readPolicyOf(['biz', 'b', 'orders', 'kds', 'station-1'])).toMatchObject({
      class: 'A',
      projection: 'orderNoPii',
    });
    expect(readClassOf(['biz', 'b', 'orders', 'active', 'all'])).toBe('B');
    expect(readPolicyOf(['biz', 'b', 'tables', 'list'])).toMatchObject({
      projection: 'tableNoGuests',
    });
    for (const [, key] of keys) {
      const p = readPolicyOf(key);
      if (p.class === 'A') expect(p.maxAgeMs).toBeGreaterThan(0);
    }
  });

  it('every class-A family is projected unless its wire DTO is known to carry nothing personal', () => {
    // Stations (name/colour/categories), favorites (item ids), stock states
    // (item/option/state/portions) carry no guest, cost or secret fields;
    // everything else must be projected (floor areas embed full table rows).
    const UNPROJECTED_OK = new Set([
      'posKeys.favorites',
      'ordersKeys.stations',
      'inventoryKeys.stockStates',
    ]);
    for (const [name, key] of keys) {
      const p = readPolicyOf(key);
      if (p.class !== 'A' || UNPROJECTED_OK.has(name)) continue;
      expect(p.projection, name).toBeDefined();
    }
    expect(readPolicyOf(['biz', 'b', 'pos', 'tables'])).toMatchObject({
      projection: 'tableNoGuests',
    });
    expect(readPolicyOf(['biz', 'b', 'tables', 'floor-areas'])).toMatchObject({
      projection: 'floorNoSecrets',
    });
  });
});
