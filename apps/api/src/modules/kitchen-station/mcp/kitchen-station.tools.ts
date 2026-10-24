import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { McpContext as CoreMcpContext } from 'src/modules/mcp';
import type { KitchenStationService } from '../kitchen-station.service';

/** The core MCP context plus the kitchen station service (BND-3b: this pack registers its own tools). */
type McpContext = CoreMcpContext & {
  kitchenStationService: KitchenStationService;
};

export function registerKitchenStationTools(
  server: McpServer,
  ctx: McpContext,
) {
  if (!ctx.hasScope('kitchen')) return;

  if (ctx.hasPermission('catalog:read')) {
    server.tool(
      'list-kitchen-stations',
      'List all kitchen stations with their assigned menu categories',
      {},
      async () => {
        const result = await ctx.kitchenStationService.findAll(ctx.businessId);
        await ctx.audit('kitchen_station.list', 'kitchen_station', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-kitchen-station',
      'Get a specific kitchen station by its ID',
      { stationId: z.string().describe('The kitchen station UUID') },
      async ({ stationId }) => {
        const result = await ctx.kitchenStationService.findById(
          ctx.businessId,
          stationId,
        );
        await ctx.audit('kitchen_station.read', 'kitchen_station', stationId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-unassigned-kitchen-categories',
      'List menu categories that are not yet routed to any kitchen station',
      {},
      async () => {
        const result = await ctx.kitchenStationService.getUnassignedCategories(
          ctx.businessId,
        );
        await ctx.audit(
          'kitchen_station.unassigned_categories',
          'kitchen_station',
          null,
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('catalog:create')) {
    server.tool(
      'create-kitchen-station',
      'Create a new kitchen station and route menu categories to it',
      {
        name: z.string().max(50).describe('Station name, e.g. Grill or Bar'),
        categoryIds: z
          .array(z.string())
          .describe('Menu category UUIDs routed to this station'),
        displayColor: z
          .string()
          .max(7)
          .optional()
          .describe('Hex display colour for the KDS, e.g. #ff8800'),
        sortOrder: z
          .number()
          .min(0)
          .optional()
          .describe('Display sort order on the kitchen display'),
      },
      async (params) => {
        const result = await ctx.kitchenStationService.create(
          ctx.businessId,
          ctx.userId,
          {
            name: params.name,
            displayColor: params.displayColor,
            categoryIds: params.categoryIds,
            sortOrder: params.sortOrder,
          },
        );
        await ctx.audit(
          'kitchen_station.create',
          'kitchen_station',
          result?.station?.id ?? null,
          { name: params.name },
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('catalog:update')) {
    server.tool(
      'update-kitchen-station',
      'Update a kitchen station (name, colour, routed categories, sort order, active flag)',
      {
        stationId: z.string().describe('The kitchen station UUID'),
        name: z.string().max(50).optional().describe('Station name'),
        displayColor: z
          .string()
          .max(7)
          .optional()
          .describe('Hex display colour for the KDS, e.g. #ff8800'),
        categoryIds: z
          .array(z.string())
          .optional()
          .describe(
            'Menu category UUIDs routed to this station (replaces existing)',
          ),
        sortOrder: z
          .number()
          .min(0)
          .optional()
          .describe('Display sort order on the kitchen display'),
        isActive: z
          .boolean()
          .optional()
          .describe('Whether the station is active'),
      },
      async (params) => {
        const result = await ctx.kitchenStationService.update(
          ctx.businessId,
          params.stationId,
          ctx.userId,
          {
            name: params.name,
            displayColor: params.displayColor,
            categoryIds: params.categoryIds,
            sortOrder: params.sortOrder,
            isActive: params.isActive,
          },
        );
        await ctx.audit(
          'kitchen_station.update',
          'kitchen_station',
          params.stationId,
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('catalog:delete')) {
    server.tool(
      'delete-kitchen-station',
      'Deactivate a kitchen station (soft delete). Its menu categories stop routing to it and become unassigned.',
      { stationId: z.string().describe('The kitchen station UUID') },
      async ({ stationId }) => {
        const result = await ctx.kitchenStationService.delete(
          ctx.businessId,
          stationId,
          ctx.userId,
        );
        await ctx.audit('kitchen_station.delete', 'kitchen_station', stationId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
