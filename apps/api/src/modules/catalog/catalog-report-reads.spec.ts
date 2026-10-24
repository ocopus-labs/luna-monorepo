/**
 * CAT-6 reporting fragments and the admin count against a real Postgres
 * (PGlite): only the business's own catalog is read. A second business and
 * a franchise brand catalog shared with it reuse the same ids, and none of
 * their rows (or their compat copies) reach the result, with the head fresh
 * or stale.
 */
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import {
  catalogCategoryNamesSql,
  catalogItemImagesSql,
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
  // A brand catalog A belongs to (in the read scope, not yet in the
  // effective catalog: LOC-1).
  await db.query(`UPDATE businesses SET franchise_id = $1 WHERE id = $2`, [
    FRANCHISE,
    A,
  ]);
  await db.query(
    `INSERT INTO catalogs (id, franchise_id) VALUES ('brand', $1)`,
    [FRANCHISE],
  );
  await db.query(
    `INSERT INTO catalog_categories VALUES ('brand', 'c-9', 'Brand cat', true)`,
  );
  await db.query(
    `INSERT INTO catalog_items VALUES ('brand', 'i-9', 'c-9', 'Brand item', 'brand.jpg', NULL)`,
  );
});

afterAll(async () => {
  await db.close();
});

const read = async () => ({
  names: await rows<{ id: string; name: string | null }>(
    catalogCategoryNamesSql(A),
  ),
  images: await rows<{ id: string; image: string }>(catalogItemImagesSql(A)),
  count: await countCatalogItems(client as never, A),
});

describe('CAT-6 reads stay inside the business (PGlite)', () => {
  it('fresh rows: only the own catalog, never another tenant or the brand', async () => {
    expect(await read()).toEqual({
      names: [{ id: 'c-1', name: 'A mains' }],
      images: [{ id: 'i-1', image: 'a.jpg' }],
      count: 1,
    });
  });

  it("stale rows: only the business's own compat copy", async () => {
    await db.query(
      `UPDATE menu_items SET rows_revision = NULL WHERE business_id = $1`,
      [A],
    );
    try {
      expect(await read()).toEqual({
        names: [{ id: 'c-1', name: 'A mains' }],
        images: [{ id: 'i-1', image: 'a.jpg' }],
        count: 1,
      });
    } finally {
      await db.query(
        `UPDATE menu_items SET rows_revision = revision WHERE business_id = $1`,
        [A],
      );
    }
  });

  it('a head naming another catalog is stale, never trusted', async () => {
    await db.query(
      `UPDATE menu_items SET catalog_id = 'cat-of-biz-b' WHERE business_id = $1`,
      [A],
    );
    try {
      const r = await read();
      expect(r.names).toEqual([{ id: 'c-1', name: 'A mains' }]);
      expect(r.images).toEqual([{ id: 'i-1', image: 'a.jpg' }]);
    } finally {
      await db.query(
        `UPDATE menu_items SET catalog_id = 'cat-of-biz-a' WHERE business_id = $1`,
        [A],
      );
    }
  });

  it('a business without a head reads nothing', async () => {
    expect(await countCatalogItems(client as never, 'biz-none')).toBe(0);
    expect(await rows(catalogCategoryNamesSql('biz-none'))).toEqual([]);
  });
});
