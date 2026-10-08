import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';
import {
  paginatedTableResult,
  recordResult,
  type ColumnOptions,
} from './envelope';

const PAYMENT_COLUMNS: ColumnOptions = {
  prefer: [
    'paymentNumber',
    'orderNumber',
    'amount',
    'method',
    'status',
    'processedAt',
  ],
};

const PAYMENT_FIELDS: ColumnOptions = {
  prefer: [
    'paymentNumber',
    'orderNumber',
    'amount',
    'currency',
    'method',
    'status',
    'gateway',
    'processedAt',
    'createdAt',
  ],
};

export function registerPaymentTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('payments')) return;

  if (ctx.hasPermission('billing:read_invoice')) {
    server.tool(
      'list-payments',
      'List payments with optional filters (method, status, date range)',
      {
        method: z
          .string()
          .optional()
          .describe('Filter by method: cash, card, upi, etc.'),
        status: z
          .string()
          .optional()
          .describe('Filter by status: pending, completed, refunded'),
        fromDate: z
          .string()
          .optional()
          .describe(
            'First day, YYYY-MM-DD in the business timezone (send with toDate)',
          ),
        toDate: z
          .string()
          .optional()
          .describe('Last day, inclusive, YYYY-MM-DD in the business timezone'),
        limit: z
          .number()
          .min(1)
          .max(100)
          .default(20)
          .describe('Number of results'),
        offset: z.number().min(0).default(0).describe('Pagination offset'),
      },
      async (params) => {
        // STAFF (no revenue figures) get their own shift only, masked, as
        // on REST (finance-brief D12, BE-FIN-04).
        const revenue = ctx.hasPermission('analytics:view');
        const result = await ctx.paymentService.getPayments(ctx.businessId, {
          ...(!revenue && { scope: 'own_shift' as const, actorId: ctx.userId }),
          method: params.method as any,
          status: params.status,
          from: params.fromDate,
          to: params.toDate,
          limit: params.limit,
          offset: params.offset,
        });
        await ctx.audit('payment.list', 'payment', null, { filters: params });
        return paginatedTableResult(result, 'payments', {
          ...PAYMENT_COLUMNS,
          title: 'Payments',
        });
      },
    );

    server.tool(
      'get-payment',
      'Get details of a specific payment',
      { paymentId: z.string().describe('The payment UUID') },
      async ({ paymentId }) => {
        const result = await ctx.paymentService.getPaymentById(
          ctx.businessId,
          paymentId,
          { revealContact: ctx.hasPermission('analytics:view') },
        );
        await ctx.audit('payment.read', 'payment', paymentId);
        return recordResult(result.payment, {
          ...PAYMENT_FIELDS,
          title: 'Payment',
        });
      },
    );

    // Revenue figures: MANAGER+ and ACCOUNTANT, as on REST (BE-FIN-04).
    if (ctx.hasPermission('analytics:view')) {
      server.tool(
        'get-payment-summary',
        'Get payment summary/statistics for a date (defaults to today)',
        {
          date: z
            .string()
            .optional()
            .describe('Business day, YYYY-MM-DD; defaults to today'),
        },
        async ({ date }) => {
          const result = await ctx.paymentService.getPaymentSummary(
            ctx.businessId,
            { date },
          );
          await ctx.audit('payment.summary', 'payment', null, { date });
          return recordResult(result.summary, {
            title: 'Payment summary',
            max: 10,
          });
        },
      );
    }

    server.tool(
      'get-payments-by-order',
      'Get all payments associated with a specific order',
      { orderId: z.string().describe('The order UUID') },
      async ({ orderId }) => {
        const result = await ctx.paymentService.getPaymentsByOrder(
          ctx.businessId,
          orderId,
          { revealContact: ctx.hasPermission('analytics:view') },
        );
        await ctx.audit('payment.read_by_order', 'payment', null, { orderId });
        return paginatedTableResult(result, 'payments', {
          ...PAYMENT_COLUMNS,
          title: 'Payments on this order',
        });
      },
    );
  }

  if (ctx.hasPermission('billing:process_payment')) {
    server.tool(
      'create-payment',
      'Record a payment against an order',
      {
        orderId: z.string().describe('The order UUID'),
        amount: z.number().min(0.01).max(999999.99).describe('Payment amount'),
        method: z
          .enum([
            'cash',
            'card',
            'upi',
            'net_banking',
            'wallet',
            'bank_transfer',
            'other',
          ])
          .describe('Payment method'),
        transactionRef: z
          .string()
          .optional()
          .describe('Transaction reference (required for card/UPI)'),
      },
      async ({ orderId, amount, method, transactionRef }) => {
        const result = await ctx.paymentService.createPayment(
          ctx.businessId,
          ctx.userId,
          { orderId, amount, method, transactionRef } as any,
        );
        await ctx.audit('payment.create', 'payment', result.payment.id, {
          orderId,
          amount,
          method,
        });
        return recordResult(result.payment, {
          ...PAYMENT_FIELDS,
          title: 'Payment recorded',
        });
      },
    );
  }
}
