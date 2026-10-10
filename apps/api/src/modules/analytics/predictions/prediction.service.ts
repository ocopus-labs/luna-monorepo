import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { Prisma } from '@prisma/client';
import { STANDARD_UNITS } from '@ocopus/domain';

/** Days of recipe usage a reorder suggestion averages over. */
const USAGE_WINDOW_DAYS = 14;

export interface ForecastPoint {
  date: string;
  predictedRevenue: number;
  predictedOrders: number;
  confidence: number;
}

export interface DemandPrediction {
  menuItemId: string;
  menuItemName: string;
  category: string;
  predictedQuantity: number;
  avgQuantity: number;
  weekCount: number;
}

export interface ReorderSuggestion {
  inventoryItemId: string;
  name: string;
  sku: string;
  unit: string;
  currentStock: number;
  minimumStock: number;
  avgDailyConsumption: number;
  estimatedDaysRemaining: number;
  suggestedOrderQuantity: number;
  linkedMenuItems: string[];
}

@Injectable()
export class PredictionService {
  private readonly logger = new Logger(PredictionService.name);

  constructor(private prisma: PrismaService) {}

  /**
   * Generate a revenue/orders forecast for the next N days using weighted moving average.
   * Weights the same day-of-week from the last 8 weeks more heavily.
   */
  async generateForecast(
    businessId: string,
    days: number = 7,
  ): Promise<ForecastPoint[]> {
    // Fetch the last 8 weeks of daily analytics
    const weeksBack = 8;
    const lookbackDate = new Date();
    lookbackDate.setDate(lookbackDate.getDate() - weeksBack * 7);
    lookbackDate.setHours(0, 0, 0, 0);

    const dailyData = await this.prisma.analyticsDaily.findMany({
      where: {
        restaurantId: businessId,
        date: { gte: lookbackDate },
      },
      orderBy: { date: 'asc' },
      select: {
        date: true,
        salesSummary: true,
      },
    });

    // Build a map: dayOfWeek -> array of { revenue, orders, weeksAgo }
    const now = new Date();
    now.setHours(0, 0, 0, 0);

    const dayOfWeekData: Map<
      number,
      { revenue: number; orders: number; weeksAgo: number }[]
    > = new Map();

    for (let dow = 0; dow < 7; dow++) {
      dayOfWeekData.set(dow, []);
    }

    for (const entry of dailyData) {
      const entryDate = new Date(entry.date);
      const dow = entryDate.getDay();
      const diffDays = Math.floor(
        (now.getTime() - entryDate.getTime()) / (1000 * 60 * 60 * 24),
      );
      const weeksAgo = Math.floor(diffDays / 7);

      const summary = entry.salesSummary as {
        totalRevenue?: number;
        totalOrders?: number;
      };

      dayOfWeekData.get(dow).push({
        revenue: summary?.totalRevenue ?? 0,
        orders: summary?.totalOrders ?? 0,
        weeksAgo: Math.max(1, weeksAgo),
      });
    }

    // Generate forecast for each future day
    const forecasts: ForecastPoint[] = [];

    for (let d = 1; d <= days; d++) {
      const targetDate = new Date(now);
      targetDate.setDate(targetDate.getDate() + d);
      const dow = targetDate.getDay();

      const historicalPoints = dayOfWeekData.get(dow) || [];

      if (historicalPoints.length === 0) {
        // No data for this day of week; use overall average
        const allPoints = Array.from(dayOfWeekData.values()).flat();
        const avgRevenue =
          allPoints.length > 0
            ? allPoints.reduce((s, p) => s + p.revenue, 0) / allPoints.length
            : 0;
        const avgOrders =
          allPoints.length > 0
            ? allPoints.reduce((s, p) => s + p.orders, 0) / allPoints.length
            : 0;

        forecasts.push({
          date: targetDate.toISOString().split('T')[0],
          predictedRevenue: Math.round(avgRevenue * 100) / 100,
          predictedOrders: Math.round(avgOrders),
          confidence: Math.max(0.1, Math.min(0.3, allPoints.length * 0.05)),
        });
        continue;
      }

      // Weighted moving average: more recent weeks get higher weight
      // weight = 1 / weeksAgo  (most recent week = weight 1, 8 weeks ago = weight 0.125)
      let totalWeight = 0;
      let weightedRevenue = 0;
      let weightedOrders = 0;

      for (const point of historicalPoints) {
        const weight = 1 / point.weeksAgo;
        totalWeight += weight;
        weightedRevenue += point.revenue * weight;
        weightedOrders += point.orders * weight;
      }

      const predictedRevenue =
        totalWeight > 0 ? weightedRevenue / totalWeight : 0;
      const predictedOrders =
        totalWeight > 0 ? weightedOrders / totalWeight : 0;

      // Confidence: based on data volume and consistency
      const revenues = historicalPoints.map((p) => p.revenue);
      const mean =
        revenues.length > 0
          ? revenues.reduce((s, v) => s + v, 0) / revenues.length
          : 0;
      const variance =
        revenues.length > 1
          ? revenues.reduce((s, v) => s + (v - mean) ** 2, 0) /
            (revenues.length - 1)
          : 0;
      const cv = mean > 0 ? Math.sqrt(variance) / mean : 1;

      // More data points and lower CV = higher confidence
      const dataConfidence = Math.min(1, historicalPoints.length / weeksBack);
      const stabilityConfidence = Math.max(0, 1 - cv);
      const confidence =
        Math.round(
          dataConfidence * 0.4 * 100 + stabilityConfidence * 0.6 * 100,
        ) / 100;

      forecasts.push({
        date: targetDate.toISOString().split('T')[0],
        predictedRevenue: Math.round(predictedRevenue * 100) / 100,
        predictedOrders: Math.round(predictedOrders),
        confidence: Math.max(0.05, Math.min(0.99, confidence)),
      });
    }

    return forecasts;
  }

