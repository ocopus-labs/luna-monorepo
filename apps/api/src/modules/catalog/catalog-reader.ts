import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { MAX_RECIPE_DEPTH } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import type { MenuCategory, MenuItem, MenuResponse } from 'src/modules/menu';
import { withCatalogScope } from './catalog-scope';
import {
  rowSelects,
  rowSetFromJson,
  rowsJsonSql,
  shapeOverride,
  type RawDb,
  type RowKey,
} from './catalog-rows.store';
import {
  assembleMenu,
  menuResponseOf,
  type CatalogHeadInfo,
  type OverrideRow,
  type RowSet,
} from './catalog-shape';

/**
 * CAT-4 (foundations plan §3.6–3.8): the core catalog reads, from rows.
 *
 * Every read is ONE statement: the `catalog_scope` CTE (§3.4), the
 * business's head row (`menu_items`, oldest, as
 * `getMenu` always picked it), the rows it needs aggregated per table with
 * `json_agg` into one `json_build_object`, and the outlet overrides. The
 * statement's value is assembled into the wire shape by the same
 * `assembleMenu` the CAT-3 writer builds the compat copy with, so a read
 * equals the compat copy by construction (and the parity tool checks it).
 *
 * **The effective catalog (LOC-1).** The statements read the whole read
 * scope: the business's own catalog ∪ the brand catalog of the franchise it
 * belongs to, with the business's outlet overrides applied by `assembleMenu`
 * (`COALESCE(override, row)` for price, availability and sort order; a
 * hidden target is absent). A local and a brand row sharing a wire id are
 * resolved deterministically, the local one winning (`effectiveRowSet`; the
 * head's `catalog_id` is the own catalog whenever the rows are fresh). The
 * price book is built from the same effective menu (`CatalogRepository`).
 * The compat copy (stale rows, `CATALOG_READS=json`) stays the own catalog's
 * rows without overrides: what a pre-CAT-3 build would read.
 *
 * **Stale rows fall back to the compat copy, in the same statement.** When
 * the head says the rows don't reflect its revision (`rows_revision` behind
 * `revision`, no catalog, or a catalog that isn't the business's own: a
 * legacy JSON-only writer ran during a rolling deploy or after a rollback, or
 * the business was never back-filled), the statement returns the JSON
 * instead of the rows and the read is the old one. The next write heals the
 * rows (§3.5 step 2).
 *
 * **Kill switch:** `CATALOG_READS=json` makes `MenuService` read the compat
 * copy as before CAT-4 (`catalogReadSource`); default `rows`.
 */

type Loose = Record<string, unknown>;

/** Where catalog reads come from: the rows (default) or the JSON compat copy. */
export type CatalogReadSource = 'rows' | 'json';

/**
 * `CATALOG_READS=json` → the compat copy (the pre-CAT-4 read path), anything
 * else → rows. Read per call, so a test can flip it; a deploy flips it with
 * an env change and a restart, no revert.
 */
export function catalogReadSource(
  env: NodeJS.ProcessEnv = process.env,
): CatalogReadSource {
  return (env.CATALOG_READS ?? '').trim().toLowerCase() === 'json'
    ? 'json'
    : 'rows';
}

/** `GET …/menu` of a business with no menu head (unchanged since before CAT-3). */
export function emptyMenuResponse(): MenuResponse {
  return {
    categories: [],
    items: [],
    modifierGroups: [],
    totalCategories: 0,
    totalItems: 0,
    totalModifierGroups: 0,
    menuVersion: 1.0,
    revision: 0,
    lastPublished: undefined,
  };
}

/**
 * How deep combo components are followed for pricing: the stock walk
 * (`checkTillStock` → `outHit`) and consumption follow nested combos to
 * `MAX_RECIPE_DEPTH` levels below the line, so the pricing menu carries one
 * more. Tied to it: raising the walk's depth deepens this read too.
 */
export const PRICING_COMBO_DEPTH = MAX_RECIPE_DEPTH + 1;

const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

/**
 * What identifies the content of a business's full menu (the `MenuCache`
 * key): its head row's id, revision (every catalog write bumps it, and so
 * does every brand-catalog write, override write and franchise join or leave
 * for the outlets it reaches, LOC-1), rows revision, catalog, menu version,
 * publish time and update time, plus the business's franchise and currency
 * (which decide whether the brand catalog applies; belt and
 * braces: a membership change that somehow skipped the bump still moves the
 * stamp). `concat_ws` skips NULLs, so a business outside a franchise keeps
 * exactly its pre-LOC-1 stamp.
 */
const STAMP = Prisma.sql`concat_ws('|', h.id, h.revision, h.rows_revision, h.catalog_id,
                     h.menu_version::text,
                     to_char(h.last_published, ${Prisma.raw(ISO)}),
                     to_char(h.updated_at, ${Prisma.raw(ISO)}),
                     (SELECT b.franchise_id || ':' || b.currency FROM businesses b WHERE b.id = h.business_id))`;

/**
 * `catalog_head`: the business's head row, oldest first, with `stale` (the
 * rows can't be trusted for its revision), its stamp and the compat copy.
 * `compatCopy` (the `CATALOG_READS=json` kill switch, CAT-5 readers) marks
 * it stale unconditionally, so the statement returns the compat copy and
 * never touches the rows: the pre-CAT-5 read, at the same statement count.
 */
function staleSql(businessId: string, compatCopy: boolean): Prisma.Sql {
  return compatCopy
    ? Prisma.sql`TRUE`
    : Prisma.sql`(h.catalog_id IS NULL
             OR h.rows_revision IS DISTINCT FROM h.revision
             OR NOT EXISTS (SELECT 1 FROM catalogs c
                             WHERE c.id = h.catalog_id AND c.business_id = ${businessId}))`;
}

