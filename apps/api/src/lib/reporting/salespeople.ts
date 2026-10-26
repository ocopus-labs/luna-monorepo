import { Prisma } from '@prisma/client';
import { itemLinesSql, type ItemQuery } from './orders';
import { rollupPlan, type RollupRange } from './rollup';
import { money, type ReportingClient } from './sales';
import type { InstantWindow } from './sql';

/**
 * RX-33 retail rollup dimensions: sales by salesperson and by variant.
 *
 * Lines are exactly the top-items lines (`itemLinesSql`: non-cancelled lines
 * of the range's invoices, adopted items folded into the brand item), in
 * **every currency** (one bucket per currency, never added across), with
 * closed days read from `sales_daily_items` only when they were recomputed
 * with the variant and salesperson dimensions (`rollupPlan` `dimensions`)
 * and every other day live. So the figures are the same whether a day was
 * rolled up or not, and Σ over salespeople = Σ over items = item sales.
 *
 * Per row: units, gross line value (`totalPrice`, before any discount,
 * excl. tax), line-level discounts (RX-20 line discount + RX-21 scheme
 * shares) and the net line value (gross − line discounts; the order
 * discount, tax and refunds are not apportioned to lines here).
 */

export interface SalesDimensionRange extends RollupRange {
  /** The range's instant window (`[start, end)` on the business clock). */
  window: InstantWindow;
}

/** Plan the range with the RX-33 dimensions and build its line query. */
export async function dimensionLines(
  prisma: ReportingClient,
  r: SalesDimensionRange,
): Promise<{ query: ItemQuery; rolledDays: number }> {
  const plan = await rollupPlan(prisma, { ...r, dimensions: true });
  const query: ItemQuery = plan.rolled.length
    ? {
        businessId: r.businessId,
        currency: '',
        allCurrencies: true,
        liveWindows: plan.live,
        rolled: plan.rolled,
      }
    : {
        businessId: r.businessId,
        currency: '',
        allCurrencies: true,
        window: r.window,
      };
  return { query, rolledDays: plan.rolled.length };
}

export interface SalespersonSalesRow {
  currency: string;
  /** The salesperson's user id, or null for lines with none. */
  staffId: string | null;
  quantity: number;
  grossValue: number;
  lineDiscounts: number;
  netValue: number;
  /** Distinct items (styles) sold. */
  items: number;
}

interface RawSalesperson {
  currency: string;
  staff: string;
  quantity: string;
  gross: string;
  discount: string;
  items: number;
}

/** Sales per (currency, salesperson) over the range. */
export async function salesBySalesperson(
  prisma: ReportingClient,
  r: SalesDimensionRange,
): Promise<{ rows: SalespersonSalesRow[]; rolledDays: number }> {
  const { query, rolledDays } = await dimensionLines(prisma, r);
  const raw = await prisma.$queryRaw<RawSalesperson[]>(Prisma.sql`
    WITH lines AS (${itemLinesSql(query)})
    SELECT currency, COALESCE(sales_staff_id, '') AS staff,
           SUM(quantity)::text AS quantity,
           SUM(value)::text AS gross,
           SUM(line_discount)::text AS discount,
           COUNT(DISTINCT key)::int AS items
    FROM lines
    WHERE key IS NOT NULL
    GROUP BY 1, 2
    ORDER BY 1 ASC, SUM(value) - SUM(line_discount) DESC, 2 ASC`);
  return {
    rolledDays,
    rows: raw.map((x) => {
      const gross = new Prisma.Decimal(x.gross ?? '0');
      const discount = new Prisma.Decimal(x.discount ?? '0');
      return {
        currency: x.currency,
        staffId: x.staff || null,
        quantity: Number(x.quantity),
        grossValue: money(gross),
        lineDiscounts: money(discount),
        // Rounded once from the raw sums, so net = gross − discounts holds
        // to the paisa on every row.
        netValue: money(gross.minus(discount)),
        items: Number(x.items),
      };
    }),
  };
}

export interface VariantSalesRow {
  currency: string;
  /** The item (style) key: `menuItemId`, or `name:<name>`. */
  itemKey: string;
  menuItemId: string | null;
  itemName: string | null;
  /** The variant id, or null for lines without one. */
  variantId: string | null;
  /** The latest label and SKU the variant was sold under. */
  variantLabel: string | null;
  sku: string | null;
  quantity: number;
  grossValue: number;
  lineDiscounts: number;
  netValue: number;
}

export interface VariantSalesFilter {
  /** A salesperson's user id; `''` = lines with no salesperson. */
  staffId?: string;
  /** One item (style) key. */
  itemKey?: string;
  limit: number;
}

interface RawVariant {
  currency: string;
  key: string;
  menu_item_id: string | null;
  name: string | null;
  variant: string;
  label: string | null;
  sku: string | null;
  quantity: string;
  gross: string;
  discount: string;
  n: number;
}

/**
 * Sales per (currency, item, variant) over the range, best sellers first by
 * net value, optionally for one salesperson and/or one item; `limit` rows
 * per currency. `total` is the number of rows per currency before the limit.
 */