  /**
   * Get item-level demand prediction for a specific date.
   * Analyzes the same day-of-week from the last 4 weeks of order items.
   */
  async getDemandPrediction(
    businessId: string,
    date: Date,
  ): Promise<DemandPrediction[]> {
    const targetDow = date.getDay();
    const weeksBack = 4;

    // Collect same-day-of-week dates from the last 4 weeks
    const sameDayDates: { start: Date; end: Date }[] = [];
    for (let w = 1; w <= weeksBack; w++) {
      const d = new Date(date);
      d.setDate(d.getDate() - w * 7);
      const start = new Date(d);
      start.setHours(0, 0, 0, 0);
      const end = new Date(d);
      end.setHours(23, 59, 59, 999);
      sameDayDates.push({ start, end });
    }

    // Build OR conditions for each matching day
    const dateConditions = sameDayDates.map(
      (range) =>
        Prisma.sql`(created_at >= ${range.start} AND created_at <= ${range.end})`,
    );

    if (dateConditions.length === 0) {
      return [];
    }

    const dateFilter = Prisma.join(dateConditions, ' OR ');

    const rows = await this.prisma.$queryRaw<
      Array<{
        item_id: string;
        item_name: string;
        category: string;
        total_quantity: Prisma.Decimal;
        week_count: bigint;
      }>
    >`
      SELECT
        COALESCE(item->>'menuItemId', item->>'id', item->>'name', 'unknown') as item_id,
        COALESCE(item->>'name', 'Unknown') as item_name,
        COALESCE(item->>'category', 'Uncategorized') as category,
        SUM(COALESCE((item->>'quantity')::int, 1)) as total_quantity,
        COUNT(DISTINCT DATE(created_at)) as week_count
      FROM orders, jsonb_array_elements(items) as item
      WHERE restaurant_id = ${businessId}
        AND status != 'cancelled'
        AND (${dateFilter})
      GROUP BY item->>'menuItemId', item->>'id', item->>'name', item->>'category'
      ORDER BY total_quantity DESC
    `;

    return rows.map((row) => {
      const totalQty = Number(row.total_quantity);
      const weekCount = Number(row.week_count);
      const avgQty = weekCount > 0 ? totalQty / weekCount : totalQty;

      return {
        menuItemId: row.item_id,
        menuItemName: row.item_name,
        category: row.category,
        predictedQuantity: Math.round(avgQty),
        avgQuantity: Math.round(avgQty * 100) / 100,
        weekCount,
      };
    });
  }

