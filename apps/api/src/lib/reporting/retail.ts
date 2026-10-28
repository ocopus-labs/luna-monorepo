import { Prisma } from '@prisma/client';
import { withCatalogScope } from 'src/modules/catalog';
import { dbFanoutLimit, limitConcurrency } from 'src/lib/db';
import { ITEM_BASE_NAME_SQL, itemLinesSql } from './orders';
import { dimensionLines, type SalesDimensionRange } from './salespeople';
import type { ReportingClient } from './sales';
import type { InstantWindow } from './sql';

/**
 * RX-46 retail reports: the per-stock-item facts the reports are computed
 * from (`retail-math.ts` holds the arithmetic). Everything is one outlet's
 * (`business_id` on every tenant table; catalog rows through
 * `catalog_scope`), a fixed number of statements whatever the catalog size.
 *
 * **Stock ↔ catalog link** (the CAT-9 rule the till, POs, transfers and HQ
 * stock use): a stock item belongs to the style and variant whose recipe is
 * a single line on it: a variant's option recipe, or the base recipe of an
 * item without variants (never a modifier option). A stock item linked by
 * several such recipes counts once, under its first owner (item, variant,
 * recipe id). Unlinked stock items (raw materials, supplies) still count in
 * the valuation, under their own stock category and SKU.
 *
 * **Stock movements** come from the stock ledger (`stock_transactions`):
 *  - received = `receive` (GRN), `transfer_in`, `production_in` and `add`
 *    (hand-entered stock, e.g. an opening load) with a positive quantity;
 *  - sold (net) = −(`sale` + `sale_reversal` + `return_restock`): sales less
 *    voids and restocked customer returns;
 *  - cost of sales = −value of `sale` + `sale_reversal` (WAC at the sale,
 *    RX-29's perpetual COGS; returns are not netted, like the revenue);
 *  - stock at an instant T = today's on-hand − Σ movements at/after T, and
 *    its value = today's valuation − Σ movement values at/after T.
 */

/** Ledger kinds that bring goods in (receipt layers, "received"). */
export const RECEIPT_KINDS = [
  'receive',
  'transfer_in',
  'production_in',
  'add',
] as const;
/** Ledger kinds whose net is units sold. */
export const SOLD_KINDS = ['sale', 'sale_reversal', 'return_restock'] as const;
/** Ledger kinds whose value is cost of sales. */
export const COGS_KINDS = ['sale', 'sale_reversal'] as const;

const inList = (xs: readonly string[]) =>
  Prisma.join(xs.map((x) => Prisma.sql`${x}`));

export interface StockFactsFilter {
  /** Only stock linked to this catalog item (style). */
  itemId?: string;
  /** Only stock whose style is in this catalog category. */
  categoryId?: string;
  /** Only stock whose style is in this collection (a catalog group). */
  collectionId?: string;
  /** Only stock linked to a catalog style. */
  linkedOnly?: boolean;
}

export interface StockFactsOptions extends StockFactsFilter {
  businessId: string;
  /** Variant axis whose value comes back in `axis_value` (default `size`). */
  axis?: string;
  /** Runs each statement (share the request's `limitConcurrency` runner). */
  run?: <T>(task: () => Promise<T> | T) => Promise<T>;
  /** Movement aggregates over `[start, end)` (omitted: snapshot only). */
  window?: InstantWindow;
  /**
   * Count cost of sales only for orders in this currency (the one revenue
   * is measured in), so a sale left out of revenue leaves its cost out too.
   * Movements without an order always count.
   */
  cogsCurrency?: string;
}

/** One stock item with its catalog dimensions (and window movements). */
export interface StockFact {
  id: string;
  sku: string;
  name: string;
  stockCategory: string;
  baseUnit: string;
  isActive: boolean;
  onHand: Prisma.Decimal;
  avgCost: Prisma.Decimal;
  /** `round(max(onHand, 0) × WAC, 2)`: the stock valuation formula. */
  value: Prisma.Decimal;
  itemId: string | null;
  variantId: string | null;
  styleName: string | null;
  styleCode: string | null;
  categoryId: string | null;
  categoryName: string | null;
  axisValue: string | null;
  variantOrder: number | null;
  /** Window aggregates (zero without a window). */
  qtySinceStart: Prisma.Decimal;
  qtySinceEnd: Prisma.Decimal;
  valueSinceStart: Prisma.Decimal;
  valueSinceEnd: Prisma.Decimal;
  received: Prisma.Decimal;
  sold: Prisma.Decimal;
  cogs: Prisma.Decimal;
}

