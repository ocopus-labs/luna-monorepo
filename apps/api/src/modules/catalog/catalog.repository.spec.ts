import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  CatalogRepository,
  menuDataOf,
  NO_CATALOG_CHANGE,
} from './catalog.repository';
import { isCatalogScoped, isCatalogWriteScoped } from './catalog-scope';
import { explodeMenu, type RowSet } from './catalog-shape';
import { priceBookOf } from 'src/lib/sync/price-book';

/**
 * CAT-3 (foundations plan §3.5): the repository's transaction shape over a
 * mocked transaction client. Statement order (lock → read → row change →
 * head + compat copy → change feed → price book), every catalog-row
 * statement on the local-only write scope, 409 on a stale version, the
 * self-heal of rows behind the head, and no write at all for a no-op.
 */

const BIZ = 'biz-1';
const CAT = 'cat-own';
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
      price: 100,
      categoryId: 'c1',
      isAvailable: true,
      sortOrder: 1,
      createdAt: T0,
      updatedAt: T0,
    },
    {
      id: 'i2',
      name: 'Fries',
      price: 50,
      categoryId: 'c1',
      isAvailable: true,
      sortOrder: 2,
      createdAt: T0,
      updatedAt: T0,
    },
  ],
  modifierGroups: [],
  groups: [],
});

function rowsOf(menu: unknown, version = 3): RowSet {
  const rows = explodeMenu(menu, {
    businessId: BIZ,
    catalogId: CAT,
    head: { revision: 7, menuVersion: 1 },
    now: T0,
  }).rows;
  for (const k of [
    'categories',
    'items',
    'optionGroups',
    'options',
    'groups',
  ] as const) {
    for (const r of rows[k] as { version?: number }[]) r.version = version;
  }
  return rows;
}

const sqlOf = (args: unknown[]): Prisma.Sql =>
  Array.isArray(args[0])
    ? Prisma.sql(args[0] as unknown as TemplateStringsArray, ...args.slice(1))
    : (args[0] as Prisma.Sql);

function setup(
  opts: {
    rowsRevision?: number | null;
    catalogId?: string | null;
    rows?: RowSet;
    /** LOC-1: brand rows and overrides the writer's read returns. */
    brand?: RowSet;
    overrides?: unknown[];
    members?: string[];
    /** Rows the override INSERT reports (0 = target not in scope). */
    overrideInserted?: number;
    /**
     * RX-17b: rows the v3 delta INSERT reports (default 1; 0 = no previous
     * book row, so the full book is written).
     */
    pricePatch?: number;
  } = {},
) {
  const statements: Prisma.Sql[] = [];
  const rows = opts.rows ?? rowsOf(blob());
  const lists: Partial<RowSet> = { ...rows };
  delete lists.head;
  const brandLists: Partial<RowSet> | undefined = opts.brand && {
    ...opts.brand,
  };
  if (brandLists) delete brandLists.head;
  const tx = {
    $queryRaw: jest.fn((...args: unknown[]) => {
      const q = sqlOf(args);
      statements.push(q);
      if (/FROM menu_items h\s+WHERE h\.business_id/.test(q.sql)) {
        return Promise.resolve([
          {
            id: 'head-1',
            revision: 7,
            rowsRevision:
              opts.rowsRevision === undefined ? 7 : opts.rowsRevision,
            catalogId: opts.catalogId === undefined ? CAT : opts.catalogId,
            ownCatalogId: CAT,
            menuVersion: '1.00',
            lastPublished: null,
          },
        ]);
      }
      if (/FROM businesses WHERE franchise_id/.test(q.sql)) {
        return Promise.resolve((opts.members ?? []).map((id) => ({ id })));
      }
      if (/FROM catalogs\s+WHERE franchise_id = ANY/.test(q.sql)) {
        return Promise.resolve([{ id: 'brand-catalog' }]);
      }
      if (q.sql.includes('json_build_object')) {
        return Promise.resolve([
          {
            rows: structuredClone(lists),
            ...(brandLists && { brand: structuredClone(brandLists) }),
            ...(opts.overrides && { overrides: opts.overrides }),
          },
        ]);
      }
      return Promise.resolve([]);
    }),
    $executeRaw: jest.fn((...args: unknown[]) => {
      const q = sqlOf(args);
      statements.push(q);
      // A versioned UPDATE … FROM (VALUES …) reports one row per tuple.
      if (/^WITH[\s\S]*UPDATE "catalog_/.test(q.sql)) {
        return Promise.resolve((q.sql.match(/::int\)/g) ?? []).length);
      }
      // A (guarded) INSERT reports one row per VALUES tuple.
      if (q.sql.includes('INSERT INTO "catalog_')) {
        return Promise.resolve((q.sql.match(/\),\s*\(/g) ?? []).length + 1);
      }
      if (q.sql.includes('INSERT INTO catalog_outlet_overrides')) {
        return Promise.resolve(opts.overrideInserted ?? 1);
      }
      if (q.sql.includes('WITH prev AS')) {
        return Promise.resolve(opts.pricePatch ?? 1);
      }
      return Promise.resolve(1);
    }),
  };
  const prisma = {
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const repo = new CatalogRepository(prisma as never);
  const text = () => statements.map((s) => s.sql.replace(/\s+/g, ' ').trim());
  return { repo, tx, prisma, statements, text };
}

