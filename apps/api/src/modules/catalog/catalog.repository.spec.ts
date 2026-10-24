import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CatalogRepository, NO_CATALOG_CHANGE } from './catalog.repository';
import { isCatalogWriteScoped } from './catalog-scope';
import { explodeMenu, type RowSet } from './catalog-shape';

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
    json?: unknown;
  } = {},
) {
  const statements: Prisma.Sql[] = [];
  const rows = opts.rows ?? rowsOf(blob());
  const lists: Partial<RowSet> = { ...rows };
  delete lists.head;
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
      if (q.sql.includes('json_build_object')) {
        return Promise.resolve([{ rows: structuredClone(lists) }]);
      }
      if (q.sql.includes('SELECT h.categories')) {
        return Promise.resolve([
          { categories: opts.json ?? blob(), staff: null, resources: null },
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
  it('one transaction: lock, read, row UPDATE, head + compat copy, change feed, price book', async () => {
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
    expect(t[3]).toMatch(
      /^UPDATE menu_items SET categories = \?::jsonb, revision = \?, rows_revision = \?/,
    );
    expect(t[4]).toContain('"change_log"');
    expect(t[5]).toContain('"menu_revisions"');
    expect(t).toHaveLength(6);
    expect(out).toMatchObject({ written: true, revision: 8, healed: false });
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

  it('self-heals rows behind the head from the JSON before the edit', async () => {
    const legacy = blob();
    legacy.items[1].name = 'Legacy Fries';
    const { repo, text } = setup({ rowsRevision: 6, json: legacy });
    const out = await repo.write(BIZ, rename('i1', 'Z'));
    expect(out.healed).toBe(true);
    const t = text();
    expect(t.some((q) => q.includes('SELECT h.categories'))).toBe(true);
    expect(out.menu.items.find((i) => i.id === 'i2')?.name).toBe(
      'Legacy Fries',
    );
    expect(out.menu.items.find((i) => i.id === 'i1')?.name).toBe('Z');
    // The heal moved the version of the row it changed only.
    expect(out.menu.items.find((i) => i.id === 'i2')?.version).toBe(4);
  });

  it('a head with no rows yet is healed (backfill not run)', async () => {
    const { repo } = setup({
      rowsRevision: null,
      catalogId: null,
      rows: rowsOf({}),
    });
    const out = await repo.write(BIZ, rename('i1', 'Healed'));
    expect(out.healed).toBe(true);
    expect(out.menu.items.map((i) => i.name)).toEqual(['Healed', 'Fries']);
  });

  it('refuses to heal a menu the backfill would block (duplicate option ids)', async () => {
    const dup = blob();
    (dup.items[0] as Record<string, unknown>).modifiers = {
      sizes: [{ id: 'o1', name: 'A', price: 1, sortOrder: 1 }],
      addOns: [{ id: 'o1', name: 'B', price: 2, sortOrder: 1 }],
    };
    const { repo, tx } = setup({ rowsRevision: 5, json: dup });
    const err = await repo
      .write(BIZ, rename('i1', 'X'))
      .catch((e: unknown) => e);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'CATALOG_REPAIR_REQUIRED',
    });
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('writes the price book of the new revision from the assembled menu', async () => {
    const { repo, statements } = setup();
    await repo.write(BIZ, (m) => {
      m.items[0].price = 111;
    });
    const book = statements.find((s) => s.sql.includes('"menu_revisions"'));
    expect(book.values.slice(0, 2)).toEqual([BIZ, 8]);
    const pricing = JSON.parse(book.values[2] as string) as {
      items: { id: string; price: number }[];
    };
    expect(pricing.items.find((i: { id: string }) => i.id === 'i1').price).toBe(
      111,
    );
    const compat = statements.find((s) =>
      /UPDATE menu_items\s+SET categories/.test(s.sql),
    );
    const copy = JSON.parse(compat.values[0] as string) as { items: unknown[] };
    expect(copy.items[0]).toMatchObject({
      id: 'i1',
      price: 111,
      version: 4,
    });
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
    const { repo, statements } = setup();
    const out = await repo.write(BIZ, setPrice(noisy));
    expect(out.menu.items[0].price).toBe(exact);
    const book = statements.find((s) => s.sql.includes('"menu_revisions"'));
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

  it('refuses to heal a menu whose JSON the rows would price differently (parity only)', async () => {
    const json = blob();
    json.items[0].price = 1.23456; // not representable in numeric(14,4)
    const { repo, tx } = setup({ rowsRevision: 6, json });
    const err = await repo
      .write(BIZ, (m) => {
        m.items[1].name = 'X';
      })
      .catch((e: unknown) => e);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'CATALOG_REPAIR_REQUIRED',
    });
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });
});
