import { Prisma } from '@prisma/client';
import type { ReportingClient } from './sales';
import { money } from './sales';
import {
  INVOICE_TIME_SQL,
  LIVE_LINE_SQL,
  ORDER_LINES_SQL,
  ORDER_TOTAL_SQL,
  invoiceWindowSql,
  jsonNumeric,
  localHourSql,
  type InstantWindow,
} from './sql';

/**
 * Operational order figures (analytics-brief M10, M16, M17, M19). Counts are
 * every member's; values are money and only reach revenue roles (the
 * callers strip them).
 */

/** Order statuses that are still open (not completed, cancelled or refunded). */
export const OPEN_ORDER_STATUSES = [
  'active',
  'pending_approval',
  'preparing',
  'ready',
  'serving',
] as const;

export interface OrderCounts {
  /** M10: created in the window, not cancelled, not deleted. */
  orders: number;
  /** Of those, still open now. */
  open: number;
  /** Of those, completed (or refunded after completion). */
  completed: number;
  /** M11: cancelled orders created in the window. */
  cancelled: number;
}

/** M10/M11 for one business over `[start, end)` by `createdAt`. */
export async function orderCounts(
  prisma: ReportingClient,
  restaurantId: string,
  w: InstantWindow,
): Promise<OrderCounts> {
  const rows = await prisma.$queryRaw<
    Array<{
      orders: number;
      open: number;
      completed: number;
      cancelled: number;
    }>
  >(Prisma.sql`
    SELECT COUNT(*) FILTER (WHERE o.status <> 'cancelled')::int AS orders,
           COUNT(*) FILTER (WHERE o.status IN (${Prisma.join([...OPEN_ORDER_STATUSES])}))::int AS open,
           COUNT(*) FILTER (WHERE o.status IN ('completed', 'refunded'))::int AS completed,
           COUNT(*) FILTER (WHERE o.status = 'cancelled')::int AS cancelled
    FROM orders o
    WHERE o.restaurant_id = ${restaurantId}
      AND o.deleted_at IS NULL
      AND o.created_at >= ${w.start} AND o.created_at < ${w.end}`);
  const r = rows[0];
  return {
    orders: Number(r?.orders ?? 0),
    open: Number(r?.open ?? 0),
    completed: Number(r?.completed ?? 0),
    cancelled: Number(r?.cancelled ?? 0),
  };
}

export interface HourBucket {
  /** 0–23 on the business's wall clock. */
  hour: number;
  orders: number;
  /** Gross value of those orders in the business currency. */
  value: number;
}

/**
 * M19: orders placed per hour of day (D6, "by time ordered"), cancelled and
 * deleted excluded, all 24 hours present. Value is the orders' gross total in
 * `currency` (an order in another currency is counted, never valued).
 */
export async function placedOrdersByHour(
  prisma: ReportingClient,
  q: {
    restaurantId: string;
    currency: string;
    timeZone: string;
    window: InstantWindow;
  },
): Promise<HourBucket[]> {
  const rows = await prisma.$queryRaw<
    Array<{ hour: number; orders: number; value: string | null }>
  >(Prisma.sql`
    SELECT ${localHourSql(Prisma.sql`o.created_at`, q.timeZone)} AS hour,
           COUNT(*)::int AS orders,
           COALESCE(SUM(${ORDER_TOTAL_SQL}) FILTER (WHERE o.currency = ${q.currency}), 0)::text AS value
    FROM orders o
    WHERE o.restaurant_id = ${q.restaurantId}
      AND o.deleted_at IS NULL
      AND o.status <> 'cancelled'
      AND o.created_at >= ${q.window.start} AND o.created_at < ${q.window.end}
    GROUP BY 1`);
  const byHour = new Map(rows.map((r) => [Number(r.hour), r]));
  return Array.from({ length: 24 }, (_, hour) => {
    const r = byHour.get(hour);
    return { hour, orders: Number(r?.orders ?? 0), value: money(r?.value) };
  });
}

/**
 * Where item lines come from: one live window, or (the rollup, §9) the
 * `sales_daily_items` rows of closed, computed days plus live lines of the
 * remaining windows. Both read the same line definition.
 */
export type ItemQuery = {
  restaurantId: string;
  currency: string;
} & (
  | { window: InstantWindow; rolled?: undefined }
  | {
      window?: undefined;
      /** Live windows (today, dirty or uncomputed days). */
      liveWindows: InstantWindow[];
      /** `YYYY-MM-DD` days read from `sales_daily_items`. */
      rolled: string[];
    }
);

/**
 * Non-cancelled lines of the window's invoices (BE-ANA-05) in the business
 * currency: `key` (`menuItemId`, or `name:<name>`), `menu_item_id`, `name`,
 * `category_id`, `quantity` (a line without a positive quantity counts as
 * 1, as the GST HSN summary counts it), `value` (Σ `totalPrice`, before
 * order discounts and refunds, excl. tax) and `ts` (invoice time).
 */
