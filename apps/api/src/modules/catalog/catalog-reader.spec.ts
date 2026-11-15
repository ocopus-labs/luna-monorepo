import { Prisma } from '@prisma/client';
import {
  CatalogReader,
  MenuCache,
  catalogCategoryNamesSql,
  catalogItemImagesSql,
  countCatalogItems,
  emptyMenuResponse,
  readCategories,
  readItemByCode,
  readItemsPage,
  readMenu,
  readPricingMenu,
  readCatalogChanges,
} from './catalog-reader';
import { isCatalogScoped } from './catalog-scope';
import { explodeMenu } from './catalog-shape';

/**
 * CAT-4 reader (foundations plan §3.6–3.8): one scoped statement per read,
 * the rows are the only source (CAT-7a), no head is the empty menu. The SQL itself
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
  head: { ...HEAD },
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

  it('UI-4b stock=out narrows to linked items with nothing on hand, in this business only', async () => {
    const d = db(fresh({ total: 0, order: [] }));
    await readItemsPage(d as never, BIZ, {
      limit: 10,
      offset: 0,
      stock: 'out',
    });
    const [sql] = d.statements;
    const t = sql.sql.replace(/\s+/g, ' ');
    // One CTE over the maintained stock state of this business, inside the
    // catalog scope: some current size out, none current not out.
    expect(t).toContain(
      'catalog_sold_out AS MATERIALIZED ( SELECT t.catalog_id, t.id FROM catalog_items t JOIN catalog_scope s ON s.id = t.catalog_id',
    );
    expect(t).toContain(
      "EXISTS ( SELECT 1 FROM catalog_stock_state ss WHERE ss.business_id = ? AND ss.menu_item_id = t.id AND ss.state = 'out'",
    );
    expect(t).toContain(
      "AND NOT EXISTS ( SELECT 1 FROM catalog_stock_state ss WHERE ss.business_id = ? AND ss.menu_item_id = t.id AND ss.state <> 'out'",
    );
    // A deleted variant's leftover row doesn't count; a plain item counts its own.
    expect(t).toContain(
      "ss.option_id <> '' AND EXISTS ( SELECT 1 FROM catalog_variants v",
    );
    expect(t).toContain(
      "ss.option_id = '' AND NOT EXISTS ( SELECT 1 FROM catalog_variants w",
    );
    expect(t).toContain(
      '(t.catalog_id, t.id) IN (SELECT catalog_id, id FROM catalog_sold_out)',
    );
    // The CTE comes before the page's match (it is read there).
    expect(t.indexOf('catalog_sold_out AS')).toBeLessThan(
      t.indexOf('catalog_match AS'),
    );
    expect(isCatalogScoped(sql, BIZ)).toBe(true);
    expect(sql.values).not.toContain('biz-2');
    // Without the filter nothing joins recipes.
    const plain = db(fresh({ total: 0, order: [] }));
    await readItemsPage(plain as never, BIZ, { limit: 10, offset: 0 });
    expect(plain.statements[0].sql).not.toContain('catalog_sold_out');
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
      // …a live code (item or variant, RX-17) or a combo component's id.
      expect(t).toMatch(
        /t\.barcode IN \(SELECT code FROM catalog_twin_codes WHERE kind = 'b'\)/,
      );
      expect(t).toMatch(
        /SELECT v\.catalog_id, v\.item_id FROM catalog_variants v WHERE v\.catalog_id = /,
      );
      expect(t).toMatch(
        /SELECT c\.component_item_id FROM catalog_combo_components c/,
      );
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

  it('CAT-7a: a head with no rows is an empty catalog; nothing names the JSON', async () => {
    const d = db({ head: { ...HEAD }, rows: {}, overrides: [] });
    const menu = await readMenu(d as never, BIZ);
    expect(menu.items).toEqual([]);
    expect(menu.revision).toBe(HEAD.revision);
    expect((await readPricingMenu(d as never, BIZ, ['i-1'])).items).toEqual([]);
    expect(
      await readItemByCode(d as never, BIZ, 'sku', 'FR-1'),
    ).toBeUndefined();
    expect(
      await readItemsPage(d as never, BIZ, { limit: 5, offset: 0 }),
    ).toEqual({ items: [], total: 0 });
    expect(d.$queryRaw).toHaveBeenCalledTimes(4);
    for (const call of d.$queryRaw.mock.calls) {
      const sql = (call[0] as Prisma.Sql).sql;
      expect(sql).not.toMatch(/h\.categories|\bstale\b/);
      // The head's catalog is the business's own, resolved in the statement.
      expect(sql).toMatch(
        /\(SELECT c\.id FROM catalogs c WHERE c\.business_id = \?\) AS "catalogId"/,
      );
    }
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
    ).toEqual({ items: [], total: 0 });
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

  it('CQ-20: a page reads like the menu (category order, then position, then name)', async () => {
    const d = db(fresh({ total: 0, order: [] }));
    await readItemsPage(d as never, BIZ, { limit: 10, offset: 0 });
    const t = d.statements[0].sql.replace(/\s+/g, ' ');
    const order =
      'ORDER BY cat_sort NULLS LAST, cat_name NULLS LAST, category_id, sort, name_key, created_at, id';
    // The page and the order it is returned in agree.
    expect(t.split(order).length - 1).toBe(2);
    // The category is the item's own catalog's first (LOC-1), in the read scope.
    expect(t).toContain(
      'FROM catalog_categories c JOIN catalog_scope cs ON cs.id = c.catalog_id WHERE c.id = t.category_id ORDER BY (c.catalog_id = t.catalog_id) DESC LIMIT 1',
    );
    expect(t).toContain('lower(t.name) AS name_key');
    expect(isCatalogScoped(d.statements[0], BIZ)).toBe(true);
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
      const rows = t.slice(at);
      expect(rows).toMatch(/JOIN catalog_scope s ON s\.id = t\.catalog_id /);
      // LOC-1: one row per id; a brand row whose id an own row uses is out.
      expect(rows).toMatch(
        /t\.catalog_id = \(SELECT catalog_id FROM catalog_rhead\) OR NOT EXISTS/,
      );
      expect(rows).not.toMatch(/DISTINCT ON/);
      // Rows only (CAT-7a): no head, nothing; never the retired JSON.
      expect(rows).toMatch(/WHERE EXISTS \(SELECT 1 FROM catalog_rhead\)/);
      expect(rows).not.toMatch(/UNION ALL/);
      expect(t).not.toMatch(/m\.categories/);
      // Every bound value is the business (no other tenant can be named).
      expect(new Set(q.values)).toEqual(new Set([BIZ]));
    }
    expect(text(catalogItemImagesSql(BIZ))).toMatch(/t\.archived_at IS NULL/);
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

describe('readCatalogChanges (RX-17, CAT-10a)', () => {
  it('ONE scoped statement: head, change records of this business only, own twins (LOC-1); `since` bound', async () => {
    const d = db(fresh({ delta: { ok: true, changed: ['i-1', 'gone'] } }));
    const out = await readCatalogChanges(d as never, BIZ, 2);
    expect(d.$queryRaw).toHaveBeenCalledTimes(1);
    const [sql] = d.statements;
    expect(isCatalogScoped(sql, BIZ)).toBe(true);
    const t = sql.sql.replace(/\s+/g, ' ');
    expect(t).toMatch(/FROM menu_revisions m WHERE m\.business_id = \?/);
    expect(t).toMatch(
      /catalog_sel AS \( SELECT catalog_id, id FROM catalog_sel0 UNION/,
    );
    expect(sql.values).toContain(2);
    expect(sql.values).not.toContain('biz-2');
    // The changed items as the menu assembles them; ids not on it removed.
    expect(out).toMatchObject({
      full: false,
      since: 2,
      revision: 3,
      removedItemIds: ['gone'],
    });
    const changes = out as Extract<typeof out, { full: false }>;
    expect(changes.items.map((i) => i.id)).toEqual(['i-1', 'i-2']);
    expect(changes.categories.map((c) => c.id)).toEqual(['c-1']);
  });

  it('not covered (a revision without records, pruned, ahead): full with the head revision', async () => {
    const d = db({
      head: { ...HEAD },
      rows: null,
      overrides: null,
      delta: { ok: false, changed: null },
    });
    expect(await readCatalogChanges(d as never, BIZ, 1)).toEqual({
      full: true,
      since: 1,
      revision: 3,
    });
  });

  it('no head: an empty delta from 0, else full at revision 0', async () => {
    expect(
      await readCatalogChanges(db(undefined) as never, BIZ, 0),
    ).toMatchObject({
      full: false,
      since: 0,
      revision: 0,
      items: [],
      removedItemIds: [],
    });
    expect(await readCatalogChanges(db(undefined) as never, BIZ, 4)).toEqual({
      full: true,
      since: 4,
      revision: 0,
    });
  });
});
