import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { canSeeRevenue } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { isBaseUnit, unitFactor } from 'src/lib/inventory/units';
import { CatalogReader } from 'src/modules/catalog';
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

/** The item's variant ids (or none), as the reader returns it. */
export interface StockTarget {
  id: string;
  variants?: ReadonlyArray<{ id: string }> | null;
}

/** One single-line stock link of an item (variant or the item itself). */
export interface StockLink {
  menuItemId: string;
  /** null for the item's own link. */
  optionId: string | null;
  onHand: Prisma.Decimal;
  unit: string;
}

/**
 * Fold stock links into the Products list's row figure. A variant item
 * counts only its **current** variants' links (a deleted variant keeps its
 * recipe, like an option's); a plain item counts its own link. Items with
 * no link are left out.
 */
export function summariseStock(
  targets: readonly StockTarget[],
  links: readonly StockLink[],
): ItemStockSummaryDto[] {
  const byItem = new Map<string, StockLink[]>();
  for (const l of links) {
    const list = byItem.get(l.menuItemId) ?? [];
    list.push(l);
    byItem.set(l.menuItemId, list);
  }
  return targets.flatMap((t): ItemStockSummaryDto[] => {
    const variantIds = new Set((t.variants ?? []).map((v) => v.id));
    const own = (byItem.get(t.id) ?? []).filter((l) =>
      variantIds.size
        ? l.optionId !== null && variantIds.has(l.optionId)
        : l.optionId === null,
    );
    if (!own.length) return [];
    const units = new Set(own.map((l) => l.unit));
    const onHand = own.reduce(
      (sum, l) => sum.add(l.onHand),
      new Prisma.Decimal(0),
    );
    return [
      {
        menuItemId: t.id,
        variants: variantIds.size,
        linked: own.length,
        onHand: onHand.toFixed(3),
        unit: units.size === 1 ? [...units][0] : null,
        soldOut: own.filter((l) => l.onHand.lte(0)).length,
      },
    ];
  });
}

interface SalesRow {
  currency: string | null;
  variant: string;
  quantity: string;
  net: string;
}

/**
 * On hand (stored in the base unit: g, ml, pc) in the item's display unit
 * (5000 g → 5 kg); a custom display unit the standard table doesn't know
 * stays in the base unit, labelled as such.
 */
export function inDisplayUnit(
  onHandBase: Prisma.Decimal.Value,
  baseUnit: string,
  displayUnit: string,
): { onHand: Prisma.Decimal; unit: string } {
  const factor = isBaseUnit(baseUnit)
    ? unitFactor(displayUnit, baseUnit)
    : null;
  return factor
    ? { onHand: new Prisma.Decimal(onHandBase).div(factor), unit: displayUnit }
    : { onHand: new Prisma.Decimal(onHandBase), unit: baseUnit };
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

  /** Stock per item for one list page: the reader's items + one recipes read. */
  async stockSummary(
    businessId: string,
    itemIds: readonly string[],
  ): Promise<ItemStockSummaryDto[]> {
    if (!itemIds.length) return [];
    const [menu, links] = await Promise.all([
      this.reader.items(businessId, itemIds),
      this.links(businessId, itemIds),
    ]);
    return summariseStock(menu.items, links);
  }

  /** Single-line stock links (variant or item recipes) of the items. */
  private async links(
    businessId: string,
    itemIds: readonly string[],
  ): Promise<StockLink[]> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        menu_item_id: string;
        option_id: string | null;
        owner_type: string;
        on_hand: Prisma.Decimal;
        base_unit: string;
        unit: string;
      }>
    >(Prisma.sql`
      SELECT r.menu_item_id, r.option_id, r.owner_type,
             i.stock_base AS on_hand, i.base_unit, i.display_unit AS unit
        FROM recipes r
        JOIN recipe_lines l ON l.business_id = r.business_id AND l.recipe_id = r.id
        JOIN inventory_items i ON i.business_id = l.business_id AND i.id = l.inventory_item_id
       WHERE r.business_id = ${businessId}
         AND l.business_id = ${businessId}
         AND r.menu_item_id IN (${Prisma.join([...itemIds])})
         AND ((r.owner_type = 'catalog_option' AND r.option_id IS NOT NULL)
           OR (r.owner_type = 'catalog_item' AND r.option_id IS NULL))
         AND (SELECT count(*) FROM recipe_lines c
               WHERE c.business_id = r.business_id AND c.recipe_id = r.id) = 1`);
    return rows.map((r) => ({
      menuItemId: r.menu_item_id,
      optionId: r.owner_type === 'catalog_option' ? r.option_id : null,
      ...inDisplayUnit(r.on_hand, r.base_unit, r.unit),
    }));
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