const rename =
  (id: string, name: string) =>
  (m: { items: { id: string; name: string; updatedAt?: string }[] }) => {
    const item = m.items.find((i) => i.id === id);
    item.name = name;
    item.updatedAt = '2026-10-24T00:00:00.000Z';
  };

describe('CatalogRepository.write (CAT-3)', () => {
  it('one transaction: lock, read, row UPDATE, head, change feed, price book', async () => {
    const { repo, prisma, text } = setup();
    const out = await repo.write(BIZ, rename('i1', 'Big Burger'), {
      expect: [{ kind: 'item', id: 'i1', version: 3 }],
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    const t = text();
    expect(t[0]).toMatch(
      /FROM menu_items h WHERE h\.business_id = \? .*FOR UPDATE OF h/,
    );
    expect(t[1]).toMatch(/^WITH catalog_write_scope AS .*json_build_object/);
    expect(t[2]).toMatch(
      /^WITH catalog_write_scope AS .* UPDATE "catalog_items" t SET .* version = t\.version \+ 1 .* AND t\.version = v\."__v"/,
    );
    // CAT-7a: the head carries the revision only, never a JSON copy.
    expect(t[3]).toMatch(
      /^UPDATE menu_items SET revision = \?, rows_revision = \?/,
    );
    expect(t[3]).not.toMatch(/categories/);
    expect(t[4]).toContain('"change_log"');
    expect(t[5]).toContain('"menu_revisions"');
    expect(t).toHaveLength(6);
    expect(out).toMatchObject({ written: true, revision: 8 });
    expect(out.menu.items.find((i) => i.id === 'i1')).toMatchObject({
      name: 'Big Burger',
      version: 4,
    });
    expect(out.menu.items.find((i) => i.id === 'i2')?.version).toBe(3);
  });

  it('every catalog-row statement is on the local write scope, bound to the business', async () => {
    const { repo, statements } = setup();
    await repo.write(BIZ, (m) => {
      m.items.splice(1, 1); // archive i2
      m.categories.push({
        id: 'c2',
        name: 'Drinks',
        sortOrder: 2,
        isActive: true,
        createdAt: T0,
        updatedAt: T0,
      } as never);
    });
    const rowStatements = statements.filter(
      (s) =>
        /catalog_(items|categories|options|option_groups|groups|codes|item_food)/.test(
          s.sql,
        ) && !s.sql.trimStart().startsWith('INSERT'),
    );
    expect(rowStatements.length).toBeGreaterThan(0);
    for (const s of rowStatements)
      expect(isCatalogWriteScoped(s, BIZ)).toBe(true);
    // Inserts name the business's own catalog only.
    const inserts = statements.filter((s) =>
      s.sql.trimStart().startsWith('INSERT INTO "catalog_'),
    );
    for (const s of inserts) {
      expect(s.values).toContain(CAT);
      expect(s.values).not.toContain('brand-catalog');
    }
  });

  it('a stale expectedVersion is a 409 CATALOG_VERSION_CONFLICT and writes nothing', async () => {
    const { repo, tx } = setup();
    const err = await repo
      .write(BIZ, rename('i1', 'X'), {
        expect: [{ kind: 'item', id: 'i1', version: 2 }],
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'CATALOG_VERSION_CONFLICT',
      details: { kind: 'item', id: 'i1', currentVersion: 3 },
    });
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('without expectedVersion the edit applies to the current row (last writer wins per row)', async () => {
    const { repo } = setup();
    const out = await repo.write(BIZ, rename('i1', 'Y'), {
      expect: [{ kind: 'item', id: 'i1' }],
    });
    expect(out.written).toBe(true);
  });

  it('a no-op mutation writes nothing and keeps the revision', async () => {
    const { repo, tx } = setup();
    const out = await repo.write(BIZ, () => NO_CATALOG_CHANGE);
    expect(out).toMatchObject({ written: false, revision: 7 });
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('CAT-7a: rows behind the head are still the truth (never rebuilt from JSON)', async () => {
    const { repo, text, statements } = setup({ rowsRevision: 6 });
    const out = await repo.write(BIZ, rename('i1', 'Z'));
    // The price book of the new revision is exactly the menu the rows give
    // (RX-17b: the head wasn't current, so the full book, never a delta on
    // a previous book the rows may not match).
    expect(statements.some((s) => s.sql.includes('WITH prev AS'))).toBe(false);
    const book = statements.find(
      (s) =>
        s.sql.includes('"menu_revisions"') && !s.sql.includes('WITH prev AS'),
    );
    expect(book.values.slice(0, 2)).toEqual([BIZ, 8]);
    expect(JSON.parse(book.values[2] as string)).toEqual(
      JSON.parse(JSON.stringify(priceBookOf(menuDataOf(out.menu)))),
    );
    const t = text();
    expect(t.some((q) => /h\.categories/.test(q))).toBe(false);
    expect(out.menu.items.map((i) => i.name)).toEqual(['Z', 'Fries']);
    // Only the edited row moved; the head now says the rows are current.
    expect(out.menu.items.find((i) => i.id === 'i2')?.version).toBe(3);
    expect(t.find((q) => q.startsWith('UPDATE menu_items'))).toMatch(
      /SET revision = \?, rows_revision = \?, catalog_id = \?/,
    );
  });

  it('CAT-7a: a head with no catalog yet edits an empty catalog (no JSON read)', async () => {
    const { repo, text } = setup({
      rowsRevision: null,
      catalogId: null,
      rows: rowsOf({}),
    });
    const out = await repo.write(BIZ, (m) => {
      m.categories.push({
        id: 'c-new',
        name: 'New',
        sortOrder: 1,
        isActive: true,
        createdAt: T0,
        updatedAt: T0,
      } as never);
    });
    expect(out.written).toBe(true);
    expect(out.menu.items).toEqual([]);
    expect(out.menu.categories.map((c) => c.id)).toEqual(['c-new']);
    expect(text().some((q) => /h\.categories/.test(q))).toBe(false);
    // RX-17b: a head not on its own catalog gets the full book, no delta.
    expect(text().some((q) => q.includes('WITH prev AS'))).toBe(false);
    expect(text().some((q) => q.includes('"menu_revisions"'))).toBe(true);
  });

  it('CAT-7a: a no-op on a head not pointing at its rows only re-points it', async () => {
    const { repo, text } = setup({ rowsRevision: null, catalogId: null });
    const out = await repo.write(BIZ, () => NO_CATALOG_CHANGE);
    expect(out).toMatchObject({ written: false, revision: 7 });
    const t = text().filter((q) => q.startsWith('UPDATE menu_items'));
    expect(t).toHaveLength(1);
    expect(t[0]).toMatch(/SET rows_revision = revision, catalog_id = \?/);
    // Nothing a client sees moves: no revision, change feed or price book.
    expect(text().some((q) => /change_log|menu_revisions/.test(q))).toBe(false);
  });

  it('writes the price book of the new revision from the assembled menu', async () => {
    const { repo, statements } = setup({ pricePatch: 0 });
    await repo.write(BIZ, (m) => {
      m.items[0].price = 111;
    });
    const book = statements.find(
      (s) =>
        s.sql.includes('"menu_revisions"') && !s.sql.includes('WITH prev AS'),
    );
    expect(book.values.slice(0, 2)).toEqual([BIZ, 8]);
    const pricing = JSON.parse(book.values[2] as string) as {
      items: { id: string; price: number }[];
    };
    expect(pricing.items.find((i: { id: string }) => i.id === 'i1').price).toBe(
      111,
    );
    // CAT-7a: no statement writes a JSON copy of the menu any more.
    expect(
      statements.some((s) => /menu_items[\s\S]*\bcategories/.test(s.sql)),
    ).toBe(false);
  });
});

describe('CatalogRepository.write: v3 delta price book (RX-17b)', () => {
  const deltaOf = (statements: Prisma.Sql[]) => {
    const all = statements.filter((s) => s.sql.includes('"menu_revisions"'));
    const patch = all.find((s) => s.sql.includes('WITH prev AS'));
    const entries = patch.values.find(
      (v) => typeof v === 'string' && v.startsWith('['),
    ) as string;
    return {
      all,
      patch,
      entries: JSON.parse(entries) as { id: string; price: number }[],
    };
  };

  it('a full write that changed one item writes a delta with only that item, no full book', async () => {
    const { repo, statements } = setup();
    const out = await repo.write(BIZ, (m) => {
      m.items[0].price = 111;
    });
    const d = deltaOf(statements);
    // One book statement: the delta (the previous book patched), no full book.
    expect(d.all).toHaveLength(1);
    expect(d.patch.values).toContain(BIZ);
    expect(d.patch.values).toContain(7); // previous revision
    expect(d.patch.values).toContain(8); // this revision
    expect(d.entries).toEqual(
      priceBookOf({
        items: menuDataOf(out.menu).items.filter((i) => i.id === 'i1'),
      }).items,
    );
    expect(d.entries[0].price).toBe(111);
    expect(d.patch.values).toContain(JSON.stringify({ items: ['i1'] }));
  });

  it('no previous book row to patch: the full book is written after the delta attempt', async () => {
    const { repo, statements } = setup({ pricePatch: 0 });
    await repo.write(BIZ, (m) => {
      m.items[0].price = 112;
    });
    const all = statements.filter((s) => s.sql.includes('"menu_revisions"'));
    // The delta, the in-database full book (both find no row), the full book.
    expect(all).toHaveLength(3);
    expect(all[0].sql).toContain('WITH prev AS');
    expect(all[1].sql).toContain('basebook AS');
    expect(all[2].sql).not.toContain('WITH prev AS');
  });

  it('a category kitchen flag change writes the full book (a delta carries the base categories)', async () => {
    const { repo, statements } = setup();
    await repo.write(BIZ, (m) => {
      (m.categories[0] as { requiresKitchen?: boolean }).requiresKitchen = !(
        m.categories[0] as { requiresKitchen?: boolean }
      ).requiresKitchen;
    });
    const all = statements.filter((s) => s.sql.includes('"menu_revisions"'));
    expect(all).toHaveLength(1);
    expect(all[0].sql).not.toContain('WITH prev AS');
  });
});

describe('CatalogRepository.write: money is stored exactly or refused (CAT-3)', () => {
  const setPrice =
    (price: number) => (m: { items: { id: string; price: number }[] }) => {
      m.items[0].price = price;
    };

  it.each([
    [0.1 + 0.2, 0.3],
    [1.15 * 3, 3.45],
  ])('float noise %p is stored as %p, never as 0', async (noisy, exact) => {
    const { repo, statements } = setup({ pricePatch: 0 });
    const out = await repo.write(BIZ, setPrice(noisy));
    expect(out.menu.items[0].price).toBe(exact);
    const book = statements.find(
      (s) =>
        s.sql.includes('"menu_revisions"') && !s.sql.includes('WITH prev AS'),
    );
    const pricing = JSON.parse(book.values[2] as string) as {
      items: { id: string; price: number }[];
    };
    expect(pricing.items.find((i) => i.id === 'i1').price).toBe(exact);
  });

  it.each([1.23456, 1e11, -0.00001])(
    'an unstorable price %p is a 400 and writes nothing',
    async (price) => {
      const { repo, tx } = setup();
      const err = await repo
        .write(BIZ, setPrice(price))
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(tx.$executeRaw).not.toHaveBeenCalled();
    },
  );

  it('an option price with float noise is stored exactly', async () => {
    const { repo } = setup();
    const out = await repo.write(BIZ, (m) => {
      (m.items[0] as { modifiers?: unknown }).modifiers = {
        addOns: [{ id: 'o-x', name: 'Cheese', price: 0.1 + 0.2, sortOrder: 1 }],
      };
    });
    expect(out.menu.items[0].modifiers?.addOns?.[0].price).toBe(0.3);
  });

  it('a duplicate barcode introduced by an edit is a 409, nobody loses theirs', async () => {
    const base = blob();
    (base.items[0] as { barcode?: string }).barcode = '890001';
    const { repo, tx } = setup({ rows: rowsOf(base) });
    const err = await repo
      .write(BIZ, (m) => {
        (m.items[1] as { barcode?: string }).barcode = '890001';
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });
});

describe('CatalogRepository: the effective catalog (LOC-1)', () => {
  const BRAND_CAT = 'brand-catalog';
  const brandRows = () =>
    explodeMenu(
      {
        categories: [
          {
            id: 'bc',
            name: 'Brand',
            sortOrder: 0,
            isActive: true,
            createdAt: T0,
            updatedAt: T0,
          },
        ],
        items: [
          {
            id: 'b1',
            name: 'Brand burger',
            price: 200,
            categoryId: 'bc',
            sortOrder: 0,
            createdAt: T0,
            updatedAt: T0,
          },
        ],
      },
      {
        businessId: BIZ,
        catalogId: BRAND_CAT,
        head: { revision: 7, menuVersion: 1 },
        now: T0,
      },
    ).rows;
  const bookOf = (statements: Prisma.Sql[]) => {
    const book = statements.find(
      (s) =>
        s.sql.includes('"menu_revisions"') && !s.sql.includes('WITH prev AS'),
    );
    return JSON.parse(book.values[2] as string) as {
      items: { id: string; price: number }[];
    };
  };

  it('the price book of a write is the effective menu (own ∪ brand, overrides); the compat copy stays own', async () => {
    const { repo, statements } = setup({
      pricePatch: 0,
      brand: brandRows(),
      overrides: [
        {
          businessId: BIZ,
          catalogId: BRAND_CAT,
          targetKind: 'item',
          targetId: 'b1',
          price: '180',
          hidden: false,
        },
      ],
    });
    await repo.write(BIZ, (m) => {
      m.items[0].price = 111;
    });
    expect(bookOf(statements).items.map((i) => [i.id, i.price])).toEqual(
      expect.arrayContaining([
        ['i1', 111],
        ['b1', 180],
      ]),
    );
    // Still one read statement: brand rows and overrides come with the own rows.
    const reads = statements.filter((s) => s.sql.includes('json_build_object'));
    expect(reads).toHaveLength(1);
    expect(isCatalogWriteScoped(reads[0], BIZ)).toBe(true);
    expect(reads[0].sql).toMatch(/catalog_brand_scope AS/);
  });

  it('a new own row taking a brand id is a 409 CATALOG_ID_COLLISION and writes nothing', async () => {
    const { repo, tx } = setup({ brand: brandRows() });
    const err = await repo
      .write(BIZ, (m) => {
        m.items.push({ ...m.items[0], id: 'b1', name: 'Clash' });
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'CATALOG_ID_COLLISION',
      details: { items: ['b1'] },
    });
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('an override write is scoped to the read scope, then bumps the revision with change feed and price book', async () => {
    const { repo, tx, text, statements } = setup();
    const revision = await repo.writeOverrideInTx(tx as never, BIZ, {
      catalogId: BRAND_CAT,
      targetKind: 'item',
      targetId: 'b1',
      price: '180',
    });
    expect(revision).toBe(8);
    const ins = statements.find((s) =>
      s.sql.includes('INSERT INTO catalog_outlet_overrides'),
    );
    expect(isCatalogScoped(ins, BIZ)).toBe(true);
    const t = text();
    const at = (re: RegExp) => t.findIndex((x) => re.test(x));
    const bump = at(/^UPDATE menu_items SET revision = \?/);
    expect(at(/FOR UPDATE OF h/)).toBeLessThan(
      at(/INSERT INTO catalog_outlet_overrides/),
    );
    expect(at(/INSERT INTO catalog_outlet_overrides/)).toBeLessThan(bump);
    expect(at(/"change_log"/)).toBeGreaterThan(bump);
    expect(at(/"menu_revisions"/)).toBeGreaterThan(bump);
  });

  it('an override of a target outside the read scope is a 404 (no bump)', async () => {
    const { repo, tx, text } = setup({ overrideInserted: 0 });
    await expect(
      repo.writeOverrideInTx(tx as never, BIZ, {
        catalogId: 'someone-else',
        targetKind: 'item',
        targetId: 'x',
        price: '1',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(text().some((x) => /^UPDATE menu_items SET revision/.test(x))).toBe(
      false,
    );
  });

  it('refuses an override price the rows cannot hold', async () => {
    const { repo, tx } = setup();
    await expect(
      repo.writeOverrideInTx(tx as never, BIZ, {
        catalogId: BRAND_CAT,
        targetKind: 'item',
        targetId: 'b1',
        price: '1.23456',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('a brand write locks the brand catalog first, then bumps every member in id order', async () => {
    const { repo, tx, text } = setup({ members: ['biz-a', 'biz-b'] });
    const out = await repo.bumpFranchiseMembersInTx(tx as never, 'fr-1');
    expect(out).toEqual([
      { businessId: 'biz-a', revision: 8 },
      { businessId: 'biz-b', revision: 8 },
    ]);
    const t = text();
    expect(t[0]).toMatch(
      /FROM catalogs WHERE franchise_id = ANY\(\?::text\[\]\) ORDER BY id FOR UPDATE/,
    );
    expect(t[1]).toMatch(/FROM businesses WHERE franchise_id = \? ORDER BY id/);
    expect(
      t.filter((x) => /^UPDATE menu_items SET revision = \?/.test(x)),
    ).toHaveLength(2);
    expect(t.filter((x) => x.includes('"menu_revisions"'))).toHaveLength(2);
  });

  it('a brand write naming a member outlet id is refused after every member head is locked', async () => {
    const { repo, tx, text } = setup({ members: ['biz-a'] });
    tx.$queryRaw.mockImplementation((...args: unknown[]) => {
      const q = sqlOf(args);
      if (/FROM businesses WHERE franchise_id/.test(q.sql)) {
        return Promise.resolve([{ id: 'biz-a' }]);
      }
      if (q.sql.includes('WITH members AS')) {
        return Promise.resolve([
          { items: ['x'], categories: [], modifierGroups: [], groups: [] },
        ]);
      }
      return Promise.resolve([]);
    });
    await expect(
      repo.bumpFranchiseMembersInTx(tx as never, 'fr-1', {
        newIds: { items: ['x'] },
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'CATALOG_ID_COLLISION',
      }) as unknown,
    });
    void text;
  });

  it('a partial override keeps the fields it does not name', async () => {
    const { repo, tx, statements } = setup();
    await repo.writeOverrideInTx(tx as never, BIZ, {
      catalogId: BRAND_CAT,
      targetKind: 'item',
      targetId: 'b1',
      price: '90',
    });
    const ins = statements.find((s) =>
      s.sql.includes('INSERT INTO catalog_outlet_overrides'),
    );
    expect(ins.sql).toMatch(
      /hidden = CASE WHEN \? THEN EXCLUDED\.hidden\s+ELSE catalog_outlet_overrides\.hidden END/,
    );
    // price named, the others not: true, false, false, false.
    const flags = ins.values.filter((v) => typeof v === 'boolean');
    expect(flags.slice(-4)).toEqual([true, false, false, false]);
  });

  it('CAT-7a: a bump points the head at the rows (the only truth), never reads JSON', async () => {
    const { repo, tx, statements } = setup({ rowsRevision: 5 });
    expect(await repo.bumpRevisionInTx(tx as never, BIZ)).toBe(8);
    const upd = statements.find((s) =>
      /UPDATE menu_items\s+SET revision/.test(s.sql),
    );
    expect(upd.sql).toMatch(/rows_revision = \?,\s+catalog_id = \?/);
    expect(upd.values).toEqual(expect.arrayContaining([8, CAT]));
    expect(statements.some((s) => /h\.categories/.test(s.sql))).toBe(false);
  });
});
