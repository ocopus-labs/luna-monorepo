import { describe, expect, it } from 'vitest';
import type { PermissionTree, TeamMember } from '@ocopus/client-core';
import type { TeamAccess } from './access';
import { permissionGroups, permissionLabeller } from './permissions';
import { activeOwners, memberActions } from './rules';
import { hasCustomAccess } from './format';

const access = (role: string, over: Partial<TeamAccess> = {}): TeamAccess => ({
  read: true,
  reason: null,
  role,
  graceReadOnly: false,
  stats: true,
  exportCsv: true,
  invite: true,
  invitations: true,
  permissionTree: true,
  managerPath: true,
  ownerPath: role === 'restaurant_owner',
  suspend: role === 'restaurant_owner',
  remove: role === 'restaurant_owner',
  leave: true,
  assignableRoles: role === 'restaurant_owner' ? ['manager', 'staff', 'accountant'] : ['staff'],
  pinSet: true,
  pinStatus: true,
  pinReset: role === 'restaurant_owner',
  onDuty: true,
  attendance: true,
  correct: true,
  clock: { enabled: true, history: false },
  schedule: {
    rota: true,
    rotaReason: null,
    manage: true,
    templates: true,
    manageTemplates: true,
    leave: true,
    leaveReason: null,
    requestLeave: true,
    decideLeave: true,
    graceReadOnly: false,
  },
  ...over,
});

const member = (id: string, role: string, status = 'active'): TeamMember =>
  ({
    id,
    userId: `u-${id}`,
    role,
    status,
    joinedAt: '2026-01-01T00:00:00Z',
    user: { id: `u-${id}`, name: id, image: null },
  }) as TeamMember;

describe('memberActions (team-brief §3.2)', () => {
  it('a manager manages staff but not another manager or an owner', () => {
    const mgr = access('manager');
    expect(memberActions(mgr, 'u-me', member('s', 'staff'), 1)).toMatchObject({
      suspend: true,
      changeRole: true,
      remove: false,
    });
    expect(memberActions(mgr, 'u-me', member('m', 'manager'), 1)).toMatchObject({
      suspend: false,
      changeRole: false,
      reason: 'Only an owner can change a manager.',
    });
    expect(memberActions(mgr, 'u-me', member('o', 'restaurant_owner'), 1).suspend).toBe(false);
  });

  it('on your own row only Leave is offered', () => {
    const a = memberActions(access('manager'), 'u-me', member('me', 'manager'), 1);
    expect(a).toMatchObject({
      own: true,
      leave: true,
      suspend: false,
      changeRole: false,
      editAccess: false,
    });
  });

  it('the last active owner is flagged so status actions are disabled', () => {
    const owner = member('o', 'restaurant_owner');
    const a = memberActions(access('restaurant_owner'), 'u-other', owner, activeOwners([owner]));
    expect(a.lastOwner).toBe(true);
    expect(a.changeRole).toBe(false);
  });

  it('an accountant changes nobody', () => {
    const acct = access('accountant', {
      managerPath: false,
      invite: false,
      permissionTree: false,
      assignableRoles: [],
    });
    expect(memberActions(acct, 'u-me', member('s', 'staff'), 1)).toMatchObject({
      suspend: false,
      changeRole: false,
      editAccess: false,
    });
  });
});

