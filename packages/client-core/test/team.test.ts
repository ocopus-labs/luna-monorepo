import { describe, expect, it, vi } from 'vitest';
import { getRolePermissions } from '@ocopus/domain';
import {
  managerPinCheck,
  formatDuration,
  minutesBetween,
  permissionsSavePayload,
  saveMemberPermissions,
  shiftDayKey,
  weekKeys,
  weekStartKey,
  zonedDayRange,
} from '../src';

describe('permissionsSavePayload (TEAM-FR-24)', () => {
  const staff = getRolePermissions('staff');

  it('the role defaults are a reset, never a list', () => {
    expect(permissionsSavePayload([...staff], 'staff')).toEqual({ resetToRoleDefaults: true });
  });

  it('a subset is that list', () => {
    expect(permissionsSavePayload(staff.slice(1), 'staff')).toEqual({
      permissions: staff.slice(1),
    });
  });

  it('nothing on is refused, never []', () => {
    expect(permissionsSavePayload([], 'staff')).toBeNull();
    // Keys outside the role's defaults don't count as access.
    expect(permissionsSavePayload(['platform:admin'], 'staff')).toBeNull();
  });
});

describe('saveMemberPermissions never sends []', () => {
  const client = () => {
    const calls: { path: string; body: unknown }[] = [];
    const patch = vi.fn((path: string, init: { body?: unknown }) => {
      calls.push({ path, body: init.body });
      return Promise.resolve({
        data: { member: { id: 'bu-1' } },
        response: new Response(null, { status: 200 }),
      });
    });
    return { calls, client: { kind: 'staff', api: { PATCH: patch } } as never };
  };

  it('owners reset through the permissions route', async () => {
    const { calls, client: c } = client();
    await saveMemberPermissions(c, 'b-1', 'bu-1', { resetToRoleDefaults: true }, true, ['a']);
    expect(calls[0]).toMatchObject({
      path: '/api/v1/business/{businessId}/team/{id}/permissions',
      body: { resetToRoleDefaults: true },
    });
  });

  it('managers use PATCH /team/:id, and a reset sends the full default list', async () => {
    const { calls, client: c } = client();
    await saveMemberPermissions(c, 'b-1', 'bu-1', { resetToRoleDefaults: true }, false, ['x', 'y']);
    expect(calls[0]).toMatchObject({
      path: '/api/v1/business/{businessId}/team/{id}',
      body: { permissions: ['x', 'y'] },
    });
  });

  it('refuses an empty list before any request', async () => {
    const { calls, client: c } = client();
    await expect(
      saveMemberPermissions(c, 'b-1', 'bu-1', { resetToRoleDefaults: true }, false, []),
    ).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});

describe('durations in words (team-brief §12)', () => {
  it('is hours and padded minutes, never decimals', () => {
    expect(formatDuration(0)).toBe('0 m');
    expect(formatDuration(45)).toBe('45 m');
    expect(formatDuration(134)).toBe('2 h 14');
    expect(formatDuration(512)).toBe('8 h 32');
    expect(formatDuration(null)).toBe('0 m');
  });

  it('counts whole minutes', () => {
    expect(minutesBetween('2026-10-06T09:00:00Z', '2026-10-06T11:14:59Z')).toBe(134);
  });
});

describe('business days and weeks', () => {
  it('steps date keys without a timezone', () => {
    expect(shiftDayKey('2026-10-31', 1)).toBe('2026-11-01');
    expect(shiftDayKey('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('weeks start on Monday', () => {
    expect(weekStartKey('2026-10-08')).toBe('2026-10-05'); // Thursday
    expect(weekStartKey('2026-10-05')).toBe('2026-10-05'); // Monday
    expect(weekStartKey('2026-10-11')).toBe('2026-10-05'); // Sunday
    expect(weekKeys('2026-10-05')).toHaveLength(7);
  });

  it('day bounds are the business timezone midnights', () => {
    expect(zonedDayRange('2026-10-06', '2026-10-06', 'Asia/Kolkata')).toEqual({
      from: '2026-10-05T18:30:00.000Z',
      to: '2026-10-06T18:30:00.000Z',
    });
  });

  it('a DST week in New York keeps local midnights', () => {
    // US DST ends on Sun 1 Nov 2026.
    const r = zonedDayRange('2026-10-26', '2026-11-01', 'America/New_York');
    expect(r.from).toBe('2026-10-26T04:00:00.000Z');
    expect(r.to).toBe('2026-11-02T05:00:00.000Z');
  });
});

describe('managerPinCheck (CQ-11 launch checklist)', () => {
  const own = (set: boolean, allowed = true) => ({ set, allowed });
  it('says nothing until there are STAFF members', () => {
    expect(managerPinCheck({ staffCount: 0, approvers: [], own: own(false) })).toBeNull();
  });
  it('is ready once an owner or manager can approve now', () => {
    expect(
      managerPinCheck({
        staffCount: 2,
        approvers: [{ locked: true }, { locked: false }],
        own: own(false),
      }),
    ).toEqual({ state: 'ready' });
  });
  it('is missing when nobody can approve, and offers to set your own PIN only if you may and have none', () => {
    expect(managerPinCheck({ staffCount: 1, approvers: [], own: own(false) })).toEqual({
      state: 'missing',
      canSetOwn: true,
    });
    // Your PIN is set but locked: nothing to set.
    expect(
      managerPinCheck({ staffCount: 1, approvers: [{ locked: true }], own: own(true) }),
    ).toEqual({
      state: 'missing',
      canSetOwn: false,
    });
    expect(managerPinCheck({ staffCount: 1, approvers: [], own: own(false, false) })).toEqual({
      state: 'missing',
      canSetOwn: false,
    });
    expect(managerPinCheck({ staffCount: 1, approvers: [], own: null })).toEqual({
      state: 'missing',
      canSetOwn: false,
    });
  });
});
