import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma';
import {
  brandStockLinkSql,
  brandStylesPage,
  catalogItemAliasesSql,
} from 'src/modules/catalog';
import { TenantContext } from 'src/lib/tenant';
import {
  franchiseRoleSeesMoney,
  hqScope,
  type HqOutlet,
} from 'src/lib/franchise';
import { limitConcurrency } from 'src/lib/db';
import {
  INVOICE_TIME_SQL,
  LIVE_LINE_SQL,
  ORDER_LINES_SQL,
  TREND_DAILY_MAX_DAYS,
  dayKeys,
  defaultGrain,
  invoiceWindowSql,
  itemLinesSql,
  jsonNumeric,
  resolveAnalyticsRange,
  rolledSalesByDay,
  trendBuckets,
  type DaySales,
  type TrendGrain,
} from 'src/lib/reporting';
import {
  groupOfferRows,
  offerReportSql,
  type OfferRow,
} from 'src/lib/promotions';
import { HqSalesReader, outletFanout, type OutletRange } from './hq-sales';
import type {
  HqCompareQueryDto,
  HqOffersDto,
  HqOffersQueryDto,
  HqSalesQueryDto,
  HqStockCellDto,
  HqStockDto,
  HqStockMoneyDto,
  HqStockOutletTotalDto,
  HqStockQueryDto,
  HqStockRowDto,
  HqStockVariantDto,
  HqTopItemDto,
  HqTopItemsDto,
  HqTopItemsQueryDto,
  HqTrendDto,
  HqTrendQueryDto,
} from './dto/hq.dto';
import type {
  FranchiseAnalyticsDto,
  FranchiseCompareDto,
} from './dto/franchise-response.dto';

/** Transfers whose goods have left the source and not all arrived (RX-09). */
const IN_TRANSIT_STATUSES = ['in_transit', 'partially_received'] as const;

const STOCK_PAGE_DEFAULT = 50;
const TOP_ITEMS_DEFAULT = 10;
/** Variant breakdowns read invoice lines live: at most this many days. */
export const HQ_VARIANT_MAX_DAYS = TREND_DAILY_MAX_DAYS;

const DEC = (v: Prisma.Decimal.Value | null | undefined) =>
  new Prisma.Decimal(v ?? 0);
const q3 = (d: Prisma.Decimal) => d.toFixed(3);
const m2 = (d: Prisma.Decimal) =>
  d.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2);
const r2n = (d: Prisma.Decimal) =>
  d.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toNumber();

function rangeTooLong(days: number): BadRequestException {
  return new BadRequestException({
    code: 'HQ_RANGE_TOO_LONG',
    message: `Sales by size and colour cover up to ${HQ_VARIANT_MAX_DAYS} days. Pick a shorter range.`,
    details: { maxDays: HQ_VARIANT_MAX_DAYS, days },
  });
}

/** `[{id, visibleFrom}]` as a SQL VALUES list (the caller's scope, already checked). */
function scopeValues(outlets: readonly HqOutlet[]): Prisma.Sql {
  return Prisma.join(
    outlets.map(
      (o) => Prisma.sql`(${o.businessId}::text, ${o.visibleFrom}::timestamp)`,
    ),
  );
}

/**
 * A stock cell's units (CQ-25): the outlet's one base unit and display unit
 * for the row, or null when its items differ (`hand` aggregates, then the
 * cell select over `hand h` and `transit tr`).
 */
const HAND_UNITS_SQL = Prisma.sql`MIN(i.base_unit) AS base_unit, COUNT(DISTINCT i.base_unit) AS units,
               MIN(i.display_unit) AS display_unit, COUNT(DISTINCT i.display_unit) AS dunits,`;
const CELL_UNITS_SQL = Prisma.sql`CASE WHEN h.units > 1 THEN NULL ELSE COALESCE(h.base_unit, tr.base_unit) END AS base_unit,
             CASE WHEN h.units > 1 OR h.dunits > 1 THEN NULL ELSE h.display_unit END AS display_unit,`;

interface StockCellRow {
  business_id: string;
  key: string;
  variant_id: string | null;
  base_unit: string | null;
  /** CQ-25: the outlet's display unit for the row, null when its items differ. */
  display_unit?: string | null;
  on_hand: Prisma.Decimal | string | null;
  value: Prisma.Decimal | string | null;
  in_transit: Prisma.Decimal | string | null;
  in_transit_value: Prisma.Decimal | string | null;
}

/**
 * RX-37 — the franchise HQ reporting API (franchise-plan F5, retail-erp-plan
 * §6 lane B): Today, sales, trend, top items (style, then variant), compare,
 * and stock (style/variant or SKU × outlet: on hand, value at weighted
 * average cost, in transit).
 *
 * Tenant model: every read starts from `hqScope` (franchise active, caller
 * an active member, area managers narrowed to their outlets, caller ids
 * intersected, each outlet clipped at its join) and reads only
 * `scope.reportable` (covered or in grace, RX-36); uncovered outlets come
 * back by name in `notCovered`, never with a figure, and no statement names
 * them. Several businesses' rows are read on purpose, so the raw statements
 * run inside `TenantContext.runCrossTenant` and filter on the scope's ids.
 *
 * Money: per outlet in its own currency, totals per currency, never summed
 * across currencies; sales on the one definition (`lib/reporting`, closed
 * days from `sales_daily`, the rest live), each outlet on its own clock.
 * Money fields are null without revenue visibility (`franchiseRoleSeesMoney`).
 */
