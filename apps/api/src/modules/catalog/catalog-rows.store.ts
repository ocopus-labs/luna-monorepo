import { Prisma } from '@prisma/client';
import { withCatalogScope } from './catalog-scope';
import {
  canonDecimal,
  emptyRowSet,
  type CatalogHeadInfo,
  type Leftover,
  type OverrideRow,
  type RowSet,
} from './catalog-shape';

/**
 * Raw row I/O for the CAT-2 backfill and parity tool (not used by the app;
 * CAT-3 brings the repository the API writes through). Reads are scoped
 * statements (`withCatalogScope`, §3.4); writes name the business's own
 * catalog id, which the backfill takes from `catalogs WHERE business_id`.
 */

/** The `$queryRaw` / `$executeRaw` surface of a client or a transaction. */
export type RawDb = Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw'>;

type Loose = Record<string, unknown>;

/** A menu head row (`menu_items`), oldest first, as `getMenu` picks it. */
export interface HeadRow {
  id: string;
  businessId: string;
  revision: number;
  menuVersion: number;
  lastPublished?: string;
  createdAt: string;
  catalogId?: string;
  rowsRevision?: number;
  categories: unknown;
}

const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const iso = (col: string) => Prisma.raw(`to_char(${col}, ${ISO})`);

function compactRow<T extends Loose>(row: T): T {
  for (const k of Object.keys(row)) {
    if (row[k] === null || row[k] === undefined) delete row[k];
  }
  return row;
}

/** Every head row of a business, oldest first (`ORDER BY created_at, id`). */
export async function loadHeads(
  db: RawDb,
  businessId: string,
  opts: { forUpdate?: boolean } = {},
): Promise<HeadRow[]> {
  const lock = opts.forUpdate ? Prisma.sql`FOR UPDATE` : Prisma.empty;
  const rows = await db.$queryRaw<Loose[]>`
    SELECT id, business_id AS "businessId", revision,
           menu_version::text AS "menuVersion",
           ${iso('last_published')} AS "lastPublished",
           ${iso('created_at')} AS "createdAt",
           catalog_id AS "catalogId", rows_revision AS "rowsRevision",
           categories
      FROM menu_items
     WHERE business_id = ${businessId}
     ORDER BY created_at ASC, id ASC
     ${lock}`;
  return rows.map((r) => {
    const h = compactRow({ ...r }) as unknown as HeadRow;
    h.menuVersion = Number(r.menuVersion);
    h.revision = Number(r.revision ?? 0);
    return h;
  });
}

export const headInfo = (h: HeadRow): CatalogHeadInfo => ({
  revision: h.revision,
  menuVersion: h.menuVersion,
  ...(h.lastPublished !== undefined && { lastPublished: h.lastPublished }),
});

const dec = (v: unknown): string | undefined =>
  v === null || v === undefined
    ? undefined
    : canonDecimal(typeof v === 'string' ? v : JSON.stringify(v));
const int = (v: unknown): number | undefined =>
  v === null || v === undefined ? undefined : Number(v);

/**
 * The rows of every catalog `businessId` may read (its own + its brand's),
 * in the `RowSet` shape `explodeMenu` produces. `head` comes from the
 * oldest head row. One scoped statement per table.
 */
