import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { canSeeRevenue } from '@ocopus/domain';
import { z } from 'zod';
import { McpContext } from '../interfaces';
import {
  paginatedTableResult,
  recordResult,
  type ColumnOptions,
} from './envelope';

/**
 * How an order reads in a list.
 *
 * `pricing.total` is a dotted path because the money lives in a JSON column;
 * without it the most important number on the row would not be displayable at
 * all, only present in the payload.
 */
const ORDER_COLUMNS: ColumnOptions = {
  prefer: [
    'orderNumber',
    'status',
    'paymentStatus',
    'orderType',
    'pricing.total',
    'createdAt',
  ],
};

/** The single-order view has room for the fields a list has to leave out. */
const ORDER_FIELDS: ColumnOptions = {
  prefer: [
    'orderNumber',
    'status',
    'paymentStatus',
    'orderType',
    'tableNumber',
    'staffName',
    'pricing.total',
    'balanceDue',
    'currency',
    'createdAt',
  ],
};

export function registerOrderTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('orders')) return;

  if (ctx.hasPermission('operations:read')) {
    server.tool(
      'list-orders',
      'List orders with optional filters (status, date range, pagination)',
      {
        status: z
          .string()
          .optional()
          .describe('Filter by status: active, completed, cancelled'),
        paymentStatus: z
          .string()
          .optional()
          .describe('Filter by payment: pending, partial, paid'),
        orderType: z
          .string()
          .optional()
          .describe('Filter by type: dine_in, takeaway, delivery'),
        fromDate: z.string().optional().describe('Start date (ISO 8601)'),
        toDate: z.string().optional().describe('End date (ISO 8601)'),
        limit: z
          .number()
          .min(1)
          .max(100)
          .default(20)
          .describe('Number of results'),
        offset: z.number().min(0).default(0).describe('Pagination offset'),
      },
      async (params) => {
        const result = await ctx.orderService.getOrders(ctx.businessId, {
          status: params.status,
          paymentStatus: params.paymentStatus,
          orderType: params.orderType,
          fromDate: params.fromDate ? new Date(params.fromDate) : undefined,
          toDate: params.toDate ? new Date(params.toDate) : undefined,
          limit: params.limit,
          offset: params.offset,
        });
        await ctx.audit('order.list', 'order', null, { filters: params });
        return paginatedTableResult(result, 'orders', {
          ...ORDER_COLUMNS,
          title: 'Orders',
        });
      },
    );

    server.tool(
      'get-order',
      'Get a specific order by its ID',
      { orderId: z.string().describe('The order UUID') },
      async ({ orderId }) => {
        const result = await ctx.orderService.getOrderById(
          ctx.businessId,
          orderId,
        );
        await ctx.audit('order.read', 'order', orderId);
        return recordResult(result, { ...ORDER_FIELDS, title: 'Order' });
      },
    );

    server.tool(
      'get-order-by-number',
      'Get an order by its human-readable order number (e.g. ORD-001)',
      { orderNumber: z.string().describe('The order number') },
      async ({ orderNumber }) => {
        const result = await ctx.orderService.getOrderByNumber(
          ctx.businessId,
          orderNumber,
        );
        await ctx.audit('order.read', 'order', null, { orderNumber });
        return recordResult(result, { ...ORDER_FIELDS, title: 'Order' });
      },
    );

    server.tool(
      'get-active-orders',
      'Get all currently active orders',
      {},
      async () => {
        const result = await ctx.orderService.getActiveOrders(ctx.businessId);
        await ctx.audit('order.list_active', 'order', null);
        return paginatedTableResult(result, 'orders', {
          ...ORDER_COLUMNS,
          title: 'Active orders',
        });
      },
    );

    server.tool(
      'get-order-stats',
      'Get order statistics for a given date (defaults to today)',
      {
        date: z
          .string()
          .optional()
          .describe('Business day, YYYY-MM-DD; defaults to today'),
      },
      async ({ date }) => {
        const result = await ctx.orderService.getOrderStats(
          ctx.businessId,
          date,
        );
        await ctx.audit('order.stats', 'order', null, { date });
        // Q33: revenue only for MANAGER+ and ACCOUNTANT, as over REST.
        const {
          totalRevenue: _rev,
          averageOrderValue: _aov,
          ...counts
        } = result.stats;
        const stats = canSeeRevenue(ctx.role) ? result.stats : counts;
        return recordResult(stats, {
          title: 'Order statistics',
          max: 10,
        });
      },
    );
  }

  // `create-order` / `add-order-items` were removed (AI-20, BE-AI-15): they
  // sent a DTO shape the order service does not accept and failed on every
  // call. Ordering from the assistant is out of scope until a server-priced
  // `{menuItemId, quantity, modifierIds}` tool replaces them.

  if (ctx.hasPermission('operations:update')) {
    server.tool(
      'update-order-status',
      'Update the status of an order (e.g. complete or cancel)',
      {
        orderId: z.string().describe('The order UUID'),
        status: z
          .enum(['active', 'completed', 'cancelled'])
          .describe('New status'),
      },
      async ({ orderId, status }) => {
        const result = await ctx.orderService.updateOrderStatus(
          ctx.businessId,
          orderId,
          ctx.userId,
          { status } as any,
          // QA P1-7: the caller's role, so a STAFF key can't cancel a sent or
          // paid order without a manager (no token is possible here).
          { role: ctx.role ?? null, userId: ctx.userId },
        );
        await ctx.audit('order.update_status', 'order', orderId, { status });
        return recordResult(result.order, {
          ...ORDER_FIELDS,
          title: `Order ${status}`,
        });
      },
    );
  }
}