describe('permission groups in the business words (TEAM-FR-27)', () => {
  const tree = {
    categories: [
      {
        category: 'OPERATIONS',
        label: 'Operations',
        businessLabel: 'Orders',
        permissions: [
          { key: 'operations:create', label: 'Create', description: 'Create new operations' },
          { key: 'operations:cancel', label: 'Cancel', description: 'Cancel operations' },
        ],
      },
      {
        category: 'CATALOG',
        label: 'Catalog / Menu',
        businessLabel: 'Menu',
        permissions: [{ key: 'catalog:read', label: 'Read', description: 'View catalog items' }],
      },
    ],
    roleDefaults: { staff: ['operations:create', 'catalog:read'] },
    roles: [],
    assignableRoles: [],
  } as unknown as PermissionTree;

  it('lists only the role defaults, labelled and described in business words', () => {
    const groups = permissionGroups(tree, 'staff');
    expect(groups.map((g) => g.label)).toEqual(['Orders', 'Menu']);
    expect(groups[0]?.rows).toEqual([
      {
        key: 'operations:create',
        label: 'Create',
        fullLabel: 'Orders: create',
        description: 'Create new orders',
      },
    ]);
    expect(groups[1]?.rows[0]?.description).toBe('View menu');
  });

  it('CQ-22 (R-9): plain words, and descriptions in the business words', () => {
    const plain = {
      ...tree,
      categories: [
        {
          category: 'SCHEDULING',
          label: 'Scheduling',
          businessLabel: 'Tables',
          permissions: [{ key: 'scheduling:read', label: 'Read', description: 'View schedules' }],
        },
        {
          category: 'INVENTORY',
          label: 'Inventory',
          businessLabel: 'Ingredients',
          permissions: [{ key: 'inventory:waste', label: 'Waste', description: 'Record waste' }],
        },
      ],
      roleDefaults: { staff: ['scheduling:read', 'inventory:waste'] },
    } as unknown as PermissionTree;
    const [tables, ingredients] = permissionGroups(plain, 'staff');
    expect(tables?.rows[0]).toMatchObject({ label: 'View', fullLabel: 'Tables: view', description: 'View tables' });
    expect(ingredients?.rows[0]?.label).toBe('Record waste');
  });

  it('turns keys into labels for errors', () => {
    expect(permissionLabeller(tree)('operations:cancel')).toBe('Orders: cancel');
    expect(permissionLabeller(tree)('unknown:key')).toBe('unknown:key');
  });
});

describe('rota words (team-brief §7, §12)', async () => {
  const { weekRangeLabel, hoursLabel, leaveSpanLabel, toneBar, leaveMeta, upcomingRange } =
    await import('./schedule');

  it('week ranges collapse the shared month and year', () => {
    expect(weekRangeLabel('2026-10-12')).toBe('12 – 18 Oct 2026');
    expect(weekRangeLabel('2026-09-28')).toBe('28 Sept – 4 Oct 2026');
    expect(weekRangeLabel('2026-12-28')).toBe('28 Dec 2026 – 3 Jan 2027');
  });

  it('hours are never decimals', () => {
    expect(hoursLabel(480)).toBe('8 h');
    expect(hoursLabel(450)).toBe('7 h 30');
    expect(hoursLabel(45)).toBe('45 m');
  });

  it('leave spans', () => {
    expect(leaveSpanLabel({ startDate: '2026-10-10', endDate: '2026-10-11' })).toBe(
      'Sat 10 – Sun 11 Oct',
    );
    expect(leaveSpanLabel({ startDate: '2026-10-10', endDate: '2026-10-10' })).toBe('Sat 10 Oct');
    expect(leaveSpanLabel({ startDate: '2026-10-31', endDate: '2026-11-02' })).toBe(
      'Sat 31 Oct – Mon 2 Nov',
    );
  });

  it('template colours are the six categorical tones, anything else is quiet', () => {
    expect(toneBar('chart-3')).toBe('bg-chart-3');
    expect(toneBar('#ff0000')).toBe('bg-muted-foreground/35');
    expect(toneBar(null)).toBe('bg-muted-foreground/35');
  });

  it('leave status words', () => {
    expect(leaveMeta('pending').label).toBe('Pending');
    expect(leaveMeta('cancelled').label).toBe('Withdrawn');
  });

  it('upcoming shifts read the widest range the API serves (42 days)', () => {
    expect(upcomingRange('2026-10-08')).toEqual({ startDate: '2026-10-08', endDate: '2026-11-18' });
  });
});

describe('custom access (CQ-17a, A-19)', () => {
  it('is never shown for an owner, whatever the row stores', () => {
    expect(hasCustomAccess({ role: 'restaurant_owner', permissions: ['orders:read'] })).toBe(false);
    expect(hasCustomAccess({ role: 'franchise_owner', permissions: ['orders:read'] })).toBe(false);
  });

  it('is shown for anyone else with a hand-picked list', () => {
    expect(hasCustomAccess({ role: 'manager', permissions: ['orders:read'] })).toBe(true);
    expect(hasCustomAccess({ role: 'staff', permissions: [] })).toBe(false);
    expect(hasCustomAccess({ role: 'staff' })).toBe(false);
  });
});
