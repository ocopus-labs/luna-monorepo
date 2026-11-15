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
 * `assembleMenu` the writer builds the price book from, so a read equals
 * what the writer priced by construction (the parity tool checks it).
 *
 * **The effective catalog (LOC-1).** The statements read the whole read
 * scope: the business's own catalog ∪ the brand catalog of the franchise it
 * belongs to, with the business's outlet overrides applied by `assembleMenu`
 * (`COALESCE(override, row)` for price, availability and sort order; a
 * hidden target is absent). A local and a brand row sharing a wire id are
 * resolved deterministically, the local one winning (`effectiveRowSet`; the
 * head's `catalog_id` is the own catalog whenever the rows are fresh). The
 * price book is built from the same effective menu (`CatalogRepository`).
 *
 * **The rows are the only source (CAT-7a).** There is no JSON copy to fall
 * back to (CAT-7b dropped the old `menu_items` JSON column) and no kill
 * switch: a business with a head and no rows reads an empty catalog. The head row (`CatalogHead`, table `menu_items`, one per
 * business) carries only the revision, the menu version and the publish
 * time.
 */

type Loose = Record<string, unknown>;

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
 * The business's own (local) catalog's id, or NULL before its first write
 * (`catalogs.business_id` is UNIQUE: an index probe).
 */
function ownCatalogSql(businessId: string): Prisma.Sql {
  return Prisma.sql`(SELECT c.id FROM catalogs c WHERE c.business_id = ${businessId})`;
}

/**
 * `catalog_head`: the business's head row (one per business since CAT-7a's
 * UNIQUE(business_id)), its stamp and its own catalog. No head = no menu.
 */
function headCte(businessId: string): Prisma.Sql {
  return Prisma.sql`catalog_head AS (
    SELECT h.revision, h.menu_version::text AS "menuVersion",
           to_char(h.last_published, ${Prisma.raw(ISO)}) AS "lastPublished",
           ${ownCatalogSql(businessId)} AS "catalogId",
           ${STAMP} AS stamp
      FROM menu_items h
     WHERE h.business_id = ${businessId}
     ORDER BY h.created_at ASC, h.id ASC
     LIMIT 1
  )`;
}

/** The head, and `FRESH` gating the row parts (no head: nothing to read). */
const HEAD_COLUMNS = Prisma.sql`
  (SELECT json_build_object('revision', revision, 'menuVersion', "menuVersion",
                            'lastPublished', "lastPublished",
                            'stamp', stamp, 'catalogId', "catalogId")
     FROM catalog_head) AS head`;
const FRESH = Prisma.sql`EXISTS (SELECT 1 FROM catalog_head)`;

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
    stamp?: string | null;
    /** The business's own catalog (NULL before its first write). */
    catalogId?: string | null;
  } | null;
  rows: Partial<Record<RowKey, Loose[]>> | null;
  overrides: Loose[] | null;
  total?: number | null;
  order?: Array<[string, string]> | null;
}

/** A read's outcome: no head, or the rows. */
type Read =
  | { kind: 'none' }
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
  return {
    kind: 'rows',
    head,
    rows: rowSetFromJson(head, row.rows),
    overrides: (row.overrides ?? []).map(shapeOverride),
    ...(row.head.catalogId && { localCatalogId: row.head.catalogId }),
    row,
  };
}

/** The effective menu of a rows read (LOC-1). */
const assembled = (r: Extract<Read, { kind: 'rows' }>) =>
  assembleMenu(r.rows, r.overrides, { localCatalogId: r.localCatalogId });

// ── Item-narrowed reads ─────────────────────────────────────────────────

/** `(cols) IN (SELECT catalog_id, id FROM <cte>)`. */
const inCte = (cols: string, cte: string) =>
  Prisma.raw(`(${cols}) IN (SELECT catalog_id, id FROM ${cte})`);

