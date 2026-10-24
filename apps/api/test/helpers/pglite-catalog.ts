/**
 * The catalog tables the reporting readers join (CAT-6), for the PGlite
 * specs (`sales.spec`, `rollup.spec`, `trends.service.spec`, the report
 * specs): the business's head row (`menu_items`), its catalog and the
 * category and item rows, with only the columns those statements read.
 * The real tables come from `20261213100000_catalog_rows`; the e2e on
 * pos_test (`catalog-analytics-reads.e2e-spec.ts`) runs the same
 * statements against them.
 */

interface Db {
  exec(sql: string): Promise<unknown>;
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

export interface CatalogFixture {
  categories?: Array<{ id: string; name: string; isActive?: boolean }>;
  items?: Array<{
    id: string;
    name?: string;
    categoryId?: string;
    image?: string | null;
    /** Deleted from the menu (kept as an archived row). */
    archived?: boolean;
  }>;
}

/** Creates the tables (after the spec's own; `businesses` gains `franchise_id`). */
export async function createCatalogTables(db: Db): Promise<void> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS businesses (id text PRIMARY KEY);
    ALTER TABLE businesses ADD COLUMN IF NOT EXISTS franchise_id text;
    ALTER TABLE businesses ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'INR';
    CREATE TABLE catalogs (id text PRIMARY KEY, business_id text UNIQUE, franchise_id text UNIQUE,
      currency text);
    CREATE TABLE menu_items (id text PRIMARY KEY, business_id text NOT NULL, categories jsonb NOT NULL,
      revision integer NOT NULL DEFAULT 1, rows_revision integer, catalog_id text,
      created_at timestamp(3) NOT NULL DEFAULT now(), updated_at timestamp(3) NOT NULL DEFAULT now());
    CREATE TABLE catalog_categories (catalog_id text NOT NULL, id text NOT NULL, name text NOT NULL,
      is_active boolean NOT NULL DEFAULT true, PRIMARY KEY (catalog_id, id));
    CREATE TABLE catalog_items (catalog_id text NOT NULL, id text NOT NULL, category_id text NOT NULL,
      name text NOT NULL, image text, archived_at timestamp(3), PRIMARY KEY (catalog_id, id));
    CREATE TABLE catalog_outlet_overrides (business_id text NOT NULL, catalog_id text NOT NULL,
      target_kind text NOT NULL, target_id text NOT NULL, hidden boolean NOT NULL DEFAULT false,
      PRIMARY KEY (business_id, catalog_id, target_kind, target_id));
    CREATE TABLE catalog_item_aliases (business_id text NOT NULL, alias_id text NOT NULL,
      catalog_id text NOT NULL, item_id text NOT NULL, PRIMARY KEY (business_id, alias_id));
  `);
}

/**
 * A business's catalog as rows, with a head whose rows are current, and
 * the compat copy (`menu_items.categories`) of the live part, as the CAT-3
 * writer leaves them.
 */
export async function seedCatalog(
  db: Db,
  businessId: string,
  menu: CatalogFixture,
): Promise<void> {
  const catalogId = `cat-of-${businessId}`;
  await db.query(
    `INSERT INTO businesses (id) VALUES ($1) ON CONFLICT (id) DO NOTHING`,
    [businessId],
  );
  await db.query(`INSERT INTO catalogs (id, business_id) VALUES ($1, $2)`, [
    catalogId,
    businessId,
  ]);
  const categories = menu.categories ?? [];
  const items = menu.items ?? [];
  for (const c of categories) {
    await db.query(`INSERT INTO catalog_categories VALUES ($1, $2, $3, $4)`, [
      catalogId,
      c.id,
      c.name,
      c.isActive ?? true,
    ]);
  }
  for (const i of items) {
    await db.query(
      `INSERT INTO catalog_items VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        catalogId,
        i.id,
        i.categoryId ?? '__none__',
        i.name ?? i.id,
        i.image ?? null,
        i.archived ? new Date() : null,
      ],
    );
  }
  const copy = {
    categories,
    items: items
      .filter((i) => !i.archived)
      .map(({ archived: _archived, ...i }) => i),
  };
  await db.query(
    `INSERT INTO menu_items (id, business_id, categories, revision, rows_revision, catalog_id)
     VALUES ($1, $2, $3, 1, 1, $4)`,
    [`head-${businessId}`, businessId, JSON.stringify(copy), catalogId],
  );
}