@Injectable()
export class HqReportingService {
  constructor(private readonly prisma: PrismaService) {}

  private get reader(): HqSalesReader {
    return new HqSalesReader(this.prisma);
  }

  /** Today on each outlet's clock vs the same weekday last week, to now's time. */
  today(
    franchiseId: string,
    userId: string,
    now: Date = new Date(),
  ): Promise<FranchiseCompareDto> {
    return this.reader.getLocationComparison(
      franchiseId,
      userId,
      { compare: 'week' },
      now,
      { openRangeIsPartial: false },
    );
  }

  sales(
    franchiseId: string,
    userId: string,
    query: HqSalesQueryDto = {},
    now: Date = new Date(),
  ): Promise<FranchiseAnalyticsDto> {
    return this.reader.getAggregatedAnalytics(franchiseId, userId, query, now);
  }

  compare(
    franchiseId: string,
    userId: string,
    query: HqCompareQueryDto = {},
    now: Date = new Date(),
  ): Promise<FranchiseCompareDto> {
    return this.reader.getLocationComparison(franchiseId, userId, query, now);
  }

  // ── Trend ────────────────────────────────────────────────────────────

  /**
   * Net/gross sales, refunds and bills per day (or seven-day run) per
   * currency: each outlet's own days (its clock, clipped at its join, rolled
   * up where closed) added into the bucket holding that local date.
   */
  async trend(
    franchiseId: string,
    userId: string,
    query: HqTrendQueryDto = {},
    now: Date = new Date(),
  ): Promise<HqTrendDto> {
    const reader = this.reader;
    const { money, outlets, coverage, notCovered } = await reader.scopedRanges(
      franchiseId,
      userId,
      query,
      now,
      query.businessId ? [query.businessId] : undefined,
    );
    const head = resolveAnalyticsRange(query, 'UTC', now);
    const grain: TrendGrain = query.grain ?? defaultGrain(head);
    if (!money) {
      return {
        asOf: now.toISOString(),
        money,
        grain,
        currencies: [],
        coverage,
        notCovered,
      };
    }

    // Several outlets' rows, each filtered to a scope id (hqScope above).
    const run = limitConcurrency(outletFanout());
    const days = await TenantContext.runCrossTenant(() =>
      Promise.all(
        outlets.map((o) =>
          run(async (): Promise<DaySales[]> => {
            const { rq, plan } = await reader.outletPlan(
              o,
              o.from,
              o.to,
              o.today,
              o.current.end,
              o.visibleFrom,
            );
            return rolledSalesByDay(this.prisma, rq, plan);
          }),
        ),
      ),
    );

    const byCurrency = new Map<string, { o: OutletRange; d: DaySales[] }[]>();
    outlets.forEach((o, i) => {
      const g = byCurrency.get(o.currency) ?? [];
      g.push({ o, d: days[i] });
      byCurrency.set(o.currency, g);
    });

    const currencies = [...byCurrency.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, group]) => {
        const from = group.reduce(
          (k, g) => (g.o.from < k ? g.o.from : k),
          group[0].o.from,
        );
        const to = group.reduce(
          (k, g) => (g.o.to > k ? g.o.to : k),
          group[0].o.to,
        );
        const buckets = trendBuckets({ from, to }, grain).map((b) => ({
          ...b,
          net: DEC(0),
          gross: DEC(0),
          refunds: DEC(0),
          bills: 0,
        }));
        for (const { d } of group) {
          for (const day of d) {
            const b = buckets.find(
              (x) => x.from <= day.date && day.date <= x.to,
            );
            if (!b) continue;
            b.net = b.net.plus(day.netSales);
            b.gross = b.gross.plus(day.grossSales);
            b.refunds = b.refunds.plus(day.refunds);
            b.bills += day.bills;
          }
        }
        return {
          currency,
          outlets: group.length,
          buckets: buckets.map((b) => ({
            from: b.from,
            to: b.to,
            netSales: r2n(b.net),
            grossSales: r2n(b.gross),
            refunds: r2n(b.refunds),
            bills: b.bills,
          })),
        };
      });

    return {
      asOf: now.toISOString(),
      money,
      grain,
      currencies,
      coverage,
      notCovered,
    };
  }

  // ── Top items ───────────────────────────────────────────────────────

  /**
   * Item sales across outlets per currency, on exactly each outlet's own
   * top-items lines (`itemLinesSql`: non-cancelled lines of the range's
   * invoices, adopted items folded into the brand item, closed days from
   * `sales_daily_items`), in one statement. With `style`, that style's
   * sales by variant, read live from the invoice lines (≤ 92 days).
   */
  async topItems(
    franchiseId: string,
    userId: string,
    query: HqTopItemsQueryDto = {},
    now: Date = new Date(),
  ): Promise<HqTopItemsDto> {
    const reader = this.reader;
    const scoped = await reader.scopedRanges(
      franchiseId,
      userId,
      query,
      now,
      query.businessId ? [query.businessId] : undefined,
    );
    const { money, outlets, coverage, notCovered } = scoped;
    const limit = query.limit ?? TOP_ITEMS_DEFAULT;
    const byValue = money && query.orderBy === 'value';
    const style = query.style ?? null;
    const base = {
      asOf: now.toISOString(),
      money,
      level: style ? ('variant' as const) : ('style' as const),
      style,
      coverage,
      notCovered,
    };
    if (style) {
      const head = resolveAnalyticsRange(query, 'UTC', now);
      const n = dayKeys(head.from, head.to).length;
      if (n > HQ_VARIANT_MAX_DAYS) throw rangeTooLong(n);
    }
    if (!outlets.length) return { ...base, currencies: [] };

    let parts: Prisma.Sql[];
    if (style) {
      parts = outlets.map((o) => this.variantLinesSql(o, style));
    } else {
      const run = limitConcurrency(outletFanout());
      const plans = await TenantContext.runCrossTenant(() =>
        Promise.all(
          outlets.map((o) =>
            run(() =>
              reader.outletPlan(
                o,
                o.from,
                o.to,
                o.today,
                o.current.end,
                o.visibleFrom,
              ),
            ),
          ),
        ),
      );
      parts = outlets.map(
        (o, i) => Prisma.sql`
          SELECT ${o.id}::text AS business_id, ${o.currency}::text AS currency,
                 l.key, l.menu_item_id, l.name, NULL::text AS sku,
                 l.quantity, l.value, l.ts
            FROM (${itemLinesSql({
              businessId: o.id,
              currency: o.currency,
              liveWindows: plans[i].plan.live,
              rolled: plans[i].plan.rolled,
            })}) l`,
      );
    }

    const rows = await TenantContext.runCrossTenant(() =>
      this.prisma.$queryRaw<
        Array<{
          currency: string;
          key: string;
          menu_item_id: string | null;
          name: string | null;
          sku: string | null;
          quantity: string;
          value: string;
          outlets: number;
          total_quantity: string;
          total_value: string;
          n: number;
        }>
      >(Prisma.sql`
        WITH lines AS (${Prisma.join(parts, ' UNION ALL ')}),
        grouped AS (
          SELECT currency, key,
                 (array_agg(menu_item_id ORDER BY ts DESC))[1] AS menu_item_id,
                 (array_agg(name ORDER BY ts DESC))[1] AS name,
                 (array_agg(sku ORDER BY ts DESC))[1] AS sku,
                 SUM(quantity) AS quantity, SUM(value) AS value,
                 COUNT(DISTINCT business_id)::int AS outlets
            FROM lines WHERE key IS NOT NULL GROUP BY currency, key
        ),
        ranked AS (
          SELECT g.*,
                 ROW_NUMBER() OVER (PARTITION BY currency ORDER BY ${
                   byValue
                     ? Prisma.sql`value DESC, quantity DESC`
                     : Prisma.sql`quantity DESC, value DESC`
                 }, key ASC) AS rn,
                 SUM(quantity) OVER (PARTITION BY currency) AS total_quantity,
                 SUM(value) OVER (PARTITION BY currency) AS total_value,
                 COUNT(*) OVER (PARTITION BY currency) AS n
            FROM grouped g
        )
        SELECT currency, key, menu_item_id, name, sku,
               quantity::text AS quantity, value::text AS value, outlets,
               total_quantity::text AS total_quantity,
               total_value::text AS total_value, n::int AS n
          FROM ranked WHERE rn <= ${limit}
         ORDER BY currency ASC, rn ASC`),
    );

    const groups = new Map<string, typeof rows>();
    for (const r of rows) {
      const g = groups.get(r.currency) ?? [];
      g.push(r);
      groups.set(r.currency, g);
    }
    return {
      ...base,
      currencies: [...groups.entries()].map(([currency, g]) => ({
        currency,
        items: g.map((r): HqTopItemDto => ({
          key: r.key,
          name:
            r.name?.trim() || (style ? 'No size or colour' : 'Unnamed item'),
          menuItemId: r.menu_item_id,
          sku: r.sku,
          quantity: Number(r.quantity),
          value: money ? r2n(DEC(r.value)) : null,
          outlets: Number(r.outlets),
        })),
        totalQuantity: Number(g[0].total_quantity),
        totalValue: money ? r2n(DEC(g[0].total_value)) : null,
        count: Number(g[0].n),
      })),
    };
  }

  /**
   * One outlet's invoice lines of `style` (the item key `itemSales` groups
   * by: `menuItemId` with adopted aliases folded in, or `name:<name>`), keyed
   * by variant, over its whole clipped window, read live (the rollup has no
   * variant). Same line rules as `itemLinesSql`.
   */
  private variantLinesSql(o: OutletRange, style: string): Prisma.Sql {
    const qty = jsonNumeric(Prisma.sql`li->'quantity'`);
    const match = style.startsWith('name:')
      ? Prisma.sql`NULLIF(li->>'menuItemId', '') IS NULL
          AND COALESCE(li->>'name', '') = ${style.slice('name:'.length)}`
      : Prisma.sql`COALESCE(a.item_id, NULLIF(li->>'menuItemId', '')) = ${style}`;
    return Prisma.sql`
      SELECT ${o.id}::text AS business_id, ${o.currency}::text AS currency,
             COALESCE(NULLIF(li->>'variantId', ''), '') AS key,
             COALESCE(a.item_id, NULLIF(li->>'menuItemId', '')) AS menu_item_id,
             NULLIF(li->'variant'->>'label', '') AS name,
             NULLIF(li->'variant'->>'sku', '') AS sku,
             CASE WHEN ${qty} > 0 THEN ${qty} ELSE 1 END AS quantity,
             ${jsonNumeric(Prisma.sql`li->'totalPrice'`)} AS value,
             ${INVOICE_TIME_SQL} AS ts
        FROM orders o
        CROSS JOIN LATERAL ${ORDER_LINES_SQL}
        LEFT JOIN (${catalogItemAliasesSql(o.id)}) a
          ON a.alias_id = NULLIF(li->>'menuItemId', '')
       WHERE ${invoiceWindowSql(o.id, o.current)}
         AND o.currency = ${o.currency}
         AND ${LIVE_LINE_SQL}
         AND ${match}`;
  }

  // ── Offers (RX-22) ──────────────────────────────────────────────────

  /**
   * Scheme performance across the caller's reportable outlets, per currency:
   * each scheme's bills, units, discount and sales (`offerReportSql`, the
   * invoices of each outlet's own days in its own currency, clipped at its
   * join), split per outlet. One statement whatever the outlet count.
   * Brand schemes are marked; outlets' own schemes are listed too (what was
   * given at the outlets HQ can see).
   */
  async offers(
    franchiseId: string,
    userId: string,
    query: HqOffersQueryDto = {},
    now: Date = new Date(),
  ): Promise<HqOffersDto> {
    const { money, outlets, coverage, notCovered } =
      await this.reader.scopedRanges(franchiseId, userId, query, now);
    const head = resolveAnalyticsRange(query, 'UTC', now);
    const base = {
      asOf: now.toISOString(),
      money,
      from: head.from,
      to: head.to,
      coverage,
      notCovered,
    };
    if (!outlets.length) return { ...base, currencies: [] };
    const rows = await TenantContext.runCrossTenant(() =>
      this.prisma.$queryRaw<OfferRow[]>(
        offerReportSql(
          outlets.map((o) => ({
            businessId: o.id,
            currency: o.currency,
            window: o.current,
          })),
        ),
      ),
    );
    const pids = [...new Set(rows.map((r) => r.pid))];
    const brand = pids.length
      ? await this.prisma.promotion.findMany({
          where: { franchiseId, id: { in: pids } },
          select: { id: true },
        })
      : [];
    const currencies = groupOfferRows(rows, {
      money,
      brandIds: new Set(brand.map((b) => b.id)),
      outletNames: new Map(outlets.map((o) => [o.id, o.name])),
    });
    return {
      ...base,
      currencies: currencies.map((c) => ({
        ...c,
        rows: c.rows.map((r) => ({ ...r, outlets: r.outlets ?? [] })),
      })),
    };
  }

  // ── Stock ───────────────────────────────────────────────────────────

  /**
   * Stock across outlets, a page of rows (styles of the brand catalog, or
   * SKUs) × the reportable outlets: on hand now, its value at the outlet's
   * weighted average cost (`round(greatest(stock, 0) × WAC, 2)` per item,
   * exactly the outlet's own inventory stock value), and goods dispatched to
   * it and not yet received or written off (RX-09, at the dispatched cost).
   * Aggregated in SQL; a fixed number of statements whatever the outlet
   * count. Stock is a snapshot, so it can't be clipped at the join: HQ sees
   * an outlet's stock and its weighted average cost as they are now (which
   * folds in purchases from before it joined), never its movement history.
   * In-transit goods are counted only for transfers dispatched after the
   * destination joined. In-transit cost is the source's dispatched cost,
   * attached to the destination's incoming goods (its own staff see it too).
   */
  async stock(
    franchiseId: string,
    userId: string,
    query: HqStockQueryDto = {},
    now: Date = new Date(),
  ): Promise<HqStockDto> {
    const scope = await hqScope(this.prisma, franchiseId, userId, {
      activeOnly: true,
      now,
      ...(query.businessId ? { businessIds: [query.businessId] } : {}),
    });
    const outlets = scope.reportable;
    const money = franchiseRoleSeesMoney(scope.role);
    const by = query.by ?? 'style';
    const limit = query.limit ?? STOCK_PAGE_DEFAULT;
    const first = !query.after;
    const text = query.q?.trim() || null;

    return TenantContext.runCrossTenant(async () => {
      const styles =
        by === 'style' && outlets.length
          ? await brandStylesPage(this.prisma, franchiseId, {
              after: query.after ?? null,
              text,
              limit,
            })
          : null;
      const base = {
        asOf: now.toISOString(),
        money,
        by,
        brandCatalog: styles?.brandCatalog ?? false,
        outlets: outlets.map((o) => ({
          businessId: o.businessId,
          name: o.name,
          currency: o.currency,
          kind: o.kind,
          coverage:
            o.coverage === 'grace' ? ('grace' as const) : ('covered' as const),
          graceUntil: o.graceUntil?.toISOString() ?? null,
        })),
        coverage: scope.coverage,
        notCovered: scope.uncovered.map((o) => ({
          businessId: o.businessId,
          name: o.name,
        })),
      };
      if (!outlets.length || (styles && !styles.brandCatalog)) {
        return {
          ...base,
          rows: [],
          nextCursor: null,
          outletTotals: first ? [] : null,
          byCurrency: first ? [] : null,
        };
      }

      const page = styles
        ? {
            rows: styles.styles.map((st) => ({
              key: st.id,
              name: st.name,
              sku: st.sku,
              styleCode: st.styleCode,
              variants: st.variants,
            })),
            more: styles.more,
          }
        : await this.skuPage(outlets, query.after ?? null, text, limit);
      const keys = page.rows.map((r) => r.key);
      const cells = keys.length
        ? styles?.catalogId
          ? await this.styleCells(
              outlets,
              styles.catalogId,
              page.rows.flatMap((r) =>
                r.variants.length
                  ? r.variants.map((v) => ({ itemId: r.key, variantId: v.id }))
                  : [{ itemId: r.key, variantId: null }],
              ),
            )
          : await this.skuCells(outlets, keys)
        : [];
      const currencyOf = new Map(
        outlets.map((o) => [o.businessId, o.currency]),
      );
      const rows = page.rows.map((r) =>
        this.stockRow(
          r,
          cells.filter((c) => c.key === r.key),
          currencyOf,
          money,
          by === 'style' && query.variants === true,
        ),
      );
      const totals = first ? await this.outletTotals(outlets, money) : null;
      return {
        ...base,
        rows,
        nextCursor: page.more ? (keys[keys.length - 1] ?? null) : null,
        outletTotals: totals,
        byCurrency:
          totals && money ? currencyTotals(totals) : first ? [] : null,
      };
    });
  }

  /**
   * The next page of SKUs over the outlets: per outlet the first `limit + 1`
   * SKUs after the cursor in its `(business_id, sku)` index order, merged.
   * Cost: one index range scan per outlet, never a sort of every item.
   */
  private async skuPage(
    outlets: readonly HqOutlet[],
    after: string | null,
    text: string | null,
    limit: number,
  ): Promise<{
    rows: Array<{
      key: string;
      name: string;
      sku: string | null;
      styleCode: null;
      variants: [];
    }>;
    more: boolean;
  }> {
    const ids = outlets.map((o) => o.businessId);
    const search = text ? `%${likeEscape(text)}%` : null;
    const found = await this.prisma.$queryRaw<
      Array<{ sku: string; name: string }>
    >(Prisma.sql`
      SELECT k.sku, (array_agg(k.name ORDER BY k.name))[1] AS name
        FROM unnest(${ids}::text[]) AS s(id)
        CROSS JOIN LATERAL (
          SELECT i.sku, i.name FROM inventory_items i
           WHERE i.business_id = s.id AND i.is_active
             ${after !== null ? Prisma.sql`AND i.sku > ${after}` : Prisma.empty}
             ${search ? Prisma.sql`AND (i.sku ILIKE ${search} OR i.name ILIKE ${search})` : Prisma.empty}
           ORDER BY i.sku LIMIT ${limit + 1}
        ) k
       GROUP BY k.sku
       ORDER BY k.sku
       LIMIT ${limit + 1}`);
    return {
      rows: found.slice(0, limit).map((f) => ({
        key: f.sku,
        name: f.name,
        sku: f.sku,
        styleCode: null,
        variants: [],
      })),
      more: found.length > limit,
    };
  }

  /** On hand + in transit per (SKU, outlet) for a page of SKUs. */
  private skuCells(
    outlets: readonly HqOutlet[],
    keys: string[],
  ): Promise<StockCellRow[]> {
    const ids = outlets.map((o) => o.businessId);
    return this.prisma.$queryRaw<StockCellRow[]>(Prisma.sql`
      WITH scope(id, joined_at) AS (VALUES ${scopeValues(outlets)}),
      hand AS (
        SELECT i.business_id, i.sku AS key,
               ${HAND_UNITS_SQL}
               SUM(i.stock_base) AS on_hand,
               SUM(round(greatest(i.stock_base, 0) * i.avg_cost_base, 2)) AS value
          FROM inventory_items i
         WHERE i.business_id = ANY(${ids}::text[])
           AND i.sku = ANY(${keys}::text[]) AND i.is_active
         GROUP BY i.business_id, i.sku
      ),
      transit AS (
        -- Keyed by the destination's stock item SKU (where the goods land:
        -- to_item_id once resolved), else the line's SKU.
        SELECT t.to_business_id AS business_id, COALESCE(di.sku, l.sku) AS key,
               MIN(l.base_unit) AS base_unit,
               SUM(greatest(l.qty_sent_base - l.qty_received_base - l.qty_damaged_base, 0)) AS qty,
               SUM(round(greatest(l.qty_sent_base - l.qty_received_base - l.qty_damaged_base, 0) * COALESCE(l.unit_cost_base, 0), 2)) AS value
          FROM stock_transfers t
          JOIN scope s ON s.id = t.to_business_id AND t.dispatched_at >= s.joined_at
          JOIN stock_transfer_lines l
            ON l.transfer_id = t.id AND l.business_id = t.business_id
          LEFT JOIN inventory_items di
            ON di.business_id = t.to_business_id AND di.id = l.to_item_id
         WHERE t.to_business_id = ANY(${ids}::text[])
           AND t.status IN (${Prisma.join([...IN_TRANSIT_STATUSES])})
           AND COALESCE(di.sku, l.sku) = ANY(${keys}::text[])
         GROUP BY 1, 2
      )
      SELECT COALESCE(h.business_id, tr.business_id) AS business_id,
             COALESCE(h.key, tr.key) AS key, NULL::text AS variant_id,
             ${CELL_UNITS_SQL}
             COALESCE(h.on_hand, 0) AS on_hand, COALESCE(h.value, 0) AS value,
             COALESCE(tr.qty, 0) AS in_transit, COALESCE(tr.value, 0) AS in_transit_value
        FROM hand h
        FULL JOIN transit tr ON tr.business_id = h.business_id AND tr.key = h.key`);
  }

  /**
   * On hand + in transit per (style, variant, outlet) for a page of brand
   * items, through each outlet's own stock links: the CAT-9 rule transfers
   * and POs use (`brandStockLinkSql`: a variant's option recipe, or the base
   * recipe of an item without variants; never a modifier option), usable
   * only with exactly one stock item, one recipe per (item, variant).
   *
   * A stock item linked by several styles counts once, under its first
   * owner (item id, variant id, recipe id) over **all** the outlet's links,
   * not just this page's, so pages add up to the outlet's total.
   *
   * In transit: a line lands on the destination's stock item (`to_item_id`,
   * else the same SKU) and counts under that item's owner; a line whose
   * destination item has no style link counts under the line's own catalog
   * variant when that is one of the page's styles.
   */
  private styleCells(
    outlets: readonly HqOutlet[],
    catalogId: string,
    slots: ReadonlyArray<{ itemId: string; variantId: string | null }>,
  ): Promise<StockCellRow[]> {
    const ids = outlets.map((o) => o.businessId);
    const keys = [...new Set(slots.map((x) => x.itemId))];
    const slotValues = Prisma.join(
      slots.map(
        (x) => Prisma.sql`(${x.itemId}::text, ${x.variantId ?? ''}::text)`,
      ),
    );
    const single = (alias: string) =>
      Prisma.sql`(SELECT COUNT(DISTINCT x.inventory_item_id) FROM recipe_lines x
                   WHERE x.recipe_id = ${Prisma.raw(alias)}.id
                     AND x.business_id = ${Prisma.raw(alias)}.business_id) = 1`;
    // Some other usable link of the same stock item that owns it first.
    const ownedBy = (inv: Prisma.Sql, biz: Prisma.Sql, earlier: Prisma.Sql) =>
      Prisma.sql`EXISTS (
        SELECT 1 FROM recipe_lines ol
          JOIN recipes r2 ON r2.id = ol.recipe_id AND r2.business_id = ol.business_id
         WHERE ol.business_id = ${biz} AND ol.inventory_item_id = ${inv}
           AND ${brandStockLinkSql(catalogId, 'r2')} AND ${single('r2')}
           AND ${earlier})`;
    return this.prisma.$queryRaw<StockCellRow[]>(Prisma.sql`
      WITH scope(id, joined_at) AS (VALUES ${scopeValues(outlets)}),
      page(item_id, variant_key) AS (VALUES ${slotValues}),
      cand AS (
        SELECT r.id, r.business_id, r.menu_item_id AS item_id, r.option_id AS variant_id,
               MIN(rl.inventory_item_id) AS inventory_item_id
          FROM recipes r
          JOIN recipe_lines rl ON rl.recipe_id = r.id AND rl.business_id = r.business_id
         WHERE r.business_id = ANY(${ids}::text[])
           AND r.menu_item_id = ANY(${keys}::text[])
           AND ${brandStockLinkSql(catalogId, 'r')}
         GROUP BY r.id, r.business_id, r.menu_item_id, r.option_id
        HAVING COUNT(DISTINCT rl.inventory_item_id) = 1
      ),
      slot AS (
        SELECT DISTINCT ON (c.business_id, c.item_id, c.variant_id) c.*
          FROM cand c
         ORDER BY c.business_id, c.item_id, c.variant_id, c.id
      ),
      links AS (
        SELECT k.business_id, k.item_id, k.variant_id, k.inventory_item_id
          FROM slot k
         WHERE NOT ${ownedBy(
           Prisma.sql`k.inventory_item_id`,
           Prisma.sql`k.business_id`,
           Prisma.sql`(r2.menu_item_id, COALESCE(r2.option_id, ''), r2.id)
                    < (k.item_id, COALESCE(k.variant_id, ''), k.id)`,
         )}
      ),
      hand AS (
        SELECT k.business_id, k.item_id AS key, k.variant_id,
               ${HAND_UNITS_SQL}
               SUM(i.stock_base) AS on_hand,
               SUM(round(greatest(i.stock_base, 0) * i.avg_cost_base, 2)) AS value
          FROM links k
          JOIN inventory_items i
            ON i.business_id = k.business_id AND i.id = k.inventory_item_id
         WHERE i.is_active
         GROUP BY k.business_id, k.item_id, k.variant_id
      ),
      transit_lines AS (
        SELECT t.to_business_id AS business_id, l.catalog_item_id, l.variant_id,
               COALESCE(l.to_item_id, di.id) AS dest_item, l.base_unit,
               greatest(l.qty_sent_base - l.qty_received_base - l.qty_damaged_base, 0) AS qty,
               COALESCE(l.unit_cost_base, 0) AS unit_cost
          FROM stock_transfers t
          JOIN scope s ON s.id = t.to_business_id AND t.dispatched_at >= s.joined_at
          JOIN stock_transfer_lines l
            ON l.transfer_id = t.id AND l.business_id = t.business_id
          LEFT JOIN inventory_items di
            ON l.to_item_id IS NULL AND di.business_id = t.to_business_id AND di.sku = l.sku
         WHERE t.to_business_id = ANY(${ids}::text[])
           AND t.status IN (${Prisma.join([...IN_TRANSIT_STATUSES])})
      ),
      transit_mapped AS (
        SELECT tl.business_id, tl.base_unit, tl.qty, tl.unit_cost,
               CASE WHEN k.item_id IS NOT NULL THEN k.item_id
                    WHEN p.item_id IS NOT NULL THEN tl.catalog_item_id END AS key,
               CASE WHEN k.item_id IS NOT NULL THEN k.variant_id
                    WHEN p.item_id IS NOT NULL THEN tl.variant_id END AS variant_id
          FROM transit_lines tl
          LEFT JOIN links k
            ON k.business_id = tl.business_id AND k.inventory_item_id = tl.dest_item
          LEFT JOIN page p
            ON k.item_id IS NULL
           AND p.item_id = tl.catalog_item_id
           AND p.variant_key = COALESCE(tl.variant_id, '')
           AND (tl.dest_item IS NULL OR NOT ${ownedBy(
             Prisma.sql`tl.dest_item`,
             Prisma.sql`tl.business_id`,
             Prisma.sql`TRUE`,
           )})
      ),
      transit AS (
        SELECT business_id, key, variant_id,
               MIN(base_unit) AS base_unit,
               SUM(qty) AS qty,
               SUM(round(qty * unit_cost, 2)) AS value
          FROM transit_mapped
         WHERE key IS NOT NULL
         GROUP BY 1, 2, 3
      )
      SELECT COALESCE(h.business_id, tr.business_id) AS business_id,
             COALESCE(h.key, tr.key) AS key,
             COALESCE(h.variant_id, tr.variant_id) AS variant_id,
             ${CELL_UNITS_SQL}
             COALESCE(h.on_hand, 0) AS on_hand, COALESCE(h.value, 0) AS value,
             COALESCE(tr.qty, 0) AS in_transit, COALESCE(tr.value, 0) AS in_transit_value
        FROM hand h
        FULL JOIN transit tr
          ON tr.business_id = h.business_id AND tr.key = h.key
         AND tr.variant_id IS NOT DISTINCT FROM h.variant_id`);
  }

  /** Every active item per outlet, the outlet's own stock-value formula. */
  private async outletTotals(
    outlets: readonly HqOutlet[],
    money: boolean,
  ): Promise<HqStockOutletTotalDto[]> {
    const ids = outlets.map((o) => o.businessId);
    const rows = await this.prisma.$queryRaw<
      Array<{
        business_id: string;
        items: number;
        value: Prisma.Decimal | string | null;
        in_transit_value: Prisma.Decimal | string | null;
      }>
    >(Prisma.sql`
      WITH scope(id, joined_at) AS (VALUES ${scopeValues(outlets)}),
      hand AS (
        SELECT i.business_id, COUNT(*)::int AS items,
               SUM(round(greatest(i.stock_base, 0) * i.avg_cost_base, 2)) AS value
          FROM inventory_items i
         WHERE i.business_id = ANY(${ids}::text[]) AND i.is_active
         GROUP BY i.business_id
      ),
      transit AS (
        SELECT t.to_business_id AS business_id,
               SUM(round(greatest(l.qty_sent_base - l.qty_received_base - l.qty_damaged_base, 0) * COALESCE(l.unit_cost_base, 0), 2)) AS value
          FROM stock_transfers t
          JOIN scope s ON s.id = t.to_business_id AND t.dispatched_at >= s.joined_at
          JOIN stock_transfer_lines l
            ON l.transfer_id = t.id AND l.business_id = t.business_id
         WHERE t.to_business_id = ANY(${ids}::text[])
           AND t.status IN (${Prisma.join([...IN_TRANSIT_STATUSES])})
         GROUP BY t.to_business_id
      )
      SELECT s.id AS business_id, COALESCE(h.items, 0)::int AS items,
             COALESCE(h.value, 0) AS value, COALESCE(tr.value, 0) AS in_transit_value
        FROM scope s
        LEFT JOIN hand h ON h.business_id = s.id
        LEFT JOIN transit tr ON tr.business_id = s.id`);
    const byId = new Map(rows.map((r) => [r.business_id, r]));
    return outlets.map((o) => {
      const r = byId.get(o.businessId);
      return {
        businessId: o.businessId,
        currency: o.currency,
        items: r ? Number(r.items) : 0,
        value: money ? m2(DEC(r?.value)) : null,
        inTransitValue: money ? m2(DEC(r?.in_transit_value)) : null,
      };
    });
  }

  private stockRow(
    r: {
      key: string;
      name: string;
      sku: string | null;
      styleCode: string | null;
      variants: Array<{ id: string; label: string; sku: string | null }>;
    },
    cells: StockCellRow[],
    currencyOf: ReadonlyMap<string, string>,
    money: boolean,
    withVariants: boolean,
  ): HqStockRowDto {
    // One cell per outlet: variant rows of a style added up.
    const perOutlet = new Map<
      string,
      { units: Set<string | null>; cell: CellSum }
    >();
    for (const c of cells) {
      const e = perOutlet.get(c.business_id) ?? {
        units: new Set<string | null>(),
        cell: emptySum(),
      };
      e.units.add(c.base_unit);
      addSum(e.cell, c);
      perOutlet.set(c.business_id, e);
    }
    const units = new Set<string | null>();
    for (const e of perOutlet.values()) e.units.forEach((u) => units.add(u));
    const unit = units.size === 1 ? [...units][0] : null;
    const displayUnit = rowDisplayUnit(unit, cells);

    const totals = new Map<string, { v: Prisma.Decimal; t: Prisma.Decimal }>();
    let onHand = DEC(0);
    let inTransit = DEC(0);
    const outCells: HqStockCellDto[] = [];
    for (const [businessId, e] of perOutlet) {
      onHand = onHand.plus(e.cell.onHand);
      inTransit = inTransit.plus(e.cell.inTransit);
      const cur = currencyOf.get(businessId) ?? '';
      const t = totals.get(cur) ?? { v: DEC(0), t: DEC(0) };
      t.v = t.v.plus(e.cell.value);
      t.t = t.t.plus(e.cell.inTransitValue);
      totals.set(cur, t);
      outCells.push(cellDto(businessId, e.cell, money));
    }

    const row: HqStockRowDto = {
      key: r.key,
      name: r.name,
      sku: r.sku,
      styleCode: r.styleCode,
      baseUnit: unit,
      displayUnit,
      onHand: unit ? q3(onHand) : null,
      inTransit: unit ? q3(inTransit) : null,
      totals: money
        ? [...totals.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([currency, t]) => ({
              currency,
              value: m2(t.v),
              inTransitValue: m2(t.t),
            }))
        : [],
      cells: outCells,
    };
    if (withVariants) {
      const known = new Map(r.variants.map((v) => [v.id, v]));
      const ids = [
        ...r.variants.map((v) => v.id),
        ...new Set(
          cells.map((c) => c.variant_id ?? '').filter((v) => !known.has(v)),
        ),
      ];
      row.variants = ids.flatMap((id): HqStockVariantDto[] => {
        const mine = cells.filter((c) => (c.variant_id ?? '') === id);
        const v = known.get(id);
        if (!v && !mine.length) return [];
        return [
          {
            variantId: id,
            label: v?.label ?? (id ? id : 'No size or colour'),
            sku: v?.sku ?? null,
            cells: mine.map((c) => {
              const s = emptySum();
              addSum(s, c);
              return cellDto(c.business_id, s, money);
            }),
          },
        ];
      });
    }
    return row;
  }
}

