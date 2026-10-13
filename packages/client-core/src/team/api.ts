import { unwrap, type Schema } from '@ocopus/contract';
import type { TeamInvitationStatus } from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';
import type { PermissionsSavePayload } from './logic';

/**
 * Team members, invitations, the time clock and approval PINs (PRD 11 §6;
 * team-brief §11). Reads are uncached on the server (BE-TEAM-09); every
 * mutation returns the changed row so the caller patches it and refetches
 * the views it changes (TEAM-FR-07).
 *
 * Owner and manager paths differ (team-brief §3.1): owners use the role /
 * permissions / suspend routes; managers change staff and accountant rows
 * through `PATCH /team/:id`. `asOwner` picks the route.
 */

export type TeamMember = Schema<'TeamMemberDto'>;
export type TeamMemberList = Schema<'TeamMemberListResponseDto'>;
export type TeamStats = Schema<'TeamStatsDto'>;
export type PermissionTree = Schema<'TeamPermissionTreeResponseDto'>;
export type PermissionCategory = Schema<'TeamPermissionCategoryDto'>;
export type TeamInvitation = Schema<'TeamInvitationDto'>;
export type InvitationPreview = Schema<'InvitationPreviewDto'>;
export type InvitationAccepted = Schema<'InvitationAcceptResponseDto'>;
export type ClockShift = Schema<'ClockShiftDto'>;
export type CurrentClock = Schema<'CurrentClockResponseDto'>;
export type ClockHistory = Schema<'ClockHistoryResponseDto'>;
export type OnDuty = Schema<'OnDutyResponseDto'>;
export type OnDutyEntry = Schema<'OnDutyEntryDto'>;
export type PinStatus = Schema<'ManagerPinStatusDto'>;
export type TeamRoleInfo = Schema<'TeamRoleInfoDto'>;
export type InviteInput = Schema<'InviteTeamMemberDto'>;

export interface TeamListFilters {
  readonly status?: 'active' | 'suspended' | 'inactive';
  readonly q?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface ClockHistoryFilters {
  readonly from?: string;
  readonly to?: string;
  readonly businessUserId?: string;
  readonly limit?: number;
  readonly offset?: number;
}

/** Query keys under `biz:<id>:team…`, released with the business. */
export const teamKeys = {
  all: (businessId: string) => ['biz', businessId, 'team'] as const,
  list: (businessId: string, filters: TeamListFilters = {}) =>
    ['biz', businessId, 'team', 'list', filters] as const,
  stats: (businessId: string) => ['biz', businessId, 'team', 'stats'] as const,
  member: (businessId: string, id: string) => ['biz', businessId, 'team', 'member', id] as const,
  permissionTree: (businessId: string) => ['biz', businessId, 'team', 'permissions'] as const,
  roles: (businessId: string) => ['biz', businessId, 'team', 'roles'] as const,
  invitations: (businessId: string, status = 'pending') =>
    ['biz', businessId, 'team', 'invitations', status] as const,
  onDuty: (businessId: string) => ['biz', businessId, 'team', 'on-duty'] as const,
  pinStatus: (businessId: string) => ['biz', businessId, 'team', 'pin-status'] as const,
  clock: (businessId: string) => ['biz', businessId, 'clock'] as const,
  clockCurrent: (businessId: string) => ['biz', businessId, 'clock', 'current'] as const,
  clockMine: (businessId: string) => ['biz', businessId, 'clock', 'mine'] as const,
  clockHistory: (businessId: string, filters: ClockHistoryFilters = {}) =>
    ['biz', businessId, 'clock', 'history', filters] as const,
} as const;

const biz = (businessId: string) => ({ params: { path: { businessId } } });
const member = (businessId: string, id: string) => ({ params: { path: { businessId, id } } });

/** Same-origin path of the CSV export, for a download link (MANAGER+). */
export function teamExportPath(businessId: string): string {
  return `/api/v1/business/${encodeURIComponent(businessId)}/team/export`;
}

// ── Reads ──────────────────────────────────────────────────────────────

export async function fetchTeam(
  client: PolicyClient,
  businessId: string,
  filters: TeamListFilters = {},
): Promise<TeamMemberList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/team', {
      params: {
        path: { businessId },
        query: {
          ...(filters.status ? { status: filters.status } : {}),
          ...(filters.q ? { q: filters.q } : {}),
          limit: filters.limit ?? 100,
          offset: filters.offset ?? 0,
        },
      },
    }),
  );
}

