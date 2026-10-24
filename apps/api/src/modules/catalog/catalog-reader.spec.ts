import { Prisma } from '@prisma/client';
import {
  CatalogReader,
  MenuCache,
  catalogCategoryNamesSql,
  catalogItemImagesSql,
  catalogReadSource,
  countCatalogItems,
  emptyMenuResponse,
  readCategories,
  readItemByCode,
  readItemsPage,
  readMenu,
  readPricingMenu,
} from './catalog-reader';
import { isCatalogScoped } from './catalog-scope';
import { explodeMenu } from './catalog-shape';

/**
 * CAT-4 reader (foundations plan §3.6–3.8): one scoped statement per read,
 * stale rows read the compat copy, no head is the empty menu. The SQL itself
 * runs in `test/catalog-reads.e2e-spec.ts` (pos_test).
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
      barcode: '111',
      modifiers: { sizes: [{ id: 'o-l', name: 'Large', price: 40 }] },
    },
    { id: 'i-2', categoryId: 'c-1', name: 'Fries', price: 99, sku: 'FR-1' },
  ],
  modifierGroups: [],
  groups: [],
};

/** The rows a fresh read statement returns, as `json_agg` would. */
function rowsJson(): Record<string, unknown[]> {
  const ex = explodeMenu(MENU, {
    businessId: BIZ,
    catalogId: 'cat-1',
    head: { revision: 3, menuVersion: 1 },
    now: '2026-10-24T00:00:00.000Z',
  });
  const out: Record<string, unknown[]> = {};
  for (const [k, v] of Object.entries(ex.rows)) {
    if (Array.isArray(v)) {
      out[k] = (v as Array<Record<string, unknown>>).map((r) => ({
        ...r,
        version: 1,
      }));
    }
  }
  return out;
}

const HEAD = { revision: 3, menuVersion: '1.0', lastPublished: null };

function db(row: Record<string, unknown> | undefined) {
  const statements: Prisma.Sql[] = [];
  return {
    statements,
    $queryRaw: jest.fn((sql: Prisma.Sql) => {
      statements.push(sql);
      return Promise.resolve(row ? [row] : []);
    }),
    $executeRaw: jest.fn(),
  };
}

const fresh = (extra: Record<string, unknown> = {}) => ({
  head: { ...HEAD, stale: false },
  json: null,
  rows: rowsJson(),
  overrides: [],
  ...extra,
});