function headCte(businessId: string, compatCopy = false): Prisma.Sql {
  const stale = staleSql(businessId, compatCopy);
  return Prisma.sql`catalog_head AS (
    SELECT h.revision, h.menu_version::text AS "menuVersion",
           to_char(h.last_published, ${Prisma.raw(ISO)}) AS "lastPublished",
           h.catalog_id AS "catalogId",
           ${STAMP} AS stamp,
           ${stale} AS stale,
           h.categories
      FROM menu_items h
     WHERE h.business_id = ${businessId}
     ORDER BY h.created_at ASC, h.id ASC
     LIMIT 1
  )`;
}

/** The head, the compat copy when stale, and `fresh` gating the row parts. */
const HEAD_COLUMNS = Prisma.sql`
  (SELECT json_build_object('revision', revision, 'menuVersion', "menuVersion",
                            'lastPublished', "lastPublished", 'stale', stale,
                            'stamp', stamp, 'catalogId', "catalogId")
     FROM catalog_head) AS head,
  (SELECT categories FROM catalog_head WHERE stale) AS json`;
const FRESH = Prisma.sql`(SELECT NOT stale FROM catalog_head)`;

/** The business's outlet overrides (optionally narrowed), as JSON. */
function overridesJson(businessId: string, filter?: Prisma.Sql): Prisma.Sql {
  const narrow = filter ? Prisma.sql` AND (${filter})` : Prisma.empty;
  return Prisma.sql`(SELECT COALESCE(json_agg(x), '[]'::json) FROM (
      SELECT t.business_id AS "businessId", t.catalog_id AS "catalogId",
             t.target_kind AS "targetKind", t.target_id AS "targetId",
             t.price::text AS price, t.is_available AS "isAvailable", t.hidden,
             t.sort_order AS "sortOrder"
        FROM catalog_outlet_overrides t JOIN catalog_scope s ON s.id = t.catalog_id
       WHERE t.business_id = ${businessId}${narrow}) x)`;
}

/** What one read statement returns. */
interface ReadRow {
  head: {
    revision: number | null;
    menuVersion: string;
    lastPublished: string | null;
    stale: boolean;
    stamp?: string | null;
    /** The head's catalog: the own catalog whenever the rows are fresh. */
    catalogId?: string | null;
  } | null;
  json: unknown;
  rows: Partial<Record<RowKey, Loose[]>> | null;
  overrides: Loose[] | null;
  total?: number | null;
  order?: Array<[string, string]> | null;
}

/** A read's outcome: no head, the compat copy (stale rows), or rows. */
type Read =
  | { kind: 'none' }
  | { kind: 'json'; head: CatalogHeadInfo; json: unknown }
  | {
      kind: 'rows';
      head: CatalogHeadInfo;
      rows: RowSet;
      overrides: OverrideRow[];
      /** The business's own catalog (LOC-1: local wins on an id collision). */
      localCatalogId?: string;
      row: ReadRow;
    };

function headInfoOf(h: NonNullable<ReadRow['head']>): CatalogHeadInfo {
  return {
    revision: Number(h.revision ?? 0),
    menuVersion: Number(h.menuVersion),
    ...(h.lastPublished && { lastPublished: h.lastPublished }),
  };
}

function interpret(row: ReadRow | undefined): Read {
  if (!row?.head) return { kind: 'none' };
  const head = headInfoOf(row.head);
  if (row.head.stale) return { kind: 'json', head, json: row.json };
  return {
    kind: 'rows',
    head,
    rows: rowSetFromJson(head, row.rows),
    overrides: (row.overrides ?? []).map(shapeOverride),
    ...(row.head.catalogId && { localCatalogId: row.head.catalogId }),
    row,
  };
}

/** The effective menu of a fresh-rows read (LOC-1). */
const assembled = (r: Extract<Read, { kind: 'rows' }>) =>
  assembleMenu(r.rows, r.overrides, { localCatalogId: r.localCatalogId });

/** The compat copy read as `getMenu` read it before CAT-4. */
const fromJson = (r: { head: CatalogHeadInfo; json: unknown }) =>
  menuResponseOf(r.json, r.head);

// ── Item-narrowed reads ─────────────────────────────────────────────────

/** `(cols) IN (SELECT catalog_id, id FROM <cte>)`. */
const inCte = (cols: string, cte: string) =>
  Prisma.raw(`(${cols}) IN (SELECT catalog_id, id FROM ${cte})`);

/** The business's own catalog (the head's, whenever the rows are used). */
const OWN = Prisma.sql`(SELECT "catalogId" FROM catalog_head)`;

/**
 * `catalog_gsel`: the option groups the selected items use: their inline
 * lists and the library groups attached to them, plus (LOC-1) every own
 * library group sharing an id with a selected brand group, so the assembly
 * sees the collision and drops the brand item exactly as the full menu does.
 */
const GROUP_SELECTION_CTE = Prisma.sql`catalog_gsel0 AS (
    SELECT g.catalog_id, g.id FROM catalog_option_groups g
     WHERE ${inCte('g.catalog_id, g.owner_item_id', 'catalog_sel')}
    UNION
    SELECT a.catalog_id, a.group_id AS id FROM catalog_item_option_groups a
     WHERE ${inCte('a.catalog_id, a.item_id', 'catalog_sel')}
  ), catalog_gsel AS (
    SELECT catalog_id, id FROM catalog_gsel0
    UNION
    SELECT g.catalog_id, g.id FROM catalog_option_groups g
     WHERE g.catalog_id = ${OWN} AND g.owner_item_id IS NULL
       AND g.id IN (SELECT id FROM catalog_gsel0 WHERE catalog_id IS DISTINCT FROM ${OWN})
  )`;

/**
 * LOC-1: `catalog_sel AS (<base> ∪ own twins)`: the selected rows of `base`
 * plus every own item sharing an id (the item itself or a combo component)
 * or a live barcode / SKU with a selected brand item, so a narrowed read (order pricing, guest
 * cart pricing, code lookups, a dish, a page) resolves local-vs-brand
 * collisions exactly as the full menu: local wins, whatever else is in the
 * basket.
 */
