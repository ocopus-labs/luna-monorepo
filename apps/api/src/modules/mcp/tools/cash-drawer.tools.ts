import { randomUUID } from 'crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';
import { CashTransaction } from 'src/modules/cash-drawer';

export function registerCashDrawerTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('cash-drawer')) return;

  if (ctx.hasPermission('billing:read_invoice')) {
    // The open session carries the float, every cash movement and the
    // expected balance: a cash-drawer total, which the assistant never shows
    // STAFF (BE-AI-12, brief §8.1). Revenue roles only.
    if (ctx.hasPermission('analytics:view')) {
      server.tool(
        'get-current-cash-drawer-session',
        'Get the currently open cash drawer session with its opening float, recorded transactions and expected balance',
        {},
        async () => {
          const result = await ctx.cashDrawerService.getCurrentSession(
            ctx.businessId,
          );
          await ctx.audit(
            'cash_drawer.current_session.read',
            'cash_drawer',
            null,
          );
          return {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          };
        },
      );
    }

    // Drawer history is MANAGER+ / ACCOUNTANT on MCP (REST: MANAGER+).
    if (ctx.hasPermission('analytics:view')) {
      server.tool(
        'get-cash-drawer-history',
        'List past cash drawer sessions with their opening/closing amounts and variance',
        {
          limit: z
            .number()
            .int()
            .min(1)
            .max(100)
            .optional()
            .describe('Page size (default 20)'),
          offset: z
            .number()
            .int()
            .min(0)
            .optional()
            .describe('Number of sessions to skip'),
        },
        async ({ limit, offset }) => {
          const result = await ctx.cashDrawerService.getHistory(
            ctx.businessId,
            {
              limit,
              offset,
            },
          );
          await ctx.audit('cash_drawer.history.read', 'cash_drawer', null);
          return {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          };
        },
      );
    }

    // Drawer history is MANAGER+ / ACCOUNTANT on MCP (REST: MANAGER+).
    if (ctx.hasPermission('analytics:view')) {
      server.tool(
        'get-cash-drawer-session',
        'Get a single cash drawer session by id, including its full transaction list and reconciliation result',
        { sessionId: z.string().describe('The cash drawer session UUID') },
        async ({ sessionId }) => {
          const result = await ctx.cashDrawerService.getSessionById(
            ctx.businessId,
            sessionId,
          );
          await ctx.audit('cash_drawer.session.read', 'cash_drawer', sessionId);
          return {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          };
        },
      );
    }
  }

  if (ctx.hasPermission('billing:process_payment')) {
    server.tool(
      'open-cash-drawer',
      'Open a new cash drawer session with a starting float. Fails if a session is already open.',
      {
        openingAmount: z
          .number()
          .min(0)
          .describe('Opening cash float placed in the drawer'),
      },
      async ({ openingAmount }) => {
        const result = await ctx.cashDrawerService.openDrawer(
          ctx.businessId,
          ctx.userId,
          { openingAmount },
        );
        await ctx.audit('cash_drawer.open', 'cash_drawer', null, {
          openingAmount,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('billing:process_payment')) {
    server.tool(
      'close-cash-drawer',
      'DESTRUCTIVE: Close and reconcile the open cash drawer session. This is irreversible — it locks the session, records the counted cash against the expected balance and permanently books any cash variance (over/short) against the operator.',
      {
        actualAmount: z
          .number()
          .min(0)
          .describe('Cash physically counted in the drawer at close'),
        denominations: z
          .record(z.string(), z.number())
          .optional()
          .describe(
            'Optional note/coin count by denomination key, e.g. {"note_500": 4, "coin_2": 3}; must add up to actualAmount',
          ),
        notes: z
          .string()
          .max(500)
          .optional()
          .describe('Reconciliation notes, e.g. explanation of a variance'),
      },
      async ({ actualAmount, denominations, notes }) => {
        const result = await ctx.cashDrawerService.closeDrawer(
          ctx.businessId,
          ctx.userId,
          { actualAmount, denominations, notes },
          { role: ctx.role },
        );
        await ctx.audit('cash_drawer.close', 'cash_drawer', null, {
          actualAmount,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'record-cash-drawer-transaction',
      'DESTRUCTIVE: Record a cash movement against the open drawer session. Types refund and payout move money OUT of the drawer and change the expected closing balance; entries cannot be deleted once recorded.',
      {
        type: z
          .enum(['payment', 'refund', 'payout', 'adjustment'])
          .describe(
            'payment adds cash; refund and payout remove cash; adjustment corrects the count',
          ),
        amount: z
          .number()
          .min(-9_999_999.99)
          .max(9_999_999.99)
          .refine((n) => n !== 0 && Math.round(n * 100) === n * 100, {
            message: 'Use a non-zero amount with at most 2 decimals',
          })
          .describe(
            'Amount in the drawer currency (positive; only an adjustment may be negative)',
          ),
        orderId: z.string().optional().describe('Related order UUID'),
        orderNumber: z
          .string()
          .optional()
          .describe('Human-readable order number'),
        paymentId: z.string().optional().describe('Related payment UUID'),
        description: z
          .string()
          .optional()
          .describe('Why this cash movement happened'),
      },
      async ({
        type,
        amount,
        orderId,
        orderNumber,
        paymentId,
        description,
      }) => {
        if (amount < 0 && type !== 'adjustment') {
          return {
            content: [
              {
                type: 'text',
                text: 'Only an adjustment may be negative. Send a positive amount; refund and payout already take cash out.',
              },
            ],
            isError: true,
          };
        }
        const transaction: CashTransaction = {
          id: randomUUID(),
          type,
          amount,
          orderId,
          orderNumber,
          paymentId,
          description,
          performedBy: ctx.userId,
          performedAt: new Date().toISOString(),
        };
        const result = await ctx.cashDrawerService.recordTransaction(
          ctx.businessId,
          transaction,
        );
        // Nothing recorded (no open drawer): nothing to audit.
        if (result) {
          await ctx.audit(
            'cash_drawer.transaction.record',
            'cash_drawer',
            transaction.id,
            { type, amount },
          );
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
