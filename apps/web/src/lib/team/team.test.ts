import { describe, expect, it } from 'vitest';
import type { PermissionTree, TeamMember } from '@ocopus/client-core';
import type { TeamAccess } from './access';
import { permissionGroups, permissionLabeller } from './permissions';
import { activeOwners, memberActions } from './rules';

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
    expect(a).toMatchObject({ own: true, leave: true, suspend: false, changeRole: false, editAccess: false });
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

  it('turns keys into labels for errors', () => {
    expect(permissionLabeller(tree)('operations:cancel')).toBe('Orders: cancel');
    expect(permissionLabeller(tree)('unknown:key')).toBe('unknown:key');
  });
});
