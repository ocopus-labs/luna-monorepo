import { Injectable, Logger } from '@nestjs/common';
import { USER_ROLES } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { dbFanoutLimit, limitConcurrency } from 'src/lib/db';
import { TableService } from 'src/modules/table/table.service';
import { CashDrawerService } from 'src/modules/cash-drawer/cash-drawer.service';
import { ExpenseService } from 'src/modules/expense/expense.service';
import { InventoryService } from 'src/modules/inventory/inventory.service';
import { TeamClockService } from 'src/modules/team/team-clock.service';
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
import type {
  HomeDrawerDto,
  HomeKitchenDto,
  HomeLineErrorDto,
  HomeLowStockDto,
  HomeResponseDto,
} from './dto/home.dto';
import {
  firstOrderAt,
  liveOrders,
  nextBooking,
  recentOrdersInRange,
  tradingHours,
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

  constructor(
    private readonly prisma: PrismaService,
    private readonly analytics: AnalyticsService,
    private readonly tables: TableService,
    private readonly drawers: CashDrawerService,
    private readonly expenses: ExpenseService,
    private readonly inventory: InventoryService,
    private readonly clock: TeamClockService,
  ) {}

  async getHome(
    restaurantId: string,
    query: AnalyticsRangeQuery,
    role: string,
    now: Date = new Date(),
  ): Promise<HomeResponseDto> {
    const { ctx, range } = await this.analytics.range(restaurantId, query, now);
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
          `home line ${name} failed for ${restaurantId}: ${String(err)}`,
        );
        errors.push({ line: name, code: 'HOME_LINE_FAILED' });
        return null;
      }
    };
    const hourWindow = {
      restaurantId,
      currency: ctx.currency,
      timeZone: ctx.timeZone,
    };
    const tradingWindow = {
      start: startOfDayOffsetInTz(now, -28, ctx.timeZone),
      end: startOfDayOffsetInTz(now, 1, ctx.timeZone),
    };

    // At most DB_FANOUT_LIMIT of these at once: 14 parallel reads per
    // request let a dozen dashboards queue ~200 checkouts on one pool
    // (throughput-tuning §5).
    const run = limitConcurrency(dbFanoutLimit());
    const [
      counts,
      first,
      hours,
      previousHours,
      trading,
      items,
      recent,
      live,
      tables,
      drawer,
      approvals,
      lowStock,
      reservations,
      onDuty,
    ] = await Promise.all([
      run(() => orderCounts(this.prisma, restaurantId, range)),
      run(() => firstOrderAt(this.prisma, restaurantId)),
      run(() =>
        placedOrdersByHour(this.prisma, { ...hourWindow, window: range }),
      ),
      run(() =>
        placedOrdersByHour(this.prisma, { ...hourWindow, window: cmp.ghost }),
      ),
      run(() =>
        tradingHours(this.prisma, restaurantId, ctx.timeZone, tradingWindow),
      ),
      run(() =>
        itemSales(this.prisma, {
          restaurantId,
          currency: ctx.currency,
          window: range,
          limit: 5,
        }),
      ),
      run(() => recentOrdersInRange(this.prisma, restaurantId, range)),
      run(() => line('orders', () => liveOrders(this.prisma, restaurantId))),
      on('tables')
        ? run(() =>
            line('tables', () => this.tables.getTableStats(restaurantId)),
          )
        : null,
      run(() => line('drawer', () => this.drawerLine(restaurantId))),
      on('expenses') && manager
        ? run(() =>
            line('approvals', async () => ({
              pending: (
                await this.expenses.findPending(restaurantId, { limit: 0 })
              ).total,
            })),
          )
        : null,
      on('inventory')
        ? run(() => line('lowStock', () => this.lowStockLine(restaurantId)))
        : null,
      on('reservations') && today
        ? run(() =>
            line('reservations', () =>
              nextBooking(
                this.prisma,
                restaurantId,
                formatDateOnlyInTz(now, ctx.timeZone),
                formatTimeInTz(now, ctx.timeZone),
              ),
            ),
          )
        : null,
      on('team') && manager
        ? run(() =>
            line('onDuty', async () => ({
              count: (await this.clock.getActive(restaurantId)).count,
            })),
          )
        : null,
    ]);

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

    return {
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
  }

  /** Drawer status in words, never the amount (that is `overview`). */
  private async drawerLine(
    restaurantId: string,
  ): Promise<HomeDrawerDto | null> {
    const current = await this.drawers.getCurrentSession(restaurantId);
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
   * Low stock from the inventory list's own definition (`stockBase ≤
   * parBase`, BE-ANA-07), so the count equals `inventory/low-stock`. Names
   * and display quantities only; no cost for any role.
   */
  private async lowStockLine(restaurantId: string): Promise<HomeLowStockDto> {
    const items = await this.inventory.getLowStockItems(restaurantId, false);
    const sorted = [...items].sort(
      (a, b) =>
        Number(a.stockBase) - Number(b.stockBase) ||
        a.name.localeCompare(b.name),
    );
    return {
      count: items.length,
      items: sorted.slice(0, 5).map((i) => ({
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
