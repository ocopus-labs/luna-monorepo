import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';

/**
 * `registerDevice` / `removeDevice` are deliberately NOT exposed.
 * They are keyed on `userId` (and `removeDevice(userId, token)` takes no
 * businessId at all), so an MCP key scoped to one business could register or
 * deregister push tokens for users outside its own tenant.
 */
export function registerNotificationTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('notifications')) return;

  if (ctx.hasPermission('business:read')) {
    server.tool(
      'get-notification-history',
      'List notification delivery history (SMS, push, email) with status and totals',
      {
        type: z
          .string()
          .optional()
          .describe('Filter by notification type, e.g. "sms", "push", "email"'),
        status: z
          .string()
          .optional()
          .describe(
            'Filter by delivery status, e.g. "queued", "sent", "failed"',
          ),
        limit: z
          .number()
          .optional()
          .describe('Max rows to return (default 25)'),
        offset: z.number().optional().describe('Rows to skip for pagination'),
      },
      async ({ type, status, limit, offset }) => {
        const result = await ctx.notificationService.getHistory(
          ctx.businessId,
          { type, status, limit, offset },
        );
        await ctx.audit('notification.history', 'notification', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('business:update')) {
    server.tool(
      'send-sms',
      'IRREVERSIBLE AND COSTS MONEY. Sends a real SMS to a real phone number via the paid SMS provider. The message cannot be recalled once queued. Confirm the recipient and body before calling.',
      {
        to: z
          .string()
          .describe(
            'Destination phone number in E.164 format, e.g. +919876543210',
          ),
        body: z.string().describe('The SMS message text to send'),
        recipientId: z
          .string()
          .optional()
          .describe(
            'Optional internal recipient id to attach to the log entry',
          ),
      },
      async ({ to, body, recipientId }) => {
        const result = await ctx.notificationService.sendSms(
          ctx.businessId,
          to,
          body,
          recipientId,
        );
        await ctx.audit(
          'notification.send_sms',
          'notification',
          recipientId ?? null,
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'send-push',
      'IRREVERSIBLE. Sends a real push notification to every registered device of the target user. It cannot be recalled once queued.',
      {
        userId: z.string().describe('The target user id to push to'),
        title: z.string().describe('Notification title'),
        body: z.string().describe('Notification body text'),
        data: z
          .record(z.string(), z.string())
          .optional()
          .describe(
            'Optional string key/value payload delivered with the push',
          ),
      },
      async ({ userId, title, body, data }) => {
        const result = await ctx.notificationService.sendPush(
          ctx.businessId,
          userId,
          title,
          body,
          data,
        );
        await ctx.audit('notification.send_push', 'notification', userId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