  /**
   * Reorder suggestions (BE-INV-30): items used in a recipe, with recipe
   * usage over the last 14 days read from the stock ledger (`sale` and
   * `sale_reversal` rows), in the item's display unit. The dishes come from
   * `recipe_lines`, named from the menu (no more "Unknown" from the retired
   * `linkedMenuItems`).
   */
  async getReorderSuggestions(
    businessId: string,
  ): Promise<ReorderSuggestion[]> {
    const lines = await this.prisma.recipeLine.findMany({
      where: {
        restaurantId: businessId,
        inventoryItem: { isActive: true, trackStock: true },
      },
      select: {
        inventoryItemId: true,
        recipe: { select: { menuItemId: true, ownerType: true } },
      },
    });
    if (lines.length === 0) return [];

    const itemIds = [...new Set(lines.map((l) => l.inventoryItemId))];
    const since = new Date(Date.now() - USAGE_WINDOW_DAYS * 86_400_000);
    const [items, usage, menu] = await Promise.all([
      this.prisma.inventoryItem.findMany({
        where: { restaurantId: businessId, id: { in: itemIds } },
        select: {
          id: true,
          name: true,
          sku: true,
          displayUnit: true,
          stockBase: true,
          parBase: true,
        },
      }),
      this.prisma.stockTransaction.groupBy({
        by: ['inventoryItemId'],
        where: {
          restaurantId: businessId,
          inventoryItemId: { in: itemIds },
          kind: { in: ['sale', 'sale_reversal'] },
          performedAt: { gte: since },
        },
        _sum: { qtyBase: true },
      }),
      this.prisma.menuItem.findFirst({
        where: { restaurantId: businessId },
        orderBy: { createdAt: 'asc' },
        select: { categories: true },
      }),
    ]);
    const used = new Map(
      usage.map((u) => [
        u.inventoryItemId,
        new Prisma.Decimal(u._sum.qtyBase ?? 0).neg(),
      ]),
    );
    const menuNames = new Map<string, string>(
      (
        ((
          menu?.categories as {
            items?: Array<{ id?: string; name?: string }>;
          } | null
        )?.items ?? []) as Array<{ id?: string; name?: string }>
      ).flatMap((mi) => (mi.id && mi.name ? [[mi.id, mi.name] as const] : [])),
    );
    const dishesOf = new Map<string, Set<string>>();
    for (const l of lines) {
      const name = l.recipe.menuItemId
        ? menuNames.get(l.recipe.menuItemId)
        : undefined;
      if (!name) continue;
      const set = dishesOf.get(l.inventoryItemId) ?? new Set<string>();
      set.add(name);
      dishesOf.set(l.inventoryItemId, set);
    }

    const suggestions: ReorderSuggestion[] = [];
    for (const item of items) {
      const total = used.get(item.id) ?? new Prisma.Decimal(0);
      if (total.lte(0)) continue;
      const factor = new Prisma.Decimal(
        STANDARD_UNITS[item.displayUnit.toLowerCase()]?.factor ?? '1',
      );
      const daily = total.div(USAGE_WINDOW_DAYS);
      const stock = new Prisma.Decimal(item.stockBase);
      const par = new Prisma.Decimal(item.parBase);
      const daysLeft = stock.lte(0) ? new Prisma.Decimal(0) : stock.div(daily);
      if (daysLeft.gt(7) && stock.gt(par)) continue;
      // Enough for 14 days above par, rounded up in the display unit.
      const target = par.add(daily.mul(USAGE_WINDOW_DAYS));
      const toOrder = Prisma.Decimal.max(target.sub(stock), 0)
        .div(factor)
        .toDecimalPlaces(0, Prisma.Decimal.ROUND_UP);
      const inDisplay = (v: Prisma.Decimal, dp: number) =>
        v
          .div(factor)
          .toDecimalPlaces(dp, Prisma.Decimal.ROUND_HALF_UP)
          .toNumber();
      suggestions.push({
        inventoryItemId: item.id,
        name: item.name,
        sku: item.sku,
        unit: item.displayUnit,
        currentStock: inDisplay(stock, 3),
        minimumStock: inDisplay(par, 3),
        avgDailyConsumption: inDisplay(daily, 2),
        estimatedDaysRemaining: daysLeft
          .toDecimalPlaces(1, Prisma.Decimal.ROUND_DOWN)
          .toNumber(),
        suggestedOrderQuantity: toOrder.toNumber(),
        linkedMenuItems: [...(dishesOf.get(item.id) ?? [])].sort(),
      });
    }

    // Most urgent first.
    return suggestions.sort(
      (a, b) => a.estimatedDaysRemaining - b.estimatedDaysRemaining,
    );
  }