export async function loadCatalogRows(
  db: RawDb,
  businessId: string,
  head: CatalogHeadInfo,
  opts: { onlyCatalogId?: string } = {},
): Promise<RowSet> {
  // Optionally narrowed to one catalog of the scope (the backfill's own,
  // when it reads back what it wrote).
  const only = opts.onlyCatalogId
    ? Prisma.sql` AND s.id = ${opts.onlyCatalogId}`
    : Prisma.empty;
  const q = (sql: Prisma.Sql) =>
    db.$queryRaw<Loose[]>(withCatalogScope(businessId, sql));
  const rows = emptyRowSet(head);

  rows.categories = (
    await q(Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.id, t.name, t.description, t.translations,
             t.image, t.sort_order AS "sortOrder", t.is_active AS "isActive",
             t.requires_kitchen AS "requiresKitchen",
             ${iso('t.created_at')} AS "createdAt", ${iso('t.updated_at')} AS "updatedAt"
        FROM catalog_categories t JOIN catalog_scope s ON s.id = t.catalog_id${only}`)
  ).map((r) => compactRow(r) as never);

  rows.items = (
    await q(Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.id, t.category_id AS "categoryId", t.name,
             t.description, t.translations, t.image, t.price::text AS price,
             t.mrp::text AS mrp, t.is_available AS "isAvailable", t.is_combo AS "isCombo",
             t.requires_kitchen AS "requiresKitchen", t.tax_code AS "taxCode",
             t.tax_category AS "taxCategory", t.custom_tax_rate::text AS "customTaxRate",
             t.barcode, t.barcode_format AS "barcodeFormat", t.sku, t.style_code AS "styleCode",
             t.sort_order AS "sortOrder", ${iso('t.archived_at')} AS "archivedAt",
             ${iso('t.created_at')} AS "createdAt", ${iso('t.updated_at')} AS "updatedAt"
        FROM catalog_items t JOIN catalog_scope s ON s.id = t.catalog_id${only}`)
  ).map(
    (r) =>
      compactRow({
        ...r,
        price: dec(r.price),
        mrp: dec(r.mrp),
        customTaxRate: dec(r.customTaxRate),
      }) as never,
  );

  rows.food = (
    await q(Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.item_id AS "itemId",
             t.is_vegetarian AS "isVegetarian", t.is_vegan AS "isVegan",
             t.is_gluten_free AS "isGlutenFree", t.preparation_time AS "preparationTime",
             t.food_cost::text AS "foodCost", t.preparation, t.removals
        FROM catalog_item_food t JOIN catalog_scope s ON s.id = t.catalog_id${only}`)
  ).map((r) => compactRow({ ...r, foodCost: dec(r.foodCost) }) as never);

  rows.service = (
    await q(Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.item_id AS "itemId",
             t.duration_minutes AS "durationMinutes",
             t.buffer_before_minutes AS "bufferBeforeMinutes",
             t.buffer_after_minutes AS "bufferAfterMinutes",
             t.requires_resource AS "requiresResource",
             t.commission_type AS "commissionType",
             t.commission_value::text AS "commissionValue"
        FROM catalog_item_service t JOIN catalog_scope s ON s.id = t.catalog_id${only}`)
  ).map(
    (r) =>
      compactRow({ ...r, commissionValue: dec(r.commissionValue) }) as never,
  );

  rows.serviceStaff = (await q(Prisma.sql`
      SELECT t.business_id AS "businessId", t.catalog_id AS "catalogId",
             t.item_id AS "itemId", t.business_user_id AS "businessUserId"
        FROM catalog_item_service_staff t JOIN catalog_scope s ON s.id = t.catalog_id${only}
       WHERE t.business_id = ${businessId}`)) as never;

  rows.serviceResources = (await q(Prisma.sql`
      SELECT t.business_id AS "businessId", t.catalog_id AS "catalogId",
             t.item_id AS "itemId", t.resource_id AS "resourceId"
        FROM catalog_item_service_resources t JOIN catalog_scope s ON s.id = t.catalog_id${only}
       WHERE t.business_id = ${businessId}`)) as never;

  rows.comboComponents = (
    await q(Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.combo_item_id AS "comboItemId", t.position,
             t.component_item_id AS "componentItemId", t.quantity::text AS quantity, t.name
        FROM catalog_combo_components t JOIN catalog_scope s ON s.id = t.catalog_id${only}`)
  ).map((r) => ({ ...r, quantity: dec(r.quantity) }) as never);

  rows.optionGroups = (
    await q(Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.id, t.owner_item_id AS "ownerItemId",
             t.legacy_slot AS "legacySlot", t.name, t.translations, t.required,
             t.multi_select AS "multiSelect", t.min_selections AS "minSelections",
             t.max_selections AS "maxSelections", t.sort_order AS "sortOrder",
             ${iso('t.created_at')} AS "createdAt", ${iso('t.updated_at')} AS "updatedAt"
        FROM catalog_option_groups t JOIN catalog_scope s ON s.id = t.catalog_id${only}`)
  ).map((r) => compactRow(r) as never);

  rows.options = (
    await q(Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.id, t.group_id AS "groupId", t.name,
             t.translations, t.price::text AS price, t.is_default AS "isDefault",
             t.is_available AS "isAvailable", t.sort_order AS "sortOrder"
        FROM catalog_options t JOIN catalog_scope s ON s.id = t.catalog_id${only}`)
  ).map((r) => compactRow({ ...r, price: dec(r.price) }) as never);

  rows.itemOptionGroups = (await q(Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.item_id AS "itemId", t.group_id AS "groupId", t.position
        FROM catalog_item_option_groups t JOIN catalog_scope s ON s.id = t.catalog_id${only}`)) as never;

  rows.groups = (
    await q(Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.id, t.name, t.description, t.icon, t.color,
             t.sort_order AS "sortOrder", t.is_active AS "isActive",
             ${iso('t.created_at')} AS "createdAt", ${iso('t.updated_at')} AS "updatedAt"
        FROM catalog_groups t JOIN catalog_scope s ON s.id = t.catalog_id${only}`)
  ).map((r) => compactRow(r) as never);

  rows.groupItems = (await q(Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.group_id AS "groupId", t.item_id AS "itemId", t.position
        FROM catalog_group_items t JOIN catalog_scope s ON s.id = t.catalog_id${only}`)) as never;

  rows.posTabs = (await q(Prisma.sql`
      SELECT t.business_id AS "businessId", t.id, t.catalog_id AS "catalogId", t.type,
             t.reference_id AS "referenceId", t.sort_order AS "sortOrder"
        FROM catalog_pos_tabs t JOIN catalog_scope s ON s.id = t.catalog_id${only}
       WHERE t.business_id = ${businessId}`)) as never;

  rows.codes = (await q(Prisma.sql`
      SELECT t.scope_key AS "scopeKey", t.kind, t.code, t.catalog_id AS "catalogId",
             t.target_kind AS "targetKind", t.target_id AS "targetId"
        FROM catalog_codes t JOIN catalog_scope s ON s.id = t.catalog_id${only}`)) as never;

  return rows;
}

