import { Prisma } from '@prisma/client';
import {
  brandOwner,
  catalogScopeCte,
  isBrandOwner,
  ownerScopeKey,
  withCatalogScope,
  withCatalogWriteScope,
  type CatalogWriteOwner,
} from './catalog-scope';
import {
  canonDecimal,
  emptyRowSet,
  type CatalogHeadInfo,
  type OverrideRow,
  type PosTabRow,
  type RowSet,
} from './catalog-shape';

/**
 * Raw row I/O: the CAT-2 backfill and parity tool, the CAT-3 writer and the
 * CAT-4 reader (`catalog-reader.ts`) build on it. Reads are scoped
 * statements (`withCatalogScope`, §3.4); writes name the business's own
 * catalog id, which the backfill takes from `catalogs WHERE business_id`.
 */

/** The `$queryRaw` / `$executeRaw` surface of a client or a transaction. */
export type RawDb = Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw'>;

type Loose = Record<string, unknown>;

/** A catalog head row (`menu_items`; one per business since CAT-7a). */
export interface HeadRow {
  id: string;
  businessId: string;
  revision: number;
  menuVersion: number;
  lastPublished?: string;
  createdAt: string;
  catalogId?: string;
  rowsRevision?: number;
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
           catalog_id AS "catalogId", rows_revision AS "rowsRevision"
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

/** The RowSet arrays (everything but `head`). */
export type RowKey = Exclude<keyof RowSet, 'head'>;

/** Tables whose rows carry an optimistic `version` (§3.5). */
export const VERSIONED_KEYS = [
  'categories',
  'items',
  'optionGroups',
  'options',
  'groups',
  'variants',
] as const satisfies readonly RowKey[];

/**
 * One SELECT per RowSet table, joined on `scope` (`catalog_scope` for reads,
 * `catalog_write_scope` for the CAT-3 writer). `only` narrows to one catalog
 * of the scope; `withVersion` adds the row `version` on versioned tables;
 * `where` adds a condition per table (over the alias `t`; CAT-4 readers
 * narrow to the items a request names).
 */
export function rowSelects(opts: {
  scope: 'catalog_scope' | 'catalog_write_scope' | 'catalog_brand_scope';
  businessId: string;
  /** One catalog of the scope: its id, or an SQL expression giving it. */
  only?: string | Prisma.Sql;
  withVersion?: boolean;
  where?: Partial<Record<RowKey, Prisma.Sql>>;
}): Record<RowKey, Prisma.Sql> {
  const scopeJoin = Prisma.raw(`JOIN ${opts.scope} s ON s.id = t.catalog_id`);
  const only =
    opts.only === undefined
      ? Prisma.empty
      : typeof opts.only === 'string'
        ? Prisma.sql` AND s.id = ${opts.only}`
        : Prisma.sql` AND s.id = (${opts.only})`;
  const join = Prisma.sql`${scopeJoin}${only}`;
  const v = opts.withVersion ? Prisma.raw(', t.version') : Prisma.empty;
  const outlet = Prisma.sql`t.business_id = ${opts.businessId}`;
  /** `WHERE …` for `key`: the outlet condition (outlet rows) and the filter. */
  const cond = (key: RowKey, outletRow = false): Prisma.Sql => {
    const parts = [
      ...(outletRow ? [outlet] : []),
      ...(opts.where?.[key] ? [Prisma.sql`(${opts.where[key]})`] : []),
    ];
    return parts.length
      ? Prisma.sql` WHERE ${Prisma.join(parts, ' AND ')}`
      : Prisma.empty;
  };
  return {
    categories: Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.id, t.name, t.description, t.translations,
             t.image, t.sort_order AS "sortOrder", t.is_active AS "isActive",
             t.requires_kitchen AS "requiresKitchen",
             ${iso('t.created_at')} AS "createdAt", ${iso('t.updated_at')} AS "updatedAt"${v}
        FROM catalog_categories t ${join}${cond('categories')}`,
    items: Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.id, t.category_id AS "categoryId", t.name,
             t.description, t.translations, t.image, t.image_credit AS "imageCredit",
             t.price::text AS price,
             t.mrp::text AS mrp, t.is_available AS "isAvailable", t.is_combo AS "isCombo",
             t.requires_kitchen AS "requiresKitchen", t.tax_code AS "taxCode",
             t.tax_category AS "taxCategory", t.custom_tax_rate::text AS "customTaxRate",
             t.barcode, t.barcode_format AS "barcodeFormat", t.sku, t.style_code AS "styleCode",
             t.sort_order AS "sortOrder", ${iso('t.archived_at')} AS "archivedAt",
             ${iso('t.created_at')} AS "createdAt", ${iso('t.updated_at')} AS "updatedAt"${v}
        FROM catalog_items t ${join}${cond('items')}`,
    food: Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.item_id AS "itemId",
             t.is_vegetarian AS "isVegetarian", t.is_vegan AS "isVegan",
             t.is_gluten_free AS "isGlutenFree", t.preparation_time AS "preparationTime",
             t.food_cost::text AS "foodCost", t.preparation, t.removals
        FROM catalog_item_food t ${join}${cond('food')}`,
    service: Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.item_id AS "itemId",
             t.duration_minutes AS "durationMinutes",
             t.buffer_before_minutes AS "bufferBeforeMinutes",
             t.buffer_after_minutes AS "bufferAfterMinutes",
             t.requires_resource AS "requiresResource",
             t.commission_type AS "commissionType",
             t.commission_value::text AS "commissionValue"
        FROM catalog_item_service t ${join}${cond('service')}`,
    serviceStaff: Prisma.sql`
      SELECT t.business_id AS "businessId", t.catalog_id AS "catalogId",
             t.item_id AS "itemId", t.business_user_id AS "businessUserId"
        FROM catalog_item_service_staff t ${join}${cond('serviceStaff', true)}`,
    serviceResources: Prisma.sql`
      SELECT t.business_id AS "businessId", t.catalog_id AS "catalogId",
             t.item_id AS "itemId", t.resource_id AS "resourceId"
        FROM catalog_item_service_resources t ${join}${cond('serviceResources', true)}`,
    comboComponents: Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.combo_item_id AS "comboItemId", t.position,
             t.component_item_id AS "componentItemId", t.quantity::text AS quantity, t.name
        FROM catalog_combo_components t ${join}${cond('comboComponents')}`,
    optionGroups: Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.id, t.owner_item_id AS "ownerItemId",
             t.legacy_slot AS "legacySlot", t.name, t.translations, t.required,
             t.multi_select AS "multiSelect", t.min_selections AS "minSelections",
             t.max_selections AS "maxSelections", t.sort_order AS "sortOrder",
             ${iso('t.created_at')} AS "createdAt", ${iso('t.updated_at')} AS "updatedAt"${v}
        FROM catalog_option_groups t ${join}${cond('optionGroups')}`,
    options: Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.id, t.group_id AS "groupId", t.name,
             t.translations, t.price::text AS price, t.is_default AS "isDefault",
             t.is_available AS "isAvailable", t.sort_order AS "sortOrder"${v}
        FROM catalog_options t ${join}${cond('options')}`,
    itemOptionGroups: Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.item_id AS "itemId", t.group_id AS "groupId", t.position
        FROM catalog_item_option_groups t ${join}${cond('itemOptionGroups')}`,
    groups: Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.id, t.name, t.description, t.icon, t.color,
             t.sort_order AS "sortOrder", t.is_active AS "isActive",
             ${iso('t.created_at')} AS "createdAt", ${iso('t.updated_at')} AS "updatedAt"${v}
        FROM catalog_groups t ${join}${cond('groups')}`,
    groupItems: Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.group_id AS "groupId", t.item_id AS "itemId", t.position
        FROM catalog_group_items t ${join}${cond('groupItems')}`,
    itemAxes: Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.item_id AS "itemId", t.key, t.label, t.position
        FROM catalog_item_axes t ${join}${cond('itemAxes')}`,
    variants: Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.id, t.item_id AS "itemId", t.sku, t.barcode,
             t.barcode_format AS "barcodeFormat", t.price::text AS price, t.mrp::text AS mrp,
             t.is_available AS "isAvailable", t.sort_order AS "sortOrder"${v}
        FROM catalog_variants t ${join}${cond('variants')}`,
    variantValues: Prisma.sql`
      SELECT t.catalog_id AS "catalogId", t.variant_id AS "variantId", t.axis_key AS "axisKey", t.value
        FROM catalog_variant_values t ${join}${cond('variantValues')}`,
    posTabs: Prisma.sql`
      SELECT t.business_id AS "businessId", t.id, t.catalog_id AS "catalogId", t.type,
             t.reference_id AS "referenceId", t.sort_order AS "sortOrder"
        FROM catalog_pos_tabs t ${join}${cond('posTabs', true)}`,
    codes: Prisma.sql`
      SELECT t.scope_key AS "scopeKey", t.kind, t.code, t.catalog_id AS "catalogId",
             t.target_kind AS "targetKind", t.target_id AS "targetId"
        FROM catalog_codes t ${join}${cond('codes')}`,
  };
}

/** Database values → the `RowSet` shapes `explodeMenu` produces. */
function shapeRows(key: RowKey, list: Loose[]): unknown[] {
  switch (key) {
    case 'items':
      return list.map((r) =>
        compactRow({
          ...r,
          price: dec(r.price),
          mrp: dec(r.mrp),
          customTaxRate: dec(r.customTaxRate),
        }),
      );
    case 'food':
      return list.map((r) => compactRow({ ...r, foodCost: dec(r.foodCost) }));
    case 'service':
      return list.map((r) =>
        compactRow({ ...r, commissionValue: dec(r.commissionValue) }),
      );
    case 'options':
      return list.map((r) => compactRow({ ...r, price: dec(r.price) }));
    case 'variants':
      return list.map((r) =>
        compactRow({ ...r, price: dec(r.price), mrp: dec(r.mrp) }),
      );
    case 'comboComponents':
      return list.map((r) => ({ ...r, quantity: dec(r.quantity) }));
    case 'categories':
    case 'optionGroups':
    case 'groups':
      return list.map((r) => compactRow(r));
    default:
      return list;
  }
}

export const ROW_KEYS = Object.keys(
  rowSelects({ scope: 'catalog_scope', businessId: 'x' }),
) as RowKey[];

/**
 * `json_build_object('<key>', (SELECT COALESCE(json_agg(x), '[]') FROM (<select>) x), …)`
 * over `keys`: several RowSet tables in one value of one statement.
 */
export function rowsJsonSql(
  selects: Record<RowKey, Prisma.Sql>,
  keys: readonly RowKey[] = ROW_KEYS,
): Prisma.Sql {
  const parts = keys.map(
    (key) =>
      Prisma.sql`${Prisma.raw(`'${key}'`)}, (SELECT COALESCE(json_agg(x), '[]'::json) FROM (${selects[key]}) x)`,
  );
  return Prisma.sql`json_build_object(${Prisma.join(parts)})`;
}

/** A RowSet from a `rowsJsonSql` value (absent tables are empty). */
export function rowSetFromJson(
  head: CatalogHeadInfo,
  json: Partial<Record<RowKey, Loose[]>> | null | undefined,
): RowSet {
  const rows = emptyRowSet(head);
  for (const key of ROW_KEYS) {
    (rows as unknown as Record<RowKey, unknown[]>)[key] = shapeRows(
      key,
      json?.[key] ?? [],
    );
  }
  return rows;
}

/** Database values of an override row → `OverrideRow`. */
export function shapeOverride(r: Loose): OverrideRow {
  return compactRow({
    ...r,
    price: dec(r.price),
    sortOrder: int(r.sortOrder),
  }) as never;
}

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
  const selects = rowSelects({
    scope: 'catalog_scope',
    businessId,
    only: opts.onlyCatalogId,
  });
  const rows = emptyRowSet(head);
  for (const key of ROW_KEYS) {
    const list = await db.$queryRaw<Loose[]>(
      withCatalogScope(businessId, selects[key]),
    );
    (rows as unknown as Record<RowKey, unknown[]>)[key] = shapeRows(key, list);
  }
  return rows;
}

