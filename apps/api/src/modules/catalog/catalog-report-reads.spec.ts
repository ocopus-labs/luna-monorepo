/**
 * CAT-6 reporting fragments and the admin count against a real Postgres
 * (PGlite): only the business's effective catalog is read (LOC-1: its own
 * ∪ its franchise's brand catalog, one row per id, local winning a
 * collision, outlet-hidden items left out). A second business reusing the
 * same ids never reaches the result, whatever the head row says (CAT-7a:
 * the rows are the only source; the own catalog is resolved by business).
 */
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import {
  catalogCategoryNamesSql,
  catalogItemImagesSql,
  countCatalog,
  countCatalogItems,
} from './catalog-reader';
import {
  createCatalogTables,
  seedCatalog,
} from '../../../test/helpers/pglite-catalog';

const A = 'biz-a';
const B = 'biz-b';
const FRANCHISE = 'fr-1';

let db: PGlite;
const client = {
  $queryRaw: async <T>(q: Prisma.Sql) =>
    (await db.query(q.text, q.values)).rows as T,
};
const rows = <T>(q: Prisma.Sql) => client.$queryRaw<T[]>(q);

beforeAll(async () => {
  db = new PGlite();
  await createCatalogTables(db);
  await seedCatalog(db, A, {
    categories: [{ id: 'c-1', name: 'A mains' }],
    items: [{ id: 'i-1', categoryId: 'c-1', image: 'a.jpg' }],
  });
  // Another tenant reusing the same ids.
  await seedCatalog(db, B, {
    categories: [
      { id: 'c-1', name: 'B mains' },
      { id: 'c-2', name: 'B drinks' },
    ],
    items: [
      { id: 'i-1', categoryId: 'c-1', image: 'b.jpg' },
      { id: 'i-2', categoryId: 'c-2', image: 'b2.jpg' },
    ],
  });
  // A brand catalog A belongs to: in A's effective catalog (LOC-1). Its
  // 'i-1' / 'c-1' collide with A's own ids (A's win); 'i-8' is hidden at A.
  await db.query(`UPDATE businesses SET franchise_id = $1 WHERE id = $2`, [
    FRANCHISE,
    A,
  ]);
  await db.query(
    `INSERT INTO catalogs (id, franchise_id, currency) VALUES ('brand', $1, 'INR')`,
    [FRANCHISE],
  );
  await db.query(
    `INSERT INTO catalog_categories VALUES ('brand', 'c-9', 'Brand cat', true)`,
  );
  await db.query(
    `INSERT INTO catalog_items VALUES ('brand', 'i-9', 'c-9', 'Brand item', 'brand.jpg', NULL)`,
  );
  await db.query(
    `INSERT INTO catalog_categories VALUES ('brand', 'c-1', 'Brand dup', true)`,
  );
  await db.query(
    `INSERT INTO catalog_items VALUES ('brand', 'i-1', 'c-1', 'Brand dup', 'dup.jpg', NULL),
                                     ('brand', 'i-8', 'c-9', 'Hidden here', 'hid.jpg', NULL)`,
  );
  await db.query(
    `INSERT INTO catalog_outlet_overrides VALUES ($1, 'brand', 'item', 'i-8', true)`,
    [A],
  );
});

afterAll(async () => {
  await db.close();
});

const byId = <T extends { id: string }>(list: T[]) =>
  [...list].sort((a, b) => a.id.localeCompare(b.id));
const read = async () => ({
  names: byId(
    await rows<{ id: string; name: string | null }>(catalogCategoryNamesSql(A)),
  ),
  images: byId(
    await rows<{ id: string; image: string }>(catalogItemImagesSql(A)),
  ),
  count: await countCatalogItems(client as never, A),
});

describe('CAT-6 reads stay inside the business (PGlite)', () => {
  it('fresh rows: the effective catalog (own ∪ brand, local wins, hidden out), never another tenant', async () => {
    expect(await read()).toEqual({
      names: [
        { id: 'c-1', name: 'A mains' },
        { id: 'c-9', name: 'Brand cat' },
      ],
      images: [
        { id: 'i-1', image: 'a.jpg' },
        { id: 'i-9', image: 'brand.jpg' },
      ],
      count: 2,
    });
    // CQ-13: the setup wizard's count: the same items, in their categories.
    expect(await countCatalog(client as never, A)).toEqual({
      items: 2,
      categories: 2,
    });
  });

  it('leaving the franchise takes the brand rows out', async () => {
    await db.query(`UPDATE businesses SET franchise_id = NULL WHERE id = $1`, [
      A,
    ]);
    try {
      expect(await read()).toEqual({
        names: [{ id: 'c-1', name: 'A mains' }],
        images: [{ id: 'i-1', image: 'a.jpg' }],
        count: 1,
      });
    } finally {
      await db.query(`UPDATE businesses SET franchise_id = $1 WHERE id = $2`, [
        FRANCHISE,
        A,
      ]);
    }
  });

  it('CAT-7a: a head whose rows_revision lags still reads the rows', async () => {
    await db.query(
      `UPDATE menu_items SET rows_revision = NULL WHERE business_id = $1`,
      [A],
    );
    try {
      expect(await read()).toEqual({
        names: [
          { id: 'c-1', name: 'A mains' },
          { id: 'c-9', name: 'Brand cat' },
        ],
        images: [
          { id: 'i-1', image: 'a.jpg' },
          { id: 'i-9', image: 'brand.jpg' },
        ],
        count: 2,
      });
    } finally {
      await db.query(
        `UPDATE menu_items SET rows_revision = revision WHERE business_id = $1`,
        [A],
      );
    }
  });

  it("a head naming another catalog is never trusted: the business's own catalog is", async () => {
    await db.query(
      `UPDATE menu_items SET catalog_id = 'cat-of-biz-b' WHERE business_id = $1`,
      [A],
    );
    try {
      expect(await read()).toEqual({
        names: [
          { id: 'c-1', name: 'A mains' },
          { id: 'c-9', name: 'Brand cat' },
        ],
        images: [
          { id: 'i-1', image: 'a.jpg' },
          { id: 'i-9', image: 'brand.jpg' },
        ],
        count: 2,
      });
    } finally {
      await db.query(
        `UPDATE menu_items SET catalog_id = 'cat-of-biz-a' WHERE business_id = $1`,
        [A],
      );
    }
  });

  it('a business without a head reads nothing', async () => {
    expect(await countCatalogItems(client as never, 'biz-none')).toBe(0);
    expect(await countCatalog(client as never, 'biz-none')).toEqual({
      items: 0,
      categories: 0,
    });
    expect(await rows(catalogCategoryNamesSql('biz-none'))).toEqual([]);
  });
});
