import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { McpContext as CoreMcpContext } from 'src/modules/mcp';
import type { TableService } from '../table.service';

/** The core MCP context plus the table pack's service (BND-3b: this pack registers its own tools). */
type McpContext = CoreMcpContext & { tableService: TableService };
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
