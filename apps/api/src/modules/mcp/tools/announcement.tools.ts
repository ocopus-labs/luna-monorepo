import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';

/**
 * TENANT-ISOLATION NOTE — read before adding tools here.
 *
 * `AnnouncementService` is PLATFORM-GLOBAL. None of its methods take a
 * restaurantId/businessId: they operate on super-admin broadcasts that span
 * every tenant on the platform. An MCP key is always scoped to a single
 * business, so exposing those methods here would let one tenant's key read or
 * mutate platform-wide state.
 *
 * Therefore ONLY the two per-user methods are exposed, both hard-wired to
 * `ctx.userId`:
 *   - getActiveForUser -> returns only announcements targeted at this user
 *   - dismiss          -> only ever dismisses for this user, idempotent
 *
 * DO NOT ADD: `getAll`, `create`, `update`, `remove`, `togglePublish`. Every
 * one of them is an unscoped platform-wide read or mutation and would be a
 * tenant-isolation break if reachable through a business-scoped MCP key.
 */
export function registerAnnouncementTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('announcements')) return;

  if (ctx.hasPermission('business:read')) {
    server.tool(
      'list-my-announcements',
      'List the active platform announcements targeted at the calling user (not yet dismissed). Targeting is read from their business roles and plans on the server.',
      {},
      async () => {
        // BE-PA-33: the audience is derived from the caller's memberships,
        // never from a role or plan the caller claims.
        const rows = await ctx.announcementService.getActiveForUser(ctx.userId);
        // The public shape: never the posting admin or the targeting internals.
        const result = rows.map((a) => ({
          id: a.id,
          title: a.title,
          content: a.content,
          type: a.type,
          isPinned: a.isPinned,
          publishAt: a.publishAt,
          expiresAt: a.expiresAt,
        }));
        await ctx.audit('announcement.list', 'announcement', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'dismiss-announcement',
      'Dismiss an announcement for the calling user only. Idempotent, and never affects any other user.',
      {
        announcementId: z.string().describe('The announcement UUID to dismiss'),
      },
      async ({ announcementId }) => {
        const result = await ctx.announcementService.dismiss(
          announcementId,
          ctx.userId,
        );
        await ctx.audit('announcement.dismiss', 'announcement', announcementId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