export async function salesByVariant(
  prisma: ReportingClient,
  r: SalesDimensionRange,
  f: VariantSalesFilter,
): Promise<{
  rows: VariantSalesRow[];
  totals: Map<string, number>;
  rolledDays: number;
}> {
  const { query, rolledDays } = await dimensionLines(prisma, r);
  const filters: Prisma.Sql[] = [Prisma.sql`key IS NOT NULL`];
  if (f.staffId !== undefined) {
    filters.push(Prisma.sql`COALESCE(sales_staff_id, '') = ${f.staffId}`);
  }
  if (f.itemKey !== undefined) filters.push(Prisma.sql`key = ${f.itemKey}`);
  const limit = Math.max(1, Math.min(f.limit, 500));
  const raw = await prisma.$queryRaw<RawVariant[]>(Prisma.sql`
    WITH lines AS (${itemLinesSql(query)}),
    grouped AS (
      SELECT currency, key, COALESCE(variant_id, '') AS variant,
             (array_agg(menu_item_id ORDER BY ts DESC))[1] AS menu_item_id,
             (array_agg(name ORDER BY ts DESC))[1] AS name,
             (array_agg(variant_label ORDER BY ts DESC) FILTER (WHERE variant_label IS NOT NULL))[1] AS label,
             (array_agg(sku ORDER BY ts DESC) FILTER (WHERE sku IS NOT NULL))[1] AS sku,
             SUM(quantity) AS quantity, SUM(value) AS gross,
             SUM(line_discount) AS discount
      FROM lines
      WHERE ${Prisma.join(filters, ' AND ')}
      GROUP BY currency, key, COALESCE(variant_id, '')
    ),
    ranked AS (
      SELECT g.*,
             ROW_NUMBER() OVER (PARTITION BY currency
               ORDER BY gross - discount DESC, quantity DESC, key ASC, variant ASC) AS rn,
             COUNT(*) OVER (PARTITION BY currency) AS n
      FROM grouped g
    )
    SELECT currency, key, menu_item_id, name, variant, label, sku,
           quantity::text AS quantity, gross::text AS gross,
           discount::text AS discount, n::int AS n
    FROM ranked WHERE rn <= ${limit}
    ORDER BY currency ASC, rn ASC`);
  const totals = new Map<string, number>();
  for (const x of raw) totals.set(x.currency, Number(x.n));
  return {
    rolledDays,
    totals,
    rows: raw.map((x) => {
      const gross = new Prisma.Decimal(x.gross ?? '0');
      const discount = new Prisma.Decimal(x.discount ?? '0');
      return {
        currency: x.currency,
        itemKey: x.key,
        menuItemId: x.menu_item_id,
        itemName: x.name?.trim() || null,
        variantId: x.variant || null,
        variantLabel: x.label?.trim() || null,
        sku: x.sku?.trim() || null,
        quantity: Number(x.quantity),
        grossValue: money(gross),
        lineDiscounts: money(discount),
        netValue: money(gross.minus(discount)),
      };
    }),
  };
}

export interface CommissionSum {
  currency: string;
  /** The member's user id (commission rows key the `business_users` row). */
  userId: string;
  earned: number;
  /** Reversals written by returns (a positive figure: what came back). */
  reversed: number;
  net: number;
  lines: number;
}

interface RawCommission {
  currency: string;
  user_id: string;
  earned: string;
  reversed: string;
  lines: number;
}

/**
 * Commission for the same date range, per (currency, salesperson), on the
 * payroll clock (RX-20): earnings by `earned_at` (when the order was
 * placed) and the reversals returns wrote in the range (negative rows
 * dated at the return), so a pay period nets what came back in it. Sales
 * are bucketed by invoice time and are not net of returns, so an order
 * placed before midnight and invoiced after can show its sales and its
 * commission on adjacent days. Keyed by the member's user id (the id sales
 * lines carry); tenant-scoped on both tables.
 */
export async function commissionBySalesperson(
  prisma: ReportingClient,
  businessId: string,
  w: InstantWindow,
): Promise<CommissionSum[]> {
  const raw = await prisma.$queryRaw<RawCommission[]>(Prisma.sql`
    SELECT c.currency, bu.user_id,
           COALESCE(SUM(c.amount) FILTER (WHERE c.sales_return_id IS NULL), 0)::text AS earned,
           COALESCE(-SUM(c.amount) FILTER (WHERE c.sales_return_id IS NOT NULL), 0)::text AS reversed,
           COUNT(*) FILTER (WHERE c.sales_return_id IS NULL)::int AS lines
    FROM staff_commissions c
    JOIN business_users bu ON bu.id = c.business_user_id AND bu.business_id = c.business_id
    WHERE c.business_id = ${businessId}
      AND c.earned_at >= ${w.start} AND c.earned_at < ${w.end}
    GROUP BY 1, 2
    ORDER BY 1, 2`);
  return raw.map((x) => {
    const earned = new Prisma.Decimal(x.earned ?? '0');
    const reversed = new Prisma.Decimal(x.reversed ?? '0');
    return {
      currency: x.currency,
      userId: x.user_id,
      earned: money(earned),
      reversed: money(reversed),
      net: money(earned.minus(reversed)),
      lines: Number(x.lines),
    };
  });
}
