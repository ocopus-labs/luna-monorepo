import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { dbFanoutLimit, limitConcurrency } from 'src/lib/db';
import {
  TABLE_STATS,
  type TableStatsReader,
} from 'src/lib/packs/table-stats.port';
import { TtlMemo } from 'src/lib/cache/ttl-memo';
import {
  startOfDayOffsetInTz,
  wallClockMinutesOf,
} from 'src/lib/common/utils/date.util';
import {
  changeOf,
  compareRange,
  netSalesByHour,
  orderCounts,
  placedOrdersByHour,
  salesFigures,
  type InstantWindow,
} from 'src/lib/reporting';
import { AnalyticsService, comparisonDto, rangeDto } from './analytics.service';
import { AnalyticsCacheService } from './analytics-cache.service';
import type { OwnerHomeTodayDto } from './dto/owner-home.dto';
import {
  homeFigures,
  liveOrders,
  mergeTradingHours,
  tradingHours,
} from './home.queries';
import { HOME_CACHE_TTL_MS } from './home-cache';

/**
 * Owner home's "Today" (NAT-08, native-apps-brief §2.2). No new
 * aggregates: the analytics overview's `salesFigures` (net sales, bills,
 * average bill, same-weekday deltas cut at the same time), the home's order
 * counts and live lines, and the table stats, composed for a phone. Today is
 * the outlet's business day in its timezone; every money figure is in the
 * outlet's currency with other-currency rows excluded and counted.
 * Role-gated on the controller (owners and managers with analytics:view;
 * never STAFF or ACCOUNTANT).
 */
@Injectable()
export class OwnerHomeService {
  private readonly logger = new Logger(OwnerHomeService.name);
  /** Computed "Today"s (perf PR 2), per business; see `HomeService.getHome`. */
  private readonly responses = new TtlMemo<{
    dto: OwnerHomeTodayDto;
    until: number;
  }>(5_000);
  /** Trading hours of the 28 days before today, per business day. */
  private readonly pastTrading = new TtlMemo<{
    span: { first: number; last: number } | null;
  }>(20_000);

  constructor(
    private readonly prisma: PrismaService,
    private readonly analytics: AnalyticsService,
    // ORD-2: the table pack's figures through a read port (no pack import).
    @Inject(TABLE_STATS) private readonly tables: TableStatsReader,
    @Optional() private readonly cache?: AnalyticsCacheService,
  ) {}

  /**
   * "Today", served from the same short per-instance cache as the home
   * (perf PR 2): keyed by business, the shared analytics version (bumped by
   * every order and money event) and this instance's own generation, kept
   * at most `HOME_CACHE_TTL_MS` and never past the business day. The route
   * is owners and managers only, and the payload doesn't vary between them.
   */
  async today(
    businessId: string,
    now: Date = new Date(),
  ): Promise<OwnerHomeTodayDto> {
    if (!this.cache || HOME_CACHE_TTL_MS <= 0) {
      return (await this.compute(businessId, now)).dto;
    }
    const generation = this.cache.localGeneration(businessId);
    const version = await this.cache.version(businessId);
    if (version === 'x') return (await this.compute(businessId, now)).dto;
    const started = Date.now();
    const hit = await this.responses.remember(
      `${businessId}|${version}|${generation}`,
      async () => {
        const { dto, rangeEnd } = await this.compute(businessId, now);
        return {
          dto,
          until:
            started + Math.min(HOME_CACHE_TTL_MS, rangeEnd - now.getTime()),
        };
      },
      (v) => v.until,
    );
    return hit.dto;
  }

