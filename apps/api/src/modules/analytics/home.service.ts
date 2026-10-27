import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { USER_ROLES } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { dbFanoutLimit, limitConcurrency } from 'src/lib/db';
import {
  TABLE_STATS,
  type TableStatsReader,
} from 'src/lib/packs/table-stats.port';
import { CashDrawerService } from 'src/modules/cash-drawer';
import { ExpenseService } from 'src/modules/expense';
import { InventoryService } from 'src/modules/inventory';
import { TeamClockService } from 'src/modules/team';
import { TtlMemo } from 'src/lib/cache/ttl-memo';
import {
  formatDateOnlyInTz,
  formatTimeInTz,
  startOfDayOffsetInTz,
  wallClockMinutesOf,
} from 'src/lib/common/utils/date.util';
import {
  compareRange,
  isToday,
  itemSales,
  orderCounts,
  placedOrdersByHour,
  type AnalyticsRangeQuery,
} from 'src/lib/reporting';
import { AnalyticsService, comparisonDto, rangeDto } from './analytics.service';
import { AnalyticsCacheService } from './analytics-cache.service';
import { HOME_CACHE_TTL_MS, stableRangeQuery } from './home-cache';
import type {
  HomeDrawerDto,
  HomeKitchenDto,
  HomeLineErrorDto,
  HomeLowStockDto,
  HomeResponseDto,
  HomeTransfersDto,
} from './dto/home.dto';
import {
  firstOrderAt,
  homeFigures,
  liveOrders,
  mergeTradingHours,
  nextBooking,
  recentOrdersInRange,
  tradingHours,
  type HomeFigures,
  type HomeFiguresQuery,
} from './home.queries';

/** Approvals and on-duty lines: MANAGER and above (§4). */
const MANAGER_PLUS: readonly string[] = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
];

/** Late-ticket threshold for the kitchen line (no KDS setting yet; default). */
export const KITCHEN_SLA_MINUTES = 20;

export { HOME_CACHE_TTL_MS, stableRangeQuery } from './home-cache';

type TradingSpan = { first: number; last: number } | null;

/**
 * The business home's operational block (analytics-brief §6.1, §7.2,
 * BE-ANA-07): member-readable and money-free (STAFF read it; the money is
 * `analytics/overview`). The live lines (M27–M30) are composed in parallel
 * and each is `null` with an `errors[]` entry on its own failure, so one
 * failing line never fails the call. A line whose feature is off is `null`
 * and its query never runs. Uncached (BE-ANA-11).
 */
@Injectable()
export class HomeService {
  private readonly logger = new Logger(HomeService.name);

  /** Computed homes (perf PR 2); keys start with the business id. */
  private readonly responses = new TtlMemo<{
    dto: HomeResponseDto;
    until: number;
  }>(5_000);
  /**
   * Trading hours of the 28 days before today, per business and business
   * day: closed days can't move (today's part comes live with the figures).
   */
  private readonly pastTrading = new TtlMemo<{ span: TradingSpan }>(20_000);
  /** The first order ever, once there is one (it doesn't move after). */
  private readonly firstOrders = new TtlMemo<Date>(20_000);

  constructor(
    private readonly prisma: PrismaService,
    private readonly analytics: AnalyticsService,
    // ORD-2: the table pack's figures through a read port (no pack import).
    @Inject(TABLE_STATS) private readonly tables: TableStatsReader,
    private readonly drawers: CashDrawerService,
    private readonly expenses: ExpenseService,
    private readonly inventory: InventoryService,
    private readonly clock: TeamClockService,
    @Optional() private readonly cache?: AnalyticsCacheService,
  ) {}