/** The business's outlet overrides (none until CAT-8). */
export async function loadOverrides(
  db: RawDb,
  businessId: string,
): Promise<OverrideRow[]> {
  const rows = await db.$queryRaw<Loose[]>(
    withCatalogScope(
      businessId,
      Prisma.sql`
      SELECT t.business_id AS "businessId", t.catalog_id AS "catalogId",
             t.target_kind AS "targetKind", t.target_id AS "targetId",
             t.price::text AS price, t.is_available AS "isAvailable", t.hidden,
             t.sort_order AS "sortOrder"
        FROM catalog_outlet_overrides t JOIN catalog_scope s ON s.id = t.catalog_id
       WHERE t.business_id = ${businessId}`,
    ),
  );
  return rows.map(
    (r) =>
      compactRow({
        ...r,
        price: dec(r.price),
        sortOrder: int(r.sortOrder),
      }) as never,
  );
}

// ── Writes ──────────────────────────────────────────────────────────────

interface Col<T> {
  name: string;
  /** SQL type the bound value is cast to (`jsonb-text`: already JSON text). */
  cast: string;
  get: (row: T) => unknown;
}

const col = <T>(
  name: string,
  cast: string,
  get: (row: T) => unknown,
): Col<T> => ({
  name,
  cast,
  get,
});

/** Postgres binds at most 65,535 parameters per statement. */
const MAX_PARAMS = 30_000;

async function insertRows<T>(
  db: RawDb,
  table: string,
  cols: Col<T>[],
  rows: readonly T[],
): Promise<void> {
  if (!rows.length) return;
  const names = Prisma.raw(cols.map((c) => `"${c.name}"`).join(', '));
  const per = Math.max(1, Math.floor(MAX_PARAMS / cols.length));
  for (let i = 0; i < rows.length; i += per) {
    const values = rows.slice(i, i + per).map(
      (row) =>
        Prisma.sql`(${Prisma.join(
          cols.map((c) => {
            const v = c.get(row);
            if (v === undefined || v === null) return Prisma.sql`NULL`;
            if (c.cast === 'jsonb-text') return Prisma.sql`${v}::jsonb`;
            const bound = c.cast === 'jsonb' ? JSON.stringify(v) : v;
            return Prisma.sql`${bound}::${Prisma.raw(c.cast)}`;
          }),
        )})`,
    );
    await db.$executeRaw`INSERT INTO ${Prisma.raw(`"${table}"`)} (${names}) VALUES ${Prisma.join(values)}`;
  }
}

type R<K extends keyof RowSet> = RowSet[K] extends (infer U)[] ? U : never;

/**
 * Refuse unless `catalogId` is `businessId`'s own (local) catalog. A brand
 * (franchise) catalog has `business_id` NULL, so it never passes.
 */
export async function assertOwnCatalog(
  db: RawDb,
  businessId: string,
  catalogId: string,
): Promise<void> {
  const rows = await db.$queryRaw<{ ok: number }[]>`
    SELECT 1 AS ok FROM catalogs WHERE id = ${catalogId} AND business_id = ${businessId}`;
  if (rows.length !== 1) {
    throw new Error('catalog is not the business own catalog');
  }
}