/** Every member, paging past the 100 cap (TEAM-FR-34). */
export async function fetchWholeTeam(
  client: PolicyClient,
  businessId: string,
  filters: Omit<TeamListFilters, 'limit' | 'offset'> = {},
): Promise<TeamMemberList> {
  const members: TeamMember[] = [];
  let total = 0;
  for (let offset = 0; ; offset += 100) {
    const page = await fetchTeam(client, businessId, { ...filters, limit: 100, offset });
    members.push(...page.members);
    total = page.total;
    if (page.members.length < 100 || members.length >= total) break;
  }
  return { members, total };
}

export async function fetchTeamStats(client: PolicyClient, businessId: string): Promise<TeamStats> {
  const res = await unwrap(client.api.GET('/api/v1/business/{businessId}/team/stats', biz(businessId)));
  return res.stats;
}

export async function fetchMember(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<TeamMember> {
  const res = await unwrap(client.api.GET('/api/v1/business/{businessId}/team/{id}', member(businessId, id)));
  return res.member;
}

export async function fetchPermissionTree(
  client: PolicyClient,
  businessId: string,
): Promise<PermissionTree> {
  return unwrap(client.api.GET('/api/v1/business/{businessId}/team/permissions', biz(businessId)));
}

export async function fetchTeamRoles(client: PolicyClient, businessId: string): Promise<TeamRoleInfo[]> {
  const res = await unwrap(client.api.GET('/api/v1/business/{businessId}/team/roles', biz(businessId)));
  return res.roles;
}

export async function fetchInvitations(
  client: PolicyClient,
  businessId: string,
  status: TeamInvitationStatus | 'all' = 'pending',
): Promise<TeamInvitation[]> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/team/invitations', {
      params: { path: { businessId }, query: { status } },
    }),
  );
  return res.invitations;
}

export async function fetchOnDuty(client: PolicyClient, businessId: string): Promise<OnDuty> {
  return unwrap(client.api.GET('/api/v1/business/{businessId}/team/shifts/active', biz(businessId)));
}

export async function fetchPinStatus(client: PolicyClient, businessId: string): Promise<PinStatus> {
  return unwrap(client.api.GET('/api/v1/business/{businessId}/manager-pin/status', biz(businessId)));
}

// ── Invitations ────────────────────────────────────────────────────────

export async function inviteMember(
  client: PolicyClient,
  businessId: string,
  input: InviteInput,
): Promise<TeamInvitation> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/team/invite', { ...biz(businessId), body: input }),
  );
  return res.invitation;
}

export async function resendInvitation(
  client: PolicyClient,
  businessId: string,
  invitationId: string,
): Promise<TeamInvitation> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/team/invitations/{invitationId}/resend', {
      params: { path: { businessId, invitationId } },
    }),
  );
  return res.invitation;
}

export async function cancelInvitation(
  client: PolicyClient,
  businessId: string,
  invitationId: string,
): Promise<TeamInvitation> {
  const res = await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/team/invitations/{invitationId}', {
      params: { path: { businessId, invitationId } },
    }),
  );
  return res.invitation;
}

/** The accept page's read (public; the token is the credential). */
export async function fetchInvitationPreview(
  client: PolicyClient,
  token: string,
): Promise<InvitationPreview> {
  const res = await unwrap(
    client.api.GET('/api/v1/invitations/{token}', { params: { path: { token } } }),
  );
  return res.invitation;
}

export async function acceptInvitation(
  client: PolicyClient,
  token: string,
): Promise<InvitationAccepted> {
  return unwrap(
    client.api.POST('/api/v1/invitations/{token}/accept', { params: { path: { token } } }),
  );
}

// ── Member changes ─────────────────────────────────────────────────────

export async function changeMemberRole(
  client: PolicyClient,
  businessId: string,
  id: string,
  role: 'manager' | 'staff' | 'accountant',
  asOwner: boolean,
): Promise<TeamMember> {
  const res = asOwner
    ? await unwrap(
        client.api.PATCH('/api/v1/business/{businessId}/team/{id}/role', {
          ...member(businessId, id),
          body: { role },
        }),
      )
    : await unwrap(
        client.api.PATCH('/api/v1/business/{businessId}/team/{id}', {
          ...member(businessId, id),
          body: { role },
        }),
      );
  return res.member;
}

/**
 * Save access (TEAM-FR-24). The payload comes from `permissionsSavePayload`
 * and is never `[]`. Managers have no reset route, so their reset sends the
 * role's full default list.
 */
