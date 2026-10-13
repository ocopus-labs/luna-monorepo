import type { BusinessContext } from '@ocopus/client-core';
import {
  assignableRoles,
  uiCapabilities,
  type CapabilityResult,
  type UiCapabilitySet,
} from '@ocopus/domain/browser';
import type { ClockAccess, ScheduleAccess, TeamAccess } from '$lib/team/access';

/**
 * What the caller may do in Team (PRD 11 §2, team-brief §3.1), read from the
 * caller's evaluated capability set (`team.*`). A control renders only when
 * its route allows the caller; the target-aware rules (who may change whom)
 * are `@ocopus/domain` team rules applied per row in the browser.
 */
export function teamAccess(context: BusinessContext, set: UiCapabilitySet): TeamAccess {
  const caps = uiCapabilities(set);
  const allowed = caps.allowed;

  const read = caps.result('team.list');
  const managerWrite = caps.result('team.edit');
  const graceReadOnly =
    read.allowed && !managerWrite.allowed && managerWrite.reason === 'grace_readonly';

  return {
    read: read.allowed,
    reason: read.allowed ? null : read.reason,
    role: context.role,
    graceReadOnly,
    stats: allowed('team.stats'),
    exportCsv: allowed('team.export'),
    invite: allowed('team.invite'),
    invitations: allowed('team.invitations'),
    permissionTree: allowed('team.permissions'),
    managerPath: managerWrite.allowed,
    ownerPath: allowed('team.role'),
    suspend: allowed('team.suspend'),
    remove: allowed('team.remove'),
    leave: allowed('team.leave'),
    assignableRoles: assignableRoles(context.role),
    pinSet: allowed('team.pin.set'),
    pinStatus: allowed('team.pin.status'),
    pinReset: allowed('team.pin.reset'),
    onDuty: allowed('team.shifts.active'),
    attendance: allowed('team.shifts.history'),
    correct: allowed('team.shifts.correct'),
    clock: clockAccess(set),
    schedule: scheduleAccess(set),
  };
}

/**
 * Rota and leave (team-brief §3.1): the schedule routes carry `scheduling`
 * themselves, and the surface also needs `team`. ACCOUNTANT is refused by the
 * routes' roles (no tab, forbidden by URL, no request).
 */
export function scheduleAccess(set: UiCapabilitySet): ScheduleAccess {
  const caps = uiCapabilities(set);
  const rota = caps.result('schedule.rota');
  const leave = caps.result('schedule.leave');
  const write = caps.result('schedule.shifts.create');
  const fileLeave = caps.result('schedule.leave.create');
  const inGrace = (r: CapabilityResult) => !r.allowed && r.reason === 'grace_readonly';
  return {
    rota: rota.allowed,
    rotaReason: rota.allowed ? null : rota.reason,
    manage: write.allowed,
    templates: caps.allowed('schedule.templates'),
    manageTemplates: caps.allowed('schedule.templates.create'),
    leave: leave.allowed,
    leaveReason: leave.allowed ? null : leave.reason,
    requestLeave: fileLeave.allowed,
    decideLeave: caps.allowed('schedule.leave.decide'),
    graceReadOnly: (rota.allowed || leave.allowed) && (inGrace(write) || inGrace(fileLeave)),
  };
}

/** The shell's clock control (team-brief §6.1): any member with `team` on. */
export function clockAccess(set: UiCapabilitySet): ClockAccess {
  const caps = uiCapabilities(set);
  // Managers read attendance on the Team page; everyone else sees their last shifts here.
  return {
    enabled: caps.allowed('team.clock.in'),
    history: caps.allowed('team.clock.mine') && !caps.allowed('team.shifts.history'),
  };
}