describe('CatalogReader (CAT-4)', () => {
  it('every read is ONE statement opening with the catalog scope of the business', async () => {
    const d = db(fresh({ total: 2, order: [['cat-1', 'i-2']] }));
    await readMenu(d as never, BIZ);
    await readPricingMenu(d as never, BIZ, ['i-1']);
    await readItemByCode(d as never, BIZ, 'barcode', '111');
    await readItemsPage(d as never, BIZ, { limit: 10, offset: 0 });
    await readCategories(d as never, BIZ);
    expect(d.$queryRaw).toHaveBeenCalledTimes(5);
    for (const sql of d.statements) {
      expect(isCatalogScoped(sql, BIZ)).toBe(true);
      // LOC-1: the whole read scope (own ∪ brand), no own-only narrowing.
      expect(sql.sql).not.toMatch(/oc\.business_id/);
      expect(sql.values).not.toContain('biz-2');
    }
  });

  it('narrowed reads load the own twins of selected brand rows (LOC-1: local wins whatever the basket)', async () => {
    const d = db(fresh({ total: 0, order: [] }));
    await readPricingMenu(d as never, BIZ, ['i-1']);
    await readItemByCode(d as never, BIZ, 'barcode', '111');
    await readItemsPage(d as never, BIZ, { limit: 10, offset: 0 });
    for (const sql of d.statements) {
      const t = sql.sql.replace(/\s+/g, ' ');
      // Own items sharing an id or a live code with a selected brand item.
      expect(t).toMatch(
        /catalog_sel AS \( SELECT catalog_id, id FROM catalog_(selx|code|page) UNION/,
      );
      expect(t).toMatch(/t\.barcode = i\.barcode/);
      // Own library groups sharing an id with a selected brand group.
      expect(t).toMatch(
        /catalog_gsel AS \( SELECT catalog_id, id FROM catalog_gsel0 UNION/,
      );
      // Own categories sharing an id with a selected brand item's category.
      expect(t).toMatch(
        /OR \(t\.catalog_id = \(SELECT "catalogId" FROM catalog_head\) AND t\.id IN/,
      );
    }
  });

  it('assembles the menu from the rows (versions carried)', async () => {
    const menu = await readMenu(db(fresh()) as never, BIZ);
    expect(menu.revision).toBe(3);
    expect(menu.items.map((i) => i.id)).toEqual(['i-1', 'i-2']);
    expect(menu.items[0].modifiers?.sizes?.[0]).toMatchObject({
      id: 'o-l',
      price: 40,
    });
    expect((menu.items[0] as { version?: number }).version).toBe(1);
  });

  it('stale rows read the compat copy from the same statement', async () => {
    const legacy = structuredClone(MENU);
    legacy.items[0].price = 250;
    const d = db({
      head: { ...HEAD, stale: true },
      json: legacy,
      rows: null,
      overrides: null,
    });
    const menu = await readMenu(d as never, BIZ);
    expect(menu.items[0].price).toBe(250);
    const priced = await readPricingMenu(d as never, BIZ, ['i-1']);
    expect(priced.items).toHaveLength(2); // the whole copy: a superset
    expect((await readItemByCode(d as never, BIZ, 'sku', 'FR-1'))?.id).toBe(
      'i-2',
    );
    // The page has no copy in its statement: the caller runs the old query.
    expect(
      await readItemsPage(d as never, BIZ, { limit: 5, offset: 0 }),
    ).toBeNull();
    expect(d.$queryRaw).toHaveBeenCalledTimes(4);
  });

  it('no head row is the empty menu (as before)', async () => {
    const d = db(undefined);
    expect(await readMenu(d as never, BIZ)).toEqual(emptyMenuResponse());
    expect(await readItemByCode(d as never, BIZ, 'barcode', 'x')).toBe(
      undefined,
    );
    expect(await readCategories(d as never, BIZ)).toEqual([]);
    expect(
      await readItemsPage(d as never, BIZ, { limit: 5, offset: 0 }),
    ).toBeNull();
  });

  it('orders a page as the statement ordered it', async () => {
    const page = await readItemsPage(
      db(
        fresh({
          total: 7,
          order: [
            ['cat-1', 'i-2'],
            ['cat-1', 'i-1'],
          ],
        }),
      ) as never,
      BIZ,
      { limit: 2, offset: 0, pattern: '%r%' },
    );
    expect(page).toEqual({
      total: 7,
      items: [
        expect.objectContaining({ id: 'i-2' }),
        expect.objectContaining({ id: 'i-1' }),
      ],
    });
  });

  it('binds the search, ids and codes, never interpolates them', async () => {
    const d = db(fresh({ total: 0, order: [] }));
    await readItemsPage(d as never, BIZ, {
      limit: 1,
      offset: 0,
      pattern: "%'; DROP TABLE x; --%",
      categoryId: 'c-1',
    });
    await readPricingMenu(d as never, BIZ, ["i'1"]);
    await readItemByCode(d as never, BIZ, 'sku', "a'b");
    const text = d.statements.map((s) => s.sql).join('\n');
    expect(text).not.toContain('DROP TABLE');
    expect(text).not.toContain("i'1");
    expect(text).not.toContain("a'b");
  });

  it('applies outlet overrides (price, hidden)', async () => {
    const menu = await readMenu(
      db(
        fresh({
          overrides: [
            {
              businessId: BIZ,
              catalogId: 'cat-1',
              targetKind: 'item',
              targetId: 'i-1',
              price: '150.0000',
              isAvailable: null,
              hidden: false,
              sortOrder: null,
            },
            {
              businessId: BIZ,
              catalogId: 'cat-1',
              targetKind: 'item',
              targetId: 'i-2',
              price: null,
              isAvailable: null,
              hidden: true,
              sortOrder: null,
            },
          ],
        }),
      ) as never,
      BIZ,
    );
    expect(menu.items.map((i) => [i.id, i.price])).toEqual([['i-1', 150]]);
  });
});

describe('catalogReadSource (kill switch)', () => {
  it('defaults to rows; CATALOG_READS=json reads the compat copy', () => {
    expect(catalogReadSource({})).toBe('rows');
    expect(catalogReadSource({ CATALOG_READS: 'rows' })).toBe('rows');
    expect(catalogReadSource({ CATALOG_READS: ' JSON ' })).toBe('json');
    expect(catalogReadSource({ CATALOG_READS: 'nonsense' })).toBe('rows');
  });
});

describe('MenuCache (GET menu, CAT-4)', () => {
  const menu = () =>
    ({ ...emptyMenuResponse(), items: [{ id: 'x' }] }) as never;

  it('hits only on the same stamp, within the TTL; entries are frozen', () => {
    let now = 0;
    const cache = new MenuCache(10, 1000, () => now);
    const stored = cache.set('b', 's1', menu());
    expect(Object.isFrozen(stored)).toBe(true);
    expect(Object.isFrozen((stored as { items: object[] }).items[0])).toBe(
      true,
    );
    expect(cache.get('b', 's1')).toBe(stored);
    expect(cache.get('b', 's2')).toBeUndefined(); // the head moved
    expect(cache.get('b', 's1')).toBeUndefined(); // and the entry is gone
    cache.set('b', 's1', menu());
    now = 1001;
    expect(cache.get('b', 's1')).toBeUndefined(); // expired
  });

  it('is LRU-bounded and off at size 0', () => {
    const cache = new MenuCache(2, 60_000);
    cache.set('a', 's', menu());
    cache.set('b', 's', menu());
    cache.get('a', 's'); // a is now most recent
    cache.set('c', 's', menu());
    expect(cache.get('b', 's')).toBeUndefined();
    expect(cache.get('a', 's')).toBeDefined();
    const off = new MenuCache(0, 60_000);
    expect(off.enabled).toBe(false);
    off.set('a', 's', menu());
    expect(off.get('a', 's')).toBeUndefined();
  });
});

describe('CatalogReader.menu (stamp, then rows on a miss)', () => {
  it('reads the head stamp each time and the rows only when it moved', async () => {
    let stamp = 'h|3';
    const prisma = {
      // The stamp is a tagged-template call, the rows read a Prisma.Sql.
      $queryRaw: jest.fn((sql: Prisma.Sql | TemplateStringsArray) =>
        Promise.resolve(
          Array.isArray(sql) && /FROM menu_items h/.test(sql.join(''))
            ? [{ stamp }]
            : [fresh()],
        ),
      ),
    };
    const reader = new CatalogReader(prisma as never);
    const a = await reader.menu(BIZ);
    const b = await reader.menu(BIZ);
    expect(b).toBe(a);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(3); // stamp, rows, stamp
    stamp = 'h|4';
    await reader.menu(BIZ);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(5);
  });

  it('no head: the empty menu after one statement', async () => {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([]) };
    const reader = new CatalogReader(prisma as never);
    expect(await reader.menu(BIZ)).toEqual(emptyMenuResponse());
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });
});

describe('CatalogReader.menu keeps businesses apart', () => {
  it('alternating businesses each get their own menu, even with equal stamps', async () => {
    const menus: Record<string, unknown> = {
      'biz-a': fresh(),
      'biz-b': fresh({ rows: { ...rowsJson(), items: [] } }),
    };
    const prisma = {
      $queryRaw: jest.fn((sql: Prisma.Sql | TemplateStringsArray) => {
        if (Array.isArray(sql)) return Promise.resolve([{ stamp: 'same' }]);
        const biz = (sql as Prisma.Sql).values[0] as string;
        return Promise.resolve([menus[biz]]);
      }),
    };
    const reader = new CatalogReader(prisma as never);
    for (let k = 0; k < 2; k++) {
      expect((await reader.menu('biz-a')).items).toHaveLength(2);
      expect((await reader.menu('biz-b')).items).toHaveLength(0);
    }
  });
});

describe('CAT-6 reporting fragments and the admin count', () => {
  const text = (q: Prisma.Sql) => q.text.replace(/\s+/g, ' ');

  it('category names and item photos are scoped statements over the effective catalog, keyed (no DISTINCT ON on the rows)', () => {
    for (const q of [catalogCategoryNamesSql(BIZ), catalogItemImagesSql(BIZ)]) {
      expect(isCatalogScoped(q, BIZ)).toBe(true);
      expect(isCatalogScoped(q, 'biz-2')).toBe(false);
      const t = text(q);
      const at = t.search(/FROM catalog_(categories|items) t /);
      const rows = t.slice(at, t.indexOf('UNION ALL', at));
      expect(rows).toMatch(/JOIN catalog_scope s ON s\.id = t\.catalog_id /);
      // LOC-1: one row per id; a brand row whose id an own row uses is out.
      expect(rows).toMatch(
        /t\.catalog_id = \(SELECT catalog_id FROM catalog_rhead\) OR NOT EXISTS/,
      );
      expect(rows).not.toMatch(/DISTINCT ON/);
      // The rows branch only while the head says they are current.
      expect(rows).toMatch(
        /WHERE EXISTS \(SELECT 1 FROM catalog_rhead WHERE NOT stale\)/,
      );
      // Every bound value is the business (no other tenant can be named).
      expect(new Set(q.values)).toEqual(new Set([BIZ]));
    }
    expect(text(catalogItemImagesSql(BIZ))).toMatch(/t\.archived_at IS NULL/);
  });

  it('the kill switch marks the rows stale in the same statement', () => {
    expect(text(catalogCategoryNamesSql(BIZ, { source: 'json' }))).toMatch(
      /TRUE AS stale/,
    );
    expect(text(catalogCategoryNamesSql(BIZ))).not.toMatch(/TRUE AS stale/);
  });

  it('countCatalogItems: one scoped statement, live items only', async () => {
    const db = { $queryRaw: jest.fn().mockResolvedValue([{ n: 7 }]) };
    expect(await countCatalogItems(db as never, BIZ)).toBe(7);
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
    const q = db.$queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(isCatalogScoped(q, BIZ)).toBe(true);
    expect(text(q)).toMatch(/t\.archived_at IS NULL/);
    db.$queryRaw.mockResolvedValue([]);
    expect(await countCatalogItems(db as never, BIZ)).toBe(0);
  });
});
