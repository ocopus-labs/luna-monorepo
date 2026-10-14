import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { UpiSettings } from 'src/modules/qr';
import { canReadTableQr } from '@ocopus/domain';
import { McpContext } from '../interfaces';

export function registerQrTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('qr')) return;

  if (ctx.hasPermission('business:read')) {
    server.tool(
      'get-upi-settings',
      'Get the UPI payment settings (enabled flag, VPA, merchant name) used to build payment QR codes',
      {},
      async () => {
        const result = await ctx.qrService.getUpiSettings(ctx.businessId);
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
        const result = await ctx.qrService.generatePaymentQr(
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
      "Generate and persist the ordering QR code for a single table. Overwrites that table's stored qrCode.",
      {
        tableId: z.string().describe('The table UUID'),
        baseUrl: z
          .string()
          .describe(
            'Public base URL the QR should point at, e.g. https://order.example.com (no trailing path)',
          ),
      },
      async ({ tableId, baseUrl }) => {
        const result = await ctx.qrService.generateTableQr(
          ctx.businessId,
          tableId,
          baseUrl,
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

        const result = await ctx.qrService.updateUpiSettings(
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
      'DESTRUCTIVE BULK WRITE. Regenerates and overwrites the stored QR code on EVERY table in the business. Any previously printed QR that pointed at a different base URL stops matching what is stored.',
      {
        baseUrl: z
          .string()
          .describe(
            'Public base URL the QR codes should point at, e.g. https://order.example.com',
          ),
      },
      async ({ baseUrl }) => {
        const result = await ctx.qrService.generateAllTableQrs(
          ctx.businessId,
          baseUrl,
        );
        await ctx.audit('qr.table_generate_all', 'qr', null, { baseUrl });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