const D = (v: Prisma.Decimal.Value | null | undefined) =>
  new Prisma.Decimal(v ?? 0);

/** Raw rows of the stock-facts statements (joined in `joinStockFacts`). */
export interface StockItemRow {
  id: string;
  sku: string;
  name: string;
  category: string;
  base_unit: string;
  is_active: boolean;
  stock_base: string;
  avg_cost_base: string;
  /** `round(greatest(stock_base, 0) * avg_cost_base, 2)`. */
  value: string;
}
export interface LinkCandidateRow {
  recipe_id: string;
  item_id: string;
  variant_id: string | null;
  inventory_item_id: string;
}
export interface ScopeStyleRow {
  catalog_id: string;
  id: string;
  name: string;
  style_code: string | null;
  category_id: string;
  category_name: string | null;
}
export interface ScopeVariantRow {
  catalog_id: string;
  id: string;
  item_id: string;
  sort_order: number;
}
export interface VariantValueRow {
  catalog_id: string;
  variant_id: string;
  value: string;
}
export interface MovementRow {
  inventory_item_id: string;
  q_start: string | null;
  q_end: string | null;
  v_start: string | null;
  v_end: string | null;
  received: string | null;
  sold: string | null;
  cogs: string | null;
}

/**
 * Join the stock-facts rows (pure, unit-tested): each stock item gets its
 * catalog style and variant by the CAT-9 link rule (a single-line variant
 * option recipe whose variant belongs to the style, or a single-line base
 * recipe of a style without variants; several links → the first by item,
 * variant, recipe id), its axis value and the window movements; then the
 * filters apply. Unlinked items keep null dimensions.
 */
export function joinStockFacts(
  rows: StockFactRows,
  f: StockFactsFilter = {},
): StockFact[] {
  const linkOf = stockLinks(rows);
  const values = new Map(
    rows.values.map((v) => [catalogKey(v.catalog_id, v.variant_id), v.value]),
  );
  const moves = new Map(rows.moves.map((m) => [m.inventory_item_id, m]));
  const out: StockFact[] = [];
  for (const i of rows.items) {
    const k = linkOf.get(i.id);
    if (!keepsStockFact(k, f, rows.collection)) continue;
    out.push({
      ...stockItemFact(i),
      ...stockDimensions(k, values),
      ...stockMovements(moves.get(i.id)),
    });
  }
  return out;
}

/** The stock-facts rows `joinStockFacts` joins. */
export interface StockFactRows {
  items: readonly StockItemRow[];
  links: readonly LinkCandidateRow[];
  styles: readonly ScopeStyleRow[];
  variants: readonly ScopeVariantRow[];
  values: readonly VariantValueRow[];
  moves: readonly MovementRow[];
  /** Style keys `catalogId|itemId` in the collection, when filtering by one. */
  collection?: ReadonlySet<string> | null;
}

/** A stock item's catalog owner: its style and (when it has one) variant. */
interface StockLink {
  style: ScopeStyleRow;
  variant: ScopeVariantRow | null;
}

const catalogKey = (catalogId: string, id: string) => `${catalogId}|${id}`;

/** Link candidates in owner order: stock item, then (item, variant, recipe). */
function sortLinks(links: readonly LinkCandidateRow[]): LinkCandidateRow[] {
  return [...links].sort(
    (a, b) =>
      cmp(a.inventory_item_id, b.inventory_item_id) ||
      cmp(a.item_id, b.item_id) ||
      cmp(a.variant_id ?? '', b.variant_id ?? '') ||
      cmp(a.recipe_id, b.recipe_id),
  );
}

/**
 * The CAT-9 owner a link candidate stands for, or null when it isn't a stock
 * link: a variant recipe must name a variant of that style, and a base
 * recipe only counts for a style without variants.
 */
function linkTarget(
  l: LinkCandidateRow,
  style: ScopeStyleRow,
  variants: ReadonlyMap<string, ScopeVariantRow>,
  styleHasVariants: ReadonlySet<string>,
): StockLink | null {
  if (!l.variant_id) {
    const hasVariants = styleHasVariants.has(
      catalogKey(style.catalog_id, style.id),
    );
    return hasVariants ? null : { style, variant: null };
  }
  const v = variants.get(catalogKey(style.catalog_id, l.variant_id));
  return v && v.item_id === style.id ? { style, variant: v } : null;
}

