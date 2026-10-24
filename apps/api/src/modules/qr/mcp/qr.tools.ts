import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { UpiSettings } from 'src/modules/payment';
import { canReadTableQr } from '@ocopus/domain';
import type { McpContext as CoreMcpContext } from 'src/modules/mcp';
import type { QrService } from '../qr.service';
import type { UpiService } from 'src/modules/payment';

/** The core MCP context plus the QR service and commerce's UPI service (BND-3b: this pack registers its own tools). */
type McpContext = CoreMcpContext & {
  qrService: QrService;
  upiService: UpiService;
};

export function registerQrTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('qr')) return;

  if (ctx.hasPermission('business:read')) {
    server.tool(
      'get-upi-settings',
      'Get the UPI payment settings (enabled flag, VPA, merchant name) used to build payment QR codes',
      {},
      async () => {
        const result = await ctx.upiService.getUpiSettings(ctx.businessId);
        await ctx.audit('qr.upi_settings_read', 'qr', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    // The stored link carries the table's QR token: MANAGER+ only, like
    // `…/qr/table/:tableId` over HTTP. Unknown role = no tool.
    if (canReadTableQr(ctx.role)) {
      server.tool(
        'get-table-qr',
        'Get the stored QR code blob for a specific table',
        { tableId: z.string().describe('The table UUID') },
        async ({ tableId }) => {
          const result = await ctx.qrService.getTableQr(
            ctx.businessId,
            tableId,
          );
          await ctx.audit('qr.table_read', 'qr', tableId);
          return {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          };
        },
      );
    }

    server.tool(
      'generate-payment-qr',
      'Generate a UPI payment QR code for a given amount. Read-only computation — it renders a QR image and UPI string, it does not create a charge or move any money.',
      {
        amount: z.number().describe('Payment amount in the business currency'),
        note: z
          .string()
          .optional()
          .describe('Optional transaction note shown in the payer app'),
      },
      async ({ amount, note }) => {
        const result = await ctx.upiService.generatePaymentQr(
          ctx.businessId,
          amount,
          note,
        );
        await ctx.audit('qr.payment_generate', 'qr', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (
    ctx.hasPermission('restaurant:manage_tables') &&
    canReadTableQr(ctx.role)
  ) {
    server.tool(
      'generate-table-qr',
      'Create the ordering QR code for a single table when it has none, and return its short link (<guest origin>/t/<code>) and image. An existing code is returned unchanged; printed codes keep working.',
      {
        tableId: z.string().describe('The table UUID'),
      },
      async ({ tableId }) => {
        const result = await ctx.qrService.generateTableQr(
          ctx.businessId,
          tableId,
        );
        await ctx.audit('qr.table_generate', 'qr', tableId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('business:manage_settings')) {
    server.tool(
      'update-upi-settings',
      'DANGEROUS — REDIRECTS MONEY. Changes the UPI VPA that customer payments are routed to. Every payment QR generated afterwards pays the new VPA, so an incorrect or hostile value sends customer money to the wrong account. Verify the VPA with the business owner before calling.',
      {
        enabled: z
          .boolean()
          .optional()
          .describe('Whether UPI payment QR codes are enabled'),
        vpa: z
          .string()
          .optional()
          .describe(
            'The UPI VPA that payments will be routed to, e.g. name@bank',
          ),
        merchantName: z
          .string()
          .optional()
          .describe('Merchant name shown to the payer'),
      },
      async ({ enabled, vpa, merchantName }) => {
        const updates: Partial<UpiSettings> = {};
        if (enabled !== undefined) updates.enabled = enabled;
        if (vpa !== undefined) updates.vpa = vpa;
        if (merchantName !== undefined) updates.merchantName = merchantName;

        const result = await ctx.upiService.updateUpiSettings(
          ctx.businessId,
          updates,
          ctx.userId,
        );
        await ctx.audit('qr.upi_settings_update', 'qr', null, updates);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (
    ctx.canDestruct() &&
    ctx.hasPermission('restaurant:manage_tables') &&
    canReadTableQr(ctx.role)
  ) {
    server.tool(
      'generate-all-table-qrs',
      'BULK WRITE. Creates ordering QR codes for every table in the business that has none. Tables that already have a code keep it unchanged.',
      {},
      async () => {
        const result = await ctx.qrService.generateAllTableQrs(ctx.businessId);
        await ctx.audit('qr.table_generate_all', 'qr', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
