import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@ocopus/contract';
import {
  applyTemplatePayload,
  bulkCreateShifts,
  copyWeekPayload,
  isOvernight,
  leaveCovers,
  leaveDayCount,
  scheduledByMember,
  scheduledMinutes,
  shiftConflictsOf,
  shiftLength,
  shiftTimesShort,
  startHasPassed,
  weekStartKey,
  type RosterEntry,
} from '../src';

const shift = (date: string, startTime: string, endTime: string, extra: Partial<RosterEntry['shifts'][number]> = {}) => ({
  id: `s-${date}-${startTime}`,
  businessUserId: 'bu-1',
  templateId: null,
  date,
  startTime,
  endTime,
  breakMinutes: 0,
  status: 'scheduled',
  notes: null,
  overnight: isOvernight(startTime, endTime),
  template: null,
  ...extra,
});

const entry = (businessUserId: string, shifts: RosterEntry['shifts']): RosterEntry => ({
  businessUserId,
  businessUser: { id: businessUserId, role: 'staff', user: { id: `u-${businessUserId}`, name: 'P' } },
  shifts: shifts.map((s) => ({ ...s, businessUserId })),
});

describe('shift times', () => {
  it('overnight when the end is before the start; start = end is no shift', () => {
    expect(isOvernight('22:00', '02:00')).toBe(true);
    expect(isOvernight('09:00', '17:00')).toBe(false);
    expect(shiftLength('22:00', '02:00')).toBe(240);
    expect(shiftLength('09:00', '09:00')).toBeNull();
  });

  it('scheduled minutes take the break off', () => {
    expect(scheduledMinutes({ startTime: '09:00', endTime: '17:00', breakMinutes: 30 })).toBe(450);
  });

  it('compact chip times', () => {
    expect(shiftTimesShort('09:00', '17:00')).toBe('09–17');
    expect(shiftTimesShort('09:30', '17:45')).toBe('09:30–17:45');
  });

  it('week hours per member are display sums', () => {
    const roster = [entry('bu-1', [shift('2026-10-12', '09:00', '17:00'), shift('2026-10-13', '22:00', '02:00')])];
    expect(scheduledByMember(roster).get('bu-1')).toBe(720);
  });

  it('"Not in" only once the rostered start has passed', () => {
    expect(startHasPassed('09:00', 8 * 60 + 59)).toBe(false);
    expect(startHasPassed('09:00', 9 * 60)).toBe(true);
  });
});

describe('leave days', () => {
  it('counts inclusively and covers its own days', () => {
    const leave = { startDate: '2026-10-11', endDate: '2026-10-12' };
    expect(leaveDayCount(leave)).toBe(2);
    expect(leaveCovers(leave, '2026-10-12')).toBe(true);
    expect(leaveCovers(leave, '2026-10-13')).toBe(false);
  });
});

describe('copyWeekPayload (team-brief §7.4)', () => {
  const from = '2026-10-05';
  const to = '2026-10-12';

  it('moves each shift by a week, keeps template and break, drops notes', () => {
    const roster = [
      entry('bu-1', [shift('2026-10-06', '09:00', '17:00', { templateId: 't-1', breakMinutes: 30, notes: 'Cover Ravi' })]),
    ];
    const plan = copyWeekPayload(roster, from, to, new Set(['bu-1']));
    expect(plan.shifts).toEqual([
      { businessUserId: 'bu-1', date: '2026-10-13', startTime: '09:00', endTime: '17:00', breakMinutes: 30, templateId: 't-1' },
    ]);
    expect(plan.skipped).toBe(0);
  });

  it('skips members who are no longer active', () => {
    const roster = [entry('bu-1', [shift('2026-10-06', '09:00', '17:00')]), entry('bu-2', [shift('2026-10-07', '09:00', '17:00')])];
    const plan = copyWeekPayload(roster, from, to, new Set(['bu-1']));
    expect(plan.shifts).toHaveLength(1);
    expect(plan.skipped).toBe(1);
  });

  it('never plans more than 200 rows', () => {
    const many = Array.from({ length: 250 }, (_, i) => shift('2026-10-06', '09:00', '17:00', { id: `s-${i}` }));
    expect(copyWeekPayload([entry('bu-1', many)], from, to, new Set(['bu-1'])).shifts).toHaveLength(200);
  });
});

describe('applyTemplatePayload', () => {
  it('one shift per member × day', () => {
    const rows = applyTemplatePayload(
      { id: 't-1', startTime: '17:00', endTime: '23:00', breakMinutes: 0 },
      ['bu-1', 'bu-2'],
      ['2026-10-12', '2026-10-13', '2026-10-14'],
    );
    expect(rows).toHaveLength(6);
    expect(rows[0]).toEqual({ businessUserId: 'bu-1', date: '2026-10-12', templateId: 't-1', startTime: '17:00', endTime: '23:00' });
  });
});

describe('bulkCreateShifts sends one request of at most 200', () => {
  const client = () => {
    const post = vi.fn(() =>
      Promise.resolve({ data: { message: 'ok', created: [], errors: [] }, response: new Response(null, { status: 200 }) }),
    );
    return { post, client: { kind: 'staff', api: { POST: post } } as never };
  };
  const row = { businessUserId: 'bu-1', date: '2026-10-12', startTime: '09:00', endTime: '17:00' };

  it('posts the rows once', async () => {
    const { post, client: c } = client();
    await bulkCreateShifts(c, 'b-1', [row, row]);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]).toMatchObject(['/api/v1/business/{businessId}/schedule/shifts/bulk', { body: { shifts: [row, row] } }]);
  });

  it('refuses 201 rows before any request', async () => {
    const { post, client: c } = client();
    await expect(bulkCreateShifts(c, 'b-1', Array.from({ length: 201 }, () => row))).rejects.toBeInstanceOf(RangeError);
    expect(post).not.toHaveBeenCalled();
  });
});

describe('shiftConflictsOf', () => {
  it('reads the clashes from a SHIFT_CONFLICT 409', () => {
    const conflicts = [{ shiftId: 's-1', date: '2026-10-13', startTime: '22:00', endTime: '02:00' }];
    const error = new ApiError({ status: 409, code: 'SHIFT_CONFLICT', message: 'x', details: { conflicts } });
    expect(shiftConflictsOf(error)).toEqual(conflicts);
    expect(shiftConflictsOf(new Error('x'))).toEqual([]);
  });
});

describe('business weeks', () => {
  it('a Sunday belongs to the week that started the Monday before', () => {
    expect(weekStartKey('2026-10-18')).toBe('2026-10-12');
    expect(weekStartKey('2026-10-12')).toBe('2026-10-12');
  });
});
