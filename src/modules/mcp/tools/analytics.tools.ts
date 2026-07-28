import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';
import { recordResult, seriesResult, tableResult, toPoints } from './envelope';

export function registerAnalyticsTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('analytics')) return;

  if (ctx.hasPermission('analytics:view')) {
    server.tool(
      'get-dashboard-stats',
      "Get today's dashboard statistics (revenue, orders, AOV, comparisons)",
      {},
      async () => {
        const result = await ctx.analyticsService.getDashboardStats(
          ctx.businessId,
        );
        await ctx.audit('analytics.dashboard', 'analytics', null);
        return recordResult(result, { title: "Today's dashboard", max: 12 });
      },
    );

    server.tool(
      'get-sales-summary',
      'Get sales summary for a date range',
      {
        startDate: z.string().describe('Start date (ISO 8601)'),
        endDate: z.string().describe('End date (ISO 8601)'),
      },
      async ({ startDate, endDate }) => {
        const result = await ctx.analyticsService.getSalesSummary(
          ctx.businessId,
          new Date(startDate),
          new Date(endDate),
        );
        await ctx.audit('analytics.sales_summary', 'analytics', null, {
          startDate,
          endDate,
        });
        return recordResult(result, {
          prefer: [
            'totalRevenue',
            'netRevenue',
            'totalOrders',
            'averageOrderValue',
            'totalTax',
            'totalDiscount',
          ],
          title: 'Sales summary',
          max: 8,
        });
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
      'Get payment method breakdown for a date range',
      {
        startDate: z.string().describe('Start date (ISO 8601)'),
        endDate: z.string().describe('End date (ISO 8601)'),
      },
      async ({ startDate, endDate }) => {
        const result = await ctx.analyticsService.getPaymentMethodBreakdown(
          ctx.businessId,
          new Date(startDate),
          new Date(endDate),
        );
        await ctx.audit('analytics.payment_breakdown', 'analytics', null, {
          startDate,
          endDate,
        });
        return tableResult(result, {
          prefer: ['method', 'count', 'amount', 'percentage'],
          formats: { percentage: 'percent', amount: 'money', count: 'number' },
          labels: { count: 'Payments', percentage: 'Share' },
          title: 'Payment methods',
        });
      },
    );
  }
}