function withOwnTwins(base: string): Prisma.Sql {
  const b = Prisma.raw(base);
  return Prisma.sql`catalog_sel AS (
    SELECT catalog_id, id FROM ${b}
    UNION
    SELECT t.catalog_id, t.id FROM catalog_items t
     WHERE t.catalog_id = ${OWN}
       AND t.id IN (SELECT id FROM ${b} WHERE catalog_id IS DISTINCT FROM ${OWN})
    UNION
    SELECT t.catalog_id, t.id FROM catalog_items t
      JOIN catalog_items i
        ON (i.catalog_id, i.id) IN (SELECT catalog_id, id FROM ${b}
                                     WHERE catalog_id IS DISTINCT FROM ${OWN})
       AND i.archived_at IS NULL
     WHERE t.catalog_id = ${OWN} AND t.archived_at IS NULL
       AND ((t.barcode IS NOT NULL AND t.barcode = i.barcode)
         OR (t.sku IS NOT NULL AND t.sku = i.sku))
  )`;
}

/** Tables an item-narrowed read loads (no quick groups, POS tabs or codes). */
const ITEM_KEYS: readonly RowKey[] = [
  'categories',
  'items',
  'food',
  'service',
  'serviceStaff',
  'serviceResources',
  'comboComponents',
  'optionGroups',
  'options',
  'itemOptionGroups',
];

/** Per-table filters to the items in `catalog_sel` and what they need. */
const ITEM_FILTERS: Partial<Record<RowKey, Prisma.Sql>> = {
  // The selected items' categories, plus (LOC-1) an own category sharing
  // an id with a selected brand item's category (local wins).
  categories: Prisma.sql`(t.catalog_id, t.id) IN (
      SELECT i.catalog_id, i.category_id FROM catalog_items i
       WHERE ${inCte('i.catalog_id, i.id', 'catalog_sel')})
    OR (t.catalog_id = (SELECT "catalogId" FROM catalog_head) AND t.id IN (
      SELECT i.category_id FROM catalog_items i
       WHERE ${inCte('i.catalog_id, i.id', 'catalog_sel')}))`,
  items: inCte('t.catalog_id, t.id', 'catalog_sel'),
  food: inCte('t.catalog_id, t.item_id', 'catalog_sel'),
  service: inCte('t.catalog_id, t.item_id', 'catalog_sel'),
  serviceStaff: inCte('t.catalog_id, t.item_id', 'catalog_sel'),
  serviceResources: inCte('t.catalog_id, t.item_id', 'catalog_sel'),
  comboComponents: inCte('t.catalog_id, t.combo_item_id', 'catalog_sel'),
  itemOptionGroups: inCte('t.catalog_id, t.item_id', 'catalog_sel'),
  optionGroups: inCte('t.catalog_id, t.id', 'catalog_gsel'),
  options: inCte('t.catalog_id, t.group_id', 'catalog_gsel'),
};

/** Overrides of the selected items and of the options of their groups. */
const ITEM_OVERRIDE_FILTER = Prisma.sql`
  (t.target_kind = 'item' AND ${inCte('t.catalog_id, t.target_id', 'catalog_sel')})
  OR (t.target_kind = 'option' AND (t.catalog_id, t.target_id) IN (
      SELECT o.catalog_id, o.id FROM catalog_options o
       WHERE ${inCte('o.catalog_id, o.group_id', 'catalog_gsel')}))`;

/** The statement body of an item-narrowed read (after the CTEs). */
function itemRowsSelect(
  businessId: string,
  extra: Prisma.Sql = Prisma.empty,
): Prisma.Sql {
  const selects = rowSelects({
    scope: 'catalog_scope',
    businessId,
    withVersion: true,
    where: ITEM_FILTERS,
  });
  return Prisma.sql`SELECT ${HEAD_COLUMNS}${extra},
    CASE WHEN ${FRESH} THEN ${rowsJsonSql(selects, ITEM_KEYS)} END AS rows,
    CASE WHEN ${FRESH} THEN ${overridesJson(businessId, ITEM_OVERRIDE_FILTER)} END AS overrides`;
}

/**
 * `catalog_sel` = the live-or-archived items with these ids in the scope,
 * plus `depth` levels of their combo components (unrolled: the scope CTE
 * opens the statement, so no `WITH RECURSIVE`).
 */
function selectionByIds(
  businessId: string,
  ids: readonly string[],
  depth: number,
): Prisma.Sql[] {
  const ctes: Prisma.Sql[] = [
    Prisma.sql`catalog_sel0 AS (
      SELECT t.catalog_id, t.id FROM catalog_items t
        JOIN catalog_scope s ON s.id = t.catalog_id
       WHERE t.id = ANY(${[...ids]}::text[]))`,
  ];
  for (let d = 1; d <= depth; d++) {
    ctes.push(
      Prisma.sql`${Prisma.raw(`catalog_sel${d}`)} AS (
        SELECT c.catalog_id, c.component_item_id AS id
          FROM catalog_combo_components c
          JOIN ${Prisma.raw(`catalog_sel${d - 1}`)} p
            ON p.catalog_id = c.catalog_id AND p.id = c.combo_item_id)`,
    );
  }
  const union = Array.from(
    { length: depth + 1 },
    (_, d) => `SELECT catalog_id, id FROM catalog_sel${d}`,
  ).join(' UNION ');
  ctes.push(Prisma.sql`catalog_selx AS (${Prisma.raw(union)})`);
  ctes.push(withOwnTwins('catalog_selx'));
  return ctes;
}

