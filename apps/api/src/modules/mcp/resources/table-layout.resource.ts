import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { McpContext } from '../interfaces';
import { redactTableQr } from 'src/lib/tables/table-qr-pin';

export function registerTableLayoutResource(
  server: McpServer,
  ctx: McpContext,
) {
  server.resource(
    'table-layout',
    'business://tables',
    {
      description:
        'Table layout with positions, statuses, capacity, and active sessions',
    },
    async () => {
      // The QR PIN stays out of agent transcripts (BE-OO-26).
      const tables = (await ctx.tableService.findAll(ctx.businessId)).map((t) =>
        redactTableQr(t),
      );
      return {
        contents: [
          {
            uri: 'business://tables',
            mimeType: 'application/json',
            text: JSON.stringify(tables, null, 2),
          },
        ],
      };
    },
  );
}
