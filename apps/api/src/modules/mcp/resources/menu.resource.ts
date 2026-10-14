import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { menuForRole } from '@ocopus/domain';
import { McpContext } from '../interfaces';

export function registerMenuResource(server: McpServer, ctx: McpContext) {
  server.resource(
    'full-menu',
    'business://menu',
    {
      description:
        'Complete menu with all categories, items, prices, and availability',
    },
    async () => {
      // Never legacy cost, and commission rules only for managers (BE-READ-00).
      const menu = menuForRole(
        await ctx.menuService.getMenu(ctx.businessId),
        ctx.role,
      );
      return {
        contents: [
          {
            uri: 'business://menu',
            mimeType: 'application/json',
            text: JSON.stringify(menu, null, 2),
          },
        ],
      };
    },
  );
}
