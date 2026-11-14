import { getEffectivePermissions, getRolePermissions, type UserRole } from '@ocopus/domain/browser';
import { zonedDayStart } from '../format/date';

/**
 * Pure team helpers (team-brief §5.3, §6, §11): the permission save payload,
 * durations in the brief's words, and business-timezone day and week bounds.
 */

/** What `PATCH …/permissions` (owners) or `PATCH …/:id` (managers) receives. */
export type PermissionsSavePayload =
  { readonly resetToRoleDefaults: true } | { readonly permissions: readonly string[] };

/**
 * TEAM-FR-24: the set equal to the role defaults is a reset; a non-empty
 * subset is that list; nothing on is refused (`null`) — the UI says "Suspend
 * them instead". Never `[]`, which the API stores as "role defaults".
 */
export function permissionsSavePayload(
  selected: readonly string[],
  role: string,
): PermissionsSavePayload | null {
  const defaults = getRolePermissions(role as UserRole);
  const chosen = [...new Set(selected)].filter((p) => defaults.includes(p));
  if (chosen.length === 0) return null;
  if (chosen.length === defaults.length) return { resetToRoleDefaults: true };
  return { permissions: chosen };
}

/** A member's effective permissions from the stored list (`[]` = defaults). */
export function memberEffectivePermissions(
  role: string,
  stored: readonly string[] | null | undefined,
): string[] {
  return getEffectivePermissions(role, stored ?? []);
}

/** "8 h 32", "45 m", "0 m" (team-brief §12: never decimals). */
export function formatDuration(minutes: number | null | undefined): string {
  const m = Math.max(0, Math.round(minutes ?? 0));
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (h === 0) return `${rest} m`;
  return `${h} h ${String(rest).padStart(2, '0')}`;
}

/** Whole minutes between two instants (for a running clock). */
export function minutesBetween(from: string | Date, to: string | Date | number): number {
  const a = new Date(from).getTime();
  const b = typeof to === 'number' ? to : new Date(to).getTime();
  return Math.max(0, Math.floor((b - a) / 60000));
}

const KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `YYYY-MM-DD` plus `delta` days, with no timezone involved. */
export function shiftDayKey(key: string, delta: number): string {
  const m = KEY.exec(key);
  if (!m) throw new RangeError(`Invalid date key: ${key}`);
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + delta));
  return d.toISOString().slice(0, 10);
}

/** The Monday of the week `key` falls in (ISO weeks; team-brief §7.1). */
export function weekStartKey(key: string): string {
  const m = KEY.exec(key);
  if (!m) throw new RangeError(`Invalid date key: ${key}`);
  const day = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
  return shiftDayKey(key, -((day + 6) % 7));
}

/** The seven date keys of the week starting at `monday`. */
export function weekKeys(monday: string): string[] {
  return Array.from({ length: 7 }, (_, i) => shiftDayKey(monday, i));
}

/**
 * `[from, to)` instants for business days `fromKey` to `toKey` inclusive, in
 * the business timezone (BE-TEAM-14 history filter).
 */
export function zonedDayRange(
  fromKey: string,
  toKey: string,
  timeZone: string,
): { from: string; to: string } {
  return {
    from: zonedDayStart(fromKey, timeZone),
    to: zonedDayStart(shiftDayKey(toKey, 1), timeZone),
  };
}

/** Days remaining until an instant, rounded up ("Expires in 5 days"). */
export function daysUntil(instant: string | Date, now: number = Date.now()): number {
  return Math.ceil((new Date(instant).getTime() - now) / 86_400_000);
}

/**
 * CQ-11 (R-5): the launch checklist's manager-PIN row. Only once there are
 * STAFF members (they are the ones who need an approval): `ready` when an
 * owner or manager can approve at the till now (a PIN that isn't locked),
 * else `missing`, with `canSetOwn` when the person looking may hold a PIN
 * and has none, so they can set it right there.
 */
export type ManagerPinCheck =
  { readonly state: 'ready' } | { readonly state: 'missing'; readonly canSetOwn: boolean };

export function managerPinCheck(input: {
  readonly staffCount: number;
  readonly approvers: readonly { readonly locked: boolean }[];
  readonly own: { readonly set: boolean; readonly allowed: boolean } | null;
}): ManagerPinCheck | null {
  if (input.staffCount <= 0) return null;
  if (input.approvers.some((a) => !a.locked)) return { state: 'ready' };
  return { state: 'missing', canSetOwn: !!input.own && input.own.allowed && !input.own.set };
}
