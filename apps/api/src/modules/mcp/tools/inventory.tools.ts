import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';
import {
  paginatedTableResult,
  recordResult,
  tableResult,
  type ColumnOptions,
} from './envelope';

/**
 * On hand and par sit next to each other: the only question anyone asks of a
 * stock list is which of the two is bigger. Quantities are in the item's base
 * unit (g, ml, pc), named in `baseUnit`.
 */
const STOCK_COLUMNS: ColumnOptions = {
  prefer: [
    'name',
    'sku',
    'category',
    'stockBase',
    'parBase',
    'baseUnit',
    'status',
  ],
  formats: { stockBase: 'text', parBase: 'text', baseUnit: 'text' },
  max: 7,
};

/**
 * Inventory tools are read-only for agents (inventory-brief §2.3, BE-INV-27):
 * stock changes go through the movements screen, where waste and adjust need
 * a reason and adjust needs a manager. The scope is dropped when the
 * `inventory` feature is off, so with it off none of these register. Costs
 * and values are left out unless the key's member may see them (D19).
 */
export function registerInventoryTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('inventory')) return;
  if (!ctx.hasPermission('inventory:read')) return;
  const canSeeCost = ctx.hasPermission('inventory:view_cost');

  server.tool(
    'list-inventory',
    'List inventory items with optional filters (category, status, kind, search). Quantities are in each item’s base unit (g, ml or pc).',
    {
      category: z.string().optional().describe('Filter by category'),
      status: z
        .enum(['in_stock', 'low_stock', 'out_of_stock', 'count_needed'])
        .optional()
        .describe('Filter by stock status'),
      kind: z
        .enum(['raw', 'prep', 'retail', 'supply'])
        .optional()
        .describe('Filter by kind'),
      q: z
        .string()
        .max(100)
        .optional()
        .describe('Search name, SKU prefix or exact barcode'),
      lowStock: z
        .boolean()
        .optional()
        .describe('Show only low or out of stock items'),
      limit: z
        .number()
        .min(1)
        .max(100)
        .default(50)
        .describe('Number of results'),
      offset: z.number().min(0).default(0).describe('Pagination offset'),
    },
    async (params) => {
      const result = await ctx.inventoryService.findAll(
        ctx.businessId,
        {
          category: params.category,
          status: params.status,
          kind: params.kind,
          q: params.q,
          lowStock: params.lowStock,
          isActive: true,
          limit: params.limit,
          offset: params.offset,
        },
        canSeeCost,
      );
      await ctx.audit('inventory.list', 'inventory', null, { filters: params });
      return paginatedTableResult(result, 'items', {
        ...STOCK_COLUMNS,
        title: 'Inventory',
      });
    },
  );

  server.tool(
    'get-inventory-item',
    'Get details of a specific inventory item',
    { itemId: z.string().describe('The inventory item UUID') },
    async ({ itemId }) => {
      const result = await ctx.inventoryService.getItem(
        ctx.businessId,
        itemId,
        canSeeCost,
      );
      await ctx.audit('inventory.read', 'inventory', itemId);
      return recordResult(result, {
        prefer: [
          'name',
          'sku',
          'category',
          'kind',
          'stockBase',
          'parBase',
          'baseUnit',
          'status',
          'daysLeft',
          ...(canSeeCost ? ['avgCostBase', 'value'] : []),
        ],
        title: 'Inventory item',
        max: 11,
      });
    },
  );

  server.tool(
    'get-low-stock-alerts',
    'Get all items that are at or below their par level',
    {},
    async () => {
      const result = await ctx.inventoryService.getLowStockItems(
        ctx.businessId,
        canSeeCost,
      );
      await ctx.audit('inventory.low_stock', 'inventory', null);
      return tableResult(result, { ...STOCK_COLUMNS, title: 'Low stock' });
    },
  );

  server.tool(
    'get-inventory-stats',
    'Get inventory statistics (items, low, out, count needed, stock value for managers)',
    {},
    async () => {
      const result = await ctx.inventoryService.getInventoryStats(
        ctx.businessId,
        canSeeCost,
      );
      await ctx.audit('inventory.stats', 'inventory', null);
      return recordResult(result, { title: 'Inventory statistics', max: 10 });
    },
  );

  // ── Counts, variance and wastage (phase B, read-only) ────────────────

  const counts = ctx.countService;
  if (counts) {
    server.tool(
      'list-stock-counts',
      'List stock counts (newest first) with their status and, for managers, the posted variance.',
      {
        status: z
          .enum(['counting', 'submitted', 'posted', 'cancelled'])
          .optional()
          .describe('Filter by status'),
        limit: z.number().min(1).max(100).default(20),
        offset: z.number().min(0).default(0),
      },
      async (params) => {
        // The REST route serves STAFF, managers and the accountant; the
        // variance field follows inventory:view_cost (D19).
        const result = await counts.list(
          ctx.businessId,
          { status: params.status, limit: params.limit, offset: params.offset },
          canSeeCost ? 'manager' : 'staff',
        );
        await ctx.audit('inventory.counts.list', 'stock_count', null, {
          filters: params,
        });
        return paginatedTableResult(result, 'counts', {
          prefer: [
            'number',
            'type',
            'status',
            'startedBy',
            'startedAt',
            'outsideCount',
            ...(canSeeCost ? ['varianceValue'] : []),
          ],
          title: 'Stock counts',
          max: 7,
        });
      },
    );
  }

  const variance = ctx.varianceService;
  if (variance) {
    server.tool(
      'get-wastage',
      'Waste logged in a period (default this week): item, quantity, reason and, for managers, the value.',
      {
        from: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        to: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        limit: z.number().min(1).max(100).default(50),
        offset: z.number().min(0).default(0),
      },
      async (params) => {
        const result = await variance.wastage(
          ctx.businessId,
          params,
          canSeeCost,
        );
        await ctx.audit('inventory.wastage', 'inventory', null, {
          filters: params,
        });
        return recordResult(result, { title: 'Wastage', max: 6 });
      },
    );

    // The variance report is OWN/FO/MGR/ACCT on REST: the same as cost access.
    if (canSeeCost) {
      server.tool(
        'get-variance-report',
        'Theoretical vs actual stock usage (AvT) for a period, by category and item, with recipe coverage. Default: between the last two posted counts.',
        {
          from: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
          to: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
          category: z.string().max(50).optional(),
        },
        async (params) => {
          const result = await variance.report(
            ctx.businessId,
            {
              from: params.from,
              to: params.to,
              category: params.category,
              // Registered only with inventory:view_cost (OWN/FO/MGR/ACCT).
            },
            'manager',
          );
          await ctx.audit('inventory.variance', 'inventory', null, {
            filters: params,
          });
          return recordResult(result, { title: 'Variance report', max: 8 });
        },
      );
    }
  }
}
