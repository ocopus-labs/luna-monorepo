import { ApiError, toPresentedError } from '@ocopus/client-core';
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
        return 'This person already has a higher franchise role here; they don’t need a separate role.';
      case 'TEAM_ALREADY_MEMBER':
        return 'Already on the team.';
      case 'TEAM_INVITATION_EXISTS':
        return 'Already invited. Resend the invitation from Pending invites.';
      case 'PLAN_LIMIT_REACHED':
        return typeof details.limit === 'number'
          ? `Team member limit reached (${details.current ?? details.limit}/${details.limit}).`
          : 'Team member limit reached.';
      case 'TEAM_ROLE_ESCALATION':
        return options.role
          ? `You can’t assign the ${roleLabel(options.role)} role.`
          : 'You can’t assign that role.';
      case 'TEAM_PERMISSION_ESCALATION': {
        const raw = details.permissions;
        const keys = Array.isArray(raw) ? (raw as string[]) : [];
        const label = options.permissionLabel ?? ((k: string) => k);
        return keys.length
          ? `You can’t grant: ${keys.map(label).join(', ')}.`
          : 'You can’t grant access you don’t have yourself.';
      }
      case 'TEAM_SELF_EDIT':
        return 'You can’t change your own role or access.';
      case 'TEAM_TARGET_SENIOR':
        return 'They rank above you here.';
      case 'TEAM_OWNER_REQUIRED':
        return 'Only an owner can change a manager.';
      case 'TEAM_OWNER_FIXED':
        return 'An owner has every permission. Change their role to narrow it.';
      case 'LAST_OWNER':
        return 'Add another owner first.';
      case 'TEAM_NO_MEMBERSHIP':
        return 'Your access here comes from the franchise, so there’s no membership for that.';
      case 'SHIFT_ALREADY_OPEN':
        return 'You’re already clocked in.';
      case 'NO_OPEN_SHIFT':
        return 'You’re not clocked in.';
      case 'CLOCK_SELF_CORRECTION':
        return 'Ask another manager or an owner to correct your own entry.';
      case 'CLOCK_CORRECTION_INVALID':
        return 'The entry must end after it starts, not in the future, and last at most 24 hours.';
      case 'CLOCK_SHIFT_OPEN':
        return 'This shift is still open: give a clock-out time.';
      case 'MANAGER_PIN_WEAK':
        return 'Choose a less predictable PIN.';
      case 'MANAGER_PIN_INVALID':
        return 'That isn’t your current PIN.';
      case 'MANAGER_PIN_LOCKED':
        return 'Too many wrong PINs. Try again in 15 minutes, or ask an owner to reset it.';
      case 'SHIFT_MEMBER_INVALID':
        return 'That person isn’t an active member of the team any more.';
      case 'SHIFT_CONFLICT':
        return 'This overlaps another shift for the same person.';
      case 'SHIFT_ZERO_LENGTH':
        return 'A shift needs a start and an end.';
      case 'SHIFT_BREAK_TOO_LONG':
        return 'The break must be shorter than the shift, and at most 120 minutes.';
      case 'SHIFT_NOT_EDITABLE':
        return 'This shift was cancelled meanwhile.';
      case 'LEAVE_NOT_PENDING': {
        const status = (details as { status?: string }).status;
        return status === 'approved'
          ? 'Already approved.'
          : status === 'rejected'
            ? 'Already rejected.'
            : status === 'cancelled'
              ? 'Withdrawn by the person who asked.'
              : 'This request was already decided.';
      }
      case 'LEAVE_SELF_APPROVAL':
        return 'Ask another manager or an owner to decide your own leave.';
      case 'INVITATION_NOT_PENDING':
        return 'This invitation is no longer pending.';
      default:
        break;
    }
  }
  return toPresentedError(failure).message;
}

export const errorCode = (failure: unknown): string | null =>
  failure instanceof ApiError ? (failure.code ?? null) : null;