export function itemLinesSql(q: ItemQuery): Prisma.Sql {
  const qty = jsonNumeric(Prisma.sql`li->'quantity'`);
  const windows = 'liveWindows' in q ? q.liveWindows : [q.window];
  const live = windows.length
    ? Prisma.sql`
      SELECT COALESCE(NULLIF(li->>'menuItemId', ''), 'name:' || COALESCE(li->>'name', '')) AS key,
             NULLIF(li->>'menuItemId', '') AS menu_item_id,
             li->>'name' AS name,
             NULLIF(li->>'categoryId', '') AS category_id,
             CASE WHEN ${qty} > 0 THEN ${qty} ELSE 1 END AS quantity,
             ${jsonNumeric(Prisma.sql`li->'totalPrice'`)} AS value,
             ${INVOICE_TIME_SQL} AS ts
      FROM orders o
      CROSS JOIN LATERAL ${ORDER_LINES_SQL}
      WHERE (${Prisma.join(
        windows.map(
          (w) => Prisma.sql`(${invoiceWindowSql(q.restaurantId, w)})`,
        ),
        ' OR ',
      )})
        AND o.currency = ${q.currency}
        AND ${LIVE_LINE_SQL}`
    : null;
  const rolled = q.rolled?.length
    ? Prisma.sql`
      SELECT d.item_key AS key, d.menu_item_id, d.last_name AS name,
             NULLIF(d.category_key, '') AS category_id,
             d.quantity, d.item_value AS value, d.last_at AS ts
      FROM sales_daily_items d
      WHERE d.restaurant_id = ${q.restaurantId}
        AND d.currency = ${q.currency}
        AND d.business_day IN (${Prisma.join(q.rolled.map((day) => Prisma.sql`${day}::date`))})`
    : null;
  if (live && rolled) return Prisma.sql`${live} UNION ALL ${rolled}`;
  if (rolled) return rolled;
  // No window at all matches nothing (still a well-typed row set).
  return (
    live ??
    Prisma.sql`
      SELECT NULL::text AS key, NULL::text AS menu_item_id, NULL::text AS name,
             NULL::text AS category_id, 0::numeric AS quantity, 0::numeric AS value,
             NULL::timestamp AS ts
      WHERE FALSE`
  );
}

export interface ItemSalesRow {
  /** `menuItemId`, or `name:<name>` for a line without one. */
  key: string;
  menuItemId: string | null;
  /** The latest name the item was sold under. */
  name: string;
  categoryId: string | null;
  /** The item's current photo on the menu, or null (none, or since removed). */
  image: string | null;
  quantity: number;
  /** Σ line `totalPrice`: before order discounts and refunds, excl. tax. */
  value: number;
}

export interface ItemSales {
  items: ItemSalesRow[];
  /** Totals over every item, not only the listed ones. */
  totalQuantity: number;
  totalValue: number;
  /** Items with sales in the window (the listed ones may be fewer). */
  count: number;
}

/**
 * M16: item sales over the window's invoices (business currency), from
 * non-cancelled lines only (BE-ANA-05), grouped by `menuItemId` so a renamed
 * item stays one row (latest name). Quantities are numeric (fractional
 * quantities allowed); a line without a positive quantity counts as 1, as
 * the GST HSN summary counts it.
 */
export async function itemSales(
  prisma: ReportingClient,
  q: ItemQuery & {
    limit: number;
    /** Rank by quantity (default) or by value. */
    orderBy?: 'quantity' | 'value';
  },
): Promise<ItemSales> {
  const rows = await prisma.$queryRaw<
    Array<{
      key: string;
      menu_item_id: string | null;
      name: string | null;
      category_id: string | null;
      image: string | null;
      quantity: string;
      value: string;
      total_quantity: string;
      total_value: string;
      n: number;
    }>
  >(Prisma.sql`
    WITH lines AS (${itemLinesSql(q)}), grouped AS (
      SELECT key,
             (array_agg(menu_item_id ORDER BY ts DESC))[1] AS menu_item_id,
             (array_agg(name ORDER BY ts DESC))[1] AS name,
             (array_agg(category_id ORDER BY ts DESC))[1] AS category_id,
             SUM(quantity) AS quantity,
             SUM(value) AS value
      FROM lines GROUP BY key
    ), images AS (${menuItemImagesSql(q.restaurantId)})
    SELECT g.key, g.menu_item_id, g.name, g.category_id, i.image,
           g.quantity::text AS quantity, g.value::text AS value,
           (SUM(g.quantity) OVER ())::text AS total_quantity,
           (SUM(g.value) OVER ())::text AS total_value,
           (COUNT(*) OVER ())::int AS n
    FROM grouped g
    LEFT JOIN images i ON i.id = g.menu_item_id
    ORDER BY ${q.orderBy === 'value' ? Prisma.sql`g.value DESC, g.quantity DESC` : Prisma.sql`g.quantity DESC, g.value DESC`}, g.key ASC
    LIMIT ${Math.max(1, Math.min(q.limit, 1000))}`);
  const first = rows[0];
  return {
    items: rows.map((r) => ({
      key: r.key,
      menuItemId: r.menu_item_id,
      name: r.name?.trim() || 'Unnamed item',
      categoryId: r.category_id,
      image: r.image?.trim() || null,
      quantity: Number(r.quantity),
      value: money(r.value),
    })),
    totalQuantity: first ? Number(first.total_quantity) : 0,
    totalValue: first ? money(first.total_value) : 0,
    count: first ? Number(first.n) : 0,
  };
}

