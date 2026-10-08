import type { BusinessContext } from '@ocopus/client-core';
import { assignableRoles, businessRoute, can, type RouteRef } from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import type { ClockAccess, TeamAccess } from '$lib/team/access';

/**
 * What the caller may do in Team (PRD 11 §2, team-brief §3.1), from the
 * generated capability map on the server so the manifest never reaches the
 * browser. A control renders only when its route allows the caller; the
 * target-aware rules (who may change whom) are `@ocopus/domain` team rules
 * applied per row in the browser.
 */
export function teamAccess(context: BusinessContext): TeamAccess {
  const ctx = capabilityContext(context);
  const T = ['team'];
  const check = (route: RouteRef) => can(ctx, { route, features: T, write: route.method !== 'GET' });
  const allowed = (route: RouteRef) => check(route).allowed;
  const t = (rest: string, method: RouteRef['method'] = 'GET') =>
    businessRoute(rest ? `team/${rest}` : 'team', method);

  const read = check(t(''));
  const managerWrite = check(t(':id', 'PATCH'));
  const graceReadOnly = read.allowed && !managerWrite.allowed && managerWrite.reason === 'grace_readonly';

  return {
    read: read.allowed,
    reason: read.allowed ? null : read.reason,
    role: context.role,
    graceReadOnly,
    stats: allowed(t('stats')),
    exportCsv: allowed(t('export')),
    invite: allowed(t('invite', 'POST')),
    invitations: allowed(t('invitations')),
    permissionTree: allowed(t('permissions')),
    managerPath: managerWrite.allowed,
    ownerPath: allowed(t(':id/role', 'PATCH')),
    suspend: allowed(t(':id/suspend', 'POST')),
    remove: allowed(t(':id', 'DELETE')),
    leave: allowed(t('me/leave', 'POST')),
    assignableRoles: assignableRoles(context.role),
    pinSet: allowed(businessRoute('manager-pin', 'PUT')),
    pinStatus: allowed(businessRoute('manager-pin/status')),
    pinReset: allowed(businessRoute('manager-pin/:memberId', 'DELETE')),
    onDuty: allowed(t('shifts/active')),
    attendance: allowed(t('shifts/history')),
    correct: allowed(t('shifts/:shiftId', 'PATCH')),
    clock: clockAccess(context),
  };
}

/** The shell's clock control (team-brief §6.1): any member with `team` on. */
export function clockAccess(context: BusinessContext): ClockAccess {
  const ctx = capabilityContext(context);
  const T = ['team'];
  const clockIn = can(ctx, { route: businessRoute('team/shifts/clock-in', 'POST'), features: T, write: true });
  const mine = can(ctx, { route: businessRoute('team/shifts/mine'), features: T }).allowed;
  // Managers read attendance on the Team page; everyone else sees their last shifts here.
  const attendance = can(ctx, { route: businessRoute('team/shifts/history'), features: T }).allowed;
  return { enabled: clockIn.allowed, history: mine && !attendance };
}
