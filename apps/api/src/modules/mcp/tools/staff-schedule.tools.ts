import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';
import { LEAVE_STATUSES } from '@ocopus/domain';
import {
  CreateShiftTemplateDto,
  CreateShiftDto,
  CreateLeaveRequestDto,
  BULK_SHIFT_MAX,
  SHIFT_BREAK_MAX,
  parseDateKey,
  parseRange,
} from 'src/modules/schedule';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * The same limits the HTTP routes enforce (BE-TEAM-21, -22, -24): date keys
 * parsed by their calendar prefix, ranges of at most 42 days, breaks of at
 * most 120 minutes and at most 200 shifts per bulk call. Without these an API
 * key could ask for an unbounded roster or a 10 000-row bulk write that the
 * web UI can't.
 */
const DATE_DESCRIPTION = 'Business date, YYYY-MM-DD';
const breakMinutes = () =>
  z
    .number()
    .int()
    .min(0)
    .max(SHIFT_BREAK_MAX)
    .optional()
    .describe(`Unpaid break in minutes (0-${SHIFT_BREAK_MAX})`);

export function registerStaffScheduleTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('staff-schedule')) return;

  if (ctx.hasPermission('staff:manage_shifts')) {
    server.tool(
      'list-shift-templates',
      'List the reusable shift templates configured for this business',
      {},
      async () => {
        const result = await ctx.scheduleService.getShiftTemplates(
          ctx.businessId,
        );
        await ctx.audit('schedule.list_templates', 'shift_template', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-shift-roster',
      'Get the staff shift roster for a date range',
      {
        startDate: z.string().describe(`Range start. ${DATE_DESCRIPTION}`),
        endDate: z
          .string()
          .describe(
            `Range end (inclusive, at most 42 days). ${DATE_DESCRIPTION}`,
          ),
      },
      async ({ startDate, endDate }) => {
        const { start, end } = parseRange({ startDate, endDate });
        const result = await ctx.scheduleService.getRoster(
          ctx.businessId,
          start,
          end,
        );
        await ctx.audit('schedule.roster', 'shift', null, {
          startDate,
          endDate,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'detect-shift-conflicts',
      'Check whether a proposed shift for a staff member overlaps one of their existing shifts',
      {
        businessUserId: z.string().describe('The BusinessUser UUID'),
        date: z.string().describe(`Shift date. ${DATE_DESCRIPTION}`),
        startTime: z
          .string()
          .regex(HHMM)
          .describe('Shift start time in HH:mm (24h)'),
        endTime: z
          .string()
          .regex(HHMM)
          .describe('Shift end time in HH:mm (24h)'),
        excludeShiftId: z
          .string()
          .optional()
          .describe(
            'Shift UUID to ignore (when re-checking an existing shift)',
          ),
      },
      async ({ businessUserId, date, startTime, endTime, excludeShiftId }) => {
        const result = await ctx.scheduleService.detectConflicts(
          ctx.businessId,
          businessUserId,
          parseDateKey(date),
          startTime,
          endTime,
          excludeShiftId,
        );
        await ctx.audit('schedule.detect_conflicts', 'shift', null, {
          businessUserId,
          date,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'create-shift-template',
      'Create a reusable shift template',
      {
        name: z.string().max(100).describe('Template name'),
        startTime: z.string().regex(HHMM).describe('Start time in HH:mm (24h)'),
        endTime: z.string().regex(HHMM).describe('End time in HH:mm (24h)'),
        breakMinutes: breakMinutes(),
        color: z
          .string()
          .max(20)
          .optional()
          .describe('Display colour token for the roster UI'),
      },
      async (params) => {
        const dto: CreateShiftTemplateDto = params;
        const result = await ctx.scheduleService.createShiftTemplate(
          ctx.businessId,
          dto,
          ctx.userId,
        );
        await ctx.audit('schedule.create_template', 'shift_template', null, {
          name: params.name,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'create-shift',
      'Schedule a single shift for a staff member',
      {
        businessUserId: z.string().describe('The BusinessUser UUID'),
        templateId: z
          .string()
          .optional()
          .describe('Optional shift template UUID'),
        date: z.string().describe(`Shift date. ${DATE_DESCRIPTION}`),
        startTime: z.string().regex(HHMM).describe('Start time in HH:mm (24h)'),
        endTime: z.string().regex(HHMM).describe('End time in HH:mm (24h)'),
        breakMinutes: breakMinutes(),
        notes: z.string().max(500).optional().describe('Free-text notes'),
      },
      async (params) => {
        const dto: CreateShiftDto = params;
        const result = await ctx.scheduleService.createShift(
          ctx.businessId,
          dto,
          ctx.userId,
        );
        await ctx.audit('schedule.create_shift', 'shift', null, {
          businessUserId: params.businessUserId,
          date: params.date,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'bulk-create-shifts',
      'Schedule many shifts at once. Each shift is created independently; failures are reported per index rather than rolling back the batch.',
      {
        shifts: z
          .array(
            z.object({
              businessUserId: z.string().describe('The BusinessUser UUID'),
              templateId: z
                .string()
                .optional()
                .describe('Optional shift template UUID'),
              date: z.string().describe(`Shift date. ${DATE_DESCRIPTION}`),
              startTime: z
                .string()
                .regex(HHMM)
                .describe('Start time in HH:mm (24h)'),
              endTime: z
                .string()
                .regex(HHMM)
                .describe('End time in HH:mm (24h)'),
              breakMinutes: breakMinutes(),
              notes: z.string().max(500).optional().describe('Free-text notes'),
            }),
          )
          .min(1)
          .max(BULK_SHIFT_MAX)
          .describe(`The shifts to create (1-${BULK_SHIFT_MAX})`),
      },
      async ({ shifts }) => {
        const dtos: CreateShiftDto[] = shifts;
        const result = await ctx.scheduleService.bulkCreateShifts(
          ctx.businessId,
          dtos,
          ctx.userId,
        );
        await ctx.audit('schedule.bulk_create_shifts', 'shift', null, {
          count: shifts.length,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('staff:view_attendance')) {
    server.tool(
      'list-leave-requests',
      'List staff leave requests with optional staff member, status and date-range filters',
      {
        businessUserId: z
          .string()
          .optional()
          .describe('Filter to one BusinessUser UUID'),
        status: z
          .enum(LEAVE_STATUSES)
          .optional()
          .describe('Filter by status: pending, approved, rejected, cancelled'),
        startDate: z
          .string()
          .optional()
          .describe(`Overlap window start. ${DATE_DESCRIPTION}`),
        endDate: z
          .string()
          .optional()
          .describe(`Overlap window end. ${DATE_DESCRIPTION}`),
      },
      async ({ businessUserId, status, startDate, endDate }) => {
        const result = await ctx.scheduleService.getLeaveRequests(
          ctx.businessId,
          {
            businessUserId,
            status,
            startDate: startDate
              ? parseDateKey(startDate, 'startDate')
              : undefined,
            endDate: endDate ? parseDateKey(endDate, 'endDate') : undefined,
          },
        );
        await ctx.audit('schedule.list_leave_requests', 'leave_request', null, {
          businessUserId,
          status,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-overtime-report',
      'Get logged staff overtime for a date range',
      {
        startDate: z.string().describe(`Range start. ${DATE_DESCRIPTION}`),
        endDate: z
          .string()
          .describe(
            `Range end (inclusive, at most 42 days). ${DATE_DESCRIPTION}`,
          ),
      },
      async ({ startDate, endDate }) => {
        const { start, end } = parseRange({ startDate, endDate });
        const result = await ctx.scheduleService.getOvertimeReport(
          ctx.businessId,
          start,
          end,
        );
        await ctx.audit('schedule.overtime_report', 'overtime_log', null, {
          startDate,
          endDate,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('staff:manage')) {
    server.tool(
      'create-leave-request',
      'File a leave request on behalf of a staff member',
      {
        businessUserId: z
          .string()
          .describe('The BusinessUser UUID the leave is for'),
        type: z
          .string()
          .max(50)
          .describe('Leave type, e.g. sick, casual, unpaid'),
        startDate: z
          .string()
          .describe(`First day of leave. ${DATE_DESCRIPTION}`),
        endDate: z.string().describe(`Last day of leave. ${DATE_DESCRIPTION}`),
        reason: z.string().max(500).optional().describe('Reason for the leave'),
      },
      async ({ businessUserId, type, startDate, endDate, reason }) => {
        const dto: CreateLeaveRequestDto = { type, startDate, endDate, reason };
        const result = await ctx.scheduleService.createLeaveRequest(
          ctx.businessId,
          businessUserId,
          dto,
          // The audit row names the key's owner, who filed it, not the member it's for.
          ctx.userId,
        );
        await ctx.audit(
          'schedule.create_leave_request',
          'leave_request',
          null,
          {
            businessUserId,
            type,
          },
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('staff:manage')) {
    server.tool(
      'approve-leave-request',
      'Approve a pending leave request. DESTRUCTIVE: an irreversible state transition that blocks the staff member out of the roster.',
      { leaveRequestId: z.string().describe('The leave request UUID') },
      async ({ leaveRequestId }) => {
        const result = await ctx.scheduleService.approveLeaveRequest(
          leaveRequestId,
          ctx.businessId,
          ctx.userId,
        );
        await ctx.audit(
          'schedule.approve_leave_request',
          'leave_request',
          leaveRequestId,
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'reject-leave-request',
      'Reject a pending leave request. DESTRUCTIVE: an irreversible state transition.',
      { leaveRequestId: z.string().describe('The leave request UUID') },
      async ({ leaveRequestId }) => {
        const result = await ctx.scheduleService.rejectLeaveRequest(
          leaveRequestId,
          ctx.businessId,
          ctx.userId,
        );
        await ctx.audit(
          'schedule.reject_leave_request',
          'leave_request',
          leaveRequestId,
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
