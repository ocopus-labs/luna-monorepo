import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { canSeeRevenue } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { CatalogReader, withCatalogScope } from 'src/modules/catalog';
import {
  formatDateOnlyInTz,
  isValidTimeZone,
} from 'src/lib/common/utils/date.util';
import {
  dimensionLines,
  itemLinesSql,
  resolveAnalyticsRange,
} from 'src/lib/reporting';
import type { ItemSalesResponseDto, ItemStockSummaryDto } from './dto';

/** One item's aggregate row from the stock-summary statement. */
export interface StockSummaryRow {
  item_id: string;
  variants: number;
  linked: number;
  sold_out: number;
  /** Σ sellable quantity (the till's portions), decimal text. */
  on_hand: string;
}

export function toStockSummary(row: StockSummaryRow): ItemStockSummaryDto {
  return {
    menuItemId: row.item_id,
    variants: row.variants,
    linked: row.linked,
    onHand: new Prisma.Decimal(row.on_hand).toFixed(3),
    soldOut: row.sold_out,
  };
}

interface SalesRow {
  currency: string | null;
  variant: string;
  quantity: string;
  net: string;
}

/** A quantity as a decimal string: whole pieces as "3", a weighed line as "2.25". */
function quantityString(q: Prisma.Decimal): string {
  return q.toDecimalPlaces(3).toString();
}

/** Fold the per currency × variant rows of one item's sales. */
export function foldSales(
  rows: readonly SalesRow[],
  seesMoney: boolean,
): Pick<ItemSalesResponseDto, 'quantity' | 'variants' | 'currencies'> {
  const variants = new Map<string, Prisma.Decimal>();
  const currencies = new Map<string, Prisma.Decimal>();
  let quantity = new Prisma.Decimal(0);
  for (const r of rows) {
    const q = new Prisma.Decimal(r.quantity || 0);
    quantity = quantity.add(q);
    variants.set(
      r.variant,
      (variants.get(r.variant) ?? new Prisma.Decimal(0)).add(q),
    );
    const cur = r.currency ?? '';
    currencies.set(
      cur,
      (currencies.get(cur) ?? new Prisma.Decimal(0)).add(r.net || 0),
    );
  }
  return {
    quantity: quantityString(quantity),
    variants: [...variants.entries()]
      .map(([variantId, q]) => ({ variantId, quantity: quantityString(q) }))
      .sort((a, b) => a.variantId.localeCompare(b.variantId)),
    ...(seesMoney && {
      currencies: [...currencies.entries()]
        .filter(([currency]) => currency)
        .map(([currency, net]) => ({ currency, net: net.toFixed(2) }))
        .sort((a, b) => a.currency.localeCompare(b.currency)),
    }),
  };
}

/**
 * UI-4b read-only catalog figures: the Products list's stock per row and a
 * product's recent sales. Every statement is scoped to the business; stock
 * is quantities only (every member), sales money only for MANAGER+ and
 * ACCOUNTANT.
 */
@Injectable()
export class MenuStockReadService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: CatalogReader,
  ) {}

  /**
   * Stock per item for one list page, in one statement over the maintained
   * `catalog_stock_state` (what the till sells against): each item's
   * **current** variants' rows (a deleted variant's leftover doesn't count),
   * or a plain item's own row; summed sellable quantity, how many are linked
   * and how many are out. The same source as the "Sold out" filter, so the
   * two agree. ~45 ms for 100 items at 20k variants (the recipe ⋈ stock-item
   * join it replaces took 0.4–1.8 s, worse once prepared plans went generic).
   */
  async stockSummary(
    businessId: string,
    itemIds: readonly string[],
  ): Promise<ItemStockSummaryDto[]> {
    if (!itemIds.length) return [];
    const rows = await this.prisma.$queryRaw<StockSummaryRow[]>(
      withCatalogScope(
        businessId,
        Prisma.sql`
      SELECT t.id AS item_id, cardinality(t.vids)::int AS variants,
             a.linked, a.sold_out, a.on_hand
        FROM (SELECT t.catalog_id, t.id,
                     ARRAY(SELECT v.id FROM catalog_variants v
                            WHERE v.catalog_id = t.catalog_id AND v.item_id = t.id) AS vids
                FROM catalog_items t
                JOIN catalog_scope s ON s.id = t.catalog_id
               WHERE t.id IN (${Prisma.join([...itemIds])})
                 AND t.archived_at IS NULL) t
       CROSS JOIN LATERAL (
         SELECT count(*)::int AS linked,
                (count(*) FILTER (WHERE ss.state = 'out'))::int AS sold_out,
                COALESCE(sum(ss.portions), 0)::text AS on_hand
           FROM catalog_stock_state ss
          WHERE ss.business_id = ${businessId} AND ss.menu_item_id = t.id
            AND (CASE WHEN cardinality(t.vids) = 0 THEN ss.option_id = ''
                      ELSE ss.option_id = ANY(t.vids) END)) a
       WHERE a.linked > 0`,
      ),
    );
    return rows.map(toStockSummary);
  }

  /**
   * One item's sales over the last `days` business days on the outlet's
   * clock, per variant (the rollup where it carries variants, live lines for
   * the rest), in each currency it was sold in.
   */
  async itemSales(
    businessId: string,
    itemId: string,
    role: string | null | undefined,
    days = 30,
    now: Date = new Date(),
  ): Promise<ItemSalesResponseDto> {
    const [business, menu] = await Promise.all([
      this.prisma.business.findUnique({
        where: { id: businessId },
        select: { timezone: true },
      }),
      this.reader.items(businessId, [itemId]),
    ]);
    if (!business || !menu.items.some((i) => i.id === itemId)) {
      throw new NotFoundException(`Menu item with ID ${itemId} not found`);
    }
    const timeZone =
      business.timezone && isValidTimeZone(business.timezone)
        ? business.timezone
        : 'UTC';
    const today = formatDateOnlyInTz(now, timeZone);
    const range = resolveAnalyticsRange(
      { from: shiftDay(today, -(days - 1)), to: today },
      timeZone,
      now,
    );
    const { query } = await dimensionLines(this.prisma, {
      businessId,
      timeZone,
      from: range.from,
      to: range.to,
      today,
      window: range,
    });
    const rows = await this.prisma.$queryRaw<SalesRow[]>(Prisma.sql`
      WITH lines AS (${itemLinesSql(query)})
      SELECT currency, COALESCE(variant_id, '') AS variant,
             SUM(quantity)::text AS quantity,
             (SUM(value) - SUM(line_discount))::text AS net
        FROM lines
       WHERE key = ${itemId}
       GROUP BY 1, 2`);
    return {
      days,
      from: range.from,
      to: range.to,
      ...foldSales(rows, canSeeRevenue(role)),
    };
  }
}

function shiftDay(key: string, days: number): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}