/**
 * CAT-3: the rows of the business's **own** catalog (the write scope, never
 * the brand's), with their `version`s, in ONE statement (`json_agg` per
 * table), for the writer inside its transaction.
 */
export async function loadWritableCatalogRows(
  db: RawDb,
  businessId: string,
  head: CatalogHeadInfo,
): Promise<RowSet> {
  const selects = rowSelects({
    scope: 'catalog_write_scope',
    businessId,
    withVersion: true,
  });
  const [row] = await db.$queryRaw<{ rows: Record<RowKey, Loose[]> }[]>(
    withCatalogWriteScope(
      businessId,
      Prisma.sql`SELECT ${rowsJsonSql(selects)} AS rows`,
    ),
  );
  return rowSetFromJson(head, row?.rows);
}

/** RowSet tables that carry `business_id` (outlet rows): never in a brand catalog. */
export const OUTLET_ROW_KEYS = [
  'serviceStaff',
  'serviceResources',
  'posTabs',
] as const satisfies readonly RowKey[];

/** The RowSet tables a brand catalog has (everything but the outlet rows). */
export const BRAND_ROW_KEYS: readonly RowKey[] = ROW_KEYS.filter(
  (k) => !(OUTLET_ROW_KEYS as readonly RowKey[]).includes(k),
);

