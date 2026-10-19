import { ApiError, toPresentedError } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import { roleLabel } from './format';

/**
 * Words for every TEAM_* / LAST_OWNER / invitation / clock code (team-brief
 * §5.4, §9): shown inline where the action was taken, never as a bare toast.
 * `permissionLabel` turns a key into "Orders: cancel" so keys never show.
 */
export function teamErrorMessage(
  failure: unknown,
  options: { role?: string; permissionLabel?: (key: string) => string } = {},
): string {
  if (failure instanceof ApiError) {
    const details = (failure.details ?? {}) as {
      current?: number;
      limit?: number;
      permissions?: unknown;
    };
    switch (failure.code) {
      case 'TEAM_FRANCHISE_OUTRANKS':
        return m.team_err_franchise_outranks();
      case 'TEAM_ALREADY_MEMBER':
        return m.team_err_already_member();
      case 'TEAM_INVITATION_EXISTS':
        return m.team_err_invitation_exists();
      case 'PLAN_LIMIT_REACHED':
        return typeof details.limit === 'number'
          ? m.team_err_limit_count({
              current: String(details.current ?? details.limit),
              limit: String(details.limit),
            })
          : m.team_err_limit();
      case 'TEAM_ROLE_ESCALATION':
        return options.role
          ? m.team_err_role_escalation_named({ role: roleLabel(options.role) })
          : m.team_err_role_escalation();
      case 'TEAM_PERMISSION_ESCALATION': {
        const raw = details.permissions;
        const keys = Array.isArray(raw) ? (raw as string[]) : [];
        const label = options.permissionLabel ?? ((k: string) => k);
        return keys.length
          ? m.team_err_permission_escalation_named({ permissions: keys.map(label).join(', ') })
          : m.team_err_permission_escalation();
      }
      case 'TEAM_SELF_EDIT':
        return m.team_err_self_edit();
      case 'TEAM_TARGET_SENIOR':
        return m.team_err_target_senior();
      case 'TEAM_OWNER_REQUIRED':
        return m.team_err_owner_required();
      case 'TEAM_OWNER_FIXED':
        return m.team_err_owner_fixed();
      case 'LAST_OWNER':
        return m.team_err_last_owner();
      case 'TEAM_NO_MEMBERSHIP':
        return m.team_err_no_membership();
      case 'SHIFT_ALREADY_OPEN':
        return m.team_err_shift_already_open();
      case 'NO_OPEN_SHIFT':
        return m.team_err_no_open_shift();
      case 'CLOCK_SELF_CORRECTION':
        return m.team_err_clock_self_correction();
      case 'CLOCK_CORRECTION_INVALID':
        return m.team_err_clock_correction_invalid();
      case 'CLOCK_SHIFT_OPEN':
        return m.team_err_clock_shift_open();
      case 'MANAGER_PIN_WEAK':
        return m.team_err_pin_weak();
      case 'MANAGER_PIN_INVALID':
        return m.team_err_pin_invalid();
      case 'MANAGER_PIN_LOCKED':
        return m.team_err_pin_locked();
      case 'SHIFT_MEMBER_INVALID':
        return m.team_err_shift_member_invalid();
      case 'SHIFT_CONFLICT':
        return m.team_err_shift_conflict();
      case 'SHIFT_ZERO_LENGTH':
        return m.team_err_shift_zero_length();
      case 'SHIFT_BREAK_TOO_LONG':
        return m.team_err_shift_break_too_long();
      case 'SHIFT_NOT_EDITABLE':
        return m.team_err_shift_not_editable();
      case 'LEAVE_NOT_PENDING': {
        const status = (details as { status?: string }).status;
        return status === 'approved'
          ? m.team_err_leave_approved()
          : status === 'rejected'
            ? m.team_err_leave_rejected()
            : status === 'cancelled'
              ? m.team_err_leave_withdrawn()
              : m.team_err_leave_decided();
      }
      case 'LEAVE_SELF_APPROVAL':
        return m.team_err_leave_self_approval();
      case 'INVITATION_NOT_PENDING':
        return m.team_err_invitation_not_pending();
      default:
        break;
    }
  }
  return toPresentedError(failure).message;
}

export const errorCode = (failure: unknown): string | null =>
  failure instanceof ApiError ? (failure.code ?? null) : null;
