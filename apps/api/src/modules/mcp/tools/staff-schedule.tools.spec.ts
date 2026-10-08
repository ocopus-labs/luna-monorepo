import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { McpContext } from '../interfaces';
import { registerStaffScheduleTools } from './staff-schedule.tools';

/**
 * The MCP schedule tools enforce the same limits as the HTTP routes
 * (BE-TEAM-21, -22, -24): date keys by their calendar prefix, a 42-day range,
 * breaks ≤ 120 minutes and ≤ 200 shifts per bulk call.
 */

type Handler = (args: Record<string, unknown>) => Promise<unknown>;

interface Registered {
  schema: Record<string, z.ZodTypeAny>;
  handler: Handler;
}

function setup() {
  const tools = new Map<string, Registered>();
  const server = {
    tool: (
      name: string,
      _description: string,
      schema: Record<string, z.ZodTypeAny>,
      handler: Handler,
    ) => {
      tools.set(name, { schema, handler });
    },
  };
  const scheduleService = {
    getRoster: jest.fn().mockResolvedValue([]),
    getOvertimeReport: jest.fn().mockResolvedValue({}),
    getLeaveRequests: jest.fn().mockResolvedValue([]),
    detectConflicts: jest.fn().mockResolvedValue([]),
    bulkCreateShifts: jest.fn().mockResolvedValue({ created: [], errors: [] }),
    createLeaveRequest: jest.fn().mockResolvedValue({ id: 'leave-1' }),
  };
  const ctx = {
    businessId: 'biz-a',
    userId: 'user-1',
    hasScope: () => true,
    hasPermission: () => true,
    canDestruct: () => false,
    audit: jest.fn().mockResolvedValue(undefined),
    scheduleService,
  } as unknown as McpContext;
  registerStaffScheduleTools(server as never, ctx);
  const tool = (name: string) => {
    const t = tools.get(name);
    if (!t) throw new Error(`${name} not registered`);
    return t;
  };
  return { tool, scheduleService };
}

const shift = {
  businessUserId: 'bu-1',
  date: '2026-10-12',
  startTime: '09:00',
  endTime: '17:00',
};

describe('MCP staff-schedule tools', () => {
  it('get-shift-roster parses date keys to UTC midnight', async () => {
    const { tool, scheduleService } = setup();
    await tool('get-shift-roster').handler({
      startDate: '2026-10-12',
      endDate: '2026-10-18',
    });
    const [, start, end] = scheduleService.getRoster.mock.calls[0] as [
      string,
      Date,
      Date,
    ];
    expect(start.toISOString()).toBe('2026-10-12T00:00:00.000Z');
    expect(end.toISOString()).toBe('2026-10-18T00:00:00.000Z');
  });

  it('get-shift-roster refuses a range over 42 days', async () => {
    const { tool, scheduleService } = setup();
    await expect(
      tool('get-shift-roster').handler({
        startDate: '2026-01-01',
        endDate: '2026-12-31',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(scheduleService.getRoster).not.toHaveBeenCalled();
  });

  it('get-shift-roster refuses garbage instead of an Invalid Date', async () => {
    const { tool } = setup();
    await expect(
      tool('get-shift-roster').handler({
        startDate: 'next monday',
        endDate: '2026-10-18',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('get-overtime-report has the same 42-day cap', async () => {
    const { tool, scheduleService } = setup();
    await expect(
      tool('get-overtime-report').handler({
        startDate: '2026-01-01',
        endDate: '2026-03-01',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(scheduleService.getOvertimeReport).not.toHaveBeenCalled();
  });

  it('an ISO instant contributes its calendar day, never its UTC shift', async () => {
    const { tool, scheduleService } = setup();
    await tool('detect-shift-conflicts').handler({
      ...shift,
      date: '2026-10-12T00:30:00+05:30',
    });
    const [, , date] = scheduleService.detectConflicts.mock.calls[0] as [
      string,
      string,
      Date,
    ];
    expect(date.toISOString()).toBe('2026-10-12T00:00:00.000Z');
  });

  it('list-leave-requests parses its overlap window as date keys', async () => {
    const { tool, scheduleService } = setup();
    await tool('list-leave-requests').handler({
      startDate: '2026-10-12',
      endDate: '2026-10-18',
    });
    const [, opts] = scheduleService.getLeaveRequests.mock.calls[0] as [
      string,
      { startDate: Date; endDate: Date },
    ];
    expect(opts.startDate.toISOString()).toBe('2026-10-12T00:00:00.000Z');
    expect(opts.endDate.toISOString()).toBe('2026-10-18T00:00:00.000Z');
  });

  it('list-leave-requests only accepts known statuses', () => {
    const { tool } = setup();
    const schema = z.object(tool('list-leave-requests').schema);
    expect(schema.safeParse({ status: 'approved' }).success).toBe(true);
    expect(schema.safeParse({ status: 'anything' }).success).toBe(false);
  });

  it('bulk-create-shifts takes at most 200 shifts', () => {
    const { tool } = setup();
    const schema = z.object(tool('bulk-create-shifts').schema);
    expect(
      schema.safeParse({ shifts: Array.from({ length: 200 }, () => shift) })
        .success,
    ).toBe(true);
    expect(
      schema.safeParse({ shifts: Array.from({ length: 201 }, () => shift) })
        .success,
    ).toBe(false);
  });

  it('breaks are capped at 120 minutes on shifts and templates', () => {
    const { tool } = setup();
    for (const name of ['create-shift', 'create-shift-template']) {
      const schema = z.object(tool(name).schema);
      const base =
        name === 'create-shift'
          ? shift
          : { name: 'Morning', startTime: '09:00', endTime: '17:00' };
      expect(schema.safeParse({ ...base, breakMinutes: 120 }).success).toBe(
        true,
      );
      expect(schema.safeParse({ ...base, breakMinutes: 121 }).success).toBe(
        false,
      );
    }
  });

  it('create-leave-request records the key owner as the actor', async () => {
    const { tool, scheduleService } = setup();
    await tool('create-leave-request').handler({
      businessUserId: 'bu-1',
      type: 'Sick',
      startDate: '2026-10-12',
      endDate: '2026-10-12',
    });
    expect(scheduleService.createLeaveRequest).toHaveBeenCalledWith(
      'biz-a',
      'bu-1',
      expect.objectContaining({ type: 'Sick' }),
      'user-1',
    );
  });
});
