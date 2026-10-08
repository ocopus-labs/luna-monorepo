import {
  ASSIGNABLE_ROLES,
  getRoleRank,
  isOwnerRole,
  USER_ROLES,
  type AssignableRole,
} from './roles';

/**
 * Team rules shared by the API (`team.service.ts`) and the web app (PRD 11,
 * team-brief §3.2). The service decides with these functions, and the UI
 * offers exactly the actions they allow, so the two can't drift.
 *
 * Ranks: `getRoleRank`, with a target ranked by the higher of their direct
 * role here and the role their franchise membership gives them here.
 */

/** Invitations expire after this many days; a resend restarts the clock (D4). */
export const INVITATION_TTL_DAYS = 7;

/** A clock shift open longer than this is closed automatically (D7, BE-TEAM-15). */
export const CLOCK_AUTO_CLOSE_HOURS = 16;

/** The longest clock shift a manager's correction may produce. */
export const CLOCK_CORRECTION_MAX_HOURS = 24;

/** Free-text caps: suspend reason, clock notes, correction reason, invite message (BE-TEAM-16). */
export const TEAM_TEXT_MAX = 500;

/**
 * `BusinessUser.status` of a removed member (BE-TEAM-11). Not one of the
 * settable `TEAM_MEMBER_STATUSES`: only `DELETE /team/:id` and
 * `POST /team/me/leave` write it. The row keeps history and grants nothing.
 */
export const TEAM_MEMBER_REMOVED = 'removed';

/** Approval PIN length (D15, BE-TEAM-28). Verification still accepts older 7–8 digit PINs. */
export const PIN_LENGTH = { min: 4, max: 6 } as const;
export const PIN_PATTERN = /^\d{4,6}$/;

/**
 * Too predictable for a PIN that approves discounts: one repeated digit
 * (`1111`) or a run up or down (`1234`, `4321`, `0987`).
 */
export function isWeakPin(pin: string): boolean {
  if (!/^\d+$/.test(pin)) return false;
  if (/^(\d)\1+$/.test(pin)) return true;
  const digits = [...pin].map(Number);
  const steps = digits.slice(1).map((d, i) => (d - digits[i] + 10) % 10);
  return steps.every((s) => s === 1) || steps.every((s) => s === 9);
}

export type TeamChange = 'role' | 'status' | 'permissions' | 'remove';

export type TeamRefusal =
  | 'TEAM_SELF_EDIT'
  | 'TEAM_TARGET_SENIOR'
  | 'TEAM_OWNER_REQUIRED'
  | 'TEAM_OWNER_FIXED';

export interface TeamRuleActor {
  readonly userId: string;
  readonly role: string;
}

export interface TeamRuleTarget {
  readonly userId: string;
  readonly role: string;
  /** Their franchise role here, if any (`franchiseRoleForBusiness`). */
  readonly franchiseRole?: string | null;
}

/** The target's rank: the higher of their direct and franchise roles here. */
export function targetRank(target: TeamRuleTarget): number {
  return Math.max(
    getRoleRank(target.role),
    target.franchiseRole ? getRoleRank(target.franchiseRole) : 0,
  );
}

const MANAGER_RANK = getRoleRank(USER_ROLES.MANAGER);

/**
 * Why `actor` may not make `change` to `target`, or null when they may.
 *
 *  - Nobody edits their own role, status or permissions (removing yourself is
 *    the "leave" route, which allows it; the last-owner rule still applies).
 *  - Nobody acts on a member senior to themselves.
 *  - Only owners act on a MANAGER or above.
 *  - An owner's permissions can't be narrowed: owners hold everything, so
 *    their access changes by changing their role.
 *
 * The last-active-owner rule needs a count and is checked separately.
 */
export function manageRefusal(
  actor: TeamRuleActor,
  target: TeamRuleTarget,
  change: TeamChange,
): TeamRefusal | null {
  if (target.userId === actor.userId && change !== 'remove') return 'TEAM_SELF_EDIT';
  const rank = targetRank(target);
  if (rank > getRoleRank(actor.role)) return 'TEAM_TARGET_SENIOR';
  if (rank >= MANAGER_RANK && !isOwnerRole(actor.role)) return 'TEAM_OWNER_REQUIRED';
  if (change === 'permissions' && isOwnerRole(target.role)) return 'TEAM_OWNER_FIXED';
  return null;
}

