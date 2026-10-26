import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { BrandCatalogRepository } from './catalog-brand.repository';
import { NO_CATALOG_CHANGE } from './catalog.repository';
import {
  brandOwner,
  isBrandWriteScoped,
  isCatalogScoped,
  isCatalogWriteScoped,
} from './catalog-scope';
import { explodeMenu, type RowSet } from './catalog-shape';
import { assertRowsBelong } from './catalog-rows.store';

/**
 * CAT-8a (foundations plan §3.4, §3.5): the brand writer's transaction shape
 * over a mocked transaction: the brand catalog row locked first, every
 * catalog-row statement on the brand write scope bound to the franchise
 * (never an outlet's), the policy re-applied to overrides, then the member
 * fan-out; override writes resolved in the outlet's read scope under a
 * share lock and refused by policy before anything is written.
 */

const F = 'fr-1';
const BRAND = 'brand-cat';
const BIZ = 'biz-1';
const T0 = '2026-01-01T00:00:00.000Z';

const blob = () => ({
  categories: [
    {
      id: 'c1',
      name: 'Mains',
      sortOrder: 1,
      isActive: true,
      createdAt: T0,
      updatedAt: T0,
    },
  ],
  items: [
    {
      id: 'i1',
      name: 'Burger',
      price: 200,
      categoryId: 'c1',
      isAvailable: true,
      sortOrder: 1,
      createdAt: T0,
      updatedAt: T0,
    },
  ],
  modifierGroups: [],
  groups: [],
});

function brandRows(): RowSet {
  const rows = explodeMenu(blob(), {
    businessId: F,
    catalogId: BRAND,
    head: { revision: 0, menuVersion: 1 },
    now: T0,
    scopeKey: `f:${F}`,
  }).rows;
  for (const k of [
    'categories',
    'items',
    'optionGroups',
    'options',
    'groups',
  ] as const) {
    for (const r of rows[k] as { version?: number }[]) r.version = 2;
  }
  return rows;
}

const sqlOf = (args: unknown[]): Prisma.Sql =>
  Array.isArray(args[0])
    ? Prisma.sql(args[0] as readonly string[], ...args.slice(1))
    : (args[0] as Prisma.Sql);

function setup(
  opts: {
    noBrand?: boolean;
    affected?: string[];
    target?: Partial<{
      brandPrice: string | null;
      ownTwin: boolean;
      pricePolicy: string;
      priceBandPct: string | null;
      lockedFields: string[];
    }> | null;
  } = {},
) {
  const statements: Prisma.Sql[] = [];
  const lists: Partial<RowSet> = { ...brandRows() };
  delete lists.head;
  const tx = {
    $queryRaw: jest.fn((...args: unknown[]) => {
      const q = sqlOf(args);
      statements.push(q);
      if (
        /FROM catalogs WHERE franchise_id = \$?\??/.test(
          q.sql.replace(/\s+/g, ' '),
        ) &&
        q.sql.includes('price_policy AS')
      ) {
        return Promise.resolve(
          opts.noBrand
            ? []
            : [
                {
                  id: BRAND,
                  franchiseId: F,
                  currency: 'INR',
                  pricePolicy: 'free',
                  priceBandPct: null,
                  lockedFields: [],
                },
              ],
        );
      }
      if (q.sql.includes('json_build_object')) {
        return Promise.resolve([{ rows: structuredClone(lists) }]);
      }
      if (q.sql.includes('WITH pol AS')) {
        return Promise.resolve(
          (opts.affected ?? []).map((businessId) => ({ businessId })),
        );
      }
      if (q.sql.includes('"ownTwin"')) {
        if (opts.target === null) return Promise.resolve([]);
        return Promise.resolve([
          {
            catalogId: BRAND,
            pricePolicy: 'free',
            priceBandPct: null,
            lockedFields: [],
            brandPrice: '200.0000',
            ownTwin: false,
            ...opts.target,
          },
        ]);
      }
      return Promise.resolve([]);
    }),
    $executeRaw: jest.fn((...args: unknown[]) => {
      const q = sqlOf(args);
      statements.push(q);
      if (/^WITH[\s\S]*UPDATE "catalog_/.test(q.sql)) {
        return Promise.resolve((q.sql.match(/::int\)/g) ?? []).length);
      }
      if (q.sql.includes('INSERT INTO "catalog_')) {
        return Promise.resolve((q.sql.match(/\),\s*\(/g) ?? []).length + 1);
      }
      return Promise.resolve(1);
    }),
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const catalog = {
    bumpFranchiseMembersInTx: jest.fn(() =>
      Promise.resolve([
        { businessId: 'a', revision: 5 },
        { businessId: 'b', revision: 9 },
      ]),
    ),
    bumpRevisionInTx: jest.fn((_tx: unknown, id: string) =>
      Promise.resolve(id === 'a' ? 6 : 10),
    ),
    writeOverrideInTx: jest.fn(() => Promise.resolve(42)),
    deleteOverrideInTx: jest.fn(() => Promise.resolve(43)),
  };
  const repo = new BrandCatalogRepository(prisma as never, catalog as never);
  const text = () => statements.map((s) => s.sql.replace(/\s+/g, ' ').trim());
  return { repo, tx, prisma, catalog, statements, text };
}

