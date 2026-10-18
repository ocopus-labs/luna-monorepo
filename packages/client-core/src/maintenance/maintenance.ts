import { m } from '@ocopus/i18n/messages';
import { ApiError } from '@ocopus/contract';
import type { MaintenanceStatus } from '../admin/console';
import { dateKey, formatClockTime, formatDate } from '../format/date';
import { hourIn, jitter } from '../orders/board';
import { safeReturnTo } from '../routing/safe-return-to';

/**
 * Maintenance end to end (public-display-tracking-brief §6, D14–D17): the
 * `/maintenance` page's probe schedule and return path, the redirect every
 * customer surface takes on a 503, and the staff-only planned-maintenance
 * notice. Framework-free so the timing rules are unit-tested.
 */

export const MAINTENANCE_PATH = '/maintenance';
export const MAINTENANCE_FIRST_PROBE_MS = 10_000;
export const MAINTENANCE_MAX_PROBE_MS = 60_000;
export const MAINTENANCE_PROBE_FACTOR = 1.5;
/** The "We're back" countdown before the page returns by itself (D15). */
export const MAINTENANCE_RETURN_DELAY_MS = 3_000;
/** How far ahead the planned-maintenance banner shows (§6.4). */
export const PLANNED_NOTICE_WINDOW_MS = 24 * 60 * 60_000;

/**
 * The wait before probe number `attempt` (0-based): 10 s, then ×1.5 up to a
 * 60 s cap, each ± 20 % so every open tab and TV doesn't re-check in the
 * same second when maintenance ends (D14, G13).
 */
export function maintenanceProbeDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(
    MAINTENANCE_FIRST_PROBE_MS * MAINTENANCE_PROBE_FACTOR ** Math.max(0, attempt),
    MAINTENANCE_MAX_PROBE_MS,
  );
  return jitter(base, random);
}

function pathnameOf(path: string): string {
  return (path.split(/[?#]/, 1)[0] ?? '').replace(/\/+$/, '') || '/';
}

/**
 * Where the page returns to (D15, G12): a same-origin path from `returnTo`,
 * else `/`, never `/dashboard` (a customer would land on staff sign-in; the
 * landing page sends a signed-in staff user on by itself) and never the
 * maintenance page itself.
 */
export function maintenanceReturnPath(value: unknown): string {
  const target = safeReturnTo(value, '/');
  return pathnameOf(target) === MAINTENANCE_PATH ? '/' : target;
}

/** `/maintenance?returnTo=<path+query>`, or plain `/maintenance` for `/`. */
export function maintenanceUrl(returnTo: string): string {
  const target = maintenanceReturnPath(returnTo);
  return target === '/'
    ? MAINTENANCE_PATH
    : `${MAINTENANCE_PATH}?${new URLSearchParams({ returnTo: target }).toString()}`;
}

/** A 503 `MAINTENANCE` from any API route (the guard's body). */
export function isMaintenanceError(err: unknown): boolean {
  if (!(err instanceof ApiError) || err.status !== 503) return false;
  if (err.code === 'MAINTENANCE') return true;
  const d = err.details as { maintenance?: unknown } | null | undefined;
  return d?.maintenance === true;
}

/** Maintenance is on and its expected end has passed ("taking a little longer"). */
export function maintenanceOverrun(
  status: Pick<MaintenanceStatus, 'on' | 'until'> | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!status?.on || !status.until) return false;
  const until = new Date(status.until).getTime();
  return Number.isFinite(until) && until < now;
}

export interface PlannedMaintenance {
  readonly startsAt: string;
  readonly until: string | null;
}

/**
 * The staff-only planned-maintenance notice (D17, BE-PUB-11): maintenance
 * is off, a start is set, and it is in the future and at most 24 h away.
 */
export function plannedMaintenance(
  status: Pick<MaintenanceStatus, 'on' | 'until' | 'startsAt'> | null | undefined,
  now: number = Date.now(),
): PlannedMaintenance | null {
  if (!status || status.on || !status.startsAt) return null;
  const starts = new Date(status.startsAt).getTime();
  if (!Number.isFinite(starts) || starts <= now || starts - now > PLANNED_NOTICE_WINDOW_MS) {
    return null;
  }
  const until = status.until ? new Date(status.until) : null;
  return {
    startsAt: new Date(starts).toISOString(),
    until: until && until.getTime() > starts ? until.toISOString() : null,
  };
}

const IST = 'Asia/Kolkata';

/**
 * The planned window as staff read it in the banner (§6.4): "tonight,
 * 2:00–2:30 am IST", "today, 3:00 pm IST", "tomorrow, 10:00–11:00 am IST".
 * "Tonight" is the evening of today, or the small hours after it when it's
 * already evening now.
 */
export function plannedWindowLabel(p: PlannedMaintenance, now: number = Date.now()): string {
  const day = (t: number) => dateKey(t, { timeZone: IST });
  const hour = (t: number) => Number(hourIn(IST, t));
  const start = Date.parse(p.startsAt);
  const today = day(now);
  const tomorrow = day(now + 24 * 60 * 60_000);
  const startDay = day(start);
  const startHour = hour(start);
  let when: string;
  if (startDay === today)
    when = startHour >= 18 ? m.shell_maintenance_tonight() : m.shell_maintenance_today();
  else if (startDay === tomorrow && startHour < 5 && hour(now) >= 17)
    when = m.shell_maintenance_tonight();
  else if (startDay === tomorrow) when = m.shell_maintenance_tomorrow();
  else when = formatDate(start, { timeZone: IST });
  const from = formatClockTime(start, { timeZone: IST });
  if (!p.until) return m.shell_maintenance_from({ when, from });
  const to = formatClockTime(p.until, { timeZone: IST });
  // "2:00–2:30 am": drop the first am/pm when both halves share it.
  const [fromTime, fromPeriod] = from.split(' ');
  const [, toPeriod] = to.split(' ');
  const range = fromPeriod === toPeriod ? `${fromTime}–${to}` : `${from}–${to}`;
  return m.shell_maintenance_range({ when, range });
}
