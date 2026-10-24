import { Prisma } from '@prisma/client';
import {
  CatalogAdoptRepository,
  catalogItemAliasesSql,
  mapOption,
} from './catalog-adopt';
import { isCatalogScoped, isCatalogWriteScoped } from './catalog-scope';

/**
 * CAT-8b adopt: option mapping (never guessed), tenant scoping of every
 * statement over catalog rows, and "refused = nothing written". The real
 * transaction (archive, recipes, stock, favorites, alias, revision, reports)
 * runs on pos_test in test/catalog-adopt.e2e-spec.ts.
 */
describe('mapOption', () => {
  const y = [
    { slot: 'sizes' as const, id: 'y-l', name: 'Large' },
    { slot: 'sizes' as const, id: 'y-r', name: 'Regular' },
    { slot: 'addOns' as const, id: 'y-c', name: 'Cheese' },
    { slot: 'addOns' as const, id: 'y-c2', name: 'cheese ' },
  ];

  it('takes an explicit mapping only when it names an option of Y', () => {
    const invalid: string[] = [];
    expect(mapOption('x-1', undefined, y, { 'x-1': 'y-r' }, invalid)).toBe(
      'y-r',
    );
    expect(mapOption('x-1', undefined, y, { 'x-1': 'nope' }, invalid)).toBe(
      null,
    );
    expect(invalid).toEqual(['nope']);
  });

  it('then the same option id, then one same-list option of the same name', () => {
    const inv: string[] = [];
    // Same id, same list and name: it.
    expect(
      mapOption(
        'y-l',
        { slot: 'sizes', id: 'y-l', name: 'Large' },
        y,
        undefined,
        inv,
      ),
    ).toBe('y-l');
    // Same id but another option (ids are unique only per catalog): never
    // by id; the name decides (here Regular → y-r).
    expect(
      mapOption(
        'y-l',
        { slot: 'sizes', id: 'y-l', name: 'regular' },
        y,
        undefined,
        inv,
      ),
    ).toBe('y-r');
    expect(
      mapOption(
        'y-c',
        { slot: 'sizes', id: 'y-c', name: 'Cheese' },
        y,
        undefined,
        inv,
      ),
    ).toBe(null);
    expect(mapOption('y-l', undefined, y, undefined, inv)).toBe(null);
    // Inner spaces collapse as menu-option-ids compares names.
    expect(
      mapOption(
        'x-9',
        { slot: 'sizes', id: 'x-9', name: 'Re  gular' },
        [{ slot: 'sizes', id: 'y-9', name: 're gular' }],
        undefined,
        inv,
      ),
    ).toBe('y-9');
    expect(
      mapOption(
        'x-l',
        { slot: 'sizes', id: 'x-l', name: ' large' },
        y,
        undefined,
        inv,
      ),
    ).toBe('y-l');
    // Same name in another list doesn't count.
    expect(
      mapOption(
        'x-r',
        { slot: 'spiceLevels', id: 'x-r', name: 'Regular' },
        y,
        undefined,
        inv,
      ),
    ).toBe(null);
    // Two matches: ambiguous, never guessed.
    expect(
      mapOption(
        'x-c',
        { slot: 'addOns', id: 'x-c', name: 'Cheese' },
        y,
        undefined,
        inv,
      ),
    ).toBe(null);
    expect(inv).toEqual([]);
  });
});

describe('catalogItemAliasesSql', () => {
  it('is one scoped statement bound to the business', () => {
    const sql = catalogItemAliasesSql('b-1');
    expect(isCatalogScoped(sql, 'b-1')).toBe(true);
    expect(sql.text).toMatch(/FROM catalog_item_aliases a/);
    expect(sql.values).toContain('b-1');
    expect(sql.values.filter((v) => v === 'b-1')).toHaveLength(3);
  });
});

