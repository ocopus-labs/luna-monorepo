import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { McpContext } from '../interfaces';
import { toStaffTable } from '@ocopus/domain';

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
      // The QR link, the session PIN and its device HMACs stay out of agent
      // transcripts (BE-OO-26): the staff allow-list without `withQr`.
      const tables = (await ctx.tableService.findAll(ctx.businessId)).map((t) =>
        toStaffTable(t),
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