/**
 * CAT-8: the rows of a franchise's **brand** catalog (the brand write scope,
 * `catalogs.franchise_id`), with their `version`s, in ONE statement, for the
 * brand writer inside its transaction and the HQ reads. Outlet rows (service
 * staff/resources, POS tabs) belong to businesses and are never read here.
 * Callers take `franchiseId` from an HQ route checked with
 * `validateFranchiseAccess`.
 */
export async function loadBrandCatalogRows(
  db: RawDb,
  franchiseId: string,
  head: CatalogHeadInfo,
): Promise<RowSet> {
  const owner = brandOwner(franchiseId);
  const selects = rowSelects({
    scope: 'catalog_write_scope',
    // Only the outlet rows' condition uses it, and they aren't selected.
    businessId: `f:${franchiseId}`,
    withVersion: true,
  });
  const [row] = await db.$queryRaw<{ rows: Record<RowKey, Loose[]> }[]>(
    withCatalogWriteScope(
      owner,
      Prisma.sql`SELECT ${rowsJsonSql(selects, BRAND_ROW_KEYS)} AS rows`,
    ),
  );
  return rowSetFromJson(head, row?.rows);
}

/** The override columns, over the alias `t` (`catalog_outlet_overrides`). */
const OVERRIDE_COLUMNS = Prisma.sql`t.business_id AS "businessId", t.catalog_id AS "catalogId",
             t.target_kind AS "targetKind", t.target_id AS "targetId",
             t.price::text AS price, t.is_available AS "isAvailable", t.hidden,
             t.sort_order AS "sortOrder"`;

/** What the CAT-3 writer reads under the head lock (LOC-1 adds the rest). */
export interface WritableCatalog {
  /** The own catalog's rows, with versions: what the write may change. */
  rows: RowSet;
  /**
   * The rest of the effective catalog, read-only here: the brand catalog's
   * rows (none outside a franchise) and the business's outlet overrides.
   * The writer builds the price book of the new revision from own ∪ brand
   * with the overrides (what `GET …/menu` will serve) and refuses a new own
   * row whose wire id a brand row uses (`CATALOG_ID_COLLISION`).
   */
  brand: RowSet;
  overrides: OverrideRow[];
}

/**
 * CAT-3 + LOC-1: the writer's read, ONE statement. The own rows come through
 * the local-only write scope; the brand rows through `catalog_brand_scope`
 * (the read scope minus the write scope), so nothing read here can become a
 * row the writer writes (`applyRowDiff` refuses rows naming another catalog
 * anyway).
 */
export async function loadWritableCatalog(
  db: RawDb,
  businessId: string,
  head: CatalogHeadInfo,
): Promise<WritableCatalog> {
  const own = rowSelects({
    scope: 'catalog_write_scope',
    businessId,
    withVersion: true,
  });
  const brand = rowSelects({ scope: 'catalog_brand_scope', businessId });
  const brandKeys = ROW_KEYS.filter((k) => k !== 'codes');
  const [row] = await db.$queryRaw<
    {
      rows: Record<RowKey, Loose[]>;
      brand: Record<RowKey, Loose[]>;
      overrides: Loose[] | null;
    }[]
  >(
    withCatalogWriteScope(
      businessId,
      Prisma.sql`SELECT ${rowsJsonSql(own)} AS rows,
        ${rowsJsonSql(brand, brandKeys)} AS brand,
        (SELECT COALESCE(json_agg(x), '[]'::json) FROM (
          SELECT ${OVERRIDE_COLUMNS}
            FROM catalog_outlet_overrides t JOIN catalog_scope s ON s.id = t.catalog_id
           WHERE t.business_id = ${businessId}) x) AS overrides`,
      [
        catalogScopeCte(businessId),
        Prisma.sql`catalog_brand_scope AS (
          SELECT id FROM catalog_scope
           WHERE id NOT IN (SELECT id FROM catalog_write_scope))`,
      ],
    ),
  );
  return {
    rows: rowSetFromJson(head, row?.rows),
    brand: rowSetFromJson(head, row?.brand),
    overrides: (row?.overrides ?? []).map(shapeOverride),
  };
}

/**
 * The RowSet tables an item-narrowed write reads and writes: the item
 * tables narrowed to the scoped items, plus categories and library option
 * groups (with their options) in full. Quick groups, their items and POS
 * tabs are left out: a narrowed write never changes them.
 */
export const NARROW_WRITE_KEYS: readonly RowKey[] = ROW_KEYS.filter(
  (k) => k !== 'groups' && k !== 'groupItems' && k !== 'posTabs',
);

/** What `loadWritableItems` reads under the head lock. */
export interface WritableItems {
  /** The own rows of the scoped items, plus every category and library group. */
  rows: RowSet;
  /** The business reads a brand catalog besides its own (a franchise outlet). */
  hasBrand: boolean;
  /**
   * The outlet's overrides of the scoped items, their variants and their
   * inline options (what their effective wire applies).
   */
  overrides: OverrideRow[];
}

/**
 * Catalog-write scale (after RX-17): the writer's read for an edit of a
 * few items, ONE statement, in the business's own catalog only (the local
 * write scope): the scoped items' rows and everything hanging off them
 * (food, service, links, inline option lists, axes, variants and their
 * values, codes), with versions, plus the small collections in full. Its
 * cost follows the scoped items, never the catalog size.
 */
