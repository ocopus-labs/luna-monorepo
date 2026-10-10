import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';
import { recordResult, seriesResult, tableResult, toPoints } from './envelope';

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
          { startDate, endDate },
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
      'Get top selling menu items over a period',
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
          .max(365)
          .default(7)
          .describe('Number of days to look back'),
      },
      async ({ limit, days }) => {
        const result = await ctx.orderService.getTopSellingItems(
          ctx.businessId,
          limit,
          days,
        );
        await ctx.audit('analytics.top_items', 'analytics', null, {
          limit,
          days,
        });
        return tableResult(result.items, {
          prefer: ['name', 'category', 'quantitySold', 'revenue'],
          formats: { quantitySold: 'number', revenue: 'money' },
          labels: { quantitySold: 'Sold' },
          title: `Top selling items — last ${days} days`,
        });
      },
    );

    server.tool(
      'get-peak-hours',
      'Get peak hours analysis showing order volume and revenue by hour',
      {
        days: z
          .number()
          .min(1)
          .max(365)
          .default(7)
          .describe('Number of days to analyze'),
      },
      async ({ days }) => {
        const result = await ctx.orderService.getPeakHours(
          ctx.businessId,
          days,
        );
        await ctx.audit('analytics.peak_hours', 'analytics', null, { days });
        // A table, not a series, even though the x axis is hours: the service
        // returns the *top six* hours by volume, so the points are neither
        // contiguous nor in time order. Drawing that as a line would assert a
        // trend across hours that were never measured next to each other.
        return tableResult(result.hours, {
          prefer: ['hour', 'orderCount', 'revenue'],
          formats: { orderCount: 'number', revenue: 'money' },
          labels: { hour: 'Hour', orderCount: 'Orders' },
          title: `Peak hours — last ${days} days`,
        });
      },
    );

    server.tool(
      'get-revenue-trends',
      'Get daily revenue trends over a period',
      {
        days: z.number().min(1).max(365).default(30).describe('Number of days'),
      },
      async ({ days }) => {
        const result = await ctx.orderService.getRevenueTrends(
          ctx.businessId,
          days,
        );
        await ctx.audit('analytics.revenue_trends', 'analytics', null, {
          days,
        });
        // A genuine time series: one contiguous point per day, in date order.
        const points = toPoints(result.trends, 'date', 'revenue');
        return points
          ? seriesResult(points, 'money', {
              title: `Revenue — last ${days} days`,
              // The daily order count rides along so a follow-up question
              // about volume doesn't cost a second tool call.
              meta: { trends: result.trends },
            })
          : tableResult(result.trends, {
              prefer: ['date', 'revenue', 'orders'],
              title: `Revenue — last ${days} days`,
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
