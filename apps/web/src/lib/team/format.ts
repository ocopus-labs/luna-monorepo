import {
  dateKey,
  formatDayKey,
  formatTime,
  formatDateKey,
  formatDuration,
} from '@ocopus/client-core';
import { TEAM_STATUS_META, USER_ROLES } from '@ocopus/domain/browser';
import type { BadgeTone } from '@ocopus/ui';

/** Role display names in the team's words (team-brief §12). Raw keys never show. */
const ROLE_LABELS: Record<string, string> = {
  [USER_ROLES.SUPER_ADMIN]: 'Platform admin',
  [USER_ROLES.FRANCHISE_OWNER]: 'Franchise owner',
  [USER_ROLES.RESTAURANT_OWNER]: 'Owner',
  [USER_ROLES.MANAGER]: 'Manager',
  [USER_ROLES.STAFF]: 'Staff',
  [USER_ROLES.ACCOUNTANT]: 'Accountant',
};

export const roleLabel = (role: string): string => ROLE_LABELS[role] ?? 'Member';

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
  return { label: meta.label, dot };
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
  `Joined ${formatDateKey(dateKey(instant, { timeZone }))}`;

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
  name?.trim() || email?.split('@')[0] || 'Unnamed member';

/** "2 days ago", "today" — for "Invited 2 days ago by Asha". */
export function daysAgo(instant: string, now = Date.now()): string {
  const days = Math.floor((now - Date.parse(instant)) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}