export async function loadWritableItems(
  db: RawDb,
  businessId: string,
  head: CatalogHeadInfo,
  itemIds: readonly string[],
  opts: {
    /**
     * Also read the business's head row (not locked) and whether a scoped
     * item is linked to a combo, in the same statement (one snapshot with
     * the rows): `HEAD_SNAPSHOT_SQL` columns, as `snapshot`.
     */
    snapshot?: Prisma.Sql;
  } = {},
): Promise<WritableItems & { snapshot?: Loose | null }> {
  const ids = [...new Set(itemIds)];
  const byItem = (col: string) =>
    Prisma.sql`${Prisma.raw(col)} = ANY(${ids}::text[])`;
  const groupOfScope = Prisma.sql`(t.owner_item_id IS NULL OR ${byItem('t.owner_item_id')})`;
  const own = rowSelects({
    scope: 'catalog_write_scope',
    businessId,
    withVersion: true,
    where: {
      items: byItem('t.id'),
      food: byItem('t.item_id'),
      service: byItem('t.item_id'),
      serviceStaff: byItem('t.item_id'),
      serviceResources: byItem('t.item_id'),
      comboComponents: byItem('t.combo_item_id'),
      optionGroups: groupOfScope,
      // Uncorrelated (one hashed subplan, then key probes), never a
      // subquery per row of the catalog.
      options: Prisma.sql`(t.catalog_id, t.group_id) IN (
          SELECT g.catalog_id, g.id FROM catalog_option_groups g
            JOIN catalog_write_scope w ON w.id = g.catalog_id
           WHERE g.owner_item_id IS NULL OR ${byItem('g.owner_item_id')})`,
      itemOptionGroups: byItem('t.item_id'),
      itemAxes: byItem('t.item_id'),
      variants: byItem('t.item_id'),
      variantValues: Prisma.sql`(t.catalog_id, t.variant_id) IN (
          SELECT v.catalog_id, v.id FROM catalog_variants v
            JOIN catalog_write_scope w ON w.id = v.catalog_id
           WHERE ${byItem('v.item_id')})`,
      codes: Prisma.sql`(t.catalog_id, t.target_kind, t.target_id) IN (
          SELECT w.id, 'item', i FROM catalog_write_scope w, unnest(${ids}::text[]) AS i
          UNION ALL
          SELECT v.catalog_id, 'variant', v.id FROM catalog_variants v
            JOIN catalog_write_scope w ON w.id = v.catalog_id
           WHERE ${byItem('v.item_id')})`,
    },
  });
  const [row] = await db.$queryRaw<
    {
      rows: Record<RowKey, Loose[]>;
      hasBrand: boolean;
      overrides: Loose[] | null;
      snapshot?: Loose | null;
    }[]
  >(
    withCatalogWriteScope(
      businessId,
      Prisma.sql`SELECT ${rowsJsonSql(own, NARROW_WRITE_KEYS)} AS rows,
        EXISTS (SELECT 1 FROM catalog_scope
                 WHERE id NOT IN (SELECT id FROM catalog_write_scope)) AS "hasBrand",
        (SELECT COALESCE(json_agg(x), '[]'::json) FROM (
          SELECT ${OVERRIDE_COLUMNS}
            FROM catalog_outlet_overrides t JOIN catalog_write_scope s ON s.id = t.catalog_id
           WHERE t.business_id = ${businessId}
             AND ((t.target_kind = 'item' AND ${byItem('t.target_id')})
               OR (t.target_kind = 'variant' AND (t.catalog_id, t.target_id) IN (
                    SELECT v.catalog_id, v.id FROM catalog_variants v
                      JOIN catalog_write_scope w ON w.id = v.catalog_id
                     WHERE ${byItem('v.item_id')}))
               OR (t.target_kind = 'option' AND (t.catalog_id, t.target_id) IN (
                    SELECT o.catalog_id, o.id FROM catalog_options o
                      JOIN catalog_option_groups g
                        ON g.catalog_id = o.catalog_id AND g.id = o.group_id
                      JOIN catalog_write_scope w ON w.id = g.catalog_id
                     WHERE ${byItem('g.owner_item_id')})))) x) AS overrides${
                       opts.snapshot
                         ? Prisma.sql`, (${opts.snapshot}) AS snapshot`
                         : Prisma.empty
                     }`,
      [catalogScopeCte(businessId)],
    ),
  );
  return {
    rows: rowSetFromJson(head, row?.rows),
    hasBrand: row?.hasBrand !== false,
    overrides: (row?.overrides ?? []).map(shapeOverride),
    ...(opts.snapshot && { snapshot: row?.snapshot ?? null }),
  };
}

/**
 * The brand rows a narrowed write's collision check needs (LOC-1,
 * `assertNoNewIdCollisions`): brand items with one of these ids or
 * carrying one of these codes, brand variants carrying one, brand option
 * groups with one of these ids. Empty outside a franchise. One statement.
 */
export async function loadBrandCollisionRows(
  db: RawDb,
  businessId: string,
  head: CatalogHeadInfo,
  q: {
    itemIds: readonly string[];
    groupIds: readonly string[];
    codes: readonly string[];
  },
): Promise<RowSet> {
  const items = [...new Set(q.itemIds)];
  const groups = [...new Set(q.groupIds)];
  const codes = [...new Set(q.codes)];
  const brand = rowSelects({
    scope: 'catalog_brand_scope',
    businessId,
    where: {
      items: Prisma.sql`t.id = ANY(${items}::text[])
        OR t.barcode = ANY(${codes}::text[]) OR t.sku = ANY(${codes}::text[])`,
      variants: Prisma.sql`t.barcode = ANY(${codes}::text[]) OR t.sku = ANY(${codes}::text[])`,
      optionGroups: Prisma.sql`t.id = ANY(${groups}::text[])`,
    },
  });
  const keys: RowKey[] = ['items', 'variants', 'optionGroups'];
  const [row] = await db.$queryRaw<{ brand: Record<RowKey, Loose[]> }[]>(
    withCatalogWriteScope(
      businessId,
      // The brand scope is the read scope minus the write scope (the own
      // catalog), as in `loadWritableCatalog`.
      Prisma.sql`SELECT ${rowsJsonSql(brand, keys)} AS brand,
        (SELECT count(*) FROM catalog_write_scope)::int AS own`,
      [
        catalogScopeCte(businessId),
        Prisma.sql`catalog_brand_scope AS (
          SELECT id FROM catalog_scope
           WHERE id NOT IN (SELECT id FROM catalog_write_scope))`,
      ],
    ),
  );
  return rowSetFromJson(head, row?.brand);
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
  return rows.map(shapeOverride);
}

