import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { canReadVariance, type BaseUnit } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  businessFinanceContext,
  parseFinanceRange,
  type FinanceRange,
} from 'src/lib/common/utils/finance-range.util';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { salesFigures } from 'src/lib/reporting';
import {
  CONSUMING_ORDER_STATUSES,
  dec,
  pctOf,
  roundMoney,
  roundQty,
  ZERO,
  type Decimal,
} from 'src/lib/inventory';
import type {
  VarianceItemDto,
  VarianceRangeDto,
  VarianceReportDto,
  WastageReportDto,
  WastageRowDto,
} from './dto';
import { loadInventoryFlags } from './inventory-flags';

const DAY_MS = 86_400_000;
const MAX_ITEM_ROWS = 500;

/** Kinds that bring stock in from outside (received). */
const IN_KINDS = ['receive', 'add', 'return_restock', 'production_in'];
/** Other hand movements (signed). */
const OTHER_KINDS = ['remove', 'adjust', 'production_out'];

interface ItemAgg {
  id: string;
  sales_qty: Prisma.Decimal | null;
  sales_value: Prisma.Decimal | null;
  waste_qty: Prisma.Decimal | null;
  waste_value: Prisma.Decimal | null;
  in_qty: Prisma.Decimal | null;
  other_qty: Prisma.Decimal | null;
  variance_qty: Prisma.Decimal | null;
  variance_value: Prisma.Decimal | null;
  since_start: Prisma.Decimal | null;
  since_end: Prisma.Decimal | null;
}

