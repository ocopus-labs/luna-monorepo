import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';

/**
 * `registerDevice` / `removeDevice` are deliberately NOT exposed.
 * They are keyed on `userId` (and `removeDevice(userId, token)` takes no
 * businessId at all), so an MCP key scoped to one business could register or
 * deregister push tokens for users outside its own tenant.
 *
 * `send-sms` is removed at launch (customers-brief BE-CUS-16): it texted any
 * free-typed number, with no customer, no consent and no cost cap, and SMS is
 * deferred (brief §2.3). If it comes back it takes a `customerId` from this
 * business, decrypts that customer's phone server-side and checks SMS consent.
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