// ── Writes ──────────────────────────────────────────────────────────────

/**
 * How a bound value is written: an SQL cast, or
 * - `jsonb`: JSON.stringify'd then `::jsonb`;
 * - `jsonb-text`: already JSON text, `::jsonb`;
 * - `text[]`: a string list (NULL when absent; `{}` when empty: absent ≠
 *   empty on the wire), bound as JSON and unpacked in SQL;
 * - `scope-of-catalog`: `catalog_codes.scope_key`, derived in SQL from the
 *   owner of the catalog named by the bound id (`b:<businessId>` for a
 *   local catalog, `f:<franchiseId>` for a brand one), never from input.
 */
type Cast = string;

interface Col<T> {
  name: string;
  cast: Cast;
  get: (row: T) => unknown;
}

const col = <T>(
  name: string,
  cast: Cast,
  get: (row: T) => unknown,
): Col<T> => ({
  name,
  cast,
  get,
});

/** Postgres binds at most 65,535 parameters per statement. */
const MAX_PARAMS = 30_000;

function bind<T>(c: Col<T>, row: T): Prisma.Sql {
  const v = c.get(row);
  if (c.cast === 'scope-of-catalog') {
    return Prisma.sql`(SELECT CASE WHEN o.business_id IS NOT NULL THEN 'b:' || o.business_id ELSE 'f:' || o.franchise_id END FROM catalogs o WHERE o.id = ${v}::text)`;
  }
  if (v === undefined || v === null) {
    return c.cast === 'jsonb-text' || c.cast === 'jsonb'
      ? Prisma.sql`NULL::jsonb`
      : c.cast === 'text[]'
        ? Prisma.sql`NULL::text[]`
        : Prisma.sql`NULL::${Prisma.raw(c.cast)}`;
  }
  if (c.cast === 'jsonb-text') return Prisma.sql`${v}::jsonb`;
  if (c.cast === 'jsonb') return Prisma.sql`${JSON.stringify(v)}::jsonb`;
  if (c.cast === 'text[]') {
    return Prisma.sql`ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(v)}::jsonb))::text[]`;
  }
  return Prisma.sql`${v}::${Prisma.raw(c.cast)}`;
}

/** A guarded insert: rows land only if `catalogId` is in the write scope. */
interface InsertGuard {
  /** A business (its own catalog) or, CAT-8, a franchise (its brand catalog). */
  owner: CatalogWriteOwner;
  catalogId: string;
  /** Every row must be written (false for `ON CONFLICT DO NOTHING`). */
  exact: boolean;
}

async function insertRows<T>(
  db: RawDb,
  table: string,
  cols: Col<T>[],
  rows: readonly T[],
  suffix: Prisma.Sql = Prisma.empty,
  guard?: InsertGuard,
): Promise<void> {
  if (!rows.length) return;
  const names = Prisma.raw(cols.map((c) => `"${c.name}"`).join(', '));
  const per = Math.max(1, Math.floor(MAX_PARAMS / cols.length));
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per);
    const values = chunk.map(
      (row) => Prisma.sql`(${Prisma.join(cols.map((c) => bind(c, row)))})`,
    );
    if (!guard) {
      await db.$executeRaw`INSERT INTO ${Prisma.raw(`"${table}"`)} (${names}) VALUES ${Prisma.join(values)}${suffix}`;
      continue;
    }
    // CAT-3: the rows land only when `catalogId` is the owner's own
    // catalog (the write scope), in the same statement.
    const n = await db.$executeRaw(
      withCatalogWriteScope(
        guard.owner,
        Prisma.sql`INSERT INTO ${Prisma.raw(`"${table}"`)} (${names})
          SELECT * FROM (VALUES ${Prisma.join(values)}) AS v(${names})
           WHERE EXISTS (SELECT 1 FROM catalog_write_scope s WHERE s.id = ${guard.catalogId})${suffix}`,
      ),
    );
    if (n === 0 || (guard.exact && n !== chunk.length)) {
      throw new Error('catalog is not the business own catalog');
    }
  }
}

type R<K extends keyof RowSet> = RowSet[K] extends (infer U)[] ? U : never;

/** One RowSet table: its columns, primary key and whether it is versioned. */
export interface TableSpec<T> {
  table: string;
  cols: Col<T>[];
  /** Primary-key columns (database names), a subset of `cols`. */
  key: string[];
  /** Carries `version` (optimistic concurrency, §3.5). */
  versioned: boolean;
}

const ts = 'timestamp(3)';

/**
 * Every RowSet table, in foreign-key order (parents first): inserts run in
 * this order, deletes in reverse.
 */
