import {
  dateKey,
  formatDayKey,
  formatTime,
  formatDateKey,
  formatDuration,
} from '@ocopus/client-core';
import { TEAM_STATUS_META, USER_ROLES, isOwnerRole } from '@ocopus/domain/browser';
import type { BadgeTone } from '@ocopus/ui';
import { m } from '@ocopus/i18n/messages';

/**
 * "Custom access" beside a member or invite with a hand-picked permission
 * list. Never for an owner: an owner has every permission whatever the row
 * stores, and "Custom access" read as "did I lose access?" (CQ-17a, A-19).
 */
export function hasCustomAccess(row: {
  readonly role: string;
  readonly permissions?: readonly string[] | null;
}): boolean {
  return !isOwnerRole(row.role) && (row.permissions?.length ?? 0) > 0;
}

/** Role display names in the team's words (team-brief §12). Raw keys never show. */
const ROLE_LABELS: Record<string, () => string> = {
  [USER_ROLES.SUPER_ADMIN]: m.team_role_platform_admin,
  [USER_ROLES.FRANCHISE_OWNER]: m.team_role_franchise_owner,
  [USER_ROLES.RESTAURANT_OWNER]: m.team_role_owner,
  [USER_ROLES.MANAGER]: m.shell_role_manager,
  [USER_ROLES.STAFF]: m.shell_role_staff,
  [USER_ROLES.ACCOUNTANT]: m.shell_role_accountant,
};

export const roleLabel = (role: string): string => (ROLE_LABELS[role] ?? m.team_role_member)();

/** The invite dialog's one-line description of an assignable role. */
const ROLE_DESCRIPTIONS: Record<string, () => string> = {
  manager: m.team_role_desc_manager,
  staff: m.team_role_desc_staff,
  accountant: m.team_role_desc_accountant,
};

export const roleDescription = (role: string): string | undefined => ROLE_DESCRIPTIONS[role]?.();

const STATUS_WORDS: Record<string, () => string> = {
  active: m.team_status_active,
  suspended: m.team_status_suspended,
  inactive: m.team_status_inactive,
  removed: m.team_status_removed,
};

export interface StatusMeta {
  readonly label: string;
  /** The dot colour token class. */
  readonly dot: string;
}

/** Status in words with a small dot: Active success, Suspended warning, Inactive muted. */
export function statusMeta(status: string): StatusMeta {
  const meta =
    TEAM_STATUS_META[status as keyof typeof TEAM_STATUS_META] ?? TEAM_STATUS_META.inactive;
  const dot =
    meta.tone === 'success'
      ? 'bg-success'
      : meta.tone === 'warning'
        ? 'bg-warning'
        : 'bg-muted-foreground/50';
  return { label: (STATUS_WORDS[status] ?? STATUS_WORDS.inactive)?.() ?? meta.label, dot };
}

export const inviteTone = (status: string): Exclude<BadgeTone, 'outline'> =>
  status === 'pending' ? 'primary' : 'neutral';

/** `09:05` in the business timezone. */
export const clockTime = (instant: string, timeZone: string): string =>
  formatTime(instant, { timeZone });

/** `Mon 6 Oct` for the business day an instant falls on. */
export const dayLabel = (instant: string, timeZone: string): string =>
  formatDayKey(dateKey(instant, { timeZone }));

/** `Joined 3 Mar 2026`. */
export const joinedLabel = (instant: string, timeZone: string): string =>
  m.team_member_joined({ date: formatDateKey(dateKey(instant, { timeZone })) });

/** `+1` when a shift ends on a later business day than it starts. */
export function nextDayMark(start: string, end: string | null, timeZone: string): string {
  if (!end) return '';
  const a = dateKey(start, { timeZone });
  const b = dateKey(end, { timeZone });
  if (a === b) return '';
  const days = Math.round(
    (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000,
  );
  return days > 0 ? ` +${days}` : '';
}

export { formatDuration };

/** Two-letter initials for the avatar fallback. */
export function initialsOf(name: string | null | undefined, fallback = '?'): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return fallback;
  const first = parts[0]?.[0] ?? '';
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '';
  return (first + last).toUpperCase() || fallback;
}

export const displayName = (name: string | null | undefined, email?: string): string =>
  name?.trim() || email?.split('@')[0] || m.team_member_unnamed();

/** Whole days since an instant (0 = today, 1 = yesterday). */
function daysSince(instant: string, now: number): number {
  return Math.max(0, Math.floor((now - Date.parse(instant)) / 86_400_000));
}

/** "Invited 2 days ago by Asha", "Invited today". */
export function invitedAgo(instant: string, by?: string | null, now = Date.now()): string {
  const count = daysSince(instant, now);
  if (by) {
    if (count === 0) return m.team_invited_today_by({ name: by });
    if (count === 1) return m.team_invited_yesterday_by({ name: by });
    return m.team_invited_days_by({ count, name: by });
  }
  if (count === 0) return m.team_invited_today();
  if (count === 1) return m.team_invited_yesterday();
  return m.team_invited_days({ count });
}

/** "Requested 2 days ago", "Requested today". */
export function requestedAgo(instant: string, now = Date.now()): string {
  const count = daysSince(instant, now);
  if (count === 0) return m.team_requested_today();
  if (count === 1) return m.team_requested_yesterday();
  return m.team_requested_days({ count });
}