/** Every row names `catalogId` (and, on outlet rows, `businessId`). */
function assertRowsBelong(
  rows: RowSet,
  businessId: string,
  catalogId: string,
): void {
  for (const [key, list] of Object.entries(rows)) {
    if (!Array.isArray(list)) continue;
    for (const r of list as Array<{
      catalogId?: string;
      businessId?: string;
    }>) {
      if (
        r.catalogId !== catalogId ||
        (r.businessId !== undefined && r.businessId !== businessId)
      ) {
        throw new Error(`a ${key} row names another catalog or business`);
      }
    }
  }
  for (const c of rows.codes) {
    if (c.scopeKey !== `b:${businessId}`)
      throw new Error('a code row has another scope');
  }
}

/**
 * Insert a RowSet into the business's own catalog `catalogId` (checked:
 * the catalog is the business's, every row names it). Order follows
 * the foreign keys. `updated_at` columns take the row's own value.
 */
export async function insertRowSet(
  db: RawDb,
  businessId: string,
  catalogId: string,
  rows: RowSet,
): Promise<void> {
  assertRowsBelong(rows, businessId, catalogId);
  await assertOwnCatalog(db, businessId, catalogId);
  const ts = 'timestamp(3)';
  await insertRows<R<'categories'>>(
    db,
    'catalog_categories',
    [
      col('catalog_id', 'text', (r) => r.catalogId),
      col('id', 'text', (r) => r.id),
      col('name', 'text', (r) => r.name),
      col('description', 'text', (r) => r.description),
      col('translations', 'jsonb', (r) => r.translations),
      col('image', 'text', (r) => r.image),
      col('sort_order', 'int', (r) => r.sortOrder),
      col('is_active', 'boolean', (r) => r.isActive),
      col('requires_kitchen', 'boolean', (r) => r.requiresKitchen),
      col('created_at', ts, (r) => r.createdAt),
      col('updated_at', ts, (r) => r.updatedAt),
    ],
    rows.categories,
  );
  await insertRows<R<'items'>>(
    db,
    'catalog_items',
    [
      col('catalog_id', 'text', (r) => r.catalogId),
      col('id', 'text', (r) => r.id),
      col('category_id', 'text', (r) => r.categoryId),
      col('name', 'text', (r) => r.name),
      col('description', 'text', (r) => r.description),
      col('translations', 'jsonb', (r) => r.translations),
      col('image', 'text', (r) => r.image),
      col('price', 'numeric', (r) => r.price),
      col('mrp', 'numeric', (r) => r.mrp),
      col('is_available', 'boolean', (r) => r.isAvailable),
      col('is_combo', 'boolean', (r) => r.isCombo),
      col('requires_kitchen', 'boolean', (r) => r.requiresKitchen),
      col('tax_code', 'text', (r) => r.taxCode),
      col('tax_category', 'text', (r) => r.taxCategory),
      col('custom_tax_rate', 'numeric', (r) => r.customTaxRate),
      col('barcode', 'text', (r) => r.barcode),
      col('barcode_format', 'text', (r) => r.barcodeFormat),
      col('sku', 'text', (r) => r.sku),
      col('style_code', 'text', (r) => r.styleCode),
      col('sort_order', 'int', (r) => r.sortOrder),
      col('archived_at', ts, (r) => r.archivedAt),
      col('created_at', ts, (r) => r.createdAt),
      col('updated_at', ts, (r) => r.updatedAt),
    ],
    rows.items,
  );
  await insertFood(db, rows.food);
  await insertRows<R<'service'>>(
    db,
    'catalog_item_service',
    [
      col('catalog_id', 'text', (r) => r.catalogId),
      col('item_id', 'text', (r) => r.itemId),
      col('duration_minutes', 'int', (r) => r.durationMinutes),
      col('buffer_before_minutes', 'int', (r) => r.bufferBeforeMinutes),
      col('buffer_after_minutes', 'int', (r) => r.bufferAfterMinutes),
      col('requires_resource', 'boolean', (r) => r.requiresResource),
      col('commission_type', 'text', (r) => r.commissionType),
      col('commission_value', 'numeric', (r) => r.commissionValue),
    ],
    rows.service,
  );
  await insertRows<R<'serviceStaff'>>(
    db,
    'catalog_item_service_staff',
    [
      col('business_id', 'text', (r) => r.businessId),
      col('catalog_id', 'text', (r) => r.catalogId),
      col('item_id', 'text', (r) => r.itemId),
      col('business_user_id', 'text', (r) => r.businessUserId),
    ],
    rows.serviceStaff,
  );
  await insertRows<R<'serviceResources'>>(
    db,
    'catalog_item_service_resources',
    [
      col('business_id', 'text', (r) => r.businessId),
      col('catalog_id', 'text', (r) => r.catalogId),
      col('item_id', 'text', (r) => r.itemId),
      col('resource_id', 'text', (r) => r.resourceId),
    ],
    rows.serviceResources,
  );
  await insertRows<R<'comboComponents'>>(
    db,
    'catalog_combo_components',
    [
      col('catalog_id', 'text', (r) => r.catalogId),
      col('combo_item_id', 'text', (r) => r.comboItemId),
      col('position', 'int', (r) => r.position),
      col('component_item_id', 'text', (r) => r.componentItemId),
      col('quantity', 'numeric', (r) => r.quantity),
      col('name', 'text', (r) => r.name),
    ],
    rows.comboComponents,
  );
  await insertRows<R<'optionGroups'>>(
    db,
    'catalog_option_groups',
    [
      col('catalog_id', 'text', (r) => r.catalogId),
      col('id', 'text', (r) => r.id),
      col('owner_item_id', 'text', (r) => r.ownerItemId),
      col('legacy_slot', 'text', (r) => r.legacySlot),
      col('name', 'text', (r) => r.name),
      col('translations', 'jsonb', (r) => r.translations),
      col('required', 'boolean', (r) => r.required),
      col('multi_select', 'boolean', (r) => r.multiSelect),
      col('min_selections', 'int', (r) => r.minSelections),
      col('max_selections', 'int', (r) => r.maxSelections),
      col('sort_order', 'int', (r) => r.sortOrder),
      col('created_at', ts, (r) => r.createdAt),
      col('updated_at', ts, (r) => r.updatedAt),
    ],
    rows.optionGroups,
  );
  await insertRows<R<'options'>>(
    db,
    'catalog_options',
    [
      col('catalog_id', 'text', (r) => r.catalogId),
      col('id', 'text', (r) => r.id),
      col('group_id', 'text', (r) => r.groupId),
      col('name', 'text', (r) => r.name),
      col('translations', 'jsonb', (r) => r.translations),
      col('price', 'numeric', (r) => r.price),
      col('is_default', 'boolean', (r) => r.isDefault),
      col('is_available', 'boolean', (r) => r.isAvailable),
      col('sort_order', 'int', (r) => r.sortOrder),
    ],
    rows.options,
  );
  await insertRows<R<'itemOptionGroups'>>(
    db,
    'catalog_item_option_groups',
    [
      col('catalog_id', 'text', (r) => r.catalogId),
      col('item_id', 'text', (r) => r.itemId),
      col('group_id', 'text', (r) => r.groupId),
      col('position', 'int', (r) => r.position),
    ],
    rows.itemOptionGroups,
  );
  await insertRows<R<'groups'>>(
    db,
    'catalog_groups',
    [
      col('catalog_id', 'text', (r) => r.catalogId),
      col('id', 'text', (r) => r.id),
      col('name', 'text', (r) => r.name),
      col('description', 'text', (r) => r.description),
      col('icon', 'text', (r) => r.icon),
      col('color', 'text', (r) => r.color),
      col('sort_order', 'int', (r) => r.sortOrder),
      col('is_active', 'boolean', (r) => r.isActive),
      col('created_at', ts, (r) => r.createdAt),
      col('updated_at', ts, (r) => r.updatedAt),
    ],
    rows.groups,
  );
  await insertRows<R<'groupItems'>>(
    db,
    'catalog_group_items',
    [
      col('catalog_id', 'text', (r) => r.catalogId),
      col('group_id', 'text', (r) => r.groupId),
      col('item_id', 'text', (r) => r.itemId),
      col('position', 'int', (r) => r.position),
    ],
    rows.groupItems,
  );
  await insertRows<R<'posTabs'>>(
    db,
    'catalog_pos_tabs',
    [
      col('business_id', 'text', (r) => r.businessId),
      col('id', 'text', (r) => r.id),
      col('catalog_id', 'text', (r) => r.catalogId),
      col('type', 'text', (r) => r.type),
      col('reference_id', 'text', (r) => r.referenceId),
      col('sort_order', 'int', (r) => r.sortOrder),
    ],
    rows.posTabs,
  );
  await insertRows<R<'codes'>>(
    db,
    'catalog_codes',
    [
      col('scope_key', 'text', (r) => r.scopeKey),
      col('kind', 'text', (r) => r.kind),
      col('code', 'text', (r) => r.code),
      col('catalog_id', 'text', (r) => r.catalogId),
      col('target_kind', 'text', (r) => r.targetKind),
      col('target_id', 'text', (r) => r.targetId),
    ],
    rows.codes,
  );
}

