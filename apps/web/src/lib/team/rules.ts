import { isOwnerRole, manageRefusal, type TeamRefusal } from '@ocopus/domain/browser';
import type { TeamMember } from '@ocopus/client-core';
import type { TeamAccess } from './access';

/**
 * Which actions a row or member sheet offers (team-brief §3.2): exactly the
 * ones the API will accept for this actor and this target, from the same
 * `@ocopus/domain` rules `team.service.ts` decides with. A franchise role the
 * browser can't see may still make the API refuse; that comes back inline.
 */
export interface MemberActions {
  readonly own: boolean;
  readonly changeRole: boolean;
  readonly editAccess: boolean;
  readonly suspend: boolean;
  readonly reactivate: boolean;
  readonly remove: boolean;
  readonly leave: boolean;
  readonly resetPin: boolean;
  /** Why the management actions are absent, in words; null when some exist. */
  readonly reason: string | null;
  /** The last active owner: status actions disabled with "Add another owner first". */
  readonly lastOwner: boolean;
}

const REFUSAL_WORDS: Record<TeamRefusal, string> = {
  TEAM_SELF_EDIT: "You can't change your own role or access.",
  TEAM_TARGET_SENIOR: 'They rank above you here.',
  TEAM_OWNER_REQUIRED: 'Only an owner can change a manager.',
  TEAM_OWNER_FIXED: 'An owner has every permission. Change their role to narrow it.',
};

export function memberActions(
  access: TeamAccess,
  viewerUserId: string,
  member: TeamMember,
  activeOwnerCount: number,
): MemberActions {
  const actor = { userId: viewerUserId, role: access.role };
  const target = { userId: member.userId, role: member.role };
  const own = member.userId === viewerUserId;
  const lastOwner = isOwnerRole(member.role) && member.status === 'active' && activeOwnerCount <= 1;
  const removed = member.status === 'removed';
  const may = (change: 'role' | 'status' | 'permissions' | 'remove') =>
    !removed && manageRefusal(actor, target, change) === null;

  // Owners use the owner routes; managers change staff and accountant rows via PATCH /team/:id.
  const write = access.ownerPath || access.managerPath;
  const changeRole =
    write && !own && may('role') && access.assignableRoles.length > 0 && !lastOwner;
  const editAccess = write && !own && may('permissions') && access.permissionTree;
  const statusWrite = write && !own && may('status');
  const refusal = own ? 'TEAM_SELF_EDIT' : manageRefusal(actor, target, 'status');

  return {
    own,
    changeRole,
    editAccess,
    suspend: statusWrite && member.status === 'active',
    reactivate: statusWrite && member.status !== 'active',
    remove: access.remove && !own && may('remove'),
    leave: own && access.leave,
    resetPin: access.pinReset && !own && may('status'),
    reason: !write || own ? null : refusal ? REFUSAL_WORDS[refusal] : null,
    lastOwner,
  };
}

/** Active owners in a loaded team (for the last-owner rule). */
export const activeOwners = (members: readonly TeamMember[]): number =>
  members.filter((m) => isOwnerRole(m.role) && m.status === 'active').length;