/** Each stock item's first CAT-9 owner (see `joinStockFacts`). */
function stockLinks(rows: StockFactRows): Map<string, StockLink> {
  const styleById = new Map<string, ScopeStyleRow>();
  for (const s of rows.styles) if (!styleById.has(s.id)) styleById.set(s.id, s);
  const variants = new Map(
    rows.variants.map((v) => [catalogKey(v.catalog_id, v.id), v]),
  );
  const styleHasVariants = new Set(
    rows.variants.map((v) => catalogKey(v.catalog_id, v.item_id)),
  );
  const linkOf = new Map<string, StockLink>();
  for (const l of sortLinks(rows.links)) {
    const style = styleById.get(l.item_id);
    if (linkOf.has(l.inventory_item_id) || !style) continue;
    const target = linkTarget(l, style, variants, styleHasVariants);
    if (target) linkOf.set(l.inventory_item_id, target);
  }
  return linkOf;
}

/** Whether the owner's style is in the collection (always, without one). */
function inCollection(
  style: ScopeStyleRow,
  collection: ReadonlySet<string> | null | undefined,
): boolean {
  return !collection || collection.has(catalogKey(style.catalog_id, style.id));
}

/** Whether a stock item with this owner passes the filters. */
function keepsStockFact(
  k: StockLink | undefined,
  f: StockFactsFilter,
  collection: ReadonlySet<string> | null | undefined,
): boolean {
  if (!k) return !f.linkedOnly && !f.itemId && !f.categoryId && !collection;
  return matchesStyle(k.style, f) && inCollection(k.style, collection);
}

/** Whether a linked style passes the style and category filters. */
function matchesStyle(style: ScopeStyleRow, f: StockFactsFilter): boolean {
  if (f.itemId && style.id !== f.itemId) return false;
  return !f.categoryId || style.category_id === f.categoryId;
}

/** A stock item row's own fields, before its dimensions and movements. */
function stockItemFact(i: StockItemRow) {
  return {
    id: i.id,
    sku: i.sku,
    name: i.name,
    stockCategory: i.category,
    baseUnit: i.base_unit,
    isActive: i.is_active,
    onHand: D(i.stock_base),
    avgCost: D(i.avg_cost_base),
    value: D(i.value),
  };
}

/** The catalog dimensions of a stock item's owner (all null when unlinked). */
function stockDimensions(
  k: StockLink | undefined,
  values: ReadonlyMap<string, string>,
) {
  if (!k) return { ...NO_STYLE, ...NO_VARIANT };
  const { style } = k;
  return {
    itemId: style.id,
    styleName: style.name,
    styleCode: style.style_code,
    categoryId: style.category_id,
    categoryName: style.category_name,
    ...variantDimensions(k.variant, values),
  };
}

const NO_STYLE = {
  itemId: null,
  styleName: null,
  styleCode: null,
  categoryId: null,
  categoryName: null,
};
const NO_VARIANT = { variantId: null, axisValue: null, variantOrder: null };

/** A linked variant's id, axis value and order (all null for a base link). */
function variantDimensions(
  v: ScopeVariantRow | null,
  values: ReadonlyMap<string, string>,
) {
  if (!v) return NO_VARIANT;
  const axis = values.get(catalogKey(v.catalog_id, v.id));
  return {
    variantId: v.id,
    axisValue: axis?.trim() || null,
    variantOrder: Number(v.sort_order),
  };
}