  /**
   * The home, served from a short per-instance cache (perf PR 2) keyed by
   * business, manager-or-not (the only role difference in the payload: the
   * approvals and on-duty lines), the query, the shared analytics version
   * and this instance's own generation. A write on this instance retires
   * its entries before the response that made it is sent; one on another
   * instance as soon as its version bump lands. An entry never outlives its
   * own range (no yesterday after midnight) nor carries a failed line.
   */
  async getHome(
    businessId: string,
    query: AnalyticsRangeQuery,
    role: string,
    now: Date = new Date(),
  ): Promise<HomeResponseDto> {
    const manager = MANAGER_PLUS.includes(role);
    if (!this.cache || HOME_CACHE_TTL_MS <= 0) {
      return (await this.computeHome(businessId, query, role, now)).dto;
    }
    // Read before the version: a write landing in between leaves the key
    // on the older generation, never the reverse.
    const generation = this.cache.localGeneration(businessId);
    const version = await this.cache.version(businessId);
    if (version === 'x') {
      return (await this.computeHome(businessId, query, role, now)).dto;
    }
    const key = [
      businessId,
      manager ? 'm' : 's',
      stableRangeQuery(query),
      version,
      generation,
    ].join('|');
    const started = Date.now();
    const hit = await this.responses.remember(
      key,
      async () => {
        const { dto, rangeEnd } = await this.computeHome(
          businessId,
          query,
          role,
          now,
        );
        return {
          dto,
          until:
            dto.errors.length > 0
              ? 0
              : // Never past the range's own end (no yesterday after
                // midnight), measured on the clock the range was built on.
                started + Math.min(HOME_CACHE_TTL_MS, rangeEnd - now.getTime()),
        };
      },
      (v) => v.until,
    );
    return hit.dto;
  }

