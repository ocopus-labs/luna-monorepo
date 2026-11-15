import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  dailySummarySettingsOf,
  featureGranted,
  type DailySummarySection,
  type FeatureTier,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { PaymentService } from 'src/modules/payment/payment.service';
import {
  isValidTimeZone,
  formatDateOnlyInTz,
} from 'src/lib/common/utils/date.util';
import { parseFinanceRange } from 'src/lib/common/utils/finance-range.util';
import {
  itemSales,
  orderCounts,
  rollupPlan,
  rolledSalesBySource,
  rolledSalesFigures,
} from 'src/lib/reporting';
import { resolveEntitlement } from 'src/lib/billing';
import { EVER_STOCKED_WHERE } from 'src/lib/inventory';
import type { DailySummaryFigures } from './daily-summary.builder';

/** `2026-10-11` shifted by whole days (calendar arithmetic, no zone). */
export const shiftDay = (key: string, days: number) =>
  new Date(Date.parse(`${key}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

const DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

/**
 * True only when opening hours are configured and say this weekday is
 * closed (§1.6). Unconfigured hours never mean closed.
 */
export function isClosedWeekday(settings: unknown, day: string): boolean {
  const hours = (settings as { businessHours?: unknown } | null)?.businessHours;
  if (!hours || typeof hours !== 'object') return false;
  const name = DAY_NAMES[new Date(`${day}T00:00:00Z`).getUTCDay()];
  const entry = Object.entries(hours as Record<string, unknown>).find(
    ([k]) => k.toLowerCase() === name.toLowerCase(),
  )?.[1] as { isClosed?: unknown } | undefined;
  return !!entry && entry.isClosed === true;
}

/** `11:42 pm` on the business clock. */
function clockLabel(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone,
  })
    .format(instant)
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export interface SummaryBusiness {
  id: string;
  name: string;
  slug: string;
  type: string;
  timeZone: string;
  currency: string;
  settings: unknown;
  enabledFeatures: string[];
  tier: FeatureTier;
}

/**
 * Loads one business day's figures for the builder (WA-05) from the same
 * reporting library Analytics › Sales reads (R5): net sales from the rollup
 * (closed, computed days) or live, per source for the app line, the same
 * weekday last week, M10/M11 order counts, item quantities, the payments
 * summary and drawers closed that day, plus stock that is low now. Every
 * query is scoped to the one business; money is in its currency only.
 */
@Injectable()
export class DailySummaryDataService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentService,
  ) {}

  async business(
    businessId: string,
    now = new Date(),
  ): Promise<SummaryBusiness | null> {
    const row = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: {
        id: true,
        name: true,
        slug: true,
        type: true,
        timezone: true,
        currency: true,
        settings: true,
        enabledFeatures: true,
      },
    });
    if (!row) return null;
    const entitlement = await resolveEntitlement(this.prisma, businessId, now);
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      type: row.type,
      timeZone: isValidTimeZone(row.timezone) ? row.timezone : 'UTC',
      currency: row.currency,
      settings: row.settings,
      enabledFeatures: row.enabledFeatures ?? [],
      tier: entitlement.tier,
    };
  }

  /** Yesterday on the business clock. */
  static yesterday(timeZone: string, now = new Date()): string {
    return shiftDay(formatDateOnlyInTz(now, timeZone), -1);
  }

  /** The rollup holds this closed day (computed after it closed, no pending event). */
  async isDayRolledUp(
    b: SummaryBusiness,
    day: string,
    now = new Date(),
  ): Promise<boolean> {
    const plan = await rollupPlan(this.prisma, {
      businessId: b.id,
      timeZone: b.timeZone,
      from: day,
      to: day,
      today: formatDateOnlyInTz(now, b.timeZone),
    });
    return plan.live.length === 0 && plan.rolled.includes(day);
  }

  async figures(
    b: SummaryBusiness,
    day: string,
    sections: readonly DailySummarySection[] = dailySummarySettingsOf(
      b.settings,
    ).sections,
    now = new Date(),
  ): Promise<DailySummaryFigures> {
    const today = formatDateOnlyInTz(now, b.timeZone);
    const lastWeekDay = shiftDay(day, -7);
    const window = parseFinanceRange(day, day, b.timeZone);
    const range = (d: string) => ({
      businessId: b.id,
      timeZone: b.timeZone,
      currency: b.currency,
      from: d,
      to: d,
      today,
    });
    const inventoryAvailable =
      b.enabledFeatures.includes('inventory') &&
      featureGranted(b.tier, 'inventory', b.enabledFeatures);

    const [
      sales,
      bySource,
      lastWeek,
      counts,
      items,
      paymentSummary,
      cash,
      lowStock,
    ] = await Promise.all([
      rolledSalesFigures(this.prisma, range(day)),
      rolledSalesBySource(this.prisma, range(day)),
      rolledSalesFigures(this.prisma, range(lastWeekDay)),
      orderCounts(this.prisma, b.id, window),
      itemSales(this.prisma, {
        businessId: b.id,
        currency: b.currency,
        window,
        limit: 3,
        orderBy: 'quantity',
      }),
      this.payments.getPaymentSummary(b.id, { from: day, to: day }),
      this.cash(b, window),
      inventoryAvailable
        ? this.lowStock(b.id)
        : Promise.resolve({ names: [], total: 0 }),
    ]);
    const apps = bySource.get('aggregator');

    return {
      businessName: b.name,
      day,
      currency: b.currency,
      sections,
      closedDay: isClosedWeekday(b.settings, day),
      inventoryAvailable,
      sales: {
        netSales: sales.netSales,
        bills: sales.bills,
        refunds: sales.refunds,
        averageBill: sales.averageBill,
        otherCurrencyRows: sales.excluded.count,
      },
      lastWeek:
        lastWeek.bills > 0
          ? { netSales: lastWeek.netSales, bills: lastWeek.bills }
          : null,
      orders: { placed: counts.orders, cancelled: counts.cancelled },
      apps: { netSales: apps?.netSales ?? 0, bills: apps?.bills ?? 0 },
      topItems: items.items.map((i) => ({
        name: i.name,
        quantity: i.quantity,
      })),
      payments: Object.entries(paymentSummary.summary.byMethod).map(
        ([method, v]) => ({
          method,
          net: v.net,
        }),
      ),
      cash,
      lowStock,
    };
  }

  /** Drawers closed in the window; null when the business never had one. */
  private async cash(
    b: SummaryBusiness,
    window: { start: Date; end: Date },
  ): Promise<DailySummaryFigures['cash']> {
    const where = {
      businessId: b.id,
      status: 'closed',
      closedAt: { gte: window.start, lt: window.end },
    };
    const [any, totals, last] = await Promise.all([
      this.prisma.cashDrawerSession.findFirst({
        where: { businessId: b.id },
        select: { id: true },
      }),
      // Every drawer closed that day, summed in the database (no cap).
      this.prisma.cashDrawerSession.aggregate({
        where,
        _count: { _all: true },
        _sum: { difference: true },
      }),
      this.prisma.cashDrawerSession.findFirst({
        where,
        select: { closedAt: true, closedBy: { select: { name: true } } },
        orderBy: { closedAt: 'desc' },
      }),
    ]);
    if (!any) return null;
    const count = totals._count._all;
    const one = count === 1 ? last : null;
    return {
      closedSessions: count,
      difference: new Prisma.Decimal(totals._sum.difference ?? 0)
        .toDecimalPlaces(2)
        .toNumber(),
      closedBy: one?.closedBy?.name ?? null,
      closedAt: one?.closedAt ? clockLabel(one.closedAt, b.timeZone) : null,
    };
  }

  /**
   * Tracked, active inventory at or below par now, most depleted first
   * (stock ÷ par, so units don't matter; out of stock leads).
   */
  private async lowStock(
    businessId: string,
  ): Promise<{ names: string[]; total: number }> {
    const where: Prisma.InventoryItemWhereInput = {
      businessId,
      isActive: true,
      trackStock: true,
      stockBase: { lte: this.prisma.inventoryItem.fields.parBase },
      // CQ-21 V-35: a size never received isn't running low.
      ...EVER_STOCKED_WHERE,
    };
    const [rows, total] = await Promise.all([
      this.prisma.inventoryItem.findMany({
        where,
        select: { name: true, stockBase: true, parBase: true },
        orderBy: { name: 'asc' },
        take: 200,
      }),
      this.prisma.inventoryItem.count({ where }),
    ]);
    const ratio = (r: {
      stockBase: Prisma.Decimal;
      parBase: Prisma.Decimal;
    }) => {
      const par = new Prisma.Decimal(r.parBase ?? 0);
      const stock = new Prisma.Decimal(r.stockBase ?? 0);
      if (stock.lte(0)) return -1;
      return par.lte(0) ? 0 : stock.dividedBy(par).toNumber();
    };
    const names = [...rows]
      .sort((a, b) => ratio(a) - ratio(b) || a.name.localeCompare(b.name))
      .slice(0, 2)
      .map((r) => r.name);
    return { names, total };
  }
}
