import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { McpContext as CoreMcpContext } from 'src/modules/mcp';
import type { WaitlistService } from '../waitlist.service';

/** The core MCP context plus the waitlist service (BND-3b: this pack registers its own tools). */
type McpContext = CoreMcpContext & { waitlistService: WaitlistService };
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  presentWaitlistContact,
  presentWaitlistsContact,
} from 'src/lib/tables/reservation-contact';

/**
 * The role the guest-contact rule reads (CX13, as in `reservation.tools`):
 * the caller's, but never more than the key's permissions allow
 * (`customers:export` = full contact). STAFF on the in-app assistant see the
 * phone's last four digits only, as on the Waitlist screen.
 */
function contactRole(ctx: McpContext): string {
  return ctx.hasPermission('customers:export')
    ? (ctx.role ?? USER_ROLES.MANAGER)
    : USER_ROLES.STAFF;
}

export function registerWaitlistTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('waitlist')) return;

  if (ctx.hasPermission('scheduling:read')) {
    server.tool(
      'get-waitlist-queue',
      'Get the current active waitlist queue in position order',
      {},
      async () => {
        const result = presentWaitlistsContact(
          await ctx.waitlistService.getActiveQueue(ctx.businessId),
          contactRole(ctx),
        );
        await ctx.audit('waitlist.list', 'waitlist', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'estimate-wait-time',
      'Estimate the wait time in minutes for a party of a given size, based on recent seating history',
      {
        partySize: z.number().min(1).max(50).describe('Number of guests'),
      },
      async ({ partySize }) => {
        const result = await ctx.waitlistService.estimateWaitTime(
          ctx.businessId,
          partySize,
        );
        await ctx.audit('waitlist.estimate', 'waitlist', null, { partySize });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('scheduling:create')) {
    server.tool(
      'add-to-waitlist',
      'Add a walk-in party to the end of the waitlist queue',
      {
        customerName: z.string().describe('Guest name'),
        partySize: z.number().min(1).max(50).describe('Number of guests'),
        customerPhone: z
          .string()
          .optional()
          .describe('Guest phone number, used for notifications'),
        notes: z.string().optional().describe('Internal notes'),
      },
      async (params) => {
        const result = presentWaitlistContact(
          await ctx.waitlistService.addToWaitlist(ctx.businessId, {
            customerName: params.customerName,
            customerPhone: params.customerPhone,
            partySize: params.partySize,
            notes: params.notes,
          }),
          contactRole(ctx),
        );
        await ctx.audit('waitlist.add', 'waitlist', result?.id ?? null, {
          customerName: params.customerName,
          partySize: params.partySize,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('scheduling:update')) {
    server.tool(
      'seat-waitlist-customer',
      'Mark a waitlist entry as seated and remove it from the active queue',
      { entryId: z.string().describe('The waitlist entry UUID') },
      async ({ entryId }) => {
        const result = presentWaitlistContact(
          await ctx.waitlistService.seatCustomer(ctx.businessId, entryId),
          contactRole(ctx),
        );
        await ctx.audit('waitlist.seat', 'waitlist', entryId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('scheduling:update')) {
    server.tool(
      'notify-waitlist-customer',
      'IRREVERSIBLE. Send a real SMS to the guest telling them their table is ready. The message cannot be recalled once sent.',
      { entryId: z.string().describe('The waitlist entry UUID') },
      async ({ entryId }) => {
        const result = presentWaitlistContact(
          await ctx.waitlistService.notifyCustomer(ctx.businessId, entryId),
          contactRole(ctx),
        );
        await ctx.audit('waitlist.notify', 'waitlist', entryId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'cancel-waitlist-entry',
      'IRREVERSIBLE. Cancel a waitlist entry and remove the party from the queue. Their original position is not recoverable.',
      { entryId: z.string().describe('The waitlist entry UUID') },
      async ({ entryId }) => {
        const result = presentWaitlistContact(
          await ctx.waitlistService.cancelEntry(ctx.businessId, entryId),
          contactRole(ctx),
        );
        await ctx.audit('waitlist.cancel', 'waitlist', entryId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'mark-waitlist-no-show',
      'IRREVERSIBLE. Mark a waitlist entry as a no-show and drop the party from the queue.',
      { entryId: z.string().describe('The waitlist entry UUID') },
      async ({ entryId }) => {
        const result = presentWaitlistContact(
          await ctx.waitlistService.markNoShow(ctx.businessId, entryId),
          contactRole(ctx),
        );
        await ctx.audit('waitlist.no_show', 'waitlist', entryId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
