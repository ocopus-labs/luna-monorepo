import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { dbFanoutLimit, limitConcurrency } from 'src/lib/db';
import { TableService } from 'src/modules/table/table.service';
import { TtlMemo } from 'src/lib/cache/ttl-memo';
import {
  startOfDayOffsetInTz,
  wallClockMinutesOf,
} from 'src/lib/common/utils/date.util';
import {
  changeOf,
  compareRange,
  orderCounts,
  placedOrdersByHour,
  salesFigures,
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
    private readonly tables: TableService,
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
    restaurantId: string,
    now: Date = new Date(),
  ): Promise<OwnerHomeTodayDto> {
    if (!this.cache || HOME_CACHE_TTL_MS <= 0) {
      return (await this.compute(restaurantId, now)).dto;
    }
    const generation = this.cache.localGeneration(restaurantId);
    const version = await this.cache.version(restaurantId);
    if (version === 'x') return (await this.compute(restaurantId, now)).dto;
    const started = Date.now();
    const hit = await this.responses.remember(
      `${restaurantId}|${version}|${generation}`,
      async () => {
        const { dto, rangeEnd } = await this.compute(restaurantId, now);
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
    restaurantId: string,
    now: Date,
  ): Promise<{ dto: OwnerHomeTodayDto; rangeEnd: number }> {
    const { ctx, range } = await this.analytics.range(restaurantId, {}, now);
    const cmp = compareRange(range, now);
    const base = { scope: restaurantId, currency: ctx.currency };
    const hourWindow = {
      restaurantId,
      currency: ctx.currency,
      timeZone: ctx.timeZone,
    };
    const todayStart = startOfDayOffsetInTz(now, 0, ctx.timeZone);
    const tomorrow = startOfDayOffsetInTz(now, 1, ctx.timeZone);
    // At most DB_FANOUT_LIMIT reads at once (throughput-tuning §5). Counts,
    // live, pending, both hour series, today's trading hours and the tables
    // are one statement (perf PR 2); the 28 days before today are cached.
    const run = limitConcurrency(dbFanoutLimit());
    const [current, previous, figures, pastTrading] = await Promise.all([
      run(() => salesFigures(this.prisma, { ...base, window: cmp.current })),
      run(() => salesFigures(this.prisma, { ...base, window: cmp.previous })),
      run(() =>
        this.figures(
          restaurantId,
          ctx,
          range,
          cmp.ghost,
          { start: todayStart, end: tomorrow },
          hourWindow,
        ),
      ),
      run(() =>
        this.pastTrading.remember(
          `${restaurantId}|${ctx.timeZone}|${todayStart.toISOString()}`,
          async () => ({
            span: await tradingHours(this.prisma, restaurantId, ctx.timeZone, {
              start: startOfDayOffsetInTz(now, -28, ctx.timeZone),
              end: todayStart,
            }),
          }),
          () => Date.now() + (tomorrow.getTime() - now.getTime()),
        ),
      ),
    ]);
    const { counts, live, hours, previousHours: ghost, tables } = figures;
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
        value: h.value,
        previousValue: ghost[i]?.value ?? 0,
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
  private async figures(
    restaurantId: string,
    ctx: { currency: string; timeZone: string; enabledFeatures: string[] },
    range: { start: Date; end: Date },
    ghost: { start: Date; end: Date },
    today: { start: Date; end: Date },
    hourWindow: { restaurantId: string; currency: string; timeZone: string },
  ) {
    const withTables = ctx.enabledFeatures.includes('tables');
    try {
      return await homeFigures(this.prisma, {
        restaurantId,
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
        `owner-home figures statement failed for ${restaurantId}, reading part by part: ${String(err)}`,
      );
    }
    const [counts, live, pending, hours, previousHours, todayTrading, stats] =
      await Promise.all([
        orderCounts(this.prisma, restaurantId, range),
        liveOrders(this.prisma, restaurantId),
        this.prisma.order.count({
          where: {
            restaurantId,
            status: 'pending_approval',
            deletedAt: null,
          },
        }),
        placedOrdersByHour(this.prisma, { ...hourWindow, window: range }),
        placedOrdersByHour(this.prisma, { ...hourWindow, window: ghost }),
        tradingHours(this.prisma, restaurantId, ctx.timeZone, today),
        withTables ? this.tables.getTableStats(restaurantId) : null,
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