/** A stock item's window movements (zero without a window or movements). */
function stockMovements(m: MovementRow | undefined) {
  return {
    qtySinceStart: D(m?.q_start),
    qtySinceEnd: D(m?.q_end),
    valueSinceStart: D(m?.v_start),
    valueSinceEnd: D(m?.v_end),
    received: D(m?.received),
    sold: D(m?.sold),
    cogs: D(m?.cogs),
  };
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Per stock item: dimensions, valuation and (with a window) movements.
 * Five or six plain statements (stock items, link candidates, styles,
 * variants, axis values, movements; collection members when filtered),
 * joined in memory by `joinStockFacts`: at 20k variants a single statement
 * planned nested loops over its CTEs (~1.4 s); these are index or hash
 * scans each.
 */
export async function stockFacts(
  prisma: ReportingClient,
  o: StockFactsOptions,
): Promise<StockFact[]> {
  const biz = o.businessId;
  const scoped = (stmt: Prisma.Sql) => withCatalogScope(biz, stmt);
  const run = o.run ?? limitConcurrency(dbFanoutLimit());
  const query =
    <T>(sql: Prisma.Sql) =>
    () =>
      prisma.$queryRaw<T>(sql);
  const [items, links, styles, variants, values, moves, collection] =
    await Promise.all([
      run(query<StockItemRow[]>(stockItemsSql(biz))),
      run(query<LinkCandidateRow[]>(linkCandidatesSql(biz))),
      run(query<ScopeStyleRow[]>(scoped(SCOPE_STYLES_SQL))),
      run(query<ScopeVariantRow[]>(scoped(SCOPE_VARIANTS_SQL))),
      run(query<VariantValueRow[]>(scoped(variantValuesSql(o.axis ?? 'size')))),
      o.window
        ? run(query<MovementRow[]>(movementsSql(biz, o.window, o.cogsCurrency)))
        : Promise.resolve([] as MovementRow[]),
      o.collectionId
        ? run(query<CollectionRow[]>(scoped(collectionSql(o.collectionId))))
        : Promise.resolve<CollectionRow[] | null>(null),
    ]);
  return joinStockFacts(
    {
      items,
      links,
      styles,
      variants,
      values,
      moves,
      collection: collection
        ? new Set(collection.map((c) => catalogKey(c.catalog_id, c.item_id)))
        : null,
    },
    o,
  );
}

interface CollectionRow {
  catalog_id: string;
  item_id: string;
}

const stockItemsSql = (biz: string) => Prisma.sql`
          SELECT i.id, i.sku, i.name, i.category, i.base_unit, i.is_active,
                 i.stock_base::text AS stock_base, i.avg_cost_base::text AS avg_cost_base,
                 round(greatest(i.stock_base, 0) * i.avg_cost_base, 2)::text AS value
            FROM inventory_items i
           WHERE i.business_id = ${biz}`;

const linkCandidatesSql = (biz: string) => Prisma.sql`
          SELECT r.id AS recipe_id, r.menu_item_id AS item_id, r.option_id AS variant_id,
                 MIN(rl.inventory_item_id) AS inventory_item_id
            FROM recipes r
            JOIN recipe_lines rl ON rl.recipe_id = r.id AND rl.business_id = r.business_id
           WHERE r.business_id = ${biz}
             AND r.menu_item_id IS NOT NULL
             AND ((r.owner_type = 'catalog_option' AND r.option_id IS NOT NULL)
               OR (r.owner_type = 'catalog_item' AND r.option_id IS NULL))
           GROUP BY r.id, r.menu_item_id, r.option_id
          HAVING COUNT(DISTINCT rl.inventory_item_id) = 1`;

const SCOPE_STYLES_SQL = Prisma.sql`
          SELECT ci.catalog_id, ci.id, ci.name, ci.style_code, ci.category_id,
                 cc.name AS category_name
            FROM catalog_items ci
            JOIN catalog_scope s ON s.id = ci.catalog_id
            LEFT JOIN catalog_categories cc
              ON cc.catalog_id = ci.catalog_id AND cc.id = ci.category_id
           ORDER BY ci.catalog_id, ci.id`;

const SCOPE_VARIANTS_SQL = Prisma.sql`
          SELECT v.catalog_id, v.id, v.item_id, v.sort_order
            FROM catalog_variants v
            JOIN catalog_scope s ON s.id = v.catalog_id`;

const variantValuesSql = (axis: string) => Prisma.sql`
          SELECT vv.catalog_id, vv.variant_id, vv.value
            FROM catalog_variant_values vv
            JOIN catalog_scope s ON s.id = vv.catalog_id
           WHERE vv.axis_key = ${axis}`;

const collectionSql = (collectionId: string) => Prisma.sql`
              SELECT g.catalog_id, g.item_id
                FROM catalog_group_items g
                JOIN catalog_scope s ON s.id = g.catalog_id
               WHERE g.group_id = ${collectionId}`;

/** Cost of sales only in `cogsCurrency` (movements without an order always count). */
const cogsCurrencySql = (cogsCurrency: string | undefined) =>
  cogsCurrency
    ? Prisma.sql`AND (o.currency IS NULL OR o.currency = ${cogsCurrency})`
    : Prisma.empty;

const movementsSql = (
  biz: string,
  w: InstantWindow,
  cogsCurrency: string | undefined,
) => Prisma.sql`
          SELECT t.inventory_item_id,
                 SUM(t.qty_base)::text AS q_start,
                 (SUM(t.qty_base) FILTER (WHERE t.performed_at >= ${w.end}))::text AS q_end,
                 SUM(COALESCE(t.value, 0))::text AS v_start,
                 (SUM(COALESCE(t.value, 0)) FILTER (WHERE t.performed_at >= ${w.end}))::text AS v_end,
                 (SUM(t.qty_base) FILTER (WHERE t.performed_at < ${w.end} AND t.qty_base > 0
                   AND t.kind IN (${inList(RECEIPT_KINDS)})))::text AS received,
                 (-SUM(t.qty_base) FILTER (WHERE t.performed_at < ${w.end}
                   AND t.kind IN (${inList(SOLD_KINDS)})))::text AS sold,
                 (-SUM(COALESCE(t.value, 0)) FILTER (WHERE t.performed_at < ${w.end}
                   AND t.kind IN (${inList(COGS_KINDS)})
                   ${cogsCurrencySql(cogsCurrency)}))::text AS cogs
            FROM stock_transactions t
            LEFT JOIN orders o
              ON o.id = t.order_id AND o.business_id = t.business_id
           WHERE t.business_id = ${biz} AND t.performed_at >= ${w.start}
           GROUP BY t.inventory_item_id`;

// ── Receipt layers (stock ageing) ──────────────────────────────────────

export interface ItemReceiptLayers {
  inventoryItemId: string;
  /** Newest first, only the receipts that still cover today's on-hand. */
  layers: Array<{ day: string; qty: string }>;
}

/**
 * For every stock item with stock on hand, its incoming receipts (newest
 * first, `RECEIPT_KINDS`) that today's on-hand still reaches under FIFO:
 * a receipt is kept while the units received after it are fewer than the
 * on-hand. Days are the outlet's business calendar (`timeZone`).
 */
export async function receiptLayers(
  prisma: ReportingClient,
  businessId: string,
  timeZone: string,
): Promise<ItemReceiptLayers[]> {
  const rows = await prisma.$queryRaw<
    Array<{ id: string; layers: Array<[string, string]> | null }>
  >(Prisma.sql`
    WITH held AS (
      SELECT i.id, i.stock_base FROM inventory_items i
       WHERE i.business_id = ${businessId} AND i.stock_base > 0
    ),
    rc AS (
      SELECT t.inventory_item_id AS id, h.stock_base,
             ((t.performed_at AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone})::date AS day,
             t.qty_base,
             SUM(t.qty_base) OVER (PARTITION BY t.inventory_item_id
               ORDER BY t.performed_at DESC, t.id DESC) AS cum,
             ROW_NUMBER() OVER (PARTITION BY t.inventory_item_id
               ORDER BY t.performed_at DESC, t.id DESC) AS rn
        FROM stock_transactions t
        JOIN held h ON h.id = t.inventory_item_id
       WHERE t.business_id = ${businessId}
         AND t.kind IN (${inList(RECEIPT_KINDS)})
         AND t.qty_base > 0
    )
    SELECT id, json_agg(json_build_array(day::text, qty_base::text) ORDER BY rn) AS layers
      FROM rc
     WHERE cum - qty_base < stock_base
     GROUP BY id`);
  return rows.map((r) => ({
    inventoryItemId: r.id,
    layers: (r.layers ?? []).map(([day, qty]) => ({ day, qty })),
  }));
}

// ── Sales lines by style and variant ───────────────────────────────────

export interface RetailSalesRow {
  currency: string;
  /** The style key (catalog item id, or `name:<name>`). */
  key: string;
  variantId: string | null;
  /** The latest item name sold (without a variant suffix) and its category id. */
  name: string | null;
  categoryId: string | null;
  quantity: Prisma.Decimal;
  /** Σ line value − line discounts (excl. tax, before order discounts). */
  net: Prisma.Decimal;
}

/**
 * Sales per (currency, style, variant) on the one definition of item sales
 * (`itemLinesSql`, RX-33 dimensions: rolled days where they carry variants,
 * the rest live), in every currency.
 */
export async function salesByStyleVariant(
  prisma: ReportingClient,
  r: SalesDimensionRange,
): Promise<{ rows: RetailSalesRow[]; rolledDays: number }> {
  const { query, rolledDays } = await dimensionLines(prisma, r);
  const raw = await prisma.$queryRaw<
    Array<{
      currency: string;
      key: string;
      variant: string;
      name: string | null;
      category_id: string | null;
      quantity: string;
      net: string;
    }>
  >(Prisma.sql`
    WITH lines AS (${itemLinesSql(query)})
    SELECT currency, key, COALESCE(variant_id, '') AS variant,
           (array_agg(${ITEM_BASE_NAME_SQL} ORDER BY ts DESC))[1] AS name,
           (array_agg(category_id ORDER BY ts DESC) FILTER (WHERE category_id IS NOT NULL))[1] AS category_id,
           SUM(quantity)::text AS quantity,
           (SUM(value) - SUM(line_discount))::text AS net
      FROM lines
     WHERE key IS NOT NULL
     GROUP BY 1, 2, 3`);
  return {
    rolledDays,
    rows: raw.map((x) => ({
      currency: x.currency,
      key: x.key,
      variantId: x.variant || null,
      name: x.name?.trim() || null,
      categoryId: x.category_id,
      quantity: D(x.quantity),
      net: D(x.net),
    })),
  };
}

// ── Variant axis values ────────────────────────────────────────────────

export interface VariantAxisValue {
  variantId: string;
  itemId: string;
  categoryId: string;
  value: string | null;
  order: number;
}

/**
 * The `axis` value of every variant of the styles in scope (optionally one
 * style or one category): the size curve's size of each sold variant, also
 * for variants that have no stock item of their own.
 */
export async function variantAxisValues(
  prisma: ReportingClient,
  businessId: string,
  axis: string,
  f: { itemId?: string; categoryId?: string },
): Promise<VariantAxisValue[]> {
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      item_id: string;
      category_id: string;
      value: string | null;
      sort_order: number;
    }>
  >(
    withCatalogScope(
      businessId,
      Prisma.sql`
      SELECT v.id, v.item_id, i.category_id, vv.value, v.sort_order
        FROM catalog_variants v
        JOIN catalog_scope s ON s.id = v.catalog_id
        JOIN catalog_items i ON i.catalog_id = v.catalog_id AND i.id = v.item_id
        LEFT JOIN catalog_variant_values vv
          ON vv.catalog_id = v.catalog_id AND vv.variant_id = v.id AND vv.axis_key = ${axis}
       WHERE TRUE
         ${f.itemId ? Prisma.sql`AND v.item_id = ${f.itemId}` : Prisma.empty}
         ${f.categoryId ? Prisma.sql`AND i.category_id = ${f.categoryId}` : Prisma.empty}`,
    ),
  );
  return rows.map((r) => ({
    variantId: r.id,
    itemId: r.item_id,
    categoryId: r.category_id,
    value: r.value?.trim() || null,
    order: Number(r.sort_order),
  }));
}