describe('BrandCatalogRepository.writeBrand (CAT-8a)', () => {
  it('locks the brand row, writes on the brand write scope, re-applies the policy, then fans out', async () => {
    const { repo, catalog, statements, text } = setup();
    const out = await repo.writeBrand(F, (m) => {
      m.items[0].price = 210;
      m.items.push({
        id: 'i2',
        name: 'Cola',
        price: 60,
        categoryId: 'c1',
        isAvailable: true,
        sortOrder: 2,
        barcode: '890100',
        createdAt: T0,
        updatedAt: T0,
      });
    });
    const t = text();
    expect(t[0]).toMatch(/FROM catalogs WHERE franchise_id = \? FOR UPDATE$/);
    expect(t[1]).toMatch(
      /^WITH catalog_write_scope AS \( SELECT c\.id FROM catalogs c WHERE c\.franchise_id = \? \) SELECT json_build_object/,
    );
    // Every catalog-row statement: the brand write scope, bound to F; never
    // an outlet's write scope or the read scope.
    const rowStatements = statements.filter((s) =>
      /"catalog_(items|categories|options|option_groups|groups|codes|item_food)"/.test(
        s.sql,
      ),
    );
    expect(rowStatements.length).toBeGreaterThan(0);
    for (const s of rowStatements) {
      expect(isBrandWriteScoped(s, F)).toBe(true);
      expect(isCatalogWriteScoped(s)).toBe(false);
    }
    // Inserts name the brand catalog; the code row's scope key is derived
    // from the catalog's owner in SQL.
    const inserts = statements.filter((s) =>
      s.sql.includes('INSERT INTO "catalog_'),
    );
    for (const s of inserts) expect(s.values).toContain(BRAND);
    expect(t.some((x) => x.includes('WITH pol AS'))).toBe(true);
    expect(catalog.bumpFranchiseMembersInTx).toHaveBeenCalledWith(
      expect.anything(),
      F,
      {
        newIds: {
          items: ['i2'],
          categories: [],
          modifierGroups: [],
          groups: [],
        },
        newCodes: ['b:890100'],
        // Only items moved on the brand menu: members patch with them.
        itemIds: ['i1', 'i2'],
        fullFor: new Set(),
      },
    );
    expect(out).toMatchObject({
      written: true,
      members: [{ businessId: 'a' }, { businessId: 'b' }],
    });
    expect(out.menu.items.find((i) => i.id === 'i1')?.price).toBe(210);
  });

  it('a brand without a catalog is a 404; nothing is written', async () => {
    const { repo, catalog, tx } = setup({ noBrand: true });
    await expect(repo.writeBrand(F, () => undefined)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(catalog.bumpFranchiseMembersInTx).not.toHaveBeenCalled();
  });

  it('a no-op (or an unchanged draft) writes nothing and bumps nobody', async () => {
    const { repo, catalog, tx } = setup();
    const a = await repo.writeBrand(F, () => NO_CATALOG_CHANGE);
    const b = await repo.writeBrand(F, () => 'same');
    expect([a.written, b.written]).toEqual([false, false]);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(catalog.bumpFranchiseMembersInTx).not.toHaveBeenCalled();
  });

  it('a stale expectedVersion is a 409 before anything is written', async () => {
    const { repo, tx } = setup();
    await expect(
      repo.writeBrand(F, () => undefined, {
        expect: [{ kind: 'item', id: 'i1', version: 1 }],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('outlet-only data (POS layout, staff, resources) never reaches brand rows', async () => {
    const { repo, statements } = setup();
    await repo.writeBrand(F, (m) => {
      m.posLayout = {
        tabs: [{ id: 't1', type: 'category', referenceId: 'c1', sortOrder: 1 }],
      } as never;
      (m.items[0] as unknown as Record<string, unknown>).eligibleStaffIds = [
        'u',
      ];
      m.items[0].name = 'Burger 2';
    });
    expect(
      statements.some((s) =>
        /catalog_pos_tabs|catalog_item_service_staff/.test(s.sql),
      ),
    ).toBe(false);
  });
});

describe('BrandCatalogRepository.setBrandPolicy (CAT-8a)', () => {
  it('updates the policy under the brand lock and bumps only the outlets whose overrides changed', async () => {
    const { repo, catalog, text } = setup({ affected: ['a', 'b'] });
    const out = await repo.setBrandPolicy(F, {
      pricePolicy: 'band',
      priceBandPct: 10,
    });
    const t = text();
    expect(t[0]).toMatch(/FOR UPDATE$/);
    expect(t[1]).toMatch(/^UPDATE catalogs SET price_policy = \?/);
    expect(t[2]).toContain('WITH pol AS');
    expect(catalog.bumpRevisionInTx.mock.calls.map((c) => c[1])).toEqual([
      'a',
      'b',
    ]);
    expect(out.catalog).toMatchObject({
      pricePolicy: 'band',
      priceBandPct: '10.00',
    });
    expect(out.members).toEqual([
      { businessId: 'a', revision: 6 },
      { businessId: 'b', revision: 10 },
    ]);
  });
});

describe('BrandCatalogRepository overrides (CAT-8a)', () => {
  it('resolves the target in the outlet read scope under a share lock, checks the policy, then writes', async () => {
    const { repo, catalog, statements } = setup();
    const out = await repo.writeOutletOverride(
      BIZ,
      'item',
      'i1',
      { price: '180' },
      'u-1',
    );
    // Lock first, then read (a fresh snapshot after any brand write the
    // lock waited for): the brand price is never read before the lock.
    const lockAt = statements.findIndex((s) => /FOR SHARE OF c/.test(s.sql));
    const readAt = statements.findIndex((s) => s.sql.includes('"ownTwin"'));
    expect(lockAt).toBeGreaterThanOrEqual(0);
    expect(readAt).toBe(lockAt + 1);
    expect(statements[lockAt].sql).not.toContain('price');
    expect(statements[readAt].sql).not.toMatch(/FOR SHARE/);
    for (const i of [lockAt, readAt]) {
      expect(isCatalogScoped(statements[i], BIZ)).toBe(true);
    }
    expect(catalog.writeOverrideInTx).toHaveBeenCalledWith(
      expect.anything(),
      BIZ,
      {
        catalogId: BRAND,
        targetKind: 'item',
        targetId: 'i1',
        price: '180',
        updatedBy: 'u-1',
      },
    );
    expect(out).toEqual({ revision: 42, catalogId: BRAND });
  });

  it('a policy refusal writes nothing', async () => {
    const { repo, catalog } = setup({
      target: { pricePolicy: 'band', priceBandPct: '10', lockedFields: [] },
    });
    await expect(
      repo.writeOutletOverride(BIZ, 'item', 'i1', { price: '250' }, null),
    ).rejects.toBeInstanceOf(BadRequestException);
    const locked = setup({ target: { pricePolicy: 'locked' } });
    await expect(
      locked.repo.writeOutletOverride(
        BIZ,
        'item',
        'i1',
        { price: '200' },
        null,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(catalog.writeOverrideInTx).not.toHaveBeenCalled();
    expect(locked.catalog.writeOverrideInTx).not.toHaveBeenCalled();
  });

  it('an own item is a 400; a target outside the scope (or archived) a 404', async () => {
    const own = setup({ target: { ownTwin: true } });
    await expect(
      own.repo.writeOutletOverride(BIZ, 'item', 'x', { price: '1' }, null),
    ).rejects.toBeInstanceOf(BadRequestException);
    const missing = setup({ target: { brandPrice: null } });
    await expect(
      missing.repo.writeOutletOverride(BIZ, 'item', 'x', { price: '1' }, null),
    ).rejects.toBeInstanceOf(NotFoundException);
    const none = setup({ target: null });
    await expect(
      none.repo.deleteOutletOverride(BIZ, 'option', 'x'),
    ).rejects.toBeInstanceOf(NotFoundException);
    for (const s of [own, missing, none]) {
      expect(s.catalog.writeOverrideInTx).not.toHaveBeenCalled();
      expect(s.catalog.deleteOverrideInTx).not.toHaveBeenCalled();
    }
  });

  it('delete goes through the head-locked repository path', async () => {
    const { repo, catalog } = setup();
    expect(await repo.deleteOutletOverride(BIZ, 'option', 'o1')).toEqual({
      revision: 43,
    });
    expect(catalog.deleteOverrideInTx).toHaveBeenCalledWith(
      expect.anything(),
      BIZ,
      {
        catalogId: BRAND,
        targetKind: 'option',
        targetId: 'o1',
      },
    );
  });
});

describe('assertRowsBelong with a brand owner (CAT-8a)', () => {
  it('brand rows name the brand catalog, carry no business and an f: code scope', () => {
    const rows = brandRows();
    expect(() => assertRowsBelong(rows, brandOwner(F), BRAND)).not.toThrow();
    expect(() =>
      assertRowsBelong(
        { posTabs: [{ businessId: 'biz-1', catalogId: BRAND }] as never },
        brandOwner(F),
        BRAND,
      ),
    ).toThrow(/names another catalog or business/);
    expect(() =>
      assertRowsBelong(
        { codes: [{ catalogId: BRAND, scopeKey: 'b:biz-1' }] as never },
        brandOwner(F),
        BRAND,
      ),
    ).toThrow();
    expect(() =>
      assertRowsBelong(
        { codes: [{ catalogId: BRAND, scopeKey: `f:${F}` }] as never },
        brandOwner(F),
        BRAND,
      ),
    ).not.toThrow();
    // A business owner can't write rows naming the brand's code scope.
    expect(() =>
      assertRowsBelong(
        { codes: [{ catalogId: 'own', scopeKey: `f:${F}` }] as never },
        'biz-1',
        'own',
      ),
    ).toThrow();
  });
});
