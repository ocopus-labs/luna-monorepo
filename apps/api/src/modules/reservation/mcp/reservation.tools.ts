import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { McpContext as CoreMcpContext } from 'src/modules/mcp';
import type { ReservationService } from '../reservation.service';

/** The core MCP context plus the reservation service (BND-3b: this pack registers its own tools). */
type McpContext = CoreMcpContext & { reservationService: ReservationService };
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  presentReservationContact,
  presentReservationsContact,
} from 'src/lib/tables/reservation-contact';

/**
 * The role the guest-contact rule reads (CX13): the caller's, but never more
 * than the key's permissions allow, as for customers (`customers:export` =
 * full contact). STAFF on the in-app assistant see the phone's last four
 * digits only, as on the Reservations screen.
 */
function contactRole(ctx: McpContext): string {
  return ctx.hasPermission('customers:export')
    ? (ctx.role ?? USER_ROLES.MANAGER)
    : USER_ROLES.STAFF;
}

export function registerReservationTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('reservations')) return;

  if (ctx.hasPermission('scheduling:read')) {
    server.tool(
      'list-reservations',
      'List reservations, optionally filtered by a single date, a date range, or status',
      {
        date: z
          .string()
          .optional()
          .describe('Exact reservation date (YYYY-MM-DD)'),
        startDate: z
          .string()
          .optional()
          .describe('Range start date (YYYY-MM-DD)'),
        endDate: z.string().optional().describe('Range end date (YYYY-MM-DD)'),
        status: z
          .string()
          .optional()
          .describe(
            'Filter by status: pending, confirmed, seated, completed, cancelled, no_show',
          ),
        limit: z
          .number()
          .min(1)
          .max(100)
          .default(25)
          .describe('Number of results'),
        offset: z.number().min(0).default(0).describe('Pagination offset'),
      },
      async (params) => {
        const page = await ctx.reservationService.findAll(ctx.businessId, {
          date: params.date,
          startDate: params.startDate,
          endDate: params.endDate,
          status: params.status,
          limit: params.limit,
          offset: params.offset,
        });
        const result = {
          ...page,
          reservations: presentReservationsContact(
            page.reservations,
            contactRole(ctx),
          ),
        };
        await ctx.audit('reservation.list', 'reservation', null, {
          filters: params,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-reservation',
      'Get a specific reservation by its ID',
      { reservationId: z.string().describe('The reservation UUID') },
      async ({ reservationId }) => {
        const result = presentReservationContact(
          await ctx.reservationService.findById(ctx.businessId, reservationId),
          contactRole(ctx),
        );
        await ctx.audit('reservation.read', 'reservation', reservationId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-reservation-stats',
      'Get reservation statistics (counts by status, upcoming covers, no-show rate)',
      {},
      async () => {
        const result = await ctx.reservationService.getStats(ctx.businessId);
        await ctx.audit('reservation.stats', 'reservation', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('scheduling:create')) {
    server.tool(
      'create-reservation',
      'Create a new table reservation',
      {
        customerName: z.string().describe('Guest name'),
        partySize: z.number().min(1).max(50).describe('Number of guests'),
        reservationDate: z
          .string()
          .describe('Reservation date in YYYY-MM-DD format'),
        reservationTime: z
          .string()
          .describe('Reservation time in 24h HH:mm format'),
        tableId: z
          .string()
          .optional()
          .describe('Table UUID to assign up front'),
        customerPhone: z.string().optional().describe('Guest phone number'),
        customerEmail: z.string().optional().describe('Guest email address'),
        duration: z
          .number()
          .min(15)
          .max(480)
          .optional()
          .describe('Expected duration in minutes'),
        notes: z.string().optional().describe('Internal notes'),
        specialRequests: z
          .string()
          .optional()
          .describe('Guest special requests'),
      },
      async (params) => {
        const result = presentReservationContact(
          await ctx.reservationService.create(
            ctx.businessId,
            {
              tableId: params.tableId,
              customerName: params.customerName,
              customerPhone: params.customerPhone,
              customerEmail: params.customerEmail,
              partySize: params.partySize,
              reservationDate: params.reservationDate,
              reservationTime: params.reservationTime,
              duration: params.duration,
              notes: params.notes,
              specialRequests: params.specialRequests,
            },
            ctx.userId,
          ),
          contactRole(ctx),
        );
        await ctx.audit(
          'reservation.create',
          'reservation',
          result?.id ?? null,
          { customerName: params.customerName },
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('scheduling:update')) {
    server.tool(
      'update-reservation',
      'Update an existing reservation (time, party size, table, notes, status)',
      {
        reservationId: z.string().describe('The reservation UUID'),
        tableId: z.string().optional().describe('Table UUID to assign'),
        customerName: z.string().optional().describe('Guest name'),
        customerPhone: z.string().optional().describe('Guest phone number'),
        customerEmail: z.string().optional().describe('Guest email address'),
        partySize: z
          .number()
          .min(1)
          .max(50)
          .optional()
          .describe('Number of guests'),
        reservationDate: z
          .string()
          .optional()
          .describe('Reservation date in YYYY-MM-DD format'),
        reservationTime: z
          .string()
          .optional()
          .describe('Reservation time in 24h HH:mm format'),
        duration: z
          .number()
          .min(15)
          .max(480)
          .optional()
          .describe('Expected duration in minutes'),
        status: z
          .string()
          .optional()
          .describe(
            'Status: pending, confirmed, seated, completed, cancelled, no_show',
          ),
        notes: z.string().optional().describe('Internal notes'),
        specialRequests: z
          .string()
          .optional()
          .describe('Guest special requests'),
      },
      async (params) => {
        const result = presentReservationContact(
          await ctx.reservationService.update(
            ctx.businessId,
            params.reservationId,
            {
              tableId: params.tableId,
              customerName: params.customerName,
              customerPhone: params.customerPhone,
              customerEmail: params.customerEmail,
              partySize: params.partySize,
              reservationDate: params.reservationDate,
              reservationTime: params.reservationTime,
              duration: params.duration,
              status: params.status,
              notes: params.notes,
              specialRequests: params.specialRequests,
            },
            ctx.userId,
          ),
          contactRole(ctx),
        );
        await ctx.audit(
          'reservation.update',
          'reservation',
          params.reservationId,
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'confirm-reservation',
      'Confirm a pending reservation',
      { reservationId: z.string().describe('The reservation UUID') },
      async ({ reservationId }) => {
        const result = presentReservationContact(
          await ctx.reservationService.confirm(
            ctx.businessId,
            reservationId,
            ctx.userId,
          ),
          contactRole(ctx),
        );
        await ctx.audit('reservation.confirm', 'reservation', reservationId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'seat-reservation',
      'Mark a reservation as seated, optionally assigning a table at the same time',
      {
        reservationId: z.string().describe('The reservation UUID'),
        tableId: z
          .string()
          .optional()
          .describe('Table UUID to seat the party at'),
      },
      async ({ reservationId, tableId }) => {
        const result = presentReservationContact(
          await ctx.reservationService.seat(
            ctx.businessId,
            reservationId,
            ctx.userId,
            tableId,
          ),
          contactRole(ctx),
        );
        await ctx.audit('reservation.seat', 'reservation', reservationId, {
          tableId,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'complete-reservation',
      'Mark a seated reservation as completed',
      { reservationId: z.string().describe('The reservation UUID') },
      async ({ reservationId }) => {
        const result = presentReservationContact(
          await ctx.reservationService.complete(
            ctx.businessId,
            reservationId,
            ctx.userId,
          ),
          contactRole(ctx),
        );
        await ctx.audit('reservation.complete', 'reservation', reservationId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('scheduling:update')) {
    server.tool(
      'cancel-reservation',
      'IRREVERSIBLE. Cancel a reservation and release its table hold. The booking cannot be reinstated.',
      {
        reservationId: z.string().describe('The reservation UUID'),
        reason: z.string().optional().describe('Cancellation reason'),
      },
      async ({ reservationId, reason }) => {
        const result = presentReservationContact(
          await ctx.reservationService.cancel(
            ctx.businessId,
            reservationId,
            ctx.userId,
            reason,
          ),
          contactRole(ctx),
        );
        await ctx.audit('reservation.cancel', 'reservation', reservationId, {
          reason,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('scheduling:delete')) {
    server.tool(
      'delete-reservation',
      'IRREVERSIBLE. Permanently delete a reservation record. Prefer cancel-reservation for normal cancellations.',
      { reservationId: z.string().describe('The reservation UUID') },
      async ({ reservationId }) => {
        await ctx.reservationService.delete(
          ctx.businessId,
          reservationId,
          ctx.userId,
        );
        await ctx.audit('reservation.delete', 'reservation', reservationId);
        return {
          content: [
            {
              type: 'text',
              text: `Reservation ${reservationId} deleted. The service returns no payload for this operation.`,
            },
          ],
        };
      },
    );
  }
}