interface CellSum {
  onHand: Prisma.Decimal;
  inTransit: Prisma.Decimal;
  value: Prisma.Decimal;
  inTransitValue: Prisma.Decimal;
}

const emptySum = (): CellSum => ({
  onHand: DEC(0),
  inTransit: DEC(0),
  value: DEC(0),
  inTransitValue: DEC(0),
});

/**
 * CQ-25: the unit a row's quantities are shown in: the outlets' one display
 * unit for the item (kg for stock kept in g), else null (shown in the base
 * unit). Only when the base unit agrees: quantities stay base units either
 * way, the client converts (`formatQuantity`).
 */
export function rowDisplayUnit(
  baseUnit: string | null,
  cells: ReadonlyArray<Pick<StockCellRow, 'display_unit'>>,
): string | null {
  if (!baseUnit) return null;
  const units = new Set(
    cells.flatMap((c) => (c.display_unit ? [c.display_unit] : [])),
  );
  return units.size === 1 ? [...units][0] : null;
}

function addSum(s: CellSum, c: StockCellRow): void {
  s.onHand = s.onHand.plus(DEC(c.on_hand));
  s.inTransit = s.inTransit.plus(DEC(c.in_transit));
  s.value = s.value.plus(DEC(c.value));
  s.inTransitValue = s.inTransitValue.plus(DEC(c.in_transit_value));
}

function cellDto(
  businessId: string,
  s: CellSum,
  money: boolean,
): HqStockCellDto {
  return {
    businessId,
    onHand: q3(s.onHand),
    inTransit: q3(s.inTransit),
    value: money ? m2(s.value) : null,
    inTransitValue: money ? m2(s.inTransitValue) : null,
  };
}

/** Outlet totals added per currency (each outlet in its own currency). */
export function currencyTotals(
  totals: readonly HqStockOutletTotalDto[],
): HqStockMoneyDto[] {
  const by = new Map<string, { v: Prisma.Decimal; t: Prisma.Decimal }>();
  for (const t of totals) {
    const e = by.get(t.currency) ?? { v: DEC(0), t: DEC(0) };
    e.v = e.v.plus(DEC(t.value));
    e.t = e.t.plus(DEC(t.inTransitValue));
    by.set(t.currency, e);
  }
  return [...by.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, e]) => ({
      currency,
      value: m2(e.v),
      inTransitValue: m2(e.t),
    }));
}

/** A user's search text as a literal `ILIKE` fragment. */
function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}
