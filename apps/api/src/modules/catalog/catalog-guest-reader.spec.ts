import { Prisma } from '@prisma/client';
import {
  MenuCache,
  guestMenu,
  readCatalogItems,
  readGuestMenu,
  readPricingMenu,
} from './catalog-reader';
import { isCatalogScoped } from './catalog-scope';
import { explodeMenu } from './catalog-shape';

/**
 * CAT-5 reads (foundations plan §3.7 "Guest / storefront"): the guest menu
 * and the item lookups are one scoped statement each, never select food
 * cost, honour `CATALOG_READS=json` in the same statement, and the guest
 * menu cache costs one statement on a hit and on a miss. The SQL runs in
 * `test/catalog-guest-reads.e2e-spec.ts` (pos_test).
 */

const BIZ = 'biz-1';

const MENU = {
  categories: [{ id: 'c-1', name: 'Mains', sortOrder: 1, isActive: true }],
  items: [
    {
      id: 'i-1',
      categoryId: 'c-1',
      name: 'Burger',
      price: 199,
      foodCost: 80,
      isVegetarian: false,
      modifiers: { sizes: [{ id: 'o-l', name: 'Large', price: 40 }] },
    },
    { id: 'i-2', categoryId: 'c-1', name: 'Fries', price: 99 },
  ],
  modifierGroups: [],
  groups: [],
};

function rowsJson(): Record<string, unknown[]> {
  const ex = explodeMenu(MENU, {
    businessId: BIZ,
    catalogId: 'cat-1',
    head: { revision: 3, menuVersion: 1 },
    now: '2026-10-24T00:00:00.000Z',
  });
  const out: Record<string, unknown[]> = {};
  for (const [k, v] of Object.entries(ex.rows)) {
    if (Array.isArray(v)) out[k] = v as unknown[];
  }
  return out;
}

const HEAD = { revision: 3, menuVersion: '1.0', lastPublished: null };

function db(answer: (sql: Prisma.Sql) => Record<string, unknown> | undefined) {
  const statements: Prisma.Sql[] = [];
  return {
    statements,
    $queryRaw: jest.fn((sql: Prisma.Sql) => {
      statements.push(sql);
      const row = answer(sql);
      return Promise.resolve(row ? [row] : []);
    }),
    $executeRaw: jest.fn(),
  };
}

const fresh = (stamp = 's-1') => ({
  head: { ...HEAD, stale: false, stamp },
  json: null,
  rows: rowsJson(),
  overrides: [],
});

/** The statement skips the rows when it carries the head's stamp. */
const stampAware = (stamp: () => string) => (sql: Prisma.Sql) =>
  sql.values.includes(stamp())
    ? {
        head: { ...HEAD, stale: false, stamp: stamp() },
        json: null,
        rows: null,
        overrides: null,
      }
    : fresh(stamp());