/**
 * The roles `actorRole` may hand out (BE-TEAM-05, Q24): owners any assignable
 * role; everyone else only `staff` (a manager can't create an accountant,
 * who would see revenue, or another manager they couldn't manage).
 */
export function assignableRoles(actorRole: string): AssignableRole[] {
  if (isOwnerRole(actorRole)) return [...ASSIGNABLE_ROLES];
  if (getRoleRank(actorRole) >= MANAGER_RANK) return ['staff'];
  return [];
}

export function canAssignRole(actorRole: string, role: string): boolean {
  return (assignableRoles(actorRole) as string[]).includes(role);
}

/** Whether `target` is the business's only active owner. */
export function isLastActiveOwner(
  target: { readonly role: string; readonly status: string },
  activeOwnerCount: number,
): boolean {
  return isOwnerRole(target.role) && target.status === 'active' && activeOwnerCount <= 1;
}

/** Status, invitation and clock labels in the UI's words (team-brief §12). */
export const TEAM_STATUS_META = {
  active: { label: 'Active', tone: 'success' },
  suspended: { label: 'Suspended', tone: 'warning' },
  inactive: { label: 'Inactive', tone: 'muted' },
  removed: { label: 'Removed', tone: 'muted' },
} as const;

export const INVITE_STATUS_META = {
  pending: { label: 'Pending invite', tone: 'primary' },
  accepted: { label: 'Accepted', tone: 'success' },
  expired: { label: 'Expired', tone: 'muted' },
  cancelled: { label: 'Cancelled', tone: 'muted' },
} as const;

/** The one-line description of each assignable role, as the invite dialog shows it. */
export const ROLE_DESCRIPTIONS: Readonly<Record<AssignableRole, string>> = {
  manager: 'Runs the floor: orders, refunds within limits, the rota and the staff team.',
  staff: 'Takes orders, runs the till and tables, and clocks in and out.',
  accountant: 'Reads the books: payments, invoices, expenses and reports. Can issue refunds and see revenue.',
};

// ── Rota and leave (team-brief §7, §8; PRD 11 phase C) ────────────────────

/** Longest break a shift or template may carry (BE-TEAM-21). */
export const SHIFT_BREAK_MAX = 120;

/** Most shifts one bulk request may carry (BE-TEAM-22). */
export const BULK_SHIFT_MAX = 200;

/** Widest roster range the API serves, in days (BE-TEAM-24). */
export const SCHEDULE_RANGE_MAX_DAYS = 42;

/** Leave types the request sheet suggests; the field stays free text (≤ 50). */
export const LEAVE_TYPE_SUGGESTIONS = ['Annual', 'Sick', 'Unpaid', 'Personal'] as const;

/** Leave status in the UI's words (team-brief §8, §12). */
export const LEAVE_STATUS_META = {
  pending: { label: 'Pending', tone: 'warning' },
  approved: { label: 'Approved', tone: 'success' },
  rejected: { label: 'Rejected', tone: 'muted' },
  cancelled: { label: 'Withdrawn', tone: 'muted' },
} as const;

/**
 * Template colours (D14): six categorical swatches from the shared chart set,
 * which carries its own dark values. Stored on the template as `chart-N`;
 * the UI draws a 3 px bar in it, never a filled chip.
 */
export const SHIFT_TEMPLATE_TONES = [
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
  'chart-6',
] as const;
export type ShiftTemplateTone = (typeof SHIFT_TEMPLATE_TONES)[number];

/** A stored template colour as one of the six tones, or null for none / unknown. */
export function templateTone(color: string | null | undefined): ShiftTemplateTone | null {
  return (SHIFT_TEMPLATE_TONES as readonly string[]).includes(color ?? '')
    ? (color as ShiftTemplateTone)
    : null;
}