// ── Filter options ─────────────────────────────────────────────────────

export interface RetailOptions {
  categories: Array<{ id: string; name: string }>;
  collections: Array<{ id: string; name: string }>;
  /** Live styles with variants on `axis` (the size curve picker). */
  styles: Array<{
    id: string;
    name: string;
    styleCode: string | null;
    categoryId: string;
  }>;
}

/** Categories, collections (catalog groups) and sized styles in scope. */
export async function retailOptions(
  prisma: ReportingClient,
  businessId: string,
  axis = 'size',
): Promise<RetailOptions> {
  const rows = await prisma.$queryRaw<
    Array<{
      kind: string;
      id: string;
      name: string;
      style_code: string | null;
      category_id: string | null;
    }>
  >(
    withCatalogScope(
      businessId,
      Prisma.sql`
      SELECT * FROM (
        SELECT 'category' AS kind, c.id, c.name, NULL::text AS style_code,
               NULL::text AS category_id, c.sort_order AS ord
          FROM catalog_categories c JOIN catalog_scope s ON s.id = c.catalog_id
         WHERE c.is_active
        UNION ALL
        SELECT 'collection', g.id, g.name, NULL, NULL, g.sort_order
          FROM catalog_groups g JOIN catalog_scope s ON s.id = g.catalog_id
         WHERE g.is_active
        UNION ALL
        SELECT 'style', i.id, i.name, i.style_code, i.category_id, 0
          FROM catalog_items i JOIN catalog_scope s ON s.id = i.catalog_id
         WHERE i.archived_at IS NULL
           AND EXISTS (SELECT 1 FROM catalog_item_axes a
                        WHERE a.catalog_id = i.catalog_id AND a.item_id = i.id
                          AND a.key = ${axis})
      ) x
      ORDER BY kind, ord, name, id
      LIMIT 3000`,
    ),
  );
  const out: RetailOptions = { categories: [], collections: [], styles: [] };
  for (const r of rows) {
    if (r.kind === 'category') out.categories.push({ id: r.id, name: r.name });
    else if (r.kind === 'collection')
      out.collections.push({ id: r.id, name: r.name });
    else
      out.styles.push({
        id: r.id,
        name: r.name,
        styleCode: r.style_code,
        categoryId: r.category_id ?? '',
      });
  }
  return out;
}