  private async computeHome(
    businessId: string,
    query: AnalyticsRangeQuery,
    role: string,
    now: Date,
  ): Promise<{ dto: HomeResponseDto; rangeEnd: number }> {
    const { ctx, range } = await this.analytics.range(businessId, query, now);
    const on = (slug: string) => ctx.enabledFeatures.includes(slug);
    const cmp = compareRange(range, now);
    const today = isToday(range, now);
    const manager = MANAGER_PLUS.includes(role);
    const errors: HomeLineErrorDto[] = [];

    /** A line that may fail on its own: null + an error entry. */
    const line = async <T>(
      name: string,
      run: () => Promise<T>,
    ): Promise<T | null> => {
      try {
        return await run();
      } catch (err) {
        this.logger.warn(
          `home line ${name} failed for ${businessId}: ${String(err)}`,
        );
        errors.push({ line: name, code: 'HOME_LINE_FAILED' });
        return null;
      }
    };
    const todayWindow = {
      start: startOfDayOffsetInTz(now, 0, ctx.timeZone),
      end: startOfDayOffsetInTz(now, 1, ctx.timeZone),
    };
    const figuresQuery: HomeFiguresQuery = {
      businessId,
      currency: ctx.currency,
      timeZone: ctx.timeZone,
      range,
      ghost: cmp.ghost,
      today: todayWindow,
      recent: true,
      tables: on('tables'),
      drawer: true,
      reservations:
        on('reservations') && today
          ? {
              todayKey: formatDateOnlyInTz(now, ctx.timeZone),
              nowTime: formatTimeInTz(now, ctx.timeZone),
            }
          : null,
    };

    // At most DB_FANOUT_LIMIT of these at once (throughput-tuning §5). The
    // order figures, tables, drawer and next booking are one statement
    // (perf PR 2); the 28 days of trading hours before today and the first
    // order are cached per business day.
    const run = limitConcurrency(dbFanoutLimit());
    const [
      figures,
      first,
      pastTrading,
      items,
      approvals,
      lowStock,
      onDuty,
      transfers,
    ] = await Promise.all([
      run(() => this.figures(figuresQuery, line)),
      run(() => this.firstOrderAt(businessId)),
      run(() => this.tradingBeforeToday(businessId, ctx.timeZone, now)),
      run(() =>
        itemSales(this.prisma, {
          businessId,
          currency: ctx.currency,
          window: range,
          limit: 5,
        }),
      ),
      on('expenses') && manager
        ? run(() =>
            line('approvals', async () => ({
              pending: (
                await this.expenses.findPending(businessId, { limit: 0 })
              ).total,
            })),
          )
        : null,
      on('inventory')
        ? run(() => line('lowStock', () => this.lowStockLine(businessId)))
        : null,
      on('team') && manager
        ? run(() =>
            line('onDuty', async () => ({
              count: (await this.clock.getActive(businessId)).count,
            })),
          )
        : null,
      // QA-F3 DSH-6: requests waiting on this outlet as the source.
      on('stock-transfers') && manager
        ? run(() => line('transfers', () => this.transfersLine(businessId)))
        : null,
    ]);
    const { counts, hours, previousHours, recent, live, tables, drawer } =
      figures;
    const reservations = figures.reservations;
    const trading = mergeTradingHours(pastTrading, figures.todayTrading);

    const kitchen: HomeKitchenDto | null =
      on('kds') && live
        ? {
            tickets: live.kitchenTickets,
            oldestAt: live.oldestTicketAt?.toISOString() ?? null,
            oldestMinutes: live.oldestTicketAt
              ? Math.max(
                  0,
                  Math.floor(
                    (now.getTime() - live.oldestTicketAt.getTime()) / 60_000,
                  ),
                )
              : null,
            slaMinutes: KITCHEN_SLA_MINUTES,
          }
        : null;

    const dto: HomeResponseDto = {
      asOf: now.toISOString(),
      range: rangeDto(range),
      isToday: today,
      firstOrderAt: first?.toISOString() ?? null,
      orders: counts,
      hours: {
        comparison: comparisonDto(cmp),
        buckets: hours.map((h, i) => ({
          hour: h.hour,
          orders: h.orders,
          previousOrders: previousHours[i]?.orders ?? 0,
        })),
        currentHour: today
          ? Math.floor(wallClockMinutesOf(now, ctx.timeZone) / 60)
          : null,
        tradingHours: trading,
      },
      topItems: items.items.map((i) => ({
        key: i.key,
        name: i.name,
        image: i.image,
        quantity: i.quantity,
      })),
      topItemsTotalQuantity: items.totalQuantity,
      recentOrders: recent.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        dailyNumber: o.dailyNumber,
        orderType: o.orderType,
        orderSource: o.orderSource,
        status: o.status,
        paymentStatus: o.paymentStatus,
        tableNumber: o.tableNumber,
        createdAt: o.createdAt.toISOString(),
      })),
      live: {
        openOrders: live?.openOrders ?? 0,
        kitchen,
        tables: tables
          ? {
              occupied: tables.occupied,
              total: tables.total,
              occupiedSeats: tables.occupiedCapacity,
              totalSeats: tables.totalCapacity,
            }
          : null,
        drawer,
        approvals,
        lowStock,
        reservations,
        onDuty,
        transfers,
      },
      features: {
        kds: on('kds'),
        tables: on('tables'),
        reservations: on('reservations'),
        inventory: on('inventory'),
        expenses: on('expenses'),
        team: on('team'),
        qrOrdering: on('qr-ordering'),
      },
      errors,
    };
    return { dto, rangeEnd: range.end.getTime() };
  }

  /**
   * The order figures and the tables, drawer and booking lines: one
   * statement (`homeFigures`). If it fails, the old per-line reads answer
   * instead, each line failing on its own as before (live orders, tables,
   * drawer and bookings become null with an `errors[]` entry).
   */
  private async figures(
    q: HomeFiguresQuery,
    line: <T>(name: string, run: () => Promise<T>) => Promise<T | null>,
  ): Promise<
    Omit<HomeFigures, 'live' | 'drawer'> & {
      live: HomeFigures['live'] | null;
      drawer: HomeDrawerDto | null;
    }
  > {
    try {
      const f = await homeFigures(this.prisma, q);
      return { ...f, drawer: drawerLineOf(f.drawer) };
    } catch (err) {
      this.logger.warn(
        `home figures statement failed for ${q.businessId}, reading line by line: ${String(err)}`,
      );
    }
    const hourWindow = {
      businessId: q.businessId,
      currency: q.currency,
      timeZone: q.timeZone,
    };
    const rid = q.businessId;
    const [counts, hours, previousHours, todayTrading, recent] =
      await Promise.all([
        orderCounts(this.prisma, rid, q.range),
        placedOrdersByHour(this.prisma, { ...hourWindow, window: q.range }),
        placedOrdersByHour(this.prisma, { ...hourWindow, window: q.ghost }),
        tradingHours(this.prisma, rid, q.timeZone, q.today),
        recentOrdersInRange(this.prisma, rid, q.range),
      ]);
    const live = await line('orders', () => liveOrders(this.prisma, rid));
    const tables = q.tables
      ? await line('tables', () => this.tables.getTableStats(rid))
      : null;
    const drawer = await line('drawer', () => this.drawerLine(rid));
    const booking = q.reservations;
    const reservations = booking
      ? await line('reservations', () =>
          nextBooking(this.prisma, rid, booking.todayKey, booking.nowTime),
        )
      : null;
    return {
      counts,
      hours,
      previousHours,
      todayTrading,
      recent,
      live,
      tables: tables
        ? {
            total: tables.total,
            occupied: tables.occupied,
            totalCapacity: tables.totalCapacity,
            occupiedCapacity: tables.occupiedCapacity,
          }
        : null,
      drawer,
      reservations,
      pending: null,
    };
  }

  /**
   * QA-F3 DSH-6: transfers this outlet is the source of that wait on it:
   * `requested` (approve) and `approved` (dispatch). Tenant-scoped on the
   * source column; counts only.
   */
  private async transfersLine(businessId: string): Promise<HomeTransfersDto> {
    const rows = await this.prisma.stockTransfer.groupBy({
      by: ['status'],
      where: { businessId, status: { in: ['requested', 'approved'] } },
      _count: { _all: true },
    });
    const n = (s: string) => rows.find((r) => r.status === s)?._count._all ?? 0;
    return { requested: n('requested'), approved: n('approved') };
  }

  /** The first order ever; cached once it exists. */
  private async firstOrderAt(businessId: string): Promise<Date | null> {
    const known = this.firstOrders.get(businessId);
    if (known) return known;
    const first = await firstOrderAt(this.prisma, businessId);
    if (first) {
      this.firstOrders.set(businessId, first, Date.now() + 86_400_000);
    }
    return first;
  }

  /**
   * First and last trading hour over the 28 days before today (business
   * clock), cached until the business day ends. Today's hours are merged
   * in live, so the axis equals the old 28-days-including-today read.
   */
  private async tradingBeforeToday(
    businessId: string,
    timeZone: string,
    now: Date,
  ): Promise<TradingSpan> {
    const todayStart = startOfDayOffsetInTz(now, 0, timeZone);
    const tomorrow = startOfDayOffsetInTz(now, 1, timeZone);
    const key = `${businessId}|${timeZone}|${todayStart.toISOString()}`;
    const { span } = await this.pastTrading.remember(
      key,
      async () => ({
        span: await tradingHours(this.prisma, businessId, timeZone, {
          start: startOfDayOffsetInTz(now, -28, timeZone),
          end: todayStart,
        }),
      }),
      // Until the business day ends, on the clock `now` came from.
      () => Date.now() + (tomorrow.getTime() - now.getTime()),
    );
    return span;
  }

  /** Drawer status in words, never the amount (that is `overview`). */
  private async drawerLine(businessId: string): Promise<HomeDrawerDto | null> {
    const current = await this.drawers.getCurrentSession(businessId);
    if (current.session) {
      return {
        status: 'open',
        openedAt: new Date(current.session.openedAt).toISOString(),
        openedBy: current.session.openedBy?.name ?? null,
        closedAt: null,
      };
    }
    if (current.lastClosed) {
      return {
        status: 'closed',
        openedAt: null,
        openedBy: null,
        closedAt: current.lastClosed.closedAt
          ? new Date(current.lastClosed.closedAt).toISOString()
          : null,
      };
    }
    // Never opened a drawer: no line (§2.4).
    return null;
  }

  /**
   * Low stock on the Stock page's own buckets (QA-F3 DSH-2,
   * `getReorderSummary`): `low` is its Low tab, `out` its Out tab, and
   * `count` both (what to reorder), uncapped. Names and display quantities
   * only; no cost for any role.
   */
  private async lowStockLine(businessId: string): Promise<HomeLowStockDto> {
    const { low, out, items } = await this.inventory.getReorderSummary(
      businessId,
      5,
    );
    return {
      count: low + out,
      low,
      out,
      items: items.map((i) => ({
        id: i.id,
        name: i.name,
        quantity:
          Math.round(
            (Number(i.stockBase) /
              Number(InventoryService.factorOf(i.displayUnit))) *
              1000,
          ) / 1000,
        unit: i.displayUnit,
      })),
    };
  }
}

/** The drawer line from the folded statement's drawer part. */
export function drawerLineOf(d: HomeFigures['drawer']): HomeDrawerDto | null {
  if (!d) return null;
  if (d.open) {
    return {
      status: 'open',
      openedAt: d.open.openedAt.toISOString(),
      openedBy: d.open.openedBy,
      closedAt: null,
    };
  }
  if (d.lastClosed) {
    return {
      status: 'closed',
      openedAt: null,
      openedBy: null,
      closedAt: d.lastClosed.closedAt
        ? d.lastClosed.closedAt.toISOString()
        : null,
    };
  }
  // Never opened a drawer: no line (section 2.4).
  return null;
}