/**
 * The business's current menu categories, one row per id (`id`, `name`):
 * read from the menu document's `categories` array (`menu_items.categories`
 * holds `{categories, items, …}`), deduplicated so a second menu row or a
 * repeated id can never multiply a sum it is joined to. Tenant-scoped.
 */
export function menuCategoriesSql(restaurantId: string): Prisma.Sql {
  return Prisma.sql`
    SELECT DISTINCT ON (c->>'id') c->>'id' AS id, c->>'name' AS name
    FROM menu_items m
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE
        WHEN jsonb_typeof(m.categories->'categories') = 'array' THEN m.categories->'categories'
        WHEN jsonb_typeof(m.categories) = 'array' THEN m.categories
        ELSE '[]'::jsonb
      END) c
    WHERE m.restaurant_id = ${restaurantId}
      AND c->>'id' IS NOT NULL
    ORDER BY c->>'id', m.updated_at DESC`;
}

/**
 * The business's current menu item photos, one row per item id (`id`,
 * `image`), from the menu document's `items` array; items without a photo
 * are left out. Tenant-scoped, deduplicated like `menuCategoriesSql`.
 */
export function menuItemImagesSql(restaurantId: string): Prisma.Sql {
  return Prisma.sql`
    SELECT DISTINCT ON (it->>'id') it->>'id' AS id, it->>'image' AS image
    FROM menu_items m
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE
        WHEN jsonb_typeof(m.categories->'items') = 'array' THEN m.categories->'items'
        ELSE '[]'::jsonb
      END) it
    WHERE m.restaurant_id = ${restaurantId}
      AND it->>'id' IS NOT NULL
      AND jsonb_typeof(it->'image') = 'string'
      AND it->>'image' <> ''
    ORDER BY it->>'id', m.updated_at DESC`;
}

/** Category id → current name, for labelling rows that carry a stamped id. */
export async function menuCategoryNames(
  prisma: ReportingClient,
  restaurantId: string,
): Promise<Map<string, string>> {
  const rows = await prisma.$queryRaw<
    Array<{ id: string; name: string | null }>
  >(menuCategoriesSql(restaurantId));
  return new Map(
    rows
      .filter((r) => r.name?.trim())
      .map((r) => [r.id, (r.name ?? '').trim()]),
  );
}

export interface CategorySalesRow {
  categoryId: string | null;
  name: string;
  quantity: number;
  value: number;
}

/**
 * M17: M16 grouped by the line's stamped `categoryId`, named from the
 * business's current menu; a category since removed is "Removed category",
 * a line with none "Uncategorised".
 */
export async function categorySales(
  prisma: ReportingClient,
  q: ItemQuery & {
    limit: number;
    /** Rank by value (default) or by quantity. */
    orderBy?: 'quantity' | 'value';
  },
): Promise<{
  categories: CategorySalesRow[];
  /** Over every category, not only the listed ones. */
  totalQuantity: number;
  totalValue: number;
  /** Categories with sales in the window (the listed ones may be fewer). */
  count: number;
}> {
  const rows = await prisma.$queryRaw<
    Array<{
      category_id: string | null;
      name: string | null;
      quantity: string;
      value: string;
      total_quantity: string;
      total_value: string;
      n: number;
    }>
  >(Prisma.sql`
    WITH lines AS (${itemLinesSql(q)}), cats AS (${menuCategoriesSql(q.restaurantId)})
    , grouped AS (
      SELECT l.category_id, MAX(cats.name) AS name,
             SUM(l.quantity) AS quantity, SUM(l.value) AS value
      FROM lines l LEFT JOIN cats ON cats.id = l.category_id
      GROUP BY l.category_id
    )
    SELECT g.category_id, g.name, g.quantity::text AS quantity, g.value::text AS value,
           (SUM(g.quantity) OVER ())::text AS total_quantity,
           (SUM(g.value) OVER ())::text AS total_value,
           (COUNT(*) OVER ())::int AS n
    FROM grouped g
    ORDER BY ${q.orderBy === 'quantity' ? Prisma.sql`g.quantity DESC, g.value DESC` : Prisma.sql`g.value DESC, g.quantity DESC`}, g.category_id ASC NULLS LAST
    LIMIT ${Math.max(1, Math.min(q.limit, 200))}`);
  const first = rows[0];
  return {
    totalQuantity: first ? Number(first.total_quantity) : 0,
    totalValue: first ? money(first.total_value) : 0,
    count: first ? Number(first.n) : 0,
    categories: rows.map((r) => ({
      categoryId: r.category_id,
      name: r.category_id
        ? r.name?.trim() || 'Removed category'
        : 'Uncategorised',
      quantity: Number(r.quantity),
      value: money(r.value),
    })),
  };
}