describe('CatalogAdoptRepository', () => {
  /** A tx whose raw reads answer by SQL shape; records every statement. */
  function fakeTx(opts: {
    franchiseId?: string | null;
    brandCurrency?: string;
    local?: boolean;
    brand?: boolean;
  }) {
    const seen: Prisma.Sql[] = [];
    const answer = (sql: Prisma.Sql): unknown[] => {
      const t = sql.text;
      if (/FROM businesses WHERE id/.test(t))
        return opts.franchiseId === null
          ? []
          : [{ currency: 'INR', franchiseId: opts.franchiseId ?? 'f-1' }];
      if (/FROM catalogs WHERE franchise_id/.test(t))
        return [{ id: 'cat-f', currency: opts.brandCurrency ?? 'INR' }];
      if (/FROM menu_items h/.test(t))
        return [
          {
            revision: 4,
            rowsRevision: 4,
            catalogId: 'cat-own',
            ownCatalogId: 'cat-own',
          },
        ];
      if (
        /archived_at IS NOT NULL AS archived\s+FROM catalog_items t JOIN catalog_write_scope/.test(
          t,
        )
      )
        return opts.local === false
          ? []
          : [{ id: 'x', name: 'House', archived: false }];
      if (/AS shadowed/.test(t))
        return opts.brand === false
          ? []
          : [
              {
                id: 'y',
                name: 'Brand',
                catalogId: 'cat-f',
                archived: false,
                hidden: false,
                shadowed: false,
              },
            ];
      if (/staff_favorites/.test(t)) return [{ moved: 0, merged: 0 }];
      return [];
    };
    const tx = {
      // A Prisma.Sql, or a tagged template (strings, ...values).
      $queryRaw: jest.fn(
        (q: Prisma.Sql | TemplateStringsArray, ...v: unknown[]) => {
          const sql = Array.isArray(q)
            ? Prisma.sql(q as TemplateStringsArray, ...v)
            : (q as Prisma.Sql);
          seen.push(sql);
          return Promise.resolve(answer(sql));
        },
      ),
      $executeRaw: jest.fn(() => Promise.resolve(1)),
      recipe: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn(),
      },
    };
    return { tx, seen };
  }
  const catalog = {
    lockHeadInTx: jest.fn().mockResolvedValue({ revision: 4 }),
    writeInExistingTx: jest.fn(),
  };
  const repo = new CatalogAdoptRepository(catalog as never);
  const input = {
    businessId: 'b-1',
    franchiseId: 'f-1',
    localItemId: 'x',
    brandItemId: 'y',
  };

  beforeEach(() => jest.clearAllMocks());

  it('every statement over catalog rows is scoped to the business (write scope for X, read scope for Y)', async () => {
    const { tx, seen } = fakeTx({});
    const plan = await repo.plan(tx as never, input);
    expect(plan.blockers).toEqual([]);
    const catalogRows = seen.filter((s) =>
      /\bcatalog_(items|options|option_groups|combo_components|group_items)\b/.test(
        s.text,
      ),
    );
    expect(catalogRows.length).toBeGreaterThanOrEqual(5);
    for (const s of catalogRows) {
      expect(isCatalogScoped(s, 'b-1') || isCatalogWriteScoped(s, 'b-1')).toBe(
        true,
      );
    }
    // Recipes are read for this business only.
    expect(tx.recipe.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ businessId: 'b-1' }),
      }),
    );
  });

  it('a business outside the franchise is a 404', async () => {
    const { tx } = fakeTx({ franchiseId: 'f-other' });
    await expect(repo.plan(tx as never, input)).rejects.toMatchObject({
      status: 404,
    });
  });

  it('refused (currency) = 409 CATALOG_ADOPT_REFUSED and nothing written', async () => {
    const { tx } = fakeTx({ brandCurrency: 'AED', brand: false });
    await expect(repo.apply(tx as never, input)).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'CATALOG_ADOPT_REFUSED',
        details: {
          blockers: [expect.objectContaining({ code: 'currency_mismatch' })],
        },
      },
    });
    expect(catalog.writeInExistingTx).not.toHaveBeenCalled();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.recipe.updateMany).not.toHaveBeenCalled();
  });

  it('a missing own item or brand item blocks with its own reason', async () => {
    const { tx } = fakeTx({ local: false, brand: false });
    const plan = await repo.plan(tx as never, input);
    expect(plan.blockers.map((b) => b.code)).toEqual([
      'local_item_not_found',
      'brand_item_out_of_scope',
    ]);
  });
});