// ── Books parity ───────────────────────────────────────────────────────

/** A stock item whose valuation and ledger value differ by this much has stock with no movement behind it. */
export const OFF_LEDGER_THRESHOLD = 1;

export interface StockBooksFigures {
  /** Σ stock ledger movement values (the perpetual stock value). */
  stockLedger: Prisma.Decimal;
  /** Books "Stock in hand" (`inventory`) balance through `asOf`; null without books. */
  books: Prisma.Decimal | null;
  /** Accounting documents not yet projected into the books. */
  pendingDocuments: number;
  /**
   * Stock items whose valuation differs from their own movements' value by
   * `OFF_LEDGER_THRESHOLD` or more (stock typed in or imported without a
   * movement, or a negative balance valued at 0), and Σ (valuation − ledger)
   * over them: the part of the valuation/ledger gap that isn't rounding.
   */
  offLedgerItems: number;
  offLedgerDifference: Prisma.Decimal;
}

/**
 * What the valuation is checked against (RX-29): Σ stock ledger values, and
 * the books' Stock in hand balance in the business currency through `asOf`
 * (a business-calendar date), how many accounting documents still wait for
 * the projector (a gap they explain), and the stock items whose valuation
 * has no movements behind it.
 */
export async function stockBooksFigures(
  prisma: ReportingClient,
  businessId: string,
  currency: string,
  asOf: string,
): Promise<StockBooksFigures> {
  const [r] = await prisma.$queryRaw<
    Array<{
      ledger: string | null;
      books: string | null;
      has_books: boolean;
      pending: number;
      off_items: number;
      off_value: string | null;
    }>
  >(Prisma.sql`
    WITH led AS (
      SELECT t.inventory_item_id, SUM(COALESCE(t.value, 0)) AS v
        FROM stock_transactions t
       WHERE t.business_id = ${businessId}
       GROUP BY t.inventory_item_id
    ),
    item AS (
      SELECT round(greatest(i.stock_base, 0) * i.avg_cost_base, 2) - COALESCE(l.v, 0) AS diff
        FROM inventory_items i
        LEFT JOIN led l ON l.inventory_item_id = i.id
       WHERE i.business_id = ${businessId}
    )
    SELECT
      (SELECT COALESCE(SUM(v), 0) FROM led)::text AS ledger,
      (SELECT COALESCE(SUM(l.debit - l.credit), 0)
         FROM journal_lines l
         JOIN journal_entries e ON e.id = l.entry_id AND e.business_id = ${businessId}
         JOIN ledger_accounts a ON a.id = l.account_id AND a.business_id = ${businessId}
        WHERE l.business_id = ${businessId} AND a.code = 'inventory'
          AND e.currency = ${currency} AND e.entry_date <= ${asOf}::date)::text AS books,
      EXISTS (SELECT 1 FROM ledger_accounts a
               WHERE a.business_id = ${businessId} AND a.code = 'inventory') AS has_books,
      (SELECT COUNT(*) FROM accounting_outbox o
        WHERE o.business_id = ${businessId} AND o.projected_at IS NULL)::int AS pending,
      (SELECT COUNT(*) FROM item WHERE abs(diff) >= ${OFF_LEDGER_THRESHOLD})::int AS off_items,
      (SELECT COALESCE(SUM(diff), 0) FROM item
        WHERE abs(diff) >= ${OFF_LEDGER_THRESHOLD})::text AS off_value`);
  return {
    stockLedger: D(r?.ledger),
    books: r?.has_books ? D(r.books) : null,
    pendingDocuments: Number(r?.pending ?? 0),
    offLedgerItems: Number(r?.off_items ?? 0),
    offLedgerDifference: D(r?.off_value),
  };
}