/** The business's own catalog (as the head CTE resolved it). */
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
 * plus every own item that makes the assembly drop a selected brand item
 * (`effectiveRowSet`), so a narrowed read (order pricing, guest cart
 * pricing, code lookups, a dish, a page, the delta catalog) resolves
 * local-vs-brand collisions exactly as the full menu: local wins, whatever
 * else is in the basket. Those are the own items (live or archived) sharing
 * the brand item's id or one of its combo components' ids, the live own
 * items carrying one of its codes, and the own items with a variant
 * carrying one (its codes = its barcode / SKU and its variants'; RX-17).
 * Selecting an own item that collides with nothing only adds a row the full
 * menu has anyway.
 */
function withOwnTwins(base: string): Prisma.Sql {
  const b = Prisma.raw(base);
  return Prisma.sql`catalog_twin_codes AS (
    SELECT 'b' AS kind, i.barcode AS code FROM catalog_items i
     WHERE (i.catalog_id, i.id) IN (SELECT catalog_id, id FROM ${b}
                                     WHERE catalog_id IS DISTINCT FROM ${OWN})
       AND i.archived_at IS NULL AND i.barcode IS NOT NULL
    UNION
    SELECT 's', i.sku FROM catalog_items i
     WHERE (i.catalog_id, i.id) IN (SELECT catalog_id, id FROM ${b}
                                     WHERE catalog_id IS DISTINCT FROM ${OWN})
       AND i.archived_at IS NULL AND i.sku IS NOT NULL
    UNION
    SELECT 'b', v.barcode FROM catalog_variants v
      JOIN catalog_items i ON i.catalog_id = v.catalog_id AND i.id = v.item_id
     WHERE (i.catalog_id, i.id) IN (SELECT catalog_id, id FROM ${b}
                                     WHERE catalog_id IS DISTINCT FROM ${OWN})
       AND i.archived_at IS NULL AND v.barcode IS NOT NULL
    UNION
    SELECT 's', v.sku FROM catalog_variants v
      JOIN catalog_items i ON i.catalog_id = v.catalog_id AND i.id = v.item_id
     WHERE (i.catalog_id, i.id) IN (SELECT catalog_id, id FROM ${b}
                                     WHERE catalog_id IS DISTINCT FROM ${OWN})
       AND i.archived_at IS NULL AND v.sku IS NOT NULL
  ), catalog_sel AS (
    SELECT catalog_id, id FROM ${b}
    UNION
    SELECT t.catalog_id, t.id FROM catalog_items t
     WHERE t.catalog_id = ${OWN}
       AND t.id IN (SELECT id FROM ${b} WHERE catalog_id IS DISTINCT FROM ${OWN})
    UNION
    SELECT t.catalog_id, t.id FROM catalog_items t
     WHERE t.catalog_id = ${OWN}
       AND t.id IN (SELECT c.component_item_id FROM catalog_combo_components c
                     WHERE (c.catalog_id, c.combo_item_id) IN (
                       SELECT catalog_id, id FROM ${b}
                        WHERE catalog_id IS DISTINCT FROM ${OWN}))
    UNION
    SELECT t.catalog_id, t.id FROM catalog_items t
     WHERE t.catalog_id = ${OWN} AND t.archived_at IS NULL
       AND ((t.barcode IS NOT NULL
             AND t.barcode IN (SELECT code FROM catalog_twin_codes WHERE kind = 'b'))
         OR (t.sku IS NOT NULL
             AND t.sku IN (SELECT code FROM catalog_twin_codes WHERE kind = 's')))
    UNION
    SELECT v.catalog_id, v.item_id FROM catalog_variants v
     WHERE v.catalog_id = ${OWN}
       AND ((v.barcode IS NOT NULL
             AND v.barcode IN (SELECT code FROM catalog_twin_codes WHERE kind = 'b'))
         OR (v.sku IS NOT NULL
             AND v.sku IN (SELECT code FROM catalog_twin_codes WHERE kind = 's')))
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
  'itemAxes',
  'variants',
  'variantValues',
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
  // CAT-9: the selected items' axes, variants and their values.
  itemAxes: inCte('t.catalog_id, t.item_id', 'catalog_sel'),
  variants: inCte('t.catalog_id, t.item_id', 'catalog_sel'),
  variantValues: Prisma.sql`(t.catalog_id, t.variant_id) IN (
      SELECT v.catalog_id, v.id FROM catalog_variants v
       WHERE ${inCte('v.catalog_id, v.item_id', 'catalog_sel')})`,
};

/** Overrides of the selected items and of the options of their groups. */
const ITEM_OVERRIDE_FILTER = Prisma.sql`
  (t.target_kind = 'item' AND ${inCte('t.catalog_id, t.target_id', 'catalog_sel')})
  OR (t.target_kind = 'option' AND (t.catalog_id, t.target_id) IN (
      SELECT o.catalog_id, o.id FROM catalog_options o
       WHERE ${inCte('o.catalog_id, o.group_id', 'catalog_gsel')}))
  OR (t.target_kind = 'variant' AND (t.catalog_id, t.target_id) IN (
      SELECT v.catalog_id, v.id FROM catalog_variants v
       WHERE ${inCte('v.catalog_id, v.item_id', 'catalog_sel')}))`;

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

/** `GET …/menu` from rows: one statement. */
export async function readMenu(
  db: Pick<RawDb, '$queryRaw'>,
  businessId: string,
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
      [headCte(businessId)],
    ),
  );
  const read = interpret(row);
  if (read.kind === 'none') return emptyMenuResponse();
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
 * The result is a `MenuResponse` of that subset (totals count the subset).
 */
export async function readPricingMenu(
  db: Pick<RawDb, '$queryRaw'>,
  businessId: string,
  itemIds: readonly string[],
  depth = PRICING_COMBO_DEPTH,
): Promise<MenuResponse> {
  const ids = [...new Set(itemIds.filter((id) => typeof id === 'string'))];
  const [row] = await db.$queryRaw<ReadRow[]>(
    withCatalogScope(businessId, itemRowsSelect(businessId), [
      headCte(businessId),
      ...selectionByIds(businessId, ids, depth),
      GROUP_SELECTION_CTE,
    ]),
  );
  const read = interpret(row);
  if (read.kind === 'none') return emptyMenuResponse();
  return assembled(read);
}

// ── RX-17 / CAT-10a: delta catalog ──────────────────────────────────────

/** What `readCatalogChanges` returns (the wire shape is `CatalogDelta`). */
export type CatalogChanges =
  | { full: true; since: number; revision: number }
  | {
      full: false;
      since: number;
      revision: number;
      menuVersion: number;
      lastPublished?: string;
      items: MenuItem[];
      removedItemIds: string[];
      categories: MenuCategory[];
      modifierGroups: MenuResponse['modifierGroups'];
      groups: NonNullable<MenuResponse['groups']>;
      posLayout?: MenuResponse['posLayout'];
    };

/**
 * The revisions in `(since, head]` (`menu_revisions`, one per revision,
 * written with the head bump): how many there are, whether any doesn't
 * record its items (`changes` NULL: pre-RX-17 rows, franchise joins,
 * imports over `CATALOG_DELTA_MAX_ITEMS`), and the item ids they record.
 */
function changeCtes(businessId: string, since: number): Prisma.Sql[] {
  const range = Prisma.sql`m.business_id = ${businessId}
       AND m.revision > ${since}
       AND m.revision <= (SELECT revision FROM catalog_head)`;
  return [
    Prisma.sql`catalog_chg AS (
      SELECT count(*)::int AS n,
             COALESCE(bool_or(m.changes IS NULL
                              OR jsonb_typeof(m.changes -> 'items') IS DISTINCT FROM 'array'), false) AS unknown
        FROM menu_revisions m
       WHERE ${range})`,
    Prisma.sql`catalog_chg_ids AS (
      SELECT DISTINCT x.id
        FROM menu_revisions m
       CROSS JOIN LATERAL jsonb_array_elements_text(
               CASE WHEN jsonb_typeof(m.changes -> 'items') = 'array'
                    THEN m.changes -> 'items' ELSE '[]'::jsonb END) AS x(id)
       WHERE ${range})`,
    Prisma.sql`catalog_delta_ok AS (
      SELECT (c.n = h.revision - ${since} AND NOT c.unknown) AS ok
        FROM catalog_chg c, catalog_head h)`,
    Prisma.sql`catalog_sel0 AS (
      SELECT t.catalog_id, t.id FROM catalog_items t
        JOIN catalog_scope s ON s.id = t.catalog_id
       WHERE (SELECT ok FROM catalog_delta_ok)
         AND t.id IN (SELECT id FROM catalog_chg_ids))`,
    withOwnTwins('catalog_sel0'),
    // Library groups (all: sent in full) and the selected items' inline ones.
    Prisma.sql`catalog_dgrp AS (
      SELECT g.catalog_id, g.id FROM catalog_option_groups g
        JOIN catalog_scope s ON s.id = g.catalog_id
       WHERE g.owner_item_id IS NULL
          OR ${inCte('g.catalog_id, g.owner_item_id', 'catalog_sel')})`,
  ];
}

/** Item tables narrowed to `catalog_sel`; the small collections in full. */
const DELTA_FILTERS: Partial<Record<RowKey, Prisma.Sql>> = {
  ...ITEM_FILTERS,
  categories: Prisma.sql`(SELECT ok FROM catalog_delta_ok)`,
  optionGroups: inCte('t.catalog_id, t.id', 'catalog_dgrp'),
  options: inCte('t.catalog_id, t.group_id', 'catalog_dgrp'),
  groups: Prisma.sql`(SELECT ok FROM catalog_delta_ok)`,
  groupItems: Prisma.sql`(SELECT ok FROM catalog_delta_ok)`,
  posTabs: Prisma.sql`(SELECT ok FROM catalog_delta_ok)`,
};

const DELTA_OVERRIDE_FILTER = Prisma.sql`
  (t.target_kind = 'item' AND ${inCte('t.catalog_id, t.target_id', 'catalog_sel')})
  OR (t.target_kind = 'option' AND (t.catalog_id, t.target_id) IN (
      SELECT o.catalog_id, o.id FROM catalog_options o
       WHERE ${inCte('o.catalog_id, o.group_id', 'catalog_dgrp')}))
  OR (t.target_kind = 'variant' AND (t.catalog_id, t.target_id) IN (
      SELECT v.catalog_id, v.id FROM catalog_variants v
       WHERE ${inCte('v.catalog_id, v.item_id', 'catalog_sel')}))`;

interface DeltaRow extends ReadRow {
  delta: { ok: boolean | null; changed: string[] | null } | null;
}

/**
 * RX-17 (CAT-10a): what changed in the business's effective catalog since
 * revision `since`, in ONE statement (one snapshot: the head, the change
 * records and the rows agree). The changed items are assembled exactly as
 * `readMenu` assembles them (same rows, overrides and LOC-1 resolution:
 * the selection adds the own twins of brand items), so applying the result
 * to the menu at `since` gives the menu at the head (`applyCatalogDelta`).
 * `full: true` when the change records don't cover `(since, head]`.
 */
export async function readCatalogChanges(
  db: Pick<RawDb, '$queryRaw'>,
  businessId: string,
  since: number,
): Promise<CatalogChanges> {
  const selects = rowSelects({
    scope: 'catalog_scope',
    businessId,
    withVersion: true,
    where: DELTA_FILTERS,
  });
  const keys = (Object.keys(selects) as RowKey[]).filter((k) => k !== 'codes');
  const [row] = await db.$queryRaw<DeltaRow[]>(
    withCatalogScope(
      businessId,
      Prisma.sql`SELECT ${HEAD_COLUMNS},
        (SELECT json_build_object(
                  'ok', (SELECT ok FROM catalog_delta_ok),
                  'changed', (SELECT json_agg(id) FROM catalog_chg_ids))) AS delta,
        CASE WHEN ${FRESH} AND (SELECT ok FROM catalog_delta_ok)
             THEN ${rowsJsonSql(selects, keys)} END AS rows,
        CASE WHEN ${FRESH} AND (SELECT ok FROM catalog_delta_ok)
             THEN ${overridesJson(businessId, DELTA_OVERRIDE_FILTER)} END AS overrides`,
      [headCte(businessId), ...changeCtes(businessId, since)],
    ),
  );
  const read = interpret(row);
  if (read.kind === 'none') {
    // No head: the menu is empty at revision 0.
    return since === 0
      ? { ...emptyChanges(emptyMenuResponse()), since: 0 }
      : { full: true, since, revision: 0 };
  }
  const revision = read.head.revision;
  if (row?.delta?.ok !== true) return { full: true, since, revision };
  const menu = assembled(read);
  const present = new Set(menu.items.map((i) => i.id));
  const removedItemIds = (row.delta.changed ?? [])
    .filter((id) => !present.has(id))
    .sort();
  return {
    ...emptyChanges(menu),
    since,
    items: menu.items,
    removedItemIds,
  };
}

function emptyChanges(
  menu: MenuResponse,
): Extract<CatalogChanges, { full: false }> {
  return {
    full: false,
    since: menu.revision ?? 0,
    revision: menu.revision ?? 0,
    menuVersion: menu.menuVersion,
    ...(menu.lastPublished && { lastPublished: menu.lastPublished }),
    items: [],
    removedItemIds: [],
    categories: menu.categories,
    modifierGroups: menu.modifierGroups,
    groups: menu.groups ?? [],
    ...(menu.posLayout && { posLayout: menu.posLayout }),
  };
}

/** CAT-9: what a code (barcode or SKU) resolves to. */
export interface CodeLookup {
  item: MenuItem;
  /** The variant carrying the code; absent when it is the item's own code. */
  variantId?: string;
}

/**
 * `catalog_code` = the live item carrying `code`, itself or through one of
 * its variants, from the code registry (`catalog_codes`, CAT-9): an index
 * probe on its key `(scope_key, kind, code)` for the business's own scope
 * and its brand's. The own catalog wins over the brand one (LOC-1), and a
 * barcode over a SKU.
 */
function selectionByAnyCode(businessId: string, code: string): Prisma.Sql[] {
  return [
    Prisma.sql`catalog_code AS (
      SELECT c.catalog_id, COALESCE(v.item_id, c.target_id) AS id
        FROM catalog_codes c
        JOIN catalog_scope s ON s.id = c.catalog_id
        LEFT JOIN catalog_variants v
          ON c.target_kind = 'variant' AND v.catalog_id = c.catalog_id AND v.id = c.target_id
       WHERE c.code = ${code} AND c.kind IN ('barcode', 'sku')
         AND c.scope_key IN (
           SELECT CASE WHEN o.business_id IS NOT NULL THEN 'b:' || o.business_id
                       ELSE 'f:' || o.franchise_id END
             FROM catalogs o JOIN catalog_scope s2 ON s2.id = o.id)
         AND (c.target_kind = 'item' OR v.id IS NOT NULL)
       ORDER BY (c.catalog_id IS NOT DISTINCT FROM (SELECT "catalogId" FROM catalog_head)) DESC,
                (c.kind = 'barcode') DESC, c.catalog_id
       LIMIT 1)`,
    withOwnTwins('catalog_code'),
  ];
}

/**
 * CAT-9: the unified lookup (`GET …/catalog/lookup?code=`): an item's
 * barcode, a variant's barcode or either's SKU → the item (as the menu
 * serves it: overrides applied, hidden or archived = not found) and, for a
 * variant code, the variant. One statement.
 */
export async function readByCode(
  db: RawDb,
  businessId: string,
  code: string,
): Promise<CodeLookup | undefined> {
  const [row] = await db.$queryRaw<ReadRow[]>(
    withCatalogScope(businessId, itemRowsSelect(businessId), [
      headCte(businessId),
      ...selectionByAnyCode(businessId, code),
      GROUP_SELECTION_CTE,
    ]),
  );
  const read = interpret(row);
  if (read.kind === 'none') return undefined;
  for (const item of assembled(read).items) {
    const variant = (item.variants ?? []).find(
      (v) => v.barcode === code || v.sku === code,
    );
    if (variant) return { item, variantId: variant.id };
    if (item.barcode === code || item.sku === code) return { item };
  }
  return undefined;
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
  return assembled(read).items.find((i) => i[kind] === code);
}

export interface ItemsPageQuery {
  q?: string;
  categoryId?: string;
  isAvailable?: boolean;
  /**
   * UI-4b: `out` = items whose stock links (single-line variant or item
   * recipes) all have nothing on hand: the Products list's "Sold out".
   */
  stock?: 'out';
  limit: number;
  offset: number;
}

/**
 * One page of items over the rows: searched (name, description or barcode,
 * `ILIKE` with the pattern escaped by the caller), filtered, ordered by the
 * item's `sortOrder` then creation (the old JSON array order) then id,
 * counted, in one statement. An empty page when there is no head.
 */
/**
 * UI-4b "Sold out": items the till sees as out of stock in every current size
 * and colour (or, for a plain item, the item itself), from the maintained
 * `catalog_stock_state` rows (`state = 'out'` when nothing can be sold; for a
 * shop's one-line stock links that is "nothing on hand", the row figure's
 * rule). A deleted variant's leftover row doesn't count either way.
 *
 * Two index probes on `catalog_stock_state (business_id, menu_item_id, …)`
 * per catalog item; the earlier recipe ⋈ stock join took 1.5–2 s at 20k
 * variants, this ~12 ms.
 */
function soldOutCte(businessId: string): Prisma.Sql {
  const current = Prisma.sql`((ss.option_id <> '' AND EXISTS (
        SELECT 1 FROM catalog_variants v
         WHERE v.catalog_id = t.catalog_id AND v.item_id = t.id AND v.id = ss.option_id))
      OR (ss.option_id = '' AND NOT EXISTS (
        SELECT 1 FROM catalog_variants w
         WHERE w.catalog_id = t.catalog_id AND w.item_id = t.id)))`;
  const state = (test: Prisma.Sql) => Prisma.sql`(
      SELECT 1 FROM catalog_stock_state ss
       WHERE ss.business_id = ${businessId} AND ss.menu_item_id = t.id
         AND ${test} AND ${current})`;
  return Prisma.sql`catalog_sold_out AS MATERIALIZED (
      SELECT t.catalog_id, t.id
        FROM catalog_items t
        JOIN catalog_scope s ON s.id = t.catalog_id
       WHERE t.archived_at IS NULL
         AND EXISTS ${state(Prisma.sql`ss.state = 'out'`)}
         AND NOT EXISTS ${state(Prisma.sql`ss.state <> 'out'`)})`;
}

/** The WHERE terms of one items page (search, category, till, stock). */
function itemsPageConditions(
  businessId: string,
  query: ItemsPageQuery & { pattern?: string },
): Prisma.Sql[] {
  const conds: Prisma.Sql[] = [
    Prisma.sql`t.archived_at IS NULL`,
    Prisma.sql`o.hidden IS NOT TRUE`,
  ];
  if (query.pattern !== undefined) {
    conds.push(
      // UI-4b: also the style code, the SKU and a variant's barcode or SKU
      // (a shop searches by the tag it holds).
      Prisma.sql`(t.name ILIKE ${query.pattern} OR t.description ILIKE ${query.pattern} OR t.barcode ILIKE ${query.pattern}
        OR t.sku ILIKE ${query.pattern} OR t.style_code ILIKE ${query.pattern}
        OR EXISTS (SELECT 1 FROM catalog_variants v
                    WHERE v.catalog_id = t.catalog_id AND v.item_id = t.id
                      AND (v.barcode ILIKE ${query.pattern} OR v.sku ILIKE ${query.pattern})))`,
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
  if (query.stock === 'out') {
    conds.push(
      Prisma.sql`(t.catalog_id, t.id) IN (SELECT catalog_id, id FROM catalog_sold_out)`,
    );
  }
  return conds;
}

/**
 * CQ-20 (R-24/A-21): the item's category row in the read scope, the
 * item's own catalog first (local wins, LOC-1). A dangling category is
 * NULL and sorts last.
 */
function categoryColumnSql(column: 'sort_order' | 'name'): Prisma.Sql {
  const col = Prisma.raw(`c.${column}`);
  return Prisma.sql`(SELECT ${col} FROM catalog_categories c
      JOIN catalog_scope cs ON cs.id = c.catalog_id
     WHERE c.id = t.category_id
     ORDER BY (c.catalog_id = t.catalog_id) DESC
     LIMIT 1)`;
}
const categorySortSql = () => categoryColumnSql('sort_order');
const categoryNameSql = () => Prisma.sql`lower(${categoryColumnSql('name')})`;

/**
 * CQ-20 (R-24/A-21): a list page reads like the menu: the categories in
 * their order (a tie by name, then id, so one category's items stay
 * together), each category's items by their position, then name, then
 * creation and id (stable paging).
 */
const ITEMS_PAGE_ORDER = Prisma.sql`cat_sort NULLS LAST, cat_name NULLS LAST, category_id,
       sort, name_key, created_at, id`;

export async function readItemsPage(
  db: RawDb,
  businessId: string,
  query: ItemsPageQuery & { pattern?: string },
): Promise<{ items: MenuItem[]; total: number }> {
  const conds = itemsPageConditions(businessId, query);
  const ctes = [
    headCte(businessId),
    ...(query.stock === 'out' ? [soldOutCte(businessId)] : []),
    Prisma.sql`catalog_match AS (
      SELECT t.catalog_id, t.id, ${categorySortSql()} AS cat_sort,
             ${categoryNameSql()} AS cat_name, t.category_id,
             COALESCE(o.sort_order, t.sort_order) AS sort, lower(t.name) AS name_key,
             t.created_at
        FROM catalog_items t
        JOIN catalog_scope s ON s.id = t.catalog_id
        LEFT JOIN catalog_outlet_overrides o
          ON o.business_id = ${businessId} AND o.catalog_id = t.catalog_id
         AND o.target_kind = 'item' AND o.target_id = t.id
       WHERE ${Prisma.join(conds, ' AND ')})`,
    Prisma.sql`catalog_page AS (
      SELECT catalog_id, id, cat_sort, cat_name, category_id, sort, name_key, created_at
        FROM catalog_match
       ORDER BY ${ITEMS_PAGE_ORDER}
       LIMIT ${query.limit} OFFSET ${query.offset})`,
    withOwnTwins('catalog_page'),
    GROUP_SELECTION_CTE,
  ];
  const extra = Prisma.sql`,
    CASE WHEN ${FRESH} THEN (SELECT count(*) FROM catalog_match)::int END AS total,
    CASE WHEN ${FRESH} THEN (SELECT COALESCE(json_agg(json_build_array(catalog_id, id)
                                ORDER BY ${ITEMS_PAGE_ORDER}), '[]'::json)
                               FROM catalog_page) END AS "order"`;
  const [row] = await db.$queryRaw<ReadRow[]>(
    withCatalogScope(businessId, itemRowsSelect(businessId, extra), ctes),
  );
  const read = interpret(row);
  if (read.kind !== 'rows') return { items: [], total: 0 };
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
  // CAT-9: only so an item sold by variant is known as one (guest pages
  // show it unavailable; `public-menu.ts`). Codes and prices stay unused.
  'variants',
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
   * The head's stamp when the menu came from the rows (cacheable under it);
   * null for no head or a one-dish read.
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
 * statement and nothing else.
 *
 * The menu still carries fields a diner doesn't see (timestamps, sort
 * orders, the kitchen flag): callers must project it
 * (`customer-order/public-menu.ts`).
 */
export async function readGuestMenu(
  db: Pick<RawDb, '$queryRaw'>,
  businessId: string,
  opts: { itemId?: string; knownStamp?: string | null } = {},
): Promise<GuestMenuRead> {
  const one = opts.itemId !== undefined;
  const ctes = [headCte(businessId)];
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
    fresh = Prisma.sql`EXISTS (SELECT 1 FROM catalog_head WHERE stamp IS DISTINCT FROM ${opts.knownStamp ?? null}::text)`;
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
  if (row.rows === null || row.rows === undefined) {
    // Stamp unchanged: the caller's cached menu is current.
    return { stamp: row.head.stamp ?? null, menu: null };
  }
  const read = interpret(row);
  if (read.kind === 'none') return { stamp: null, menu: emptyMenuResponse() };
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
 */
export async function readCatalogItems(
  db: Pick<RawDb, '$queryRaw'>,
  businessId: string,
  opts: {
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
      [headCte(businessId)],
    ),
  );
  const read = interpret(row);
  if (read.kind === 'none') return emptyMenuResponse();
  return assembled(read);
}

// ── Reporting, inventory and admin reads (CAT-6) ────────────────────────

/**
 * `catalog_rhead`: one row when the business has a head (no head = no
 * catalog to report on), carrying its own catalog's id.
 */
function reportHeadCte(businessId: string): Prisma.Sql {
  return Prisma.sql`catalog_rhead AS (
    SELECT ${ownCatalogSql(businessId)} AS catalog_id
      FROM menu_items h
     WHERE h.business_id = ${businessId}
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

/**
 * The business's categories as `(id, name)` rows, one per id (CAT-6:
 * reporting labels a line's stamped `categoryId` with it), as a complete
 * scoped statement usable as a CTE body (`cats AS (${…})`). From the
 * effective catalog's `catalog_categories` (own ∪ brand, LOC-1; a brand id
 * an own category uses is left out, so one row per id): no
 * `DISTINCT ON`. A hidden placeholder (a dangling `categoryId`, CAT-2 G3)
 * has an empty name, which callers treat as "no category" (the menu
 * doesn't list it at all).
 */
export function catalogCategoryNamesSql(businessId: string): Prisma.Sql {
  return withCatalogScope(
    businessId,
    Prisma.sql`SELECT t.id, NULLIF(t.name, '') AS name
        FROM catalog_categories t
        JOIN catalog_scope s ON s.id = t.catalog_id
       WHERE EXISTS (SELECT 1 FROM catalog_rhead)
         AND ${effectiveById('catalog_categories')}`,
    [reportHeadCte(businessId)],
  );
}

/**
 * The live items' photos as `(id, image)` rows, items without one left
 * out (CAT-6: item sales show the current photo), as a complete scoped
 * statement usable as a CTE body. Archived (deleted) items are absent, and
 * so (LOC-1) are items the outlet hid and brand items whose id an own item
 * uses.
 */
export function catalogItemImagesSql(businessId: string): Prisma.Sql {
  return withCatalogScope(
    businessId,
    Prisma.sql`SELECT t.id, t.image
        FROM catalog_items t
        JOIN catalog_scope s ON s.id = t.catalog_id
       WHERE EXISTS (SELECT 1 FROM catalog_rhead)
         AND t.archived_at IS NULL AND t.image IS NOT NULL AND t.image <> ''
         AND ${effectiveById('catalog_items')} AND ${notHidden(businessId)}`,
    [reportHeadCte(businessId)],
  );
}

/**
 * How many live items the business's effective catalog has (the admin
 * console's "Menu items"; own ∪ brand, LOC-1), one statement: archived and
 * hidden items, brand items whose id an own item uses and placeholders
 * don't count. 0 without a head.
 */
export async function countCatalogItems(
  db: Pick<RawDb, '$queryRaw'>,
  businessId: string,
): Promise<number> {
  return (await countCatalog(db, businessId)).items;
}

/**
 * `countCatalogItems` plus how many categories hold those items (CQ-13: the
 * setup wizard's "12 items in 3 categories", read from the rows, never from
 * what one visit of the wizard added). Same filters, one statement.
 */
export async function countCatalog(
  db: Pick<RawDb, '$queryRaw'>,
  businessId: string,
): Promise<{ items: number; categories: number }> {
  const [row] = await db.$queryRaw<{ n: number; c?: number }[]>(
    withCatalogScope(
      businessId,
      Prisma.sql`SELECT count(*)::int AS n,
          count(DISTINCT (t.catalog_id, t.category_id))::int AS c
          FROM catalog_items t
          JOIN catalog_scope s ON s.id = t.catalog_id
         WHERE EXISTS (SELECT 1 FROM catalog_rhead)
           AND t.archived_at IS NULL
           AND ${effectiveById('catalog_items')} AND ${notHidden(businessId)}`,
      [reportHeadCte(businessId)],
    ),
  );
  return { items: Number(row?.n ?? 0), categories: Number(row?.c ?? 0) };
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
 * operator's direct row repair). Pricing never uses it: order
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
 * when the head still has it. The result is frozen.
 */
export async function guestMenu(
  db: Pick<RawDb, '$queryRaw'>,
  businessId: string,
  cache: MenuCache = guestMenuCache,
): Promise<MenuResponse> {
  const knownStamp = cache.enabled ? cache.stampOf(businessId) : undefined;
  const r = await readGuestMenu(db, businessId, { knownStamp });
  if (r.menu === null) {
    const hit = r.stamp !== null ? cache.get(businessId, r.stamp) : undefined;
    if (hit) return hit;
    // Expired between the two lookups (rare): read the rows.
    const again = await readGuestMenu(db, businessId);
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

  /** CAT-9: an item or variant barcode, or a SKU (`readByCode`). */
  byCode(businessId: string, code: string): Promise<CodeLookup | undefined> {
    return readByCode(this.prisma, businessId, code);
  }

  itemsPage(
    businessId: string,
    query: ItemsPageQuery & { pattern?: string },
  ): Promise<{ items: MenuItem[]; total: number }> {
    return readItemsPage(this.prisma, businessId, query);
  }

  categories(businessId: string): Promise<MenuCategory[]> {
    return readCategories(this.prisma, businessId);
  }

  /** RX-17: the catalog changes since a revision (`readCatalogChanges`). */
  changes(businessId: string, since: number): Promise<CatalogChanges> {
    return readCatalogChanges(this.prisma, businessId, since);
  }
}