  /**
   * Persist forecast data to the SalesForecast table.
   */
  async saveForecast(
    businessId: string,
    forecasts: ForecastPoint[],
  ): Promise<void> {
    for (const forecast of forecasts) {
      const forecastDate = new Date(forecast.date);
      forecastDate.setHours(0, 0, 0, 0);

      await this.prisma.salesForecast.upsert({
        where: {
          restaurantId_date: {
            restaurantId: businessId,
            date: forecastDate,
          },
        },
        update: {
          predictedRevenue: forecast.predictedRevenue,
          predictedOrders: forecast.predictedOrders,
          confidence: forecast.confidence,
          generatedAt: new Date(),
        },
        create: {
          restaurantId: businessId,
          date: forecastDate,
          predictedRevenue: forecast.predictedRevenue,
          predictedOrders: forecast.predictedOrders,
          confidence: forecast.confidence,
        },
      });
    }
  }

  /**
   * Get stored forecasts for a business within a date range.
   */
  async getStoredForecasts(
    businessId: string,
    startDate: Date,
    endDate: Date,
  ): Promise<ForecastPoint[]> {
    const forecasts = await this.prisma.salesForecast.findMany({
      where: {
        restaurantId: businessId,
        date: { gte: startDate, lte: endDate },
      },
      orderBy: { date: 'asc' },
    });

    return forecasts.map((f) => ({
      date: f.date.toISOString().split('T')[0],
      predictedRevenue: Number(f.predictedRevenue),
      predictedOrders: f.predictedOrders,
      confidence: Number(f.confidence),
    }));
  }

  /**
   * Generate 7-day forecasts for all active businesses. No longer scheduled
   * (analytics-brief D11, BE-ANA-10/-12): the forecast read the gross daily
   * snapshot, which is no longer written, so `sales_forecasts` stops being
   * written too. It comes back on the phase C rollup with eight weeks of
   * history, per business-timezone hour.
   */
  async handleDailyForecastGeneration(): Promise<void> {
    this.logger.log('Starting daily forecast generation...');

    try {
      const businesses = await this.prisma.restaurant.findMany({
        where: { status: 'active' },
        select: { id: true, name: true },
      });

      let successCount = 0;
      let errorCount = 0;

      for (const business of businesses) {
        try {
          const forecasts = await this.generateForecast(business.id, 7);
          await this.saveForecast(business.id, forecasts);
          successCount++;
        } catch (error) {
          errorCount++;
          this.logger.warn(
            `Failed to generate forecast for business ${business.name} (${business.id}): ${error}`,
          );
        }
      }

      this.logger.log(
        `Daily forecast generation complete: ${successCount} succeeded, ${errorCount} failed`,
      );
    } catch (error) {
      this.logger.error('Failed to run daily forecast generation:', error);
    }
  }
}