/**
 * Food rows: the text[] columns default to '{}', so NULL must be written
 * explicitly and an empty list as '{}' (absent ≠ empty on the wire).
 */
async function insertFood(db: RawDb, food: RowSet['food']): Promise<void> {
  if (!food.length) return;
  const per = Math.floor(MAX_PARAMS / 9);
  for (let i = 0; i < food.length; i += per) {
    const values = food.slice(i, i + per).map((r) => {
      const arr = (v?: string[]) =>
        v === undefined
          ? Prisma.sql`NULL`
          : Prisma.sql`ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(v)}::jsonb))::text[]`;
      const opt = (v: unknown, cast: string) =>
        v === undefined
          ? Prisma.sql`NULL`
          : Prisma.sql`${v}::${Prisma.raw(cast)}`;
      return Prisma.sql`(${r.catalogId}, ${r.itemId}, ${opt(r.isVegetarian, 'boolean')},
        ${opt(r.isVegan, 'boolean')}, ${opt(r.isGlutenFree, 'boolean')},
        ${opt(r.preparationTime, 'int')}, ${opt(r.foodCost, 'numeric')},
        ${arr(r.preparation)}, ${arr(r.removals)})`;
    });
    await db.$executeRaw`INSERT INTO catalog_item_food
      (catalog_id, item_id, is_vegetarian, is_vegan, is_gluten_free, preparation_time,
       food_cost, preparation, removals)
      VALUES ${Prisma.join(values)}`;
  }
}