export async function saveMemberPermissions(
  client: PolicyClient,
  businessId: string,
  id: string,
  payload: PermissionsSavePayload,
  asOwner: boolean,
  roleDefaults: readonly string[],
): Promise<TeamMember> {
  if (asOwner) {
    const res = await unwrap(
      client.api.PATCH('/api/v1/business/{businessId}/team/{id}/permissions', {
        ...member(businessId, id),
        body:
          'resetToRoleDefaults' in payload
            ? { resetToRoleDefaults: true }
            : { permissions: [...payload.permissions] },
      }),
    );
    return res.member;
  }
  const permissions =
    'resetToRoleDefaults' in payload ? [...roleDefaults] : [...payload.permissions];
  if (permissions.length === 0) throw new RangeError('A member needs at least one permission');
  const res = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/team/{id}', {
      ...member(businessId, id),
      body: { permissions },
    }),
  );
  return res.member;
}

export async function suspendMember(
  client: PolicyClient,
  businessId: string,
  id: string,
  reason: string | undefined,
  asOwner: boolean,
): Promise<TeamMember> {
  const res = asOwner
    ? await unwrap(
        client.api.POST('/api/v1/business/{businessId}/team/{id}/suspend', {
          ...member(businessId, id),
          body: reason ? { reason } : {},
        }),
      )
    : await unwrap(
        client.api.PATCH('/api/v1/business/{businessId}/team/{id}', {
          ...member(businessId, id),
          body: { status: 'suspended' },
        }),
      );
  return res.member;
}

export async function reactivateMember(
  client: PolicyClient,
  businessId: string,
  id: string,
  asOwner: boolean,
): Promise<TeamMember> {
  const res = asOwner
    ? await unwrap(
        client.api.POST('/api/v1/business/{businessId}/team/{id}/reactivate', member(businessId, id)),
      )
    : await unwrap(
        client.api.PATCH('/api/v1/business/{businessId}/team/{id}', {
          ...member(businessId, id),
          body: { status: 'active' },
        }),
      );
  return res.member;
}

export async function removeMember(client: PolicyClient, businessId: string, id: string): Promise<void> {
  await unwrap(client.api.DELETE('/api/v1/business/{businessId}/team/{id}', member(businessId, id)));
}

export async function leaveBusiness(client: PolicyClient, businessId: string): Promise<void> {
  await unwrap(client.api.POST('/api/v1/business/{businessId}/team/me/leave', biz(businessId)));
}

// ── Approval PIN ───────────────────────────────────────────────────────

export async function setOwnPin(
  client: PolicyClient,
  businessId: string,
  pin: string,
  currentPin?: string,
): Promise<void> {
  await unwrap(
    client.api.PUT('/api/v1/business/{businessId}/manager-pin', {
      ...biz(businessId),
      body: currentPin ? { pin, currentPin } : { pin },
    }),
  );
}

export async function resetMemberPin(
  client: PolicyClient,
  businessId: string,
  memberId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/manager-pin/{memberId}', {
      params: { path: { businessId, memberId } },
    }),
  );
}

// ── Time clock ─────────────────────────────────────────────────────────

export async function fetchClockCurrent(client: PolicyClient, businessId: string): Promise<CurrentClock> {
  return unwrap(client.api.GET('/api/v1/business/{businessId}/team/shifts/current', biz(businessId)));
}

export async function fetchMyShifts(
  client: PolicyClient,
  businessId: string,
  limit = 5,
): Promise<ClockShift[]> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/team/shifts/mine', {
      params: { path: { businessId }, query: { limit } },
    }),
  );
  return res.shifts;
}

export async function fetchClockHistory(
  client: PolicyClient,
  businessId: string,
  filters: ClockHistoryFilters,
): Promise<ClockHistory> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/team/shifts/history', {
      params: {
        path: { businessId },
        query: {
          ...(filters.from ? { from: filters.from } : {}),
          ...(filters.to ? { to: filters.to } : {}),
          ...(filters.businessUserId ? { businessUserId: filters.businessUserId } : {}),
          limit: filters.limit ?? 200,
          offset: filters.offset ?? 0,
        },
      },
    }),
  );
}

export async function clockIn(client: PolicyClient, businessId: string): Promise<ClockShift> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/team/shifts/clock-in', biz(businessId)),
  );
  return res.shift;
}

export async function clockOut(
  client: PolicyClient,
  businessId: string,
  notes?: string,
): Promise<ClockShift> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/team/shifts/clock-out', {
      ...biz(businessId),
      body: notes?.trim() ? { notes: notes.trim() } : {},
    }),
  );
  return res.shift;
}

export async function correctClockShift(
  client: PolicyClient,
  businessId: string,
  shiftId: string,
  body: { clockInAt?: string; clockOutAt?: string; reason: string },
): Promise<ClockShift> {
  const res = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/team/shifts/{shiftId}', {
      params: { path: { businessId, shiftId } },
      body,
    }),
  );
  return res.shift;
}
