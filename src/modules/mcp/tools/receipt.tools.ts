import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';

export function registerReceiptTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('receipts')) return;

  if (ctx.hasPermission('billing:read_invoice')) {
    server.tool(
      'get-receipt-deliveries',
      'List every receipt delivery attempt for an order — channel, recipient, status and any failure reason',
      { orderId: z.string().describe('The order UUID') },
      async ({ orderId }) => {
        const result = await ctx.receiptDeliveryService.getDeliveries(
          ctx.businessId,
          orderId,
        );
        await ctx.audit('receipt.deliveries.read', 'receipt', orderId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('billing:create_invoice')) {
    server.tool(
      'send-receipt',
      'DESTRUCTIVE: Send an order receipt to a real customer over email or WhatsApp. This fires an irreversible outbound message to the recipient — it cannot be unsent or recalled. Confirm the order and recipient are correct before calling.',
      {
        orderId: z.string().describe('The order UUID to send a receipt for'),
        channel: z
          .enum(['email', 'whatsapp'])
          .describe('Delivery channel for the receipt'),
        recipient: z
          .string()
          .describe(
            'Email address (email channel) or phone number (whatsapp channel)',
          ),
      },
      async ({ orderId, channel, recipient }) => {
        const result = await ctx.receiptDeliveryService.sendReceipt(
          ctx.businessId,
          orderId,
          channel,
          recipient,
          ctx.userId,
        );
        await ctx.audit('receipt.send', 'receipt', orderId, {
          channel,
          recipient,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
