import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';

/** An agent acts as its key's owner; scopes and permissions gate the tools. */
const agentActor = (ctx: McpContext) => ({
  userId: ctx.userId,
  name: ctx.userName,
  role: null,
  // Prices are costs (D19): only a key that may see them gets them.
  canSeeCost: ctx.hasPermission('inventory:view_cost'),
});

export function registerPurchaseOrderTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('purchase-orders')) return;

  if (ctx.hasPermission('inventory:read')) {
    server.tool(
      'list-purchase-orders',
      'List purchase orders with optional status filter and pagination',
      {
        status: z
          .string()
          .optional()
          .describe(
            'Filter by status: draft, pending_approval, sent, partially_received, received, cancelled',
          ),
        limit: z
          .number()
          .min(1)
          .max(100)
          .default(50)
          .describe('Number of results'),
        offset: z.number().min(0).default(0).describe('Pagination offset'),
      },
      async ({ status, limit, offset }) => {
        const result = await ctx.purchaseOrderService.findAll(
          ctx.businessId,
          { status, limit, offset },
          ctx.hasPermission('inventory:view_cost'),
        );
        await ctx.audit('purchase_order.list', 'purchase_order', null, {
          status,
          limit,
          offset,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-purchase-order',
      'Get a single purchase order including its line items and supplier',
      { poId: z.string().describe('The purchase order UUID') },
      async ({ poId }) => {
        const result = await ctx.purchaseOrderService.findById(
          ctx.businessId,
          poId,
          ctx.hasPermission('inventory:view_cost'),
        );
        await ctx.audit('purchase_order.read', 'purchase_order', poId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    // Reorder rules are a manager screen (REST: MANAGER+).
    if (ctx.hasPermission('inventory:update')) {
      server.tool(
        'list-auto-reorder-rules',
        'List the automatic reorder rules configured for inventory items',
        {},
        async () => {
          const result = await ctx.purchaseOrderService.findAutoReorderRules(
            ctx.businessId,
          );
          await ctx.audit(
            'purchase_order.list_auto_reorder_rules',
            'purchase_order',
            null,
          );
          return {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          };
        },
      );
    }
  }

  if (ctx.hasPermission('inventory:create')) {
    server.tool(
      'create-purchase-order',
      'Create a draft purchase order for a supplier with one or more inventory line items',
      {
        supplierId: z
          .string()
          .optional()
          .describe('The supplier UUID (an active supplier; needed to send)'),
        orderDate: z
          .string()
          .optional()
          .describe(
            'Order date (YYYY-MM-DD, business time zone); default today',
          ),
        expectedDate: z
          .string()
          .optional()
          .describe('Expected delivery date as an ISO date string'),
        notes: z.string().max(500).optional().describe('Free-text notes'),
        idempotencyKey: z
          .string()
          .max(100)
          .optional()
          .describe(
            'Any unique string for this action; send the same one again when retrying so it is not done twice',
          ),
        items: z
          .array(
            z.object({
              inventoryItemId: z.string().describe('The inventory item UUID'),
              quantity: z.number().min(0.001).describe('Quantity ordered'),
              unit: z
                .string()
                .optional()
                .describe('Purchase unit (kg, pc, or a custom unit like Bag)'),
              unitPrice: z
                .number()
                .min(0)
                .optional()
                .describe('Price per unit; default the average cost'),
            }),
          )
          .min(1)
          .describe('Line items on the purchase order'),
      },
      async ({
        supplierId,
        orderDate,
        expectedDate,
        notes,
        items,
        idempotencyKey,
      }) => {
        const result = await ctx.purchaseOrderService.create(
          ctx.businessId,
          { supplierId, orderDate, expectedDate, notes, items, idempotencyKey },
          agentActor(ctx),
        );
        await ctx.audit('purchase_order.create', 'purchase_order', null, {
          supplierId,
          itemCount: items.length,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('inventory:update')) {
    server.tool(
      'mark-purchase-order-sent',
      'Transition a draft purchase order to sent (issued to the supplier)',
      { poId: z.string().describe('The purchase order UUID') },
      async ({ poId }) => {
        const result = await ctx.purchaseOrderService.markSent(
          ctx.businessId,
          poId,
          agentActor(ctx),
        );
        await ctx.audit('purchase_order.mark_sent', 'purchase_order', poId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'upsert-auto-reorder-rule',
      'Create or update the automatic reorder rule for an inventory item',
      {
        inventoryItemId: z.string().describe('The inventory item UUID'),
        reorderPoint: z
          .number()
          .min(0)
          .describe('Stock level at or below which a reorder is triggered'),
        reorderQuantity: z
          .number()
          .min(0.001)
          .describe('Quantity to reorder when triggered'),
      },
      async ({ inventoryItemId, reorderPoint, reorderQuantity }) => {
        const result = await ctx.purchaseOrderService.upsertAutoReorderRule(
          ctx.businessId,
          { inventoryItemId, reorderPoint, reorderQuantity },
          agentActor(ctx),
        );
        await ctx.audit(
          'purchase_order.upsert_auto_reorder_rule',
          'purchase_order',
          inventoryItemId,
          { reorderPoint, reorderQuantity },
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('inventory:manage_stock')) {
    server.tool(
      'receive-purchase-order-items',
      'Record received quantities against a sent purchase order. IRREVERSIBLE: raises inventory stock levels and writes stock transactions that cannot be undone through this API.',
      {
        poId: z.string().describe('The purchase order UUID'),
        idempotencyKey: z
          .string()
          .max(100)
          .optional()
          .describe(
            'Any unique string for this action; send the same one again when retrying so it is not done twice',
          ),
        items: z
          .array(
            z.object({
              purchaseOrderItemId: z
                .string()
                .describe('The purchase order line item UUID'),
              receivedQuantity: z
                .number()
                .min(0.001)
                .describe('Quantity actually received, in the line unit'),
              reasonCode: z
                .enum([
                  'pack_size',
                  'weighed_heavier',
                  'supplier_extra',
                  'other',
                ])
                .optional()
                .describe(
                  'Required when more arrived than the tolerance allows',
                ),
              note: z
                .string()
                .max(500)
                .optional()
                .describe('Required for other'),
            }),
          )
          .min(1)
          .describe('Line items being received'),
      },
      async ({ poId, items, idempotencyKey }) => {
        const result = await ctx.purchaseOrderService.receiveItems(
          ctx.businessId,
          poId,
          { items, idempotencyKey },
          agentActor(ctx),
        );
        await ctx.audit(
          'purchase_order.receive_items',
          'purchase_order',
          poId,
          {
            itemCount: items.length,
          },
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('inventory:update')) {
    server.tool(
      'cancel-purchase-order',
      'Cancel a purchase order. DESTRUCTIVE: the order cannot be reopened once cancelled.',
      { poId: z.string().describe('The purchase order UUID') },
      async ({ poId }) => {
        const result = await ctx.purchaseOrderService.cancel(
          ctx.businessId,
          poId,
          agentActor(ctx),
        );
        await ctx.audit('purchase_order.cancel', 'purchase_order', poId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
