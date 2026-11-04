import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';
import { recordResult, seriesResult, tableResult, toPoints } from './envelope';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { canSeeAnalyticsPage } from 'src/modules/analytics/trends.service';

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Business-timezone `YYYY-MM-DD` keys for a tool's range (BE-ANA-24): the
 * explicit dates when given, else the last `days` days ending today on the
 * business's calendar. `parseFinanceRange` validates them downstream.
 */
/**
 * The tool's period. Models often send only one end ("since 1 Nov" →
 * `startDate` alone): the missing end is today in the business's timezone,
 * the missing start is `days` before the end. Before, a half range became
 * `''` and the finance-range check refused it with wording ("from and to")
 * the model couldn't map back to these inputs, so it retried the same call.
 */
export async function rangeKeys(
  ctx: Pick<McpContext, 'analyticsService' | 'businessId'>,
  days: number,
  startDate?: string,
  endDate?: string,
): Promise<{ from: string; to: string }> {
  const start = startDate?.slice(0, 10) || undefined;
  const end = endDate?.slice(0, 10) || undefined;
  if (start && end) return { from: start, to: end };
  const to =
    end ??
    formatDateOnlyInTz(
      new Date(),
      (await ctx.analyticsService.context(ctx.businessId)).timeZone,
    );
  return { from: start ?? daysBefore(to, days - 1), to };
}

