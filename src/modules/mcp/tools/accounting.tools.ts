import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';

export function registerAccountingTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('accounting')) return;

  if (ctx.hasPermission('billing:view_reports')) {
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

  if (ctx.hasPermission('analytics:export')) {
    server.tool(
      'create-accounting-export',
      'Generate an accounting export of financial data for a date range, formatted for the given accounting provider',
      {
        provider: z
          .enum(['generic', 'quickbooks', 'tally', 'xero', 'zoho'])
          .describe('Target accounting provider format'),
        startDate: z
          .string()
          .describe('Start of the export period as an ISO date string'),
        endDate: z
          .string()
          .describe(
            'End of the export period as an ISO date string (must be after startDate)',
          ),
      },
      async ({ provider, startDate, endDate }) => {
        const result = await ctx.accountingService.createExport(
          ctx.businessId,
          provider,
          new Date(startDate),
          new Date(endDate),
          ctx.userId,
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
      "Retrieve the metadata for a ready accounting export's file (filename, MIME type, size in bytes). The file bytes themselves are not returned. NOTE: this call is not idempotent — it flips the export's status from 'ready' to 'downloaded'.",
      { exportId: z.string().describe('The accounting export UUID') },
      async ({ exportId }) => {
        const result = await ctx.accountingService.downloadExport(
          ctx.businessId,
          exportId,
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