describe('readGuestMenu (CAT-5)', () => {
  it('one statement in the catalog scope (own ∪ brand, LOC-1), no row versions', async () => {
    const d = db(() => fresh());
    const r = await readGuestMenu(d as never, BIZ, { source: 'rows' });
    expect(d.$queryRaw).toHaveBeenCalledTimes(1);
    const sql = d.statements[0];
    expect(isCatalogScoped(sql, BIZ)).toBe(true);
    expect(sql.sql).not.toMatch(/oc\.business_id/);
    expect(sql.sql).not.toMatch(/t\.version/);
    expect(r.stamp).toBe('s-1');
    expect(r.menu?.items.map((i) => i.id)).toEqual(['i-1', 'i-2']);
  });

  it('never selects food cost, codes, POS tabs, quick groups or the service pack', async () => {
    const d = db(() => fresh());
    await readGuestMenu(d as never, BIZ, { source: 'rows' });
    await readGuestMenu(d as never, BIZ, { source: 'rows', itemId: 'i-1' });
    for (const sql of d.statements) {
      // The food pack's columns are re-selected without food_cost.
      expect(sql.sql).toMatch(
        /FROM \(\s*SELECT t\.catalog_id AS "catalogId", t\.item_id/,
      );
      expect(sql.sql).not.toMatch(/'foodCost'|f\."foodCost"/);
      for (const table of [
        'catalog_codes',
        'catalog_pos_tabs',
        'catalog_groups',
        'catalog_item_service',
        'catalog_combo_components',
      ]) {
        expect(sql.sql).not.toMatch(new RegExp(`FROM ${table} t `));
      }
    }
    const menu = (
      await readGuestMenu(db(() => fresh()) as never, BIZ, {
        source: 'rows',
      })
    ).menu;
    // The mocked rows still carry foodCost; the real statement doesn't
    // select it (above). The e2e checks the database side.
    expect(menu).toBeDefined();
  });

  it('a dish page reads that dish only (no stamp, never cached)', async () => {
    const d = db(() => fresh());
    const r = await readGuestMenu(d as never, BIZ, {
      source: 'rows',
      itemId: 'i-2',
    });
    expect(d.statements[0].values).toContainEqual(['i-2']);
    expect(r.stamp).toBeNull();
  });

  it('CATALOG_READS=json: the compat copy from the same one statement', async () => {
    const d = db(() => ({
      head: { ...HEAD, stale: true, stamp: 's-1' },
      json: MENU,
      rows: null,
      overrides: null,
    }));
    const r = await readGuestMenu(d as never, BIZ, { source: 'json' });
    expect(d.statements[0].sql).toMatch(/TRUE AS stale/);
    expect(r.stamp).toBeNull();
    expect(r.menu?.items).toBe(MENU.items);
  });

  it('no head: the empty menu', async () => {
    const r = await readGuestMenu(db(() => undefined) as never, BIZ);
    expect(r.menu?.items).toEqual([]);
  });
});

describe('guestMenu cache (CAT-5): one statement per read, hit or miss', () => {
  it('serves the cached menu while the head keeps its stamp', async () => {
    let stamp = 's-1';
    const d = db(stampAware(() => stamp));
    const cache = new MenuCache(10, 60_000);
    const a = await guestMenu(d as never, BIZ, { source: 'rows' }, cache);
    const b = await guestMenu(d as never, BIZ, { source: 'rows' }, cache);
    expect(b).toBe(a);
    expect(Object.isFrozen(a)).toBe(true);
    expect(d.$queryRaw).toHaveBeenCalledTimes(2);
    stamp = 's-2';
    const c = await guestMenu(d as never, BIZ, { source: 'rows' }, cache);
    expect(c).not.toBe(a);
    expect(d.$queryRaw).toHaveBeenCalledTimes(3);
  });

  it('the compat copy (json or stale) is never cached', async () => {
    const d = db(() => ({
      head: { ...HEAD, stale: true, stamp: 's-1' },
      json: MENU,
      rows: null,
      overrides: null,
    }));
    const cache = new MenuCache(10, 60_000);
    await guestMenu(d as never, BIZ, { source: 'rows' }, cache);
    expect(cache.stampOf(BIZ)).toBeUndefined();
    await guestMenu(d as never, BIZ, { source: 'json' }, cache);
    expect(cache.stampOf(BIZ)).toBeUndefined();
  });

  it('businesses never share an entry', async () => {
    const d = db(stampAware(() => 's-1'));
    const cache = new MenuCache(10, 60_000);
    await guestMenu(d as never, 'biz-a', { source: 'rows' }, cache);
    await guestMenu(d as never, 'biz-b', { source: 'rows' }, cache);
    // biz-b's first read carried no stamp, so it read the rows.
    expect(d.statements[1].values).not.toContain('s-1');
  });
});

describe('readCatalogItems (CAT-5 lookups)', () => {
  it('items only, narrowed by id and name in SQL, live items only', async () => {
    const d = db(() => fresh());
    const menu = await readCatalogItems(d as never, BIZ, {
      ids: ['i-2', 'i-2'],
      pattern: '%fr%',
      source: 'rows',
    });
    const sql = d.statements[0];
    expect(isCatalogScoped(sql, BIZ)).toBe(true);
    expect(sql.sql).toMatch(/t\.archived_at IS NULL/);
    expect(sql.sql).toMatch(/t\.id = ANY\(/);
    expect(sql.sql).toMatch(/t\.name ILIKE \?/);
    expect(sql.values).toContainEqual(['i-2']);
    expect(sql.sql).not.toMatch(/FROM catalog_item_food t /);
    expect(menu.items.length).toBeGreaterThan(0);
  });

  it('readPricingMenu source json reads the compat copy (guest cart kill switch)', async () => {
    const d = db(() => ({
      head: { ...HEAD, stale: true },
      json: MENU,
      rows: null,
      overrides: null,
    }));
    const menu = await readPricingMenu(d as never, BIZ, ['i-1'], 4, {
      source: 'json',
    });
    expect(d.statements[0].sql).toMatch(/TRUE AS stale/);
    expect(menu.items).toBe(MENU.items);
  });
});