  private async compute(
    businessId: string,
    now: Date,
  ): Promise<{ dto: OwnerHomeTodayDto; rangeEnd: number }> {
    const { ctx, range } = await this.analytics.range(businessId, {}, now);
    const cmp = compareRange(range, now);
    const base = { scope: businessId, currency: ctx.currency };
    const hourWindow = {
      businessId,
      currency: ctx.currency,
      timeZone: ctx.timeZone,
    };
    const todayStart = startOfDayOffsetInTz(now, 0, ctx.timeZone);
    const tomorrow = startOfDayOffsetInTz(now, 1, ctx.timeZone);
    // At most DB_FANOUT_LIMIT reads at once (throughput-tuning §5). Counts,
    // live, pending, both hour series, today's trading hours and the tables
    // are one statement (perf PR 2); the 28 days before today are cached.
    const run = limitConcurrency(dbFanoutLimit());
    const [current, previous, figures, pastTrading, netHours, netGhost] =
      await Promise.all([
        run(() => salesFigures(this.prisma, { ...base, window: cmp.current })),
        run(() => salesFigures(this.prisma, { ...base, window: cmp.previous })),
        run(() =>
          this.figures(
            businessId,
            ctx,
            range,
            cmp.ghost,
            { start: todayStart, end: tomorrow },
            hourWindow,
          ),
        ),
        run(() => this.pastTradingSpan(businessId, ctx.timeZone, now)),
        // CQ-5 (RE-8): the hour chart under "Net sales" by the headline's rule.
        run(() => this.netHours({ ...base, timeZone: ctx.timeZone }, range)),
        run(() =>
          this.netHours({ ...base, timeZone: ctx.timeZone }, cmp.ghost),
        ),
      ]);
    const { counts, live, hours, tables } = figures;
    const pending = figures.pending ?? 0;
    const trading = mergeTradingHours(pastTrading.span, figures.todayTrading);

    const dto: OwnerHomeTodayDto = {
      asOf: now.toISOString(),
      range: rangeDto(range),
      currency: ctx.currency,
      comparison: comparisonDto(cmp),
      netSales: {
        value: current.netSales,
        compare: changeOf(current.netSales, previous.netSales),
      },
      bills: {
        value: current.bills,
        compare: changeOf(current.bills, previous.bills),
      },
      averageBill: {
        value: current.averageBill,
        compare:
          current.averageBill !== null && previous.averageBill !== null
            ? changeOf(current.averageBill, previous.averageBill)
            : null,
      },
      orders: counts.orders,
      openOrders: live.openOrders,
      pendingOrders: pending,
      tables: tables
        ? { occupied: tables.occupied, total: tables.total }
        : null,
      hours: hours.map((h, i) => ({
        hour: h.hour,
        value: netHours[i] ?? 0,
        previousValue: netGhost[i] ?? 0,
      })),
      currentHour: Math.floor(wallClockMinutesOf(now, ctx.timeZone) / 60),
      tradingHours: trading,
      excluded: current.excluded,
    };
    return { dto, rangeEnd: range.end.getTime() };
  }

  /**
   * Counts, live, pending, hours, today's trading hours and the tables in
   * one statement (`homeFigures`); the old separate reads if it fails.
   */
  /** Net sales per hour of one window, by the headline's rule (CQ-5, RE-8). */
  private netHours(
    q: { scope: string; currency: string; timeZone: string },
    window: InstantWindow,
  ): Promise<number[]> {
    return netSalesByHour(this.prisma, { ...q, window });
  }

  /** Trading hours of the 28 days before today, cached until the day ends. */
  private pastTradingSpan(businessId: string, timeZone: string, now: Date) {
    const todayStart = startOfDayOffsetInTz(now, 0, timeZone);
    const tomorrow = startOfDayOffsetInTz(now, 1, timeZone);
    return this.pastTrading.remember(
      `${businessId}|${timeZone}|${todayStart.toISOString()}`,
      async () => ({
        span: await tradingHours(this.prisma, businessId, timeZone, {
          start: startOfDayOffsetInTz(now, -28, timeZone),
          end: todayStart,
        }),
      }),
      () => Date.now() + (tomorrow.getTime() - now.getTime()),
    );
  }

  private async figures(
    businessId: string,
    ctx: { currency: string; timeZone: string; enabledFeatures: string[] },
    range: { start: Date; end: Date },
    ghost: { start: Date; end: Date },
    today: { start: Date; end: Date },
    hourWindow: { businessId: string; currency: string; timeZone: string },
  ) {
    const withTables = ctx.enabledFeatures.includes('tables');
    try {
      return await homeFigures(this.prisma, {
        businessId,
        currency: ctx.currency,
        timeZone: ctx.timeZone,
        range,
        ghost,
        today,
        tables: withTables,
        pending: true,
      });
    } catch (err) {
      this.logger.warn(
        `owner-home figures statement failed for ${businessId}, reading part by part: ${String(err)}`,
      );
    }
    const [counts, live, pending, hours, previousHours, todayTrading, stats] =
      await Promise.all([
        orderCounts(this.prisma, businessId, range),
        liveOrders(this.prisma, businessId),
        this.prisma.order.count({
          where: {
            businessId,
            status: 'pending_approval',
            deletedAt: null,
          },
        }),
        placedOrdersByHour(this.prisma, { ...hourWindow, window: range }),
        placedOrdersByHour(this.prisma, { ...hourWindow, window: ghost }),
        tradingHours(this.prisma, businessId, ctx.timeZone, today),
        withTables ? this.tables.getTableStats(businessId) : null,
      ]);
    return {
      counts,
      live,
      pending,
      hours,
      previousHours,
      todayTrading,
      tables: stats
        ? {
            total: stats.total,
            occupied: stats.occupied,
            totalCapacity: stats.totalCapacity,
            occupiedCapacity: stats.occupiedCapacity,
          }
        : null,
    };
  }
}