/** `catalog_sel` = the live item carrying this barcode / SKU. */
function selectionByCode(
  businessId: string,
  kind: 'barcode' | 'sku',
  code: string,
): Prisma.Sql[] {
  // Matches the partial UNIQUE (catalog_id, barcode|sku) WHERE … AND
  // archived_at IS NULL: an index probe per catalog, never a scan. A code
  // both the own and the brand catalog carry (catalog_codes keys them
  // apart, `b:` vs `f:` scope; CAT-8 adds the cross-scope check) resolves to
  // the own item, deterministically (LOC-1).
  const col = Prisma.raw(kind === 'sku' ? 't.sku' : 't.barcode');
  return [
    Prisma.sql`catalog_code AS (
      SELECT t.catalog_id, t.id FROM catalog_items t
        JOIN catalog_scope s ON s.id = t.catalog_id
       WHERE ${col} = ${code} AND ${col} IS NOT NULL AND t.archived_at IS NULL
       ORDER BY (t.catalog_id IS NOT DISTINCT FROM (SELECT "catalogId" FROM catalog_head)) DESC,
                t.catalog_id
       LIMIT 1)`,
    withOwnTwins('catalog_code'),
  ];
}

// ── Reads (any client or transaction) ───────────────────────────────────

/**
 * Where a read comes from. `json` reads the compat copy in the same one
 * statement (the head CTE marks the rows stale): the `CATALOG_READS=json`
 * path of the CAT-5 readers, which have no `MenuService` in between.
 */
export interface ReadOptions {
  source?: CatalogReadSource;
}

/** `GET …/menu` from rows: one statement. */
export async function readMenu(
  db: Pick<RawDb, '$queryRaw'>,
  businessId: string,
  opts: ReadOptions = {},
): Promise<MenuResponse> {
  const selects = rowSelects({
    scope: 'catalog_scope',
    businessId,
    withVersion: true,
  });
  const keys = (Object.keys(selects) as RowKey[]).filter((k) => k !== 'codes');
  const [row] = await db.$queryRaw<ReadRow[]>(
    withCatalogScope(
      businessId,
      Prisma.sql`SELECT ${HEAD_COLUMNS},
        CASE WHEN ${FRESH} THEN ${rowsJsonSql(selects, keys)} END AS rows,
        CASE WHEN ${FRESH} THEN ${overridesJson(businessId)} END AS overrides`,
      [headCte(businessId, opts.source === 'json')],
    ),
  );
  const read = interpret(row);
  if (read.kind === 'none') return emptyMenuResponse();
  if (read.kind === 'json') return fromJson(read);
  return assembled(read);
}

/**
 * The menu a set of order lines needs (§3.7, order pricing): the named
 * items, their combo components (`PRICING_COMBO_DEPTH` levels), their inline
 * and attached option groups with options, the overrides of those, the
 * items' categories and the revision. One statement. Items that don't exist,
 * are archived or hidden are absent, exactly as on the full menu, so
 * `priceSubmittedLines` gives the same lines or the same error.
 *
 * The result is a `MenuResponse` of that subset (totals count the subset);
 * with stale rows it is the whole compat copy.
 */
export async function readPricingMenu(
  db: Pick<RawDb, '$queryRaw'>,
  businessId: string,
  itemIds: readonly string[],
  depth = PRICING_COMBO_DEPTH,
  opts: ReadOptions = {},
): Promise<MenuResponse> {
  const ids = [...new Set(itemIds.filter((id) => typeof id === 'string'))];
  const [row] = await db.$queryRaw<ReadRow[]>(
    withCatalogScope(businessId, itemRowsSelect(businessId), [
      headCte(businessId, opts.source === 'json'),
      ...selectionByIds(businessId, ids, depth),
      GROUP_SELECTION_CTE,
    ]),
  );
  const read = interpret(row);
  if (read.kind === 'none') return emptyMenuResponse();
  if (read.kind === 'json') return fromJson(read);
  return assembled(read);
}

/** The live item carrying `code` as its barcode or SKU, by index. */
export async function readItemByCode(
  db: RawDb,
  businessId: string,
  kind: 'barcode' | 'sku',
  code: string,
): Promise<MenuItem | undefined> {
  const [row] = await db.$queryRaw<ReadRow[]>(
    withCatalogScope(businessId, itemRowsSelect(businessId), [
      headCte(businessId),
      ...selectionByCode(businessId, kind, code),
      GROUP_SELECTION_CTE,
    ]),
  );
  const read = interpret(row);
  if (read.kind === 'none') return undefined;
  const items =
    read.kind === 'json' ? fromJson(read).items : assembled(read).items;
  return items.find((i) => i[kind] === code);
}

export interface ItemsPageQuery {
  q?: string;
  categoryId?: string;
  isAvailable?: boolean;
  limit: number;
  offset: number;
}

/**
 * One page of items over the rows: searched (name, description or barcode,
 * `ILIKE` with the pattern escaped by the caller), filtered, ordered by the
 * item's `sortOrder` then creation (the compat copy's array order) then id,
 * counted, in one statement. `null` when the rows are stale or there is no
 * head: the caller reads the compat copy instead.
 */
