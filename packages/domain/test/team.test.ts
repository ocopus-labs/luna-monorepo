import { describe, expect, it } from 'vitest';
import {
  assignableRoles,
  businessRoute,
  can,
  canAssignRole,
  isLastActiveOwner,
  isWeakPin,
  manageRefusal,
  PIN_PATTERN,
  targetRank,
  USER_ROLES,
  type TeamChange,
} from '../src';

const R = USER_ROLES;
const actor = (role: string) => ({ userId: `u-${role}`, role });
const target = (role: string, franchiseRole: string | null = null) => ({
  userId: `t-${role}`,
  role,
  franchiseRole,
});
const CHANGES: TeamChange[] = ['role', 'status', 'permissions', 'remove'];

describe('team rules: manageRefusal (team-brief §3.2)', () => {
  it('refuses every self edit but removal (leave)', () => {
    const me = { userId: 'u-1', role: R.MANAGER };
    for (const change of ['role', 'status', 'permissions'] as const) {
      expect(manageRefusal(me, me, change)).toBe('TEAM_SELF_EDIT');
    }
    expect(manageRefusal(me, me, 'remove')).toBe('TEAM_OWNER_REQUIRED');
    const owner = { userId: 'u-o', role: R.RESTAURANT_OWNER };
    expect(manageRefusal(owner, owner, 'remove')).toBeNull();
  });

  // Full matrix: actor role × target role × change.
  const matrix: [string, string, Record<TeamChange, string | null>][] = [
    // owner
    [R.RESTAURANT_OWNER, R.STAFF, { role: null, status: null, permissions: null, remove: null }],
    [R.RESTAURANT_OWNER, R.ACCOUNTANT, { role: null, status: null, permissions: null, remove: null }],
    [R.RESTAURANT_OWNER, R.MANAGER, { role: null, status: null, permissions: null, remove: null }],
    [
      R.RESTAURANT_OWNER,
      R.RESTAURANT_OWNER,
      { role: null, status: null, permissions: 'TEAM_OWNER_FIXED', remove: null },
    ],
    [
      R.RESTAURANT_OWNER,
      R.FRANCHISE_OWNER,
      {
        role: 'TEAM_TARGET_SENIOR',
        status: 'TEAM_TARGET_SENIOR',
        permissions: 'TEAM_TARGET_SENIOR',
        remove: 'TEAM_TARGET_SENIOR',
      },
    ],
    // franchise owner
    [R.FRANCHISE_OWNER, R.MANAGER, { role: null, status: null, permissions: null, remove: null }],
    [
      R.FRANCHISE_OWNER,
      R.RESTAURANT_OWNER,
      { role: null, status: null, permissions: 'TEAM_OWNER_FIXED', remove: null },
    ],
    // manager
    [R.MANAGER, R.STAFF, { role: null, status: null, permissions: null, remove: null }],
    [R.MANAGER, R.ACCOUNTANT, { role: null, status: null, permissions: null, remove: null }],
    [
      R.MANAGER,
      R.MANAGER,
      {
        role: 'TEAM_OWNER_REQUIRED',
        status: 'TEAM_OWNER_REQUIRED',
        permissions: 'TEAM_OWNER_REQUIRED',
        remove: 'TEAM_OWNER_REQUIRED',
      },
    ],
    [
      R.MANAGER,
      R.RESTAURANT_OWNER,
      {
        role: 'TEAM_TARGET_SENIOR',
        status: 'TEAM_TARGET_SENIOR',
        permissions: 'TEAM_TARGET_SENIOR',
        remove: 'TEAM_TARGET_SENIOR',
      },
    ],
    // staff and accountant manage nobody above them
    [
      R.STAFF,
      R.MANAGER,
      {
        role: 'TEAM_TARGET_SENIOR',
        status: 'TEAM_TARGET_SENIOR',
        permissions: 'TEAM_TARGET_SENIOR',
        remove: 'TEAM_TARGET_SENIOR',
      },
    ],
    [R.ACCOUNTANT, R.STAFF, { role: null, status: null, permissions: null, remove: null }],
  ];

  it.each(matrix)('%s acting on %s', (actorRole, targetRole, expected) => {
    for (const change of CHANGES) {
      expect(manageRefusal(actor(actorRole), target(targetRole), change)).toBe(expected[change]);
    }
  });

  it('ranks a target by their franchise role here (H2)', () => {
    const fo = target(R.STAFF, R.FRANCHISE_OWNER);
    expect(targetRank(fo)).toBe(5);
    expect(manageRefusal(actor(R.MANAGER), fo, 'status')).toBe('TEAM_TARGET_SENIOR');
    expect(manageRefusal(actor(R.RESTAURANT_OWNER), fo, 'remove')).toBe('TEAM_TARGET_SENIOR');
  });
});

