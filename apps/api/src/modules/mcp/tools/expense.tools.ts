import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { EXPENSE_PAYMENT_METHODS } from '@ocopus/domain';
import { McpContext } from '../interfaces';
import { isDateKey } from 'src/lib/common/decorators/is-date-key.decorator';

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const STATUS_LIST =
  /^(pending|approved|paid|rejected)(,(pending|approved|paid|rejected))*$/;

/**
 * Expense tools. Same rules as REST (finance-brief §3, D3, D8, D9):
 * - reads need `expense:read`; the list and the totals also need
 *   `analytics:view`, so STAFF never read costs through a tool (BE-AI-12);
 * - adding needs `expense:create`, which ACCOUNTANT never holds (effective
 *   permissions are capped by the role), so the accountant stays read-only;
 * - dates are calendar dates (`YYYY-MM-DD`), ranges are validated by the
 *   service (`FINANCE_RANGE_INVALID`), and the currency is the business's.
 * Approving, rejecting, paying and deleting have no MCP tool.
 */
export function registerExpenseTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('expenses')) return;

  if (ctx.hasPermission('expense:read')) {
    // The ledger and its totals are costs: revenue roles only (MANAGER+ and
    // ACCOUNTANT, `analytics:view`). STAFF still add expenses and read the
    // categories they need to file one (BE-AI-12, brief §8.1).
    if (ctx.hasPermission('analytics:view')) {
      server.tool(
        'list-expenses',
        'List expenses, newest date first, with optional filters (category, status, inclusive date range)',
        {
          categoryId: z.string().optional().describe('Filter by category ID'),
          status: z
            .string()
            .regex(STATUS_LIST)
            .optional()
            .describe(
              'Status or comma list: pending, approved, paid, rejected (e.g. "approved,paid")',
            ),
          from: z
            .string()
            .regex(DATE_KEY)
            .optional()
            .describe('First day, YYYY-MM-DD, inclusive (send with `to`)'),
          to: z
            .string()
            .regex(DATE_KEY)
            .optional()
            .describe('Last day, YYYY-MM-DD, inclusive (send with `from`)'),
          limit: z
            .number()
            .int()
            .min(1)
            .max(100)
            .default(20)
            .describe('Number of results'),
          offset: z
            .number()
            .int()
            .min(0)
            .default(0)
            .describe('Pagination offset'),
        },
        async (params) => {
          const result = await ctx.expenseService.findAll(ctx.businessId, {
            categoryId: params.categoryId,
            status: params.status,
            from: params.from,
            to: params.to,
            limit: params.limit,
            offset: params.offset,
          });
          await ctx.audit('expense.list', 'expense', null, { filters: params });
          return {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          };
        },
      );

      server.tool(
        'get-expense-summary',
        'Expense totals for an inclusive date range: pending + approved + paid, rejected apart, by category and month',
        {
          from: z
            .string()
            .regex(DATE_KEY)
            .optional()
            .describe('First day, YYYY-MM-DD (omit both for all time)'),
          to: z
            .string()
            .regex(DATE_KEY)
            .optional()
            .describe('Last day, YYYY-MM-DD'),
        },
        async ({ from, to }) => {
          const result = await ctx.expenseService.getSummary(
            ctx.businessId,
            from,
            to,
          );
          await ctx.audit('expense.summary', 'expense', null, { from, to });
          return {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          };
        },
      );
    }

    server.tool(
      'list-expense-categories',
      'List the active expense categories',
      {},
      async () => {
        const result = await ctx.expenseService.findAllCategories(
          ctx.businessId,
        );
        await ctx.audit('expense.list_categories', 'expense', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('expense:create')) {
    server.tool(
      'create-expense',
      'Record a new expense. An owner’s is approved straight away; a manager’s waits for an owner, a staff member’s for a manager or owner',
      {
        title: z.string().min(1).max(100).describe('Expense title'),
        categoryId: z.string().describe('Expense category ID'),
        amount: z
          .number()
          .min(0.01)
          .max(99_999_999.99)
          .refine((n) => Math.abs(Math.round(n * 100) - n * 100) < 1e-6, {
            message: 'At most 2 decimal places',
          })
          .describe('Amount in the business currency'),
        expenseDate: z
          .string()
          .regex(DATE_KEY)
          .refine(isDateKey, { message: 'Not a real calendar date' })
          .describe('The day on the receipt, YYYY-MM-DD'),
        paymentMethod: z
          .enum(EXPENSE_PAYMENT_METHODS)
          .describe('Payment method'),
        description: z.string().max(500).optional().describe('Description'),
        vendorName: z.string().max(100).optional().describe('Vendor name'),
        receiptNumber: z.string().max(50).optional().describe('Receipt number'),
      },
      async (params) => {
        const result = await ctx.expenseService.create(
          ctx.businessId,
          {
            title: params.title,
            categoryId: params.categoryId,
            amount: params.amount,
            expenseDate: params.expenseDate,
            paymentMethod: params.paymentMethod,
            description: params.description,
            vendorName: params.vendorName,
            receiptNumber: params.receiptNumber,
          },
          ctx.userId,
        );
        await ctx.audit('expense.create', 'expense', result.id, {
          title: params.title,
          amount: params.amount,
          expenseDate: params.expenseDate,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