function daysBefore(dateKey: string, n: number): string {
  return new Date(Date.parse(`${dateKey}T00:00:00Z`) - n * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

export function registerAnalyticsTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('analytics')) return;

  if (ctx.hasPermission('analytics:view')) {
    server.tool(
      'get-dashboard-stats',
      "Get today's figures: net sales (bills settled minus refunds made today), bills, average bill and money taken, compared with the same weekday last week up to now",
      {},
      async () => {
        const o = await ctx.analyticsService.getOverview(
          ctx.businessId,
          {},
          ctx.role ?? '',
        );
        await ctx.audit('analytics.dashboard', 'analytics', null);
        return recordResult(
          {
            netSales: o.figures.netSales.value,
            netSalesChangePct: o.figures.netSales.compare.changePct,
            grossSales: o.figures.grossSales.value,
            refunds: o.figures.refunds.value,
            bills: o.figures.bills.value,
            averageBill: o.figures.averageBill.value,
            moneyTaken: o.figures.moneyTaken.value,
            comparedWith: o.comparison.from,
            comparedUntil: o.comparison.cutoff,
            currency: o.currency,
          },
          { title: "Today's figures", max: 12 },
        );
      },
    );

    server.tool(
      'get-sales-summary',
      'Get net sales (invoice basis, refunds in the period they were made; equals the GST return) for a date range',
      {
        startDate: z
          .string()
          .describe('Start date, YYYY-MM-DD (business timezone)'),
        endDate: z.string().describe('End date, YYYY-MM-DD, inclusive'),
      },
      async ({ startDate, endDate }) => {
        const result = await ctx.analyticsService.getSalesSummary(
          ctx.businessId,
          { from: startDate.slice(0, 10), to: endDate.slice(0, 10) },
        );
        await ctx.audit('analytics.sales_summary', 'analytics', null, {
          startDate,
          endDate,
        });
        return recordResult(
          { ...result.summary, currency: result.currency },
          {
            prefer: [
              'netSales',
              'grossSales',
              'refunds',
              'bills',
              'averageBill',
              'taxableValue',
              'tax',
              'discounts',
            ],
            title: 'Sales summary',
            max: 10,
          },
        );
      },
    );

    server.tool(
      'get-top-selling-items',
      'Get the best-selling menu items over a period: quantity sold and item sales (line value before order discounts and refunds, excluding tax) on settled bills, cancelled lines excluded',
      {
        limit: z
          .number()
          .min(1)
          .max(50)
          .default(10)
          .describe('Number of items to return'),
        days: z
          .number()
          .min(1)
          .max(366)
          .default(7)
          .describe('Days to look back, ending today (ignored with dates)'),
        startDate: z
          .string()
          .regex(DATE_KEY)
          .optional()
          .describe('Start date, YYYY-MM-DD (business timezone)'),
        endDate: z
          .string()
          .regex(DATE_KEY)
          .optional()
          .describe('End date, YYYY-MM-DD, inclusive'),
      },
      async ({ limit, days, startDate, endDate }) => {
        const keys = await rangeKeys(ctx, days, startDate, endDate);
        await ctx.audit('analytics.top_items', 'analytics', null, {
          limit,
          ...keys,
        });
        const table = (rows: Array<Record<string, unknown>>) =>
          tableResult(rows, {
            prefer: ['name', 'quantity', 'value'],
            formats: { quantity: 'number', value: 'money' },
            labels: { quantity: 'Sold', value: 'Item sales' },
            title: `Top items, ${keys.from} to ${keys.to}`,
          });
        // The analytics page's routes are MANAGER+ (§4); ACCOUNTANT keys keep
        // the revenue-role services they had.
        const trends = canSeeAnalyticsPage(ctx.role)
          ? ctx.analyticsTrendsService
          : undefined;
        if (!trends) {
          const result = await ctx.analyticsService.getTopSellingItems(
            ctx.businessId,
            keys,
            limit,
          );
          return table(
            result.items.map((i) => ({
              name: i.name,
              quantity: i.quantity,
              value: i.value,
            })),
          );
        }
        const result = await trends.getBreakdown(
          ctx.businessId,
          { ...keys, by: 'item', limit: String(limit) },
          ctx.role ?? '',
        );
        return table(
          result.rows.map((r) => ({
            name: r.label,
            quantity: r.quantity,
            value: r.value,
          })),
        );
      },
    );

    server.tool(
      'get-peak-hours',
      'Get orders placed by hour of day (business timezone, cancelled orders excluded) and their gross value, over a period',
      {
        days: z
          .number()
          .min(1)
          .max(366)
          .default(7)
          .describe('Number of days to analyze, ending today'),
      },
      async ({ days }) => {
        const result = await ctx.orderService.getPeakHours(
          ctx.businessId,
          days,
        );
        await ctx.audit('analytics.peak_hours', 'analytics', null, { days });
        // All 24 hours in order now (BE-ANA-22), so this is a genuine series.
        const points = toPoints(result.hours, 'hourValue', 'orderCount');
        return points
          ? seriesResult(points, 'count', {
              title: `Orders by hour — last ${days} days`,
              meta: { hours: result.hours, busiest: result.busiest },
            })
          : tableResult(result.hours, {
              prefer: ['hour', 'orderCount', 'revenue'],
              formats: { orderCount: 'number', revenue: 'money' },
              labels: { hour: 'Hour', orderCount: 'Orders' },
              title: `Orders by hour — last ${days} days`,
            });
      },
    );

    server.tool(
      'get-revenue-trends',
      'Get net sales per day (bills settled minus refunds made that day, incl. GST; equals the GST return) over a period; for managers and owners also the previous period of the same length for comparison',
      {
        days: z.number().min(1).max(366).default(30).describe('Number of days'),
        startDate: z
          .string()
          .regex(DATE_KEY)
          .optional()
          .describe('Start date, YYYY-MM-DD (business timezone)'),
        endDate: z
          .string()
          .regex(DATE_KEY)
          .optional()
          .describe('End date, YYYY-MM-DD, inclusive'),
      },
      async ({ days, startDate, endDate }) => {
        const keys = await rangeKeys(ctx, days, startDate, endDate);
        await ctx.audit('analytics.revenue_trends', 'analytics', null, keys);
        const title = `Net sales, ${keys.from} to ${keys.to}`;
        // The analytics page's routes are MANAGER+ (§4); ACCOUNTANT keys keep
        // the revenue-role services they had.
        const trends = canSeeAnalyticsPage(ctx.role)
          ? ctx.analyticsTrendsService
          : undefined;
        if (!trends) {
          // The same days, on the same definition, without the comparison.
          const report = await ctx.analyticsService.getDateRangeReport(
            ctx.businessId,
            keys,
          );
          const daily = report.daily.map((d) => ({
            date: d.date,
            netSales: d.netSales,
            bills: d.bills,
          }));
          const pts = toPoints(daily, 'date', 'netSales');
          return pts
            ? seriesResult(pts, 'money', {
                title,
                meta: {
                  trends: daily,
                  total: report.summary.netSales,
                  currency: report.currency,
                },
              })
            : tableResult(daily, { title });
        }
        const result = await trends.getTrend(
          ctx.businessId,
          { ...keys, grain: 'day', compare: 'prev' },
          ctx.role ?? '',
        );
        const rows = result.points.map((p) => ({
          date: p.from,
          netSales: p.netSales,
          bills: p.bills,
          previousNetSales: p.previous.netSales,
        }));
        // A genuine time series: one contiguous point per day, in date order.
        const points = toPoints(rows, 'date', 'netSales');
        return points
          ? seriesResult(points, 'money', {
              title,
              // Bills and the comparison ride along so a follow-up question
              // about volume or "vs before" doesn't cost a second call.
              meta: {
                trends: rows,
                total: result.total.netSales,
                previousTotal: result.previousTotal.netSales,
                changePct: result.netSalesChange.changePct,
                currency: result.currency,
              },
            })
          : tableResult(rows, {
              prefer: ['date', 'netSales', 'bills'],
              formats: { netSales: 'money', bills: 'number' },
              labels: { netSales: 'Net sales', bills: 'Bills' },
              title,
            });
      },
    );

    server.tool(
      'get-payment-breakdown',
      'Get money taken by payment method for a date range (cash basis, as the Payments page shows it)',
      {
        startDate: z
          .string()
          .describe('Start date, YYYY-MM-DD (business timezone)'),
        endDate: z.string().describe('End date, YYYY-MM-DD, inclusive'),
      },
      async ({ startDate, endDate }) => {
        const { summary } = await ctx.paymentService.getPaymentSummary(
          ctx.businessId,
          { from: startDate.slice(0, 10), to: endDate.slice(0, 10) },
        );
        await ctx.audit('analytics.payment_breakdown', 'analytics', null, {
          startDate,
          endDate,
        });
        const rows = Object.entries(summary.byMethod).map(([method, m]) => ({
          method,
          count: m.count,
          gross: m.gross,
          refunds: m.refunds,
          net: m.net,
        }));
        return tableResult(rows, {
          prefer: ['method', 'count', 'gross', 'refunds', 'net'],
          formats: {
            gross: 'money',
            refunds: 'money',
            net: 'money',
            count: 'number',
          },
          labels: { count: 'Payments' },
          title: 'Payment methods',
        });
      },
    );
  }
}