/**
 * Delete every row of the business's own catalog `catalogId` (children
 * first), keeping the `catalogs` row. Outlet overrides are not the
 * backfill's and stay.
 */
export async function deleteCatalogRows(
  db: RawDb,
  businessId: string,
  catalogId: string,
): Promise<void> {
  await assertOwnCatalog(db, businessId, catalogId);
  await db.$executeRaw`DELETE FROM catalog_codes WHERE catalog_id = ${catalogId}`;
  await db.$executeRaw`DELETE FROM catalog_pos_tabs WHERE business_id = ${businessId} AND catalog_id = ${catalogId}`;
  await db.$executeRaw`DELETE FROM catalog_group_items WHERE catalog_id = ${catalogId}`;
  await db.$executeRaw`DELETE FROM catalog_groups WHERE catalog_id = ${catalogId}`;
  await db.$executeRaw`DELETE FROM catalog_item_option_groups WHERE catalog_id = ${catalogId}`;
  await db.$executeRaw`DELETE FROM catalog_options WHERE catalog_id = ${catalogId}`;
  await db.$executeRaw`DELETE FROM catalog_option_groups WHERE catalog_id = ${catalogId}`;
  await db.$executeRaw`DELETE FROM catalog_combo_components WHERE catalog_id = ${catalogId}`;
  await db.$executeRaw`DELETE FROM catalog_item_service_staff WHERE business_id = ${businessId} AND catalog_id = ${catalogId}`;
  await db.$executeRaw`DELETE FROM catalog_item_service_resources WHERE business_id = ${businessId} AND catalog_id = ${catalogId}`;
  await db.$executeRaw`DELETE FROM catalog_item_service WHERE catalog_id = ${catalogId}`;
  await db.$executeRaw`DELETE FROM catalog_item_food WHERE catalog_id = ${catalogId}`;
  await db.$executeRaw`DELETE FROM catalog_items WHERE catalog_id = ${catalogId}`;
  await db.$executeRaw`DELETE FROM catalog_categories WHERE catalog_id = ${catalogId}`;
}

/** Leftover rows of a business: `<reason>:<path>` and the value. */
export async function insertLeftovers(
  db: RawDb,
  businessId: string,
  leftovers: readonly Leftover[],
): Promise<void> {
  await insertRows<Leftover>(
    db,
    'catalog_backfill_leftovers',
    [
      col('business_id', 'text', () => businessId),
      col('path', 'text', (l) => `${l.reason}:${l.path}`),
      // Serialised here so a JSON null is stored as 'null', not SQL NULL.
      col('value', 'jsonb-text', (l) => JSON.stringify(l.value ?? null)),
    ],
    leftovers,
  );
}