export async function readItemsPage(
  db: RawDb,
  businessId: string,
  query: ItemsPageQuery & { pattern?: string },
): Promise<{ items: MenuItem[]; total: number } | null> {
  const conds: Prisma.Sql[] = [
    Prisma.sql`t.archived_at IS NULL`,
    Prisma.sql`o.hidden IS NOT TRUE`,
  ];
  if (query.pattern !== undefined) {
    conds.push(
      Prisma.sql`(t.name ILIKE ${query.pattern} OR t.description ILIKE ${query.pattern} OR t.barcode ILIKE ${query.pattern})`,
    );
  }
  if (query.categoryId !== undefined) {
    conds.push(Prisma.sql`t.category_id = ${query.categoryId}`);
  }
  if (query.isAvailable === true) {
    conds.push(
      Prisma.sql`COALESCE(o.is_available, t.is_available) IS DISTINCT FROM false`,
    );
  } else if (query.isAvailable === false) {
    conds.push(Prisma.sql`COALESCE(o.is_available, t.is_available) = false`);
  }
  const ctes = [
    headCte(businessId),
    Prisma.sql`catalog_match AS (
      SELECT t.catalog_id, t.id, COALESCE(o.sort_order, t.sort_order) AS sort, t.created_at
        FROM catalog_items t
        JOIN catalog_scope s ON s.id = t.catalog_id
        LEFT JOIN catalog_outlet_overrides o
          ON o.business_id = ${businessId} AND o.catalog_id = t.catalog_id
         AND o.target_kind = 'item' AND o.target_id = t.id
       WHERE ${Prisma.join(conds, ' AND ')})`,
    Prisma.sql`catalog_page AS (
      SELECT catalog_id, id, sort, created_at FROM catalog_match
       ORDER BY sort, created_at, id
       LIMIT ${query.limit} OFFSET ${query.offset})`,
    withOwnTwins('catalog_page'),
    GROUP_SELECTION_CTE,
  ];
  const extra = Prisma.sql`,
    CASE WHEN ${FRESH} THEN (SELECT count(*) FROM catalog_match)::int END AS total,
    CASE WHEN ${FRESH} THEN (SELECT COALESCE(json_agg(json_build_array(catalog_id, id)
                                ORDER BY sort, created_at, id), '[]'::json)
                               FROM catalog_page) END AS "order"`;
  const [row] = await db.$queryRaw<ReadRow[]>(
    withCatalogScope(businessId, itemRowsSelect(businessId, extra), ctes),
  );
  const read = interpret(row);
  if (read.kind !== 'rows') return null;
  const menu = assembled(read);
  const byKey = new Map<string, MenuItem>();
  // The assembled items lose their catalog. Their ids are unique on the
  // wire: a brand item colliding with a local id is dropped by the assembly
  // (local wins, LOC-1), so such an entry of the page is skipped (and still
  // counted in `total`; writers refuse new collisions).
  for (const item of menu.items) byKey.set(item.id, item);
  const items = (read.row.order ?? []).flatMap(([, id]) => {
    const item = byKey.get(id);
    return item ? [item] : [];
  });
  return { items, total: Number(read.row.total ?? 0) };
}

/** The categories (`GET …/menu/categories`), one statement. */
export async function readCategories(
  db: RawDb,
  businessId: string,
): Promise<MenuCategory[]> {
  const selects = rowSelects({
    scope: 'catalog_scope',
    businessId,
    withVersion: true,
  });
  const [row] = await db.$queryRaw<ReadRow[]>(
    withCatalogScope(
      businessId,
      Prisma.sql`SELECT ${HEAD_COLUMNS},
        CASE WHEN ${FRESH} THEN ${rowsJsonSql(selects, ['categories'])} END AS rows,
        NULL::json AS overrides`,
      [headCte(businessId)],
    ),
  );
  const read = interpret(row);
  if (read.kind === 'none') return [];
  if (read.kind === 'json') return fromJson(read).categories;
  return assembleMenu(read.rows, [], { localCatalogId: read.localCatalogId })
    .categories;
}

// ── Guest and lookup reads (CAT-5) ──────────────────────────────────────

/**
 * Tables the guest menu loads: what a diner's menu shows (categories,
 * dishes, veg flags, preparation/removal lists, option groups and
 * options). Never codes, POS tabs, quick groups, combo parts, the service
 * pack or its staff/resources.
 */
const GUEST_KEYS: readonly RowKey[] = [
  'categories',
  'items',
  'food',
  'optionGroups',
  'options',
  'itemOptionGroups',
];

/**
 * The guest selects: the read selects with the items and the food pack
 * narrowed to their diner-facing columns, so food cost, tax codes,
 * barcode/SKU, MRP and style code never leave the database on a guest read
 * (the projection drops them as well).
 */
function guestSelects(
  businessId: string,
  where?: Partial<Record<RowKey, Prisma.Sql>>,
): Record<RowKey, Prisma.Sql> {
  const selects = rowSelects({
    scope: 'catalog_scope',
    businessId,
    where,
  });
  return {
    ...selects,
    items: Prisma.sql`
      SELECT i."catalogId", i.id, i."categoryId", i.name, i.description,
             i.translations, i.image, i.price, i."isAvailable", i."isCombo",
             i."requiresKitchen", i."sortOrder", i."archivedAt", i."createdAt",
             i."updatedAt"
        FROM (${selects.items}) i`,
    food: Prisma.sql`
      SELECT f."catalogId", f."itemId", f."isVegetarian", f."isVegan",
             f."isGlutenFree", f.preparation, f.removals
        FROM (${selects.food}) f`,
  };
}

/** What a guest menu read gives: the menu, or "unchanged". */
export interface GuestMenuRead {
  /**
   * The head's stamp when the menu came from fresh rows (cacheable under
   * it); null for no head, the compat copy or a one-dish read.
   */
  stamp: string | null;
  /** The menu, or null when the head still carries `knownStamp`. */
  menu: MenuResponse | null;
}

/**
 * The guest menu (online menu, browse menu, QR table menu, dish page;
 * CAT-5), one statement: the diner-facing tables (`GUEST_KEYS`) of the
 * business's effective catalog (own ∪ brand, LOC-1), without row versions,
 * plus the overrides. With
 * `itemId` only that dish, its category and its option groups. With
 * `knownStamp` (the full menu only) the rows are skipped when the head
 * still carries that stamp (`menu: null`): a cache hit costs this one
 * statement and nothing else. Stale rows, or `source: 'json'`, return the
 * compat copy as it is stored.
 *
 * The menu still carries fields a diner doesn't see (timestamps, sort
 * orders, the kitchen flag): callers must project it
 * (`customer-order/public-menu.ts`).
 */
