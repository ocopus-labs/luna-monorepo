import type { BusinessContext } from '@ocopus/client-core';
import type { AssignableRole, CapabilityReason } from '@ocopus/domain/browser';
import { tenantBase } from '$lib/tenant/paths';

/** The shell clock's gate, from `$lib/server/team-access`. */
export interface ClockAccess {
  readonly enabled: boolean;
  /** The popover's "Your last 5 shifts" (members without the Attendance tab). */
  readonly history: boolean;
}

/** What the caller may do in Team (PRD 11 §2), as plain flags from the server. */
/**
 * Rota and leave (team-brief §3.1, phase C), gated on `scheduling` as well as
 * `team`. `reason` explains a closed tab: `feature_disabled` renders the
 * feature state, `role` (ACCOUNTANT) the forbidden state; neither requests.
 */
export interface ScheduleAccess {
  readonly rota: boolean;
  readonly rotaReason: CapabilityReason | null;
  /** Add / edit / move / cancel shifts, bulk, conflicts (MANAGER+). */
  readonly manage: boolean;
  readonly templates: boolean;
  readonly manageTemplates: boolean;
  readonly leave: boolean;
  readonly leaveReason: CapabilityReason | null;
  readonly requestLeave: boolean;
  /** See everyone's leave and approve / reject (MANAGER+). */
  readonly decideLeave: boolean;
  /** `scheduling` is in grace: writes visible but disabled. */
  readonly graceReadOnly: boolean;
}

export interface TeamAccess {
  readonly read: boolean;
  readonly reason: CapabilityReason | null;
  readonly role: string;
  /** Feature grace: writes visible but disabled (clock in/out stay open). */
  readonly graceReadOnly: boolean;
  readonly stats: boolean;
  readonly exportCsv: boolean;
  readonly invite: boolean;
  readonly invitations: boolean;
  readonly permissionTree: boolean;
  /** `PATCH team/:id` (managers' path for staff and accountant rows). */
  readonly managerPath: boolean;
  /** The owner routes (role, permissions, suspend, reactivate). */
  readonly ownerPath: boolean;
  readonly suspend: boolean;
  readonly remove: boolean;
  readonly leave: boolean;
  readonly assignableRoles: readonly AssignableRole[];
  readonly pinSet: boolean;
  readonly pinStatus: boolean;
  readonly pinReset: boolean;
  readonly onDuty: boolean;
  readonly attendance: boolean;
  readonly correct: boolean;
  readonly clock: ClockAccess;
  readonly schedule: ScheduleAccess;
}

export interface TeamPage {
  readonly businessId: string;
  readonly businessName: string;
  readonly businessType: string;
  /** `/{type}/{slug}` */
  readonly tenant: string;
  readonly timezone: string;
  readonly userId: string;
  readonly access: TeamAccess;
}

export function teamPage(data: {
  outcome: string;
  context?: BusinessContext;
  team?: TeamAccess | null;
  user?: { id: string };
}): TeamPage | null {
  if (data.outcome !== 'ok' || !data.context || !data.team || !data.user) return null;
  const b = data.context.business;
  return {
    businessId: b.id,
    businessName: b.name,
    businessType: b.type,
    tenant: tenantBase(b.type, b.slug),
    timezone: b.timezone,
    userId: data.user.id,
    access: data.team,
  };
}
