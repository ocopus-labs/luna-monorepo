/**
 * CQ-21 (V-35): restock alerts leave out items that were never stocked.
 * Run against a real Postgres (PGlite) so the SQL form is what's tested.
 */
import { PGlite } from '@electric-sql/pglite';
import { Prisma } from '@prisma/client';
import { EVER_STOCKED_SQL, EVER_STOCKED_WHERE } from './restock';

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE inventory_items (id text PRIMARY KEY, stock_base numeric(14,3) NOT NULL);
    CREATE TABLE stock_transactions (id text PRIMARY KEY, inventory_item_id text NOT NULL,
      qty_base numeric(14,3) NOT NULL DEFAULT 0);
    INSERT INTO inventory_items VALUES
      ('never', 0),        -- a size the shop never received
      ('sold-out', 0),     -- received 3, sold 3
      ('only-sales', 0),   -- only an outward row (a sale of nothing): still never stocked
      ('on-hand', 4),
      ('negative', -1);
    INSERT INTO stock_transactions VALUES
      ('t1', 'sold-out', 3), ('t2', 'sold-out', -3),
      ('t3', 'only-sales', -1);
  `);
});

afterAll(() => db.close());

it('an item at zero counts as out only if stock ever came in', async () => {
  const q = Prisma.sql`SELECT id FROM inventory_items WHERE ${EVER_STOCKED_SQL} ORDER BY id`;
  const rows = (await db.query<{ id: string }>(q.text, q.values)).rows;
  expect(rows.map((r) => r.id)).toEqual(['negative', 'on-hand', 'sold-out']);
});

it('the Prisma form says the same: on hand, or a positive ledger row', () => {
  expect(EVER_STOCKED_WHERE).toEqual({
    OR: [
      { stockBase: { not: 0 } },
      { stockTransactions: { some: { qtyBase: { gt: 0 } } } },
    ],
  });
});