export async function readGuestMenu(
  db: Pick<RawDb, '$queryRaw'>,
  businessId: string,
  opts: ReadOptions & { itemId?: string; knownStamp?: string | null } = {},
): Promise<GuestMenuRead> {
  const json = opts.source === 'json';
  const one = opts.itemId !== undefined;
  const ctes = [headCte(businessId, json)];
  let selects: Record<RowKey, Prisma.Sql>;
  let overrides: Prisma.Sql;
  let fresh: Prisma.Sql;
  if (one) {
    ctes.push(
      ...selectionByIds(businessId, [opts.itemId], 0),
      GROUP_SELECTION_CTE,
    );
    selects = guestSelects(businessId, ITEM_FILTERS);
    overrides = overridesJson(businessId, ITEM_OVERRIDE_FILTER);
    fresh = FRESH;
  } else {
    selects = guestSelects(businessId);
    overrides = overridesJson(businessId);
    fresh = Prisma.sql`(SELECT NOT stale AND stamp IS DISTINCT FROM ${opts.knownStamp ?? null}::text FROM catalog_head)`;
  }
  const [row] = await db.$queryRaw<ReadRow[]>(
    withCatalogScope(
      businessId,
      Prisma.sql`SELECT ${HEAD_COLUMNS},
        CASE WHEN ${fresh} THEN ${rowsJsonSql(selects, GUEST_KEYS)} END AS rows,
        CASE WHEN ${fresh} THEN ${overrides} END AS overrides`,
      ctes,
    ),
  );
  if (!row?.head) return { stamp: null, menu: emptyMenuResponse() };
  if (!row.head.stale && (row.rows === null || row.rows === undefined)) {
    // Fresh rows, stamp unchanged: the caller's cached menu is current.
    return { stamp: row.head.stamp ?? null, menu: null };
  }
  const read = interpret(row);
  if (read.kind === 'none') return { stamp: null, menu: emptyMenuResponse() };
  if (read.kind === 'json') return { stamp: null, menu: fromJson(read) };
  return {
    stamp: one ? null : (row.head.stamp ?? null),
    menu: assembled(read),
  };
}

/**
 * Live items of the business (CAT-5 lookups: names for staff lists and
 * printed tickets, the featured-dish check, search), one statement: only
 * `catalog_items` (+ categories when asked), narrowed to `ids` and/or a
 * name `pattern` (`ILIKE`, escaped by the caller), with the item
 * overrides. Archived and hidden items are absent, as from the full menu.
 * Stale rows or `source: 'json'` return the whole compat copy: callers
 * filter the result themselves either way.
 */
export async function readCatalogItems(
  db: Pick<RawDb, '$queryRaw'>,
  businessId: string,
  opts: ReadOptions & {
    ids?: readonly string[];
    pattern?: string;
    categories?: boolean;
  } = {},
): Promise<MenuResponse> {
  const conds: Prisma.Sql[] = [Prisma.sql`t.archived_at IS NULL`];
  const ovConds: Prisma.Sql[] = [Prisma.sql`t.target_kind = 'item'`];
  if (opts.ids !== undefined) {
    const ids = [...new Set(opts.ids.filter((id) => typeof id === 'string'))];
    conds.push(Prisma.sql`t.id = ANY(${ids}::text[])`);
    ovConds.push(Prisma.sql`t.target_id = ANY(${ids}::text[])`);
  }
  if (opts.pattern !== undefined) {
    conds.push(Prisma.sql`t.name ILIKE ${opts.pattern}`);
  }
  const selects = rowSelects({
    scope: 'catalog_scope',
    businessId,
    where: { items: Prisma.join(conds, ' AND ') },
  });
  const keys: RowKey[] = opts.categories ? ['categories', 'items'] : ['items'];
  const [row] = await db.$queryRaw<ReadRow[]>(
    withCatalogScope(
      businessId,
      Prisma.sql`SELECT ${HEAD_COLUMNS},
        CASE WHEN ${FRESH} THEN ${rowsJsonSql(selects, keys)} END AS rows,
        CASE WHEN ${FRESH} THEN ${overridesJson(businessId, Prisma.join(ovConds, ' AND '))} END AS overrides`,
      [headCte(businessId, opts.source === 'json')],
    ),
  );
  const read = interpret(row);
  if (read.kind === 'none') return emptyMenuResponse();
  if (read.kind === 'json') return fromJson(read);
  return assembled(read);
}

// ── Reporting, inventory and admin reads (CAT-6) ────────────────────────

/**
 * `catalog_rhead`: the business's head row (oldest, as every read picks it),
 * its catalog (the own catalog whenever the rows are fresh) and whether its
 * rows are stale, without the compat copy (the JSON branch re-reads it by id
 * only when it is needed).
 */
function reportHeadCte(businessId: string, compatCopy: boolean): Prisma.Sql {
  return Prisma.sql`catalog_rhead AS (
    SELECT h.id, h.catalog_id, ${staleSql(businessId, compatCopy)} AS stale
      FROM menu_items h
     WHERE h.business_id = ${businessId}
     ORDER BY h.created_at ASC, h.id ASC
     LIMIT 1
  )`;
}

/**
 * LOC-1: `t` (a `catalog_categories` / `catalog_items` row of the read scope)
 * is in the effective catalog by id: an own row, or a brand row whose id no
 * own row of `table` uses (local wins, as in `effectiveRowSet`), so a report
 * CTE still has one row per id.
 */
function effectiveById(
  table: 'catalog_categories' | 'catalog_items',
): Prisma.Sql {
  const t = Prisma.raw(table);
  return Prisma.sql`(t.catalog_id = (SELECT catalog_id FROM catalog_rhead)
       OR NOT EXISTS (SELECT 1 FROM ${t} l
                       WHERE l.catalog_id = (SELECT catalog_id FROM catalog_rhead)
                         AND l.id = t.id))`;
}