export const TABLES: { [K in RowKey]: TableSpec<R<K>> } = {
  categories: {
    table: 'catalog_categories',
    key: ['catalog_id', 'id'],
    versioned: true,
    cols: [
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
  },
  items: {
    table: 'catalog_items',
    key: ['catalog_id', 'id'],
    versioned: true,
    cols: [
      col('catalog_id', 'text', (r) => r.catalogId),
      col('id', 'text', (r) => r.id),
      col('category_id', 'text', (r) => r.categoryId),
      col('name', 'text', (r) => r.name),
      col('description', 'text', (r) => r.description),
      col('translations', 'jsonb', (r) => r.translations),
      col('image', 'text', (r) => r.image),
      col('image_credit', 'text', (r) => r.imageCredit),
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
  },
  food: {
    table: 'catalog_item_food',
    key: ['catalog_id', 'item_id'],
    versioned: false,
    cols: [
      col('catalog_id', 'text', (r) => r.catalogId),
      col('item_id', 'text', (r) => r.itemId),
      col('is_vegetarian', 'boolean', (r) => r.isVegetarian),
      col('is_vegan', 'boolean', (r) => r.isVegan),
      col('is_gluten_free', 'boolean', (r) => r.isGlutenFree),
      col('preparation_time', 'int', (r) => r.preparationTime),
      col('food_cost', 'numeric', (r) => r.foodCost),
      col('preparation', 'text[]', (r) => r.preparation),
      col('removals', 'text[]', (r) => r.removals),
    ],
  },
  service: {
    table: 'catalog_item_service',
    key: ['catalog_id', 'item_id'],
    versioned: false,
    cols: [
      col('catalog_id', 'text', (r) => r.catalogId),
      col('item_id', 'text', (r) => r.itemId),
      col('duration_minutes', 'int', (r) => r.durationMinutes),
      col('buffer_before_minutes', 'int', (r) => r.bufferBeforeMinutes),
      col('buffer_after_minutes', 'int', (r) => r.bufferAfterMinutes),
      col('requires_resource', 'boolean', (r) => r.requiresResource),
      col('commission_type', 'text', (r) => r.commissionType),
      col('commission_value', 'numeric', (r) => r.commissionValue),
    ],
  },
  serviceStaff: {
    table: 'catalog_item_service_staff',
    key: ['business_id', 'catalog_id', 'item_id', 'business_user_id'],
    versioned: false,
    cols: [
      col('business_id', 'text', (r) => r.businessId),
      col('catalog_id', 'text', (r) => r.catalogId),
      col('item_id', 'text', (r) => r.itemId),
      col('business_user_id', 'text', (r) => r.businessUserId),
    ],
  },
  serviceResources: {
    table: 'catalog_item_service_resources',
    key: ['business_id', 'catalog_id', 'item_id', 'resource_id'],
    versioned: false,
    cols: [
      col('business_id', 'text', (r) => r.businessId),
      col('catalog_id', 'text', (r) => r.catalogId),
      col('item_id', 'text', (r) => r.itemId),
      col('resource_id', 'text', (r) => r.resourceId),
    ],
  },
  comboComponents: {
    table: 'catalog_combo_components',
    key: ['catalog_id', 'combo_item_id', 'position'],
    versioned: false,
    cols: [
      col('catalog_id', 'text', (r) => r.catalogId),
      col('combo_item_id', 'text', (r) => r.comboItemId),
      col('position', 'int', (r) => r.position),
      col('component_item_id', 'text', (r) => r.componentItemId),
      col('quantity', 'numeric', (r) => r.quantity),
      col('name', 'text', (r) => r.name),
    ],
  },
  optionGroups: {
    table: 'catalog_option_groups',
    key: ['catalog_id', 'id'],
    versioned: true,
    cols: [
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
  },
  options: {
    table: 'catalog_options',
    key: ['catalog_id', 'id'],
    versioned: true,
    cols: [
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
  },
  itemOptionGroups: {
    table: 'catalog_item_option_groups',
    key: ['catalog_id', 'item_id', 'group_id'],
    versioned: false,
    cols: [
      col('catalog_id', 'text', (r) => r.catalogId),
      col('item_id', 'text', (r) => r.itemId),
      col('group_id', 'text', (r) => r.groupId),
      col('position', 'int', (r) => r.position),
    ],
  },
  groups: {
    table: 'catalog_groups',
    key: ['catalog_id', 'id'],
    versioned: true,
    cols: [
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
  },
  groupItems: {
    table: 'catalog_group_items',
    key: ['catalog_id', 'group_id', 'item_id'],
    versioned: false,
    cols: [
      col('catalog_id', 'text', (r) => r.catalogId),
      col('group_id', 'text', (r) => r.groupId),
      col('item_id', 'text', (r) => r.itemId),
      col('position', 'int', (r) => r.position),
    ],
  },
  // CAT-9: axes and variants hang off items; values off variants.
  itemAxes: {
    table: 'catalog_item_axes',
    key: ['catalog_id', 'item_id', 'key'],
    versioned: false,
    cols: [
      col('catalog_id', 'text', (r) => r.catalogId),
      col('item_id', 'text', (r) => r.itemId),
      col('key', 'text', (r) => r.key),
      col('label', 'text', (r) => r.label),
      col('position', 'int', (r) => r.position),
    ],
  },
  variants: {
    table: 'catalog_variants',
    key: ['catalog_id', 'id'],
    versioned: true,
    cols: [
      col('catalog_id', 'text', (r) => r.catalogId),
      col('id', 'text', (r) => r.id),
      col('item_id', 'text', (r) => r.itemId),
      col('sku', 'text', (r) => r.sku),
      col('barcode', 'text', (r) => r.barcode),
      col('barcode_format', 'text', (r) => r.barcodeFormat),
      col('price', 'numeric', (r) => r.price),
      col('mrp', 'numeric', (r) => r.mrp),
      col('is_available', 'boolean', (r) => r.isAvailable),
      col('sort_order', 'int', (r) => r.sortOrder),
    ],
  },
  variantValues: {
    table: 'catalog_variant_values',
    key: ['catalog_id', 'variant_id', 'axis_key'],
    versioned: false,
    cols: [
      col('catalog_id', 'text', (r) => r.catalogId),
      col('variant_id', 'text', (r) => r.variantId),
      col('axis_key', 'text', (r) => r.axisKey),
      col('value', 'text', (r) => r.value),
    ],
  },
  posTabs: {
    table: 'catalog_pos_tabs',
    key: ['business_id', 'id'],
    versioned: false,
    cols: [
      col('business_id', 'text', (r) => r.businessId),
      col('id', 'text', (r) => r.id),
      col('catalog_id', 'text', (r) => r.catalogId),
      col('type', 'text', (r) => r.type),
      col('reference_id', 'text', (r) => r.referenceId),
      col('sort_order', 'int', (r) => r.sortOrder),
    ],
  },
  codes: {
    table: 'catalog_codes',
    key: ['scope_key', 'kind', 'code'],
    versioned: false,
    cols: [
      // Derived from the catalog's owner in SQL, never from the row.
      col('scope_key', 'scope-of-catalog', (r) => r.catalogId),
      col('kind', 'text', (r) => r.kind),
      col('code', 'text', (r) => r.code),
      col('catalog_id', 'text', (r) => r.catalogId),
      col('target_kind', 'text', (r) => r.targetKind),
      col('target_id', 'text', (r) => r.targetId),
    ],
  },
};

/** The RowSet tables in foreign-key order (parents first). */
export const TABLE_ORDER = Object.keys(TABLES) as RowKey[];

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

/**
 * Every row names `catalogId` (and, on outlet rows, `businessId`; the
 * compound keys of outlet rows come from the session's business, never the
 * body). Code rows must carry the local scope key (the written value is
 * derived from the catalog's owner anyway).
 */
export function assertRowsBelong(
  rows: Partial<Record<RowKey, readonly unknown[]>>,
  owner: CatalogWriteOwner,
  catalogId: string,
): void {
  const brand = isBrandOwner(owner);
  const scopeKey = ownerScopeKey(owner);
  for (const [key, list] of Object.entries(rows)) {
    if (!Array.isArray(list)) continue;
    for (const r of list as Array<{
      catalogId?: string;
      businessId?: string;
      scopeKey?: string;
    }>) {
      if (
        r.catalogId !== catalogId ||
        // CAT-8: a brand catalog has no outlet rows (they name a business).
        (r.businessId !== undefined && (brand || r.businessId !== owner)) ||
        (key === 'codes' && r.scopeKey !== scopeKey)
      ) {
        throw new Error(`a ${key} row names another catalog or business`);
      }
    }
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
  for (const key of TABLE_ORDER) {
    const spec = TABLES[key] as TableSpec<unknown>;
    await insertRows(db, spec.table, spec.cols, rows[key] as unknown[]);
  }
}

// ── Row diffs (CAT-3 writer) ────────────────────────────────────────────

/** A versioned row to update: its new values and the version it was read at. */
export interface VersionedUpdate<T> {
  row: T;
  version: number;
}

/** What one catalog write changes, per table. */
export type RowDiff = {
  [K in RowKey]: {
    insert: R<K>[];
    /** Versioned tables: UPDATE … WHERE version = read version. */
    update: VersionedUpdate<R<K>>[];
    /** Unversioned tables: INSERT … ON CONFLICT (pk) DO UPDATE. */
    upsert: R<K>[];
    delete: R<K>[];
  };
};

export const emptyRowDiff = (): RowDiff =>
  Object.fromEntries(
    TABLE_ORDER.map((k) => [
      k,
      { insert: [], update: [], upsert: [], delete: [] },
    ]),
  ) as unknown as RowDiff;

export function rowDiffSize(diff: RowDiff): number {
  let n = 0;
  for (const k of TABLE_ORDER) {
    const d = diff[k];
    n += d.insert.length + d.update.length + d.upsert.length + d.delete.length;
  }
  return n;
}

/** A versioned UPDATE touched fewer rows than asked: someone moved a row. */
export class CatalogRowVersionError extends Error {
  override name = 'CatalogRowVersionError';
  constructor(readonly table: string) {
    super(`a ${table} row changed since it was read`);
  }
}

const keyTuple = (spec: TableSpec<unknown>, row: unknown) =>
  Prisma.sql`(${Prisma.join(
    spec.key.map((k) => {
      const c = spec.cols.find((x) => x.name === k);
      return bind(c, row);
    }),
  )})`;

async function deleteRows(
  db: RawDb,
  owner: CatalogWriteOwner,
  catalogId: string,
  spec: TableSpec<unknown>,
  rows: readonly unknown[],
): Promise<void> {
  if (!rows.length) return;
  const keys = Prisma.raw(spec.key.map((k) => `t."${k}"`).join(', '));
  const outletTable = spec.key.includes('business_id');
  if (outletTable && isBrandOwner(owner)) {
    throw new Error('a brand catalog has no outlet rows');
  }
  const outlet = outletTable
    ? Prisma.sql` AND t.business_id = ${owner}`
    : Prisma.empty;
  // `scope_key` is derived from the owner, so a code row is matched by the
  // derived value too (and the catalog filter below keeps it local).
  const per = Math.max(1, Math.floor(MAX_PARAMS / (spec.key.length + 1)));
  for (let i = 0; i < rows.length; i += per) {
    const tuples = rows.slice(i, i + per).map((r) => keyTuple(spec, r));
    await db.$executeRaw(
      withCatalogWriteScope(
        owner,
        Prisma.sql`DELETE FROM ${Prisma.raw(`"${spec.table}"`)} t
          USING catalog_write_scope s
          WHERE s.id = t.catalog_id AND t.catalog_id = ${catalogId}${outlet}
            AND (${keys}) IN (${Prisma.join(tuples)})`,
      ),
    );
  }
}

async function updateVersioned(
  db: RawDb,
  owner: CatalogWriteOwner,
  catalogId: string,
  spec: TableSpec<unknown>,
  updates: readonly VersionedUpdate<unknown>[],
): Promise<void> {
  if (!updates.length) return;
  const cols = spec.cols;
  const vNames = Prisma.raw(
    [...cols.map((c) => `"${c.name}"`), '"__v"'].join(', '),
  );
  const sets = Prisma.raw(
    [
      ...cols
        .filter((c) => !spec.key.includes(c.name))
        .map((c) => `"${c.name}" = v."${c.name}"`),
      'version = t.version + 1',
    ].join(', '),
  );
  const match = Prisma.raw(
    spec.key.map((k) => `t."${k}" = v."${k}"`).join(' AND '),
  );
  const per = Math.max(1, Math.floor(MAX_PARAMS / (cols.length + 1)));
  for (let i = 0; i < updates.length; i += per) {
    const chunk = updates.slice(i, i + per);
    const values = chunk.map(
      (u) =>
        Prisma.sql`(${Prisma.join([
          ...cols.map((c) => bind(c, u.row)),
          Prisma.sql`${u.version}::int`,
        ])})`,
    );
    const n = await db.$executeRaw(
      withCatalogWriteScope(
        owner,
        Prisma.sql`UPDATE ${Prisma.raw(`"${spec.table}"`)} t SET ${sets}
          FROM (VALUES ${Prisma.join(values)}) AS v(${vNames}), catalog_write_scope s
          WHERE ${match} AND t.version = v."__v"
            AND s.id = t.catalog_id AND t.catalog_id = ${catalogId}`,
      ),
    );
    if (n !== chunk.length) throw new CatalogRowVersionError(spec.table);
  }
}

async function upsertRows(
  db: RawDb,
  spec: TableSpec<unknown>,
  rows: readonly unknown[],
  guard: Omit<InsertGuard, 'exact'>,
): Promise<void> {
  const rest = spec.cols.filter((c) => !spec.key.includes(c.name));
  const pk = Prisma.raw(spec.key.map((k) => `"${k}"`).join(', '));
  const suffix = rest.length
    ? Prisma.sql` ON CONFLICT (${pk}) DO UPDATE SET ${Prisma.raw(
        rest.map((c) => `"${c.name}" = EXCLUDED."${c.name}"`).join(', '),
      )}`
    : Prisma.sql` ON CONFLICT (${pk}) DO NOTHING`;
  await insertRows(db, spec.table, spec.cols, rows, suffix, {
    ...guard,
    exact: rest.length > 0,
  });
}

/**
 * Apply a row diff to the owner's own catalog `catalogId`, which the caller
 * has already checked is the owner's (under the head-row lock; CAT-8: the
 * brand catalog row lock). `owner` is a business id (its local catalog) or
 * `{ franchiseId }` (its brand catalog, HQ routes only). Every row must name
 * it; deletes and updates also join the owner's write scope, inserts are
 * guarded by it. Deletes run children first, then inserts / updates /
 * upserts parents first. One statement per (table, kind) at most.
 */
export async function applyRowDiff(
  db: RawDb,
  owner: CatalogWriteOwner,
  catalogId: string,
  diff: RowDiff,
): Promise<void> {
  const touched: Partial<Record<RowKey, unknown[]>> = {};
  for (const k of TABLE_ORDER) {
    const d = diff[k] as {
      insert: unknown[];
      upsert: unknown[];
      delete: unknown[];
      update: VersionedUpdate<unknown>[];
    };
    touched[k] = [
      ...d.insert,
      ...d.upsert,
      ...d.delete,
      ...d.update.map((u) => u.row),
    ];
  }
  assertRowsBelong(touched, owner, catalogId);
  for (const k of [...TABLE_ORDER].reverse()) {
    await deleteRows(db, owner, catalogId, TABLES[k], diff[k].delete);
  }
  for (const k of TABLE_ORDER) {
    const spec = TABLES[k] as TableSpec<unknown>;
    const d = diff[k] as {
      insert: unknown[];
      upsert: unknown[];
      update: VersionedUpdate<unknown>[];
    };
    await updateVersioned(db, owner, catalogId, spec, d.update);
    const guard = { owner, catalogId };
    await insertRows(db, spec.table, spec.cols, d.insert, Prisma.empty, {
      ...guard,
      exact: true,
    });
    await upsertRows(db, spec, d.upsert, guard);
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
  await db.$executeRaw`DELETE FROM catalog_variant_values WHERE catalog_id = ${catalogId}`;
  await db.$executeRaw`DELETE FROM catalog_variants WHERE catalog_id = ${catalogId}`;
  await db.$executeRaw`DELETE FROM catalog_item_axes WHERE catalog_id = ${catalogId}`;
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

/**
 * CAT-8b: the outlet's POS tabs that name a **brand** category or quick group
 * (`catalog_pos_tabs` rows whose `catalog_id` is the brand catalog in the
 * business's read scope). The CAT-3 diff only ever writes the own catalog's
 * rows, so these are written here, under the head lock, by the outlet writer:
 *
 * - `existing`: the brand tabs the writer read (`loadWritableCatalog` →
 *   `brand.posTabs`); `desired`: the brand tabs the edit keeps.
 * - `phase: 'delete'` removes every existing brand tab not kept as is (run
 *   before the own diff, so a tab id moving to the own catalog is free);
 *   `phase: 'upsert'` writes the kept ones that are new or changed (run after
 *   the own diff, so a tab id moving from the own catalog is free).
 *
 * Every statement is bound to the business (`business_id`) and to the
 * brand part of its read scope (`catalog_scope` minus its own catalog), so a
 * tab can never name another outlet's catalog or a brand the outlet isn't in.
 * Returns the rows changed.
 */
export async function syncBrandPosTabsInTx(
  db: RawDb,
  businessId: string,
  existing: readonly PosTabRow[],
  desired: readonly PosTabRow[],
  phase: 'delete' | 'upsert',
): Promise<number> {
  const same = (a: PosTabRow, b: PosTabRow) =>
    a.catalogId === b.catalogId &&
    a.type === b.type &&
    a.referenceId === b.referenceId &&
    a.sortOrder === b.sortOrder;
  const want = new Map(desired.map((t) => [t.id, t]));
  const had = new Map(existing.map((t) => [t.id, t]));
  for (const t of desired) {
    if (t.businessId !== businessId) {
      throw new Error('a POS tab must belong to the writing business');
    }
  }
  const brandScope = Prisma.sql`(SELECT id FROM catalog_scope
      WHERE id NOT IN (SELECT c.id FROM catalogs c WHERE c.business_id = ${businessId}))`;
  if (phase === 'delete') {
    const gone = existing
      .filter((t) => {
        const w = want.get(t.id);
        return !w || !same(w, t);
      })
      .map((t) => t.id);
    if (!gone.length) return 0;
    return db.$executeRaw(
      withCatalogScope(
        businessId,
        Prisma.sql`DELETE FROM catalog_pos_tabs t
          WHERE t.business_id = ${businessId}
            AND t.catalog_id IN ${brandScope}
            AND t.id = ANY(${gone}::text[])`,
      ),
    );
  }
  const put = desired.filter((t) => {
    const h = had.get(t.id);
    return !h || !same(h, t);
  });
  if (!put.length) return 0;
  const n = await db.$executeRaw(
    withCatalogScope(
      businessId,
      Prisma.sql`INSERT INTO catalog_pos_tabs
          (business_id, id, catalog_id, type, reference_id, sort_order)
        SELECT ${businessId}, v.id, v.catalog_id, v.type, v.reference_id, v.sort_order
          FROM unnest(${put.map((t) => t.id)}::text[],
                      ${put.map((t) => t.catalogId)}::text[],
                      ${put.map((t) => t.type)}::text[],
                      ${put.map((t) => t.referenceId)}::text[],
                      ${put.map((t) => t.sortOrder)}::int[])
               AS v(id, catalog_id, type, reference_id, sort_order)
         WHERE v.catalog_id IN ${brandScope}
        ON CONFLICT (business_id, id) DO UPDATE
           SET catalog_id = EXCLUDED.catalog_id, type = EXCLUDED.type,
               reference_id = EXCLUDED.reference_id, sort_order = EXCLUDED.sort_order`,
    ),
  );
  if (n !== put.length) {
    // A tab named a catalog outside the brand scope: never user input (the
    // writer resolves tabs against the brand rows it read under the lock).
    throw new Error('a brand POS tab names a catalog outside the brand scope');
  }
  return n;
}
