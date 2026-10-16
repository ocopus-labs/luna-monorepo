import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { dbFanoutLimit, limitConcurrency } from 'src/lib/db';
import { TableService } from 'src/modules/table/table.service';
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
import type { OwnerHomeTodayDto } from './dto/owner-home.dto';
import { liveOrders, tradingHours } from './home.queries';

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
  constructor(
    private readonly prisma: PrismaService,
    private readonly analytics: AnalyticsService,
    private readonly tables: TableService,
  ) {}

  async today(
    restaurantId: string,
    now: Date = new Date(),
  ): Promise<OwnerHomeTodayDto> {
    const { ctx, range } = await this.analytics.range(restaurantId, {}, now);
    const cmp = compareRange(range, now);
    const base = { scope: restaurantId, currency: ctx.currency };
    const hourWindow = {
      restaurantId,
      currency: ctx.currency,
      timeZone: ctx.timeZone,
    };
    type TableStats = Awaited<ReturnType<TableService['getTableStats']>>;
    // At most DB_FANOUT_LIMIT reads at once (throughput-tuning §5).
    const run = limitConcurrency(dbFanoutLimit());
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- typed for tsc; the lint program resolves TableService's return as any (same as home.service)
    const tableStats: Promise<TableStats | null> = ctx.enabledFeatures.includes(
      'tables',
    )
      ? run(() => this.tables.getTableStats(restaurantId))
      : Promise.resolve(null);
    const [
      current,
      previous,
      counts,
      live,
      pending,
      hours,
      ghost,
      trading,
      tables,
    ] = await Promise.all([
      run(() => salesFigures(this.prisma, { ...base, window: cmp.current })),
      run(() => salesFigures(this.prisma, { ...base, window: cmp.previous })),
      run(() => orderCounts(this.prisma, restaurantId, range)),
      run(() => liveOrders(this.prisma, restaurantId)),
      run(() =>
        this.prisma.order.count({
          where: {
            restaurantId,
            status: 'pending_approval',
            deletedAt: null,
          },
        }),
      ),
      run(() =>
        placedOrdersByHour(this.prisma, { ...hourWindow, window: range }),
      ),
      run(() =>
        placedOrdersByHour(this.prisma, { ...hourWindow, window: cmp.ghost }),
      ),
      run(() =>
        tradingHours(this.prisma, restaurantId, ctx.timeZone, {
          start: startOfDayOffsetInTz(now, -28, ctx.timeZone),
          end: startOfDayOffsetInTz(now, 1, ctx.timeZone),
        }),
      ),
      tableStats,
    ]);

    return {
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
  }
}