/** `t` (a `catalog_items` row) is hidden by the business's override. */
function notHidden(businessId: string): Prisma.Sql {
  return Prisma.sql`NOT EXISTS (SELECT 1 FROM catalog_outlet_overrides o
                    WHERE o.business_id = ${businessId} AND o.catalog_id = t.catalog_id
                      AND o.target_kind = 'item' AND o.target_id = t.id AND o.hidden)`;
}

/** The compat copy's `key` array (`categories` / `items`), when stale. */
function compatArraySql(key: 'categories' | 'items'): Prisma.Sql {
  const k = Prisma.raw(`'${key}'`);
  return Prisma.sql`catalog_rhead r JOIN menu_items m ON m.id = r.id
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(m.categories->${k}) = 'array' THEN m.categories->${k}
           ELSE '[]'::jsonb END) e
   WHERE r.stale AND e->>'id' IS NOT NULL`;
}

/**
 * The business's categories as `(id, name)` rows, one per id (CAT-6:
 * reporting labels a line's stamped `categoryId` with it), as a complete
 * scoped statement usable as a CTE body (`cats AS (${…})`). From the
 * effective catalog's `catalog_categories` (own ∪ brand, LOC-1; a brand id
 * an own category uses is left out, so one row per id): no
 * `DISTINCT ON`. A hidden placeholder (a dangling `categoryId`, CAT-2 G3)
 * has an empty name, which callers treat as "no category", exactly as the
 * copy, which doesn't list it at all. Stale rows or `source: 'json'` read
 * the compat copy's `categories` array in the same statement.
 */
export function catalogCategoryNamesSql(
  businessId: string,
  opts: ReadOptions = {},
): Prisma.Sql {
  return withCatalogScope(
    businessId,
    Prisma.sql`SELECT t.id, NULLIF(t.name, '') AS name
        FROM catalog_categories t
        JOIN catalog_scope s ON s.id = t.catalog_id
       WHERE EXISTS (SELECT 1 FROM catalog_rhead WHERE NOT stale)
         AND ${effectiveById('catalog_categories')}
      UNION ALL
      SELECT j.id, j.name FROM (
        SELECT DISTINCT ON (e->>'id') e->>'id' AS id, e->>'name' AS name
          FROM ${compatArraySql('categories')}
         ORDER BY e->>'id') j`,
    [reportHeadCte(businessId, opts.source === 'json')],
  );
}

/**
 * The live items' photos as `(id, image)` rows, items without one left
 * out (CAT-6: item sales show the current photo), as a complete scoped
 * statement usable as a CTE body. Archived (deleted) items are absent, as
 * from the copy, and so (LOC-1) are items the outlet hid and brand items
 * whose id an own item uses. Stale rows or `source: 'json'` read the copy's
 * `items`.
 */
export function catalogItemImagesSql(
  businessId: string,
  opts: ReadOptions = {},
): Prisma.Sql {
  return withCatalogScope(
    businessId,
    Prisma.sql`SELECT t.id, t.image
        FROM catalog_items t
        JOIN catalog_scope s ON s.id = t.catalog_id
       WHERE EXISTS (SELECT 1 FROM catalog_rhead WHERE NOT stale)
         AND t.archived_at IS NULL AND t.image IS NOT NULL AND t.image <> ''
         AND ${effectiveById('catalog_items')} AND ${notHidden(businessId)}
      UNION ALL
      SELECT j.id, j.image FROM (
        SELECT DISTINCT ON (e->>'id') e->>'id' AS id, e->>'image' AS image
          FROM ${compatArraySql('items')}
           AND jsonb_typeof(e->'image') = 'string' AND e->>'image' <> ''
         ORDER BY e->>'id') j`,
    [reportHeadCte(businessId, opts.source === 'json')],
  );
}

/**
 * How many live items the business's effective catalog has (the admin
 * console's "Menu items"; own ∪ brand, LOC-1), one statement: archived and
 * hidden items, brand items whose id an own item uses and placeholders
 * don't count. Stale rows or `source: 'json'` count the copy's items. 0 without
 * a head.
 */
export async function countCatalogItems(
  db: Pick<RawDb, '$queryRaw'>,
  businessId: string,
  opts: ReadOptions = {},
): Promise<number> {
  const [row] = await db.$queryRaw<{ n: number }[]>(
    withCatalogScope(
      businessId,
      Prisma.sql`SELECT (
          SELECT count(*) FROM catalog_items t
            JOIN catalog_scope s ON s.id = t.catalog_id
           WHERE EXISTS (SELECT 1 FROM catalog_rhead WHERE NOT stale)
             AND t.archived_at IS NULL
             AND ${effectiveById('catalog_items')} AND ${notHidden(businessId)})::int
        + (SELECT count(*) FROM ${compatArraySql('items')})::int AS n`,
      [reportHeadCte(businessId, opts.source === 'json')],
    ),
  );
  return Number(row?.n ?? 0);
}

// ── The full-menu cache ─────────────────────────────────────────────────

/**
 * What identifies the content of a business's full menu (`STAMP`): its head
 * row's id, revision, rows revision, catalog, menu version, publish and
 * update time, and its franchise. Null = no head.
 */
export async function readMenuStamp(
  db: RawDb,
  businessId: string,
): Promise<string | null> {
  const [row] = await db.$queryRaw<{ stamp: string }[]>`
    SELECT ${STAMP} AS stamp
      FROM menu_items h
     WHERE h.business_id = ${businessId}
     ORDER BY h.created_at ASC, h.id ASC
     LIMIT 1`;
  return row?.stamp ?? null;
}

/** Deep-freezes `v` (a cached menu is shared by every caller). */
function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v as object)) deepFreeze(x);
  }
  return v;
}

const envInt = (name: string, fallback: number): number => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 && process.env[name]?.trim() !== ''
    ? Math.floor(n)
    : fallback;
};