describe('team rules: assignableRoles (BE-TEAM-05, Q24)', () => {
  it('owners assign manager, staff and accountant', () => {
    expect(assignableRoles(R.RESTAURANT_OWNER)).toEqual(['manager', 'staff', 'accountant']);
    expect(assignableRoles(R.FRANCHISE_OWNER)).toEqual(['manager', 'staff', 'accountant']);
  });
  it('managers assign staff only, never accountant', () => {
    expect(assignableRoles(R.MANAGER)).toEqual(['staff']);
    expect(canAssignRole(R.MANAGER, 'accountant')).toBe(false);
    expect(canAssignRole(R.MANAGER, 'manager')).toBe(false);
  });
  it('staff and accountants assign nothing', () => {
    expect(assignableRoles(R.STAFF)).toEqual([]);
    expect(assignableRoles(R.ACCOUNTANT)).toEqual([]);
  });
});

describe('isLastActiveOwner', () => {
  it('is true only for the one active owner', () => {
    expect(isLastActiveOwner({ role: R.RESTAURANT_OWNER, status: 'active' }, 1)).toBe(true);
    expect(isLastActiveOwner({ role: R.RESTAURANT_OWNER, status: 'active' }, 2)).toBe(false);
    expect(isLastActiveOwner({ role: R.RESTAURANT_OWNER, status: 'suspended' }, 1)).toBe(false);
    expect(isLastActiveOwner({ role: R.MANAGER, status: 'active' }, 1)).toBe(false);
  });
});

describe('approval PIN rules (D15, BE-TEAM-28)', () => {
  it('accepts 4 to 6 digits', () => {
    expect(PIN_PATTERN.test('1357')).toBe(true);
    expect(PIN_PATTERN.test('135790')).toBe(true);
    expect(PIN_PATTERN.test('1357902')).toBe(false);
    expect(PIN_PATTERN.test('135')).toBe(false);
  });
  it('refuses repeated and sequential PINs', () => {
    for (const pin of ['1111', '000000', '1234', '4321', '7890', '0987', '123456']) {
      expect(isWeakPin(pin)).toBe(true);
    }
    for (const pin of ['1357', '2580', '1122', '9182']) {
      expect(isWeakPin(pin)).toBe(false);
    }
  });
});

describe('clock in / out during feature grace (team-brief §3.1)', () => {
  const ctx = (role: string) => ({
    role,
    businessType: 'restaurant',
    businessStatus: 'active',
    enabledFeatures: ['team'],
    graceActive: true,
    planFeatures: { attendance: true },
  });

  it('stays open: the routes are @AllowGraceWrites', () => {
    for (const path of ['team/shifts/clock-in', 'team/shifts/clock-out']) {
      expect(can(ctx('staff'), { route: businessRoute(path, 'POST'), write: true })).toEqual({
        allowed: true,
      });
    }
  });

  it('clock in is refused on a plan without attendance (pricing v3 gate 3.7)', () => {
    expect(
      can(
        { ...ctx('staff'), planFeatures: null },
        { route: businessRoute('team/shifts/clock-in', 'POST'), write: true },
      ),
    ).toMatchObject({ allowed: false, reason: 'plan', feature: 'attendance' });
  });

  it('other team writes are read-only in grace', () => {
    expect(
      can(ctx('manager'), { route: businessRoute('team/invite', 'POST'), write: true }),
    ).toMatchObject({ allowed: false, reason: 'grace_readonly' });
  });
});