/** Shift a YYYY-MM-DD key by whole days. */
function shiftKey(key: string, days: number): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/** Monday of the week holding a YYYY-MM-DD key (weeks from Monday, D21). */
function mondayOf(key: string): string {
  const d = new Date(`${key}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  return shiftKey(key, -back);
}

const money = (v: Decimal | Prisma.Decimal | null | undefined) =>
  roundMoney(dec(v ?? 0)).toFixed(2);

/**
 * The variance report and the wastage log (inventory-brief §5.5, §5.6, §9.1,
 * D21). Every figure is a SQL sum of rounded ledger rows, so a total always
 * equals the rows shown (§9.5).
 *
 *  - theoretical cost = −Σ value of sale + sale_reversal rows (recipe usage)
 *  - variance = Σ value of count_variance rows posted in the period
 *  - actual cost = theoretical − variance
 *  - waste = −Σ value of waste rows
 *  - variance % of sales = variance ÷ net sales (Finance's net revenue)
 */
@Injectable()
export class VarianceService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * No dates: the two most recent posted counts (exact between them), or the
   * last 7 days when there's at most one.
   */
  private async rangeFor(
    restaurantId: string,
    from: string | undefined,
    to: string | undefined,
    timeZone: string,
  ): Promise<{
    range: FinanceRange;
    preset: VarianceRangeDto['preset'];
  }> {
    if (from || to) {
      return { range: parseFinanceRange(from, to, timeZone), preset: 'custom' };
    }
    const last = await this.prisma.stockCount.findMany({
      where: { restaurantId, status: 'posted', postedAt: { not: null } },
      orderBy: { postedAt: 'desc' },
      take: 2,
      select: { postedAt: true },
    });
    const today = formatDateOnlyInTz(new Date(), timeZone);
    if (last.length === 2) {
      const t = formatDateOnlyInTz(last[0].postedAt!, timeZone);
      // The earlier count's variance belongs to the period before it.
      const f = shiftKey(formatDateOnlyInTz(last[1].postedAt!, timeZone), 1);
      return {
        range: parseFinanceRange(f <= t ? f : t, t, timeZone),
        preset: 'since_last_count',
      };
    }
    return {
      range: parseFinanceRange(shiftKey(today, -6), today, timeZone),
      preset: 'last_7_days',
    };
  }

  async report(
    restaurantId: string,
    q: { from?: string; to?: string; category?: string },
    role: string | null | undefined,
  ): Promise<VarianceReportDto> {
    // OWN/FO/MGR/ACCT only (§3), whoever calls it.
    if (!canReadVariance(role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message:
          'The variance report is for managers, owners and the accountant.',
      });
    }
    const { timeZone, currency } = await businessFinanceContext(
      this.prisma,
      restaurantId,
    );
    const flags = await loadInventoryFlags(this.prisma, restaurantId);
    const { range, preset } = await this.rangeFor(
      restaurantId,
      q.from,
      q.to,
      timeZone,
    );
    const { start, end } = range;

    const counts = await this.prisma.stockCount.findMany({
      where: {
        restaurantId,
        status: 'posted',
        postedAt: { gte: new Date(start.getTime() - DAY_MS), lt: end },
      },
      orderBy: { postedAt: 'asc' },
      select: { id: true, number: true, postedAt: true },
    });
    const countRefs = counts.map((c) => ({
      id: c.id,
      number: c.number,
      postedAt: c.postedAt!.toISOString(),
      date: formatDateOnlyInTz(c.postedAt!, timeZone),
    }));
    const dates = new Set(countRefs.map((c) => c.date));
    const exact =
      dates.has(range.to) &&
      (dates.has(shiftKey(range.from, -1)) || dates.has(range.from));

    const aggs = await this.prisma.$queryRaw<ItemAgg[]>`
      SELECT t."inventory_item_id" AS id,
        SUM(t."qty_base") FILTER (WHERE t."performed_at" < ${end} AND t."kind" IN ('sale', 'sale_reversal')) AS sales_qty,
        SUM(t."value") FILTER (WHERE t."performed_at" < ${end} AND t."kind" IN ('sale', 'sale_reversal')) AS sales_value,
        SUM(t."qty_base") FILTER (WHERE t."performed_at" < ${end} AND t."kind" = 'waste') AS waste_qty,
        SUM(t."value") FILTER (WHERE t."performed_at" < ${end} AND t."kind" = 'waste') AS waste_value,
        SUM(t."qty_base") FILTER (WHERE t."performed_at" < ${end} AND t."kind" IN (${Prisma.join(IN_KINDS)})) AS in_qty,
        SUM(t."qty_base") FILTER (WHERE t."performed_at" < ${end} AND t."kind" IN (${Prisma.join(OTHER_KINDS)})) AS other_qty,
        SUM(t."qty_base") FILTER (WHERE t."performed_at" < ${end} AND t."kind" = 'count_variance') AS variance_qty,
        SUM(t."value") FILTER (WHERE t."performed_at" < ${end} AND t."kind" = 'count_variance') AS variance_value,
        SUM(t."qty_base") AS since_start,
        SUM(t."qty_base") FILTER (WHERE t."performed_at" >= ${end}) AS since_end
      FROM "stock_transactions" t
      WHERE t."restaurant_id" = ${restaurantId} AND t."performed_at" >= ${start}
      GROUP BY t."inventory_item_id"`;
    const aggById = new Map(aggs.map((a) => [a.id, a]));

    const items = aggs.length
      ? await this.prisma.inventoryItem.findMany({
          where: {
            restaurantId,
            id: { in: aggs.map((a) => a.id) },
            ...(q.category && { category: q.category }),
          },
          select: {
            id: true,
            name: true,
            category: true,
            baseUnit: true,
            displayUnit: true,
            isActive: true,
            stockBase: true,
          },
        })
      : [];

    const countedLines = counts.length
      ? await this.prisma.stockCountLine.findMany({
          where: {
            restaurantId,
            countId: { in: counts.map((c) => c.id) },
            countedBase: { not: null },
          },
          select: {
            inventoryItemId: true,
            withinTolerance: true,
            countId: true,
          },
        })
      : [];
    const countStatus = new Map<string, 'within' | 'outside'>();
    for (const l of countedLines) {
      if (l.withinTolerance === false)
        countStatus.set(l.inventoryItemId, 'outside');
      else if (!countStatus.has(l.inventoryItemId))
        countStatus.set(l.inventoryItemId, 'within');
    }

    let theoretical = ZERO;
    let variance = ZERO;
    let waste = ZERO;
    const byCategory = new Map<string, { v: Decimal; t: Decimal }>();
    const rows: VarianceItemDto[] = [];
    for (const it of items) {
      const a = aggById.get(it.id)!;
      const sales = dec(a.sales_qty).neg();
      const wasteQty = dec(a.waste_qty).neg();
      const received = dec(a.in_qty);
      const other = dec(a.other_qty);
      const vQty = dec(a.variance_qty);
      const now = dec(it.stockBase);
      const opening = now.sub(dec(a.since_start));
      const closing = now.sub(dec(a.since_end));
      const expected = closing.sub(vQty);
      const tCost = dec(a.sales_value).neg();
      const vValue = dec(a.variance_value);
      theoretical = theoretical.add(tCost);
      variance = variance.add(vValue);
      waste = waste.add(dec(a.waste_value).neg());
      const cat = byCategory.get(it.category) ?? { v: ZERO, t: ZERO };
      byCategory.set(it.category, {
        v: cat.v.add(vValue),
        t: cat.t.add(tCost),
      });
      const status = countStatus.get(it.id) ?? 'not_counted';
      rows.push({
        inventoryItemId: it.id,
        name: it.name,
        category: it.category,
        baseUnit: it.baseUnit as BaseUnit,
        displayUnit: it.displayUnit,
        archived: !it.isActive,
        openingBase: roundQty(opening).toFixed(3),
        receivedBase: roundQty(received).toFixed(3),
        salesBase: roundQty(sales).toFixed(3),
        wasteBase: roundQty(wasteQty).toFixed(3),
        otherBase: roundQty(other).toFixed(3),
        expectedBase: roundQty(expected).toFixed(3),
        countedBase:
          status === 'not_counted' ? null : roundQty(closing).toFixed(3),
        varianceBase: roundQty(vQty).toFixed(3),
        varianceValue: money(vValue),
        pctOfUsage: pctOf(vQty, sales)?.toFixed(1) ?? null,
        status,
      });
    }
    rows.sort(
      (a, b) =>
        dec(b.varianceValue).abs().cmp(dec(a.varianceValue).abs()) ||
        a.name.localeCompare(b.name),
    );

    const weeklyRows = await this.prisma.$queryRaw<
      {
        day: string;
        theoretical: Prisma.Decimal | null;
        variance: Prisma.Decimal | null;
      }[]
    >`
      SELECT to_char((t."performed_at" AT TIME ZONE ${timeZone})::date, 'YYYY-MM-DD') AS day,
        -SUM(t."value") FILTER (WHERE t."kind" IN ('sale', 'sale_reversal')) AS theoretical,
        SUM(t."value") FILTER (WHERE t."kind" = 'count_variance') AS variance
      FROM "stock_transactions" t
      ${q.category ? Prisma.sql`JOIN "inventory_items" i ON i."id" = t."inventory_item_id" AND i."restaurant_id" = t."restaurant_id" AND i."category" = ${q.category}` : Prisma.empty}
      WHERE t."restaurant_id" = ${restaurantId}
        AND t."performed_at" >= ${start} AND t."performed_at" < ${end}
        AND t."kind" IN ('sale', 'sale_reversal', 'count_variance')
      GROUP BY 1 ORDER BY 1`;
    const weeks = new Map<string, { t: Decimal; v: Decimal }>();
    for (let k = mondayOf(range.from); k <= range.to; k = shiftKey(k, 7)) {
      weeks.set(k, { t: ZERO, v: ZERO });
    }
    for (const r of weeklyRows) {
      const w = mondayOf(r.day);
      const acc = weeks.get(w) ?? { t: ZERO, v: ZERO };
      weeks.set(w, {
        t: acc.t.add(dec(r.theoretical)),
        v: acc.v.add(dec(r.variance)),
      });
    }

    const [{ total: lineSales, no_recipe: noRecipeSales }] = await this.prisma
      .$queryRaw<
      { total: Prisma.Decimal | null; no_recipe: Prisma.Decimal | null }[]
    >`
        SELECT
          COALESCE(SUM((li->>'totalPrice')::numeric), 0) AS total,
          COALESCE(SUM((li->>'totalPrice')::numeric) FILTER (
            WHERE jsonb_typeof(li->'stock'->'parts') IS DISTINCT FROM 'array'
               OR jsonb_array_length(CASE WHEN jsonb_typeof(li->'stock'->'parts') = 'array' THEN li->'stock'->'parts' ELSE '[]'::jsonb END) = 0
          ), 0) AS no_recipe
        FROM "orders" o
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(o."items") = 'array' THEN o."items" ELSE '[]'::jsonb END) li
        WHERE o."restaurant_id" = ${restaurantId} AND o."deleted_at" IS NULL
          AND o."status" IN (${Prisma.join([...CONSUMING_ORDER_STATUSES])})
          AND o."created_at" >= ${start} AND o."created_at" < ${end}
          AND COALESCE(li->>'status', '') <> 'cancelled'
          AND (li->>'totalPrice') ~ '^-?[0-9]+(\\.[0-9]+)?$'`;
    const noRecipe = await this.prisma.$queryRaw<
      {
        menu_item_id: string | null;
        name: string | null;
        sales: Prisma.Decimal;
      }[]
    >`
      SELECT li->>'menuItemId' AS menu_item_id, max(li->>'name') AS name,
        SUM((li->>'totalPrice')::numeric) AS sales
      FROM "orders" o
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(o."items") = 'array' THEN o."items" ELSE '[]'::jsonb END) li
      WHERE o."restaurant_id" = ${restaurantId} AND o."deleted_at" IS NULL
        AND o."status" IN (${Prisma.join([...CONSUMING_ORDER_STATUSES])})
        AND o."created_at" >= ${start} AND o."created_at" < ${end}
        AND COALESCE(li->>'status', '') <> 'cancelled'
        AND (li->>'totalPrice') ~ '^-?[0-9]+(\\.[0-9]+)?$'
        AND (jsonb_typeof(li->'stock'->'parts') IS DISTINCT FROM 'array'
             OR jsonb_array_length(CASE WHEN jsonb_typeof(li->'stock'->'parts') = 'array' THEN li->'stock'->'parts' ELSE '[]'::jsonb END) = 0)
      GROUP BY 1 ORDER BY 3 DESC LIMIT 10`;

    // "% of sales" is of taxable net sales (analytics-brief M4/M24,
    // BE-ANA-01): the period's invoices minus its credit notes, before tax,
    // in the business currency — the figure food cost % will use too.
    const net = await salesFigures(this.prisma, {
      scope: restaurantId,
      currency,
      window: { start, end },
    });
    const netSales = dec(net.taxableValue);
    const pctSales = pctOf(variance, netSales);
    const coverage = dec(lineSales).gt(0)
      ? dec(lineSales)
          .sub(dec(noRecipeSales))
          .mul(100)
          .div(dec(lineSales))
          .toDecimalPlaces(1, Prisma.Decimal.ROUND_HALF_UP)
      : null;
    const target = flags.settings.varianceTargetPct;

    return {
      range: { from: range.from, to: range.to, timeZone, preset, exact },
      counts: countRefs,
      figures: {
        varianceValue: money(variance),
        netSales: money(netSales),
        variancePctOfSales: pctSales?.toFixed(2) ?? null,
        varianceTargetPct: target,
        withinTarget: pctSales ? pctSales.abs().lte(dec(target)) : null,
        theoreticalCost: money(theoretical),
        actualCost: money(theoretical.sub(variance)),
        wasteValue: money(waste),
        salesWithoutRecipe: money(dec(noRecipeSales)),
        lineSales: money(dec(lineSales)),
        recipeCoveragePct: coverage?.toFixed(1) ?? null,
      },
      byCategory: [...byCategory.entries()]
        .map(([category, c]) => ({
          category,
          varianceValue: money(c.v),
          theoreticalCost: money(c.t),
          pctOfUsage: pctOf(c.v, c.t)?.toFixed(1) ?? null,
        }))
        .sort(
          (a, b) =>
            dec(a.varianceValue).cmp(dec(b.varianceValue)) ||
            a.category.localeCompare(b.category),
        ),
      weekly: [...weeks.entries()].map(([weekStart, w]) => ({
        weekStart,
        theoreticalCost: money(w.t),
        actualCost: money(w.t.sub(w.v)),
        varianceValue: money(w.v),
      })),
      items: rows.slice(0, MAX_ITEM_ROWS),
      itemsTotal: rows.length,
      noRecipe: noRecipe.map((n) => ({
        menuItemId: n.menu_item_id,
        name: n.name ?? 'Unnamed item',
        sales: money(dec(n.sales)),
      })),
    };
  }

  /** The waste log (STAFF+), costs for cost roles only (D19). */
  async wastage(
    restaurantId: string,
    q: { from?: string; to?: string; limit: number; offset: number },
    canSeeCost: boolean,
  ): Promise<WastageReportDto> {
    const { timeZone } = await businessFinanceContext(
      this.prisma,
      restaurantId,
    );
    let range: FinanceRange;
    let preset: VarianceRangeDto['preset'] = 'custom';
    if (q.from || q.to) {
      range = parseFinanceRange(q.from, q.to, timeZone);
    } else {
      const today = formatDateOnlyInTz(new Date(), timeZone);
      range = parseFinanceRange(mondayOf(today), today, timeZone);
      preset = 'this_week';
    }
    const where: Prisma.StockTransactionWhereInput = {
      restaurantId,
      kind: 'waste',
      performedAt: { gte: range.start, lt: range.end },
    };
    const [found, total, groups] = await Promise.all([
      this.prisma.stockTransaction.findMany({
        where,
        orderBy: [{ performedAt: 'desc' }, { createdAt: 'desc' }],
        take: q.limit,
        skip: q.offset,
        include: {
          inventoryItem: {
            select: { name: true, baseUnit: true, displayUnit: true },
          },
        },
      }),
      this.prisma.stockTransaction.count({ where }),
      this.prisma.stockTransaction.groupBy({
        by: ['reasonCode'],
        where,
        _count: { _all: true },
        _sum: { value: true },
      }),
    ]);
    const orderIds = [
      ...new Set(found.map((r) => r.orderId).filter((v): v is string => !!v)),
    ];
    const orders = orderIds.length
      ? await this.prisma.order.findMany({
          where: { restaurantId, id: { in: orderIds } },
          select: { id: true, orderNumber: true, dailyNumber: true },
        })
      : [];
    const numberOf = new Map(
      orders.map((o) => [
        o.id,
        o.dailyNumber != null ? String(o.dailyNumber) : o.orderNumber,
      ]),
    );
    const rows: WastageRowDto[] = found.map((r) => ({
      id: r.id,
      inventoryItemId: r.inventoryItemId,
      name: r.inventoryItem.name,
      baseUnit: r.inventoryItem.baseUnit as BaseUnit,
      displayUnit: r.inventoryItem.displayUnit,
      qtyBase: dec(r.qtyBase).neg().toFixed(3),
      reasonCode: r.reasonCode,
      note: r.sourceType === 'manual' ? r.reason : null,
      orderId: r.orderId,
      orderNumber: r.orderId ? (numberOf.get(r.orderId) ?? null) : null,
      performedBy: r.performedBy,
      performedAt: r.performedAt.toISOString(),
      ...(canSeeCost && {
        value: r.value ? dec(r.value).neg().toFixed(2) : null,
      }),
    }));
    const byReason = groups
      .map((g) => ({
        reasonCode: g.reasonCode ?? 'other',
        count: g._count._all,
        value: dec(g._sum.value ?? 0).neg(),
      }))
      // Without costs, the order must not hint at which reason costs most.
      .sort((a, b) =>
        canSeeCost
          ? b.value.cmp(a.value) || b.count - a.count
          : b.count - a.count || a.reasonCode.localeCompare(b.reasonCode),
      );
    const totalValue = byReason.reduce((s, g) => s.add(g.value), ZERO);
    return {
      range: { from: range.from, to: range.to, timeZone, preset, exact: false },
      rows,
      total,
      byReason: byReason.map((g) => ({
        reasonCode: g.reasonCode,
        count: g.count,
        ...(canSeeCost && { value: g.value.toFixed(2) }),
      })),
      ...(canSeeCost && { totalValue: totalValue.toFixed(2) }),
    };
  }
}