/**
 * Per-process cache of assembled full menus (`GET …/menu`), keyed by
 * business and validated by the head's stamp on EVERY read, so a write on
 * any instance is visible on the next read everywhere (the stamp moves with
 * the revision). A hit costs one index read of the head row instead of the
 * rows statement and the assembly. Entries are deep-frozen (callers only
 * read or spread the menu), LRU-bounded (`CATALOG_MENU_CACHE_SIZE`, default
 * 200 businesses, 0 = off) and expire after `CATALOG_MENU_CACHE_TTL_MS`
 * (default 60 s) as a bound for row changes that don't move the head (an
 * operator's `catalog:backfill --force`). Pricing never uses it: order
 * lines are always priced from a live read (`pricingMenu`).
 */
export class MenuCache {
  private readonly entries = new Map<
    string,
    { stamp: string; at: number; menu: MenuResponse }
  >();

  constructor(
    readonly size = envInt('CATALOG_MENU_CACHE_SIZE', 200),
    readonly ttlMs = envInt('CATALOG_MENU_CACHE_TTL_MS', 60_000),
    private readonly now: () => number = Date.now,
  ) {}

  get enabled(): boolean {
    return this.size > 0;
  }

  /** The stamp a live (unexpired) entry was stored under, if any. */
  stampOf(businessId: string): string | undefined {
    const hit = this.entries.get(businessId);
    if (!hit) return undefined;
    if (this.now() - hit.at > this.ttlMs) {
      this.entries.delete(businessId);
      return undefined;
    }
    return hit.stamp;
  }

  get(businessId: string, stamp: string): MenuResponse | undefined {
    const hit = this.entries.get(businessId);
    if (!hit) return undefined;
    if (hit.stamp !== stamp || this.now() - hit.at > this.ttlMs) {
      this.entries.delete(businessId);
      return undefined;
    }
    // Most recently used last.
    this.entries.delete(businessId);
    this.entries.set(businessId, hit);
    return hit.menu;
  }

  set(businessId: string, stamp: string, menu: MenuResponse): MenuResponse {
    const frozen = deepFreeze(menu);
    if (!this.enabled) return frozen;
    this.entries.delete(businessId);
    this.entries.set(businessId, { stamp, at: this.now(), menu: frozen });
    while (this.entries.size > this.size) {
      this.entries.delete(this.entries.keys().next().value as string);
    }
    return frozen;
  }

  clear(): void {
    this.entries.clear();
  }
}

/**
 * The guest menus (CAT-5), per process: apart from `CatalogReader`'s staff
 * menus (a guest menu has no versions, codes or staff fields) and reachable
 * without DI, since the guest services read through their Prisma client.
 */
export const guestMenuCache = new MenuCache();

/**
 * The full guest menu of a business, ONE statement on a cache hit and on a
 * miss: the statement carries the cached entry's stamp and skips the rows
 * when the head still has it. With `CATALOG_READS=json` (or stale rows) the
 * compat copy, uncached, as before CAT-5. The result is frozen.
 */
export async function guestMenu(
  db: Pick<RawDb, '$queryRaw'>,
  businessId: string,
  opts: ReadOptions = {},
  cache: MenuCache = guestMenuCache,
): Promise<MenuResponse> {
  const source = opts.source ?? catalogReadSource();
  const knownStamp =
    source === 'rows' && cache.enabled ? cache.stampOf(businessId) : undefined;
  const r = await readGuestMenu(db, businessId, { source, knownStamp });
  if (r.menu === null) {
    const hit = r.stamp !== null ? cache.get(businessId, r.stamp) : undefined;
    if (hit) return hit;
    // Expired between the two lookups (rare): read the rows.
    const again = await readGuestMenu(db, businessId, { source });
    return again.menu && again.stamp !== null
      ? cache.set(businessId, again.stamp, again.menu)
      : deepFreeze(again.menu ?? emptyMenuResponse());
  }
  if (r.stamp !== null && cache.enabled) {
    return cache.set(businessId, r.stamp, r.menu);
  }
  return deepFreeze(r.menu);
}

/** The CAT-4 reads over the app's Prisma client (see the functions above). */
@Injectable()
export class CatalogReader {
  readonly cache = new MenuCache();

  constructor(private readonly prisma: PrismaService) {}

  /**
   * `GET …/menu`: with the cache on, one head read (the stamp) and, when
   * it moved, the rows statement (≤ 2 queries); the result is frozen.
   */
  async menu(businessId: string): Promise<MenuResponse> {
    // Frozen either way, so a caller that mutated it would fail in every
    // configuration, not only with the cache on.
    if (!this.cache.enabled) {
      return deepFreeze(await readMenu(this.prisma, businessId));
    }
    const stamp = await readMenuStamp(this.prisma, businessId);
    if (stamp === null) return emptyMenuResponse();
    const hit = this.cache.get(businessId, stamp);
    if (hit) return hit;
    const menu = await readMenu(this.prisma, businessId);
    // Stored under the stamp read first: a write that lands in between
    // moves the stamp, so the next read refetches.
    return this.cache.set(businessId, stamp, menu);
  }

  pricingMenu(
    businessId: string,
    itemIds: readonly string[],
  ): Promise<MenuResponse> {
    return readPricingMenu(this.prisma, businessId, itemIds);
  }

  /** The items with these ids (no combo components followed). */
  items(businessId: string, itemIds: readonly string[]): Promise<MenuResponse> {
    return readPricingMenu(this.prisma, businessId, itemIds, 0);
  }

  itemByCode(
    businessId: string,
    kind: 'barcode' | 'sku',
    code: string,
  ): Promise<MenuItem | undefined> {
    return readItemByCode(this.prisma, businessId, kind, code);
  }

  itemsPage(
    businessId: string,
    query: ItemsPageQuery & { pattern?: string },
  ): Promise<{ items: MenuItem[]; total: number } | null> {
    return readItemsPage(this.prisma, businessId, query);
  }

  categories(businessId: string): Promise<MenuCategory[]> {
    return readCategories(this.prisma, businessId);
  }
}
