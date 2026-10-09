import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ACCOUNTING_PROVIDER_IDS } from '@ocopus/domain';
import { McpContext } from '../interfaces';

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Accounting exports. Same rules as REST (finance-brief §3, D3): MANAGER+
 * and ACCOUNTANT list, generate and download. `analytics:view` is the
 * permission exactly those roles hold (STAFF never does), so the tools
 * register for the same people the routes admit. Dates are calendar dates in
 * the business timezone, both inclusive (BE-FIN-05, -18).
 */
export function registerAccountingTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('accounting')) return;
  if (!ctx.hasPermission('analytics:view')) return;

  {
    server.tool(
      'list-accounting-exports',
      'List previously generated accounting exports with their provider, period and status',
      {
        limit: z
          .number()
          .min(1)
          .max(100)
          .default(20)
          .describe('Number of results'),
        offset: z.number().min(0).default(0).describe('Pagination offset'),
      },
      async ({ limit, offset }) => {
        const result = await ctx.accountingService.getExports(
          ctx.businessId,
          limit,
          offset,
        );
        await ctx.audit('accounting.list_exports', 'accounting_export', null, {
          limit,
          offset,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  {
    server.tool(
      'create-accounting-export',
      'Generate an accounting export of financial data for a date range, formatted for the given accounting provider',
      {
        provider: z
          .enum(ACCOUNTING_PROVIDER_IDS as [string, ...string[]])
          .describe('Target accounting provider format'),
        startDate: z
          .string()
          .regex(DATE_KEY)
          .describe('First day, YYYY-MM-DD, inclusive (business timezone)'),
        endDate: z
          .string()
          .regex(DATE_KEY)
          .describe(
            'Last day, YYYY-MM-DD, inclusive; may equal startDate (at most 366 days)',
          ),
      },
      async ({ provider, startDate, endDate }) => {
        const result = await ctx.accountingService.createExport(
          ctx.businessId,
          provider,
          startDate,
          endDate,
          { userId: ctx.userId },
        );
        await ctx.audit('accounting.create_export', 'accounting_export', null, {
          provider,
          startDate,
          endDate,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'download-accounting-export',
      "Retrieve the metadata for a ready accounting export's file (filename, MIME type, size in bytes). The file bytes themselves are not returned. The export stays downloadable; each call is counted.",
      { exportId: z.string().describe('The accounting export UUID') },
      async ({ exportId }) => {
        const result = await ctx.accountingService.downloadExport(
          ctx.businessId,
          exportId,
          { userId: ctx.userId },
        );
        await ctx.audit(
          'accounting.download_export',
          'accounting_export',
          exportId,
        );
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  filename: result.filename,
                  mimeType: result.mimeType,
                  byteLength: result.buffer.length,
                },
                null,
                2,
              ),
            },
          ],
        };
      },
    );
  }
}
