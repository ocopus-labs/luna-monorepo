import { BULK_SHIFT_MAX } from '@ocopus/domain/browser';
import { shiftDayKey } from '../team/logic';
import type { LeaveRequest, RosterEntry, RosterShift, ShiftInput, ShiftTemplate } from './api';

/**
 * Pure rota helpers (team-brief §7): shift lengths and labels, the week's
 * scheduled hours, copy-previous-week and apply-template payloads. Date keys
 * and `HH:mm` wall times only; no `Date` arithmetic in a browser timezone.
 */

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY = 1440;

/** Minutes past midnight for `HH:mm`, or null. */
export function wallMinutes(hhmm: string): number | null {
  const m = HHMM.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** An end at or before the start ends the next day (Q25: start = end is no shift at all). */
export function isOvernight(start: string, end: string): boolean {
  const s = wallMinutes(start);
  const e = wallMinutes(end);
  return s !== null && e !== null && e < s;
}

/** Length in minutes, overnight aware; null when unreadable or zero (start = end). */
export function shiftLength(start: string, end: string): number | null {
  const s = wallMinutes(start);
  const e = wallMinutes(end);
  if (s === null || e === null || s === e) return null;
  return e > s ? e - s : e + DAY - s;
}

/** Scheduled minutes after the break (display arithmetic, never pay). */
export function scheduledMinutes(shift: Pick<RosterShift, 'startTime' | 'endTime' | 'breakMinutes'>): number {
  const length = shiftLength(shift.startTime, shift.endTime) ?? 0;
  return Math.max(0, length - (shift.breakMinutes ?? 0));
}

/** "09" for 09:00, "09:30" otherwise: the chip's compact time. */
function compact(hhmm: string): string {
  return hhmm.endsWith(':00') ? hhmm.slice(0, 2) : hhmm;
}

/** "09–17", "22–02", "09:30–17:45" (team-brief §7.1). */
export function shiftTimesShort(start: string, end: string): string {
  return `${compact(start)}–${compact(end)}`;
}

/** "09:00–17:00", the full form for tooltips and screen readers. */
export function shiftTimesLong(start: string, end: string): string {
  return `${start}–${end}`;
}

/** Scheduled minutes per member over the shifts given (the row's "40 h"). */
export function scheduledByMember(roster: readonly RosterEntry[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const entry of roster) {
    out.set(entry.businessUserId, entry.shifts.reduce((sum, s) => sum + scheduledMinutes(s), 0));
  }
  return out;
}

/** Whole days between two date keys (`b - a`). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** Leave length in days, inclusive ("Sat 11 – Sun 12 Oct · 2 days"). */
export function leaveDayCount(leave: Pick<LeaveRequest, 'startDate' | 'endDate'>): number {
  return daysBetween(leave.startDate, leave.endDate) + 1;
}

/** Whether a leave request covers business day `key`. */
export function leaveCovers(leave: Pick<LeaveRequest, 'startDate' | 'endDate'>, key: string): boolean {
  return leave.startDate <= key && key <= leave.endDate;
}

export interface BulkPlan {
  readonly shifts: ShiftInput[];
  /** Shifts left out because their member isn't active any more. */
  readonly skipped: number;
}

/**
 * Copy previous week (team-brief §7.4): every shift in `source` moved by the
 * gap between the weeks, for members still active. The template and break
 * come along; notes don't (they were about that day). Capped at 200.
 */
export function copyWeekPayload(
  source: readonly RosterEntry[],
  fromMonday: string,
  toMonday: string,
  activeMemberIds: ReadonlySet<string>,
): BulkPlan {
  const delta = daysBetween(fromMonday, toMonday);
  const shifts: ShiftInput[] = [];
  let skipped = 0;
  for (const entry of source) {
    for (const s of entry.shifts) {
      if (s.status === 'cancelled') continue;
      if (!activeMemberIds.has(entry.businessUserId)) {
        skipped++;
        continue;
      }
      shifts.push({
        businessUserId: entry.businessUserId,
        date: shiftDayKey(s.date, delta),
        startTime: s.startTime,
        endTime: s.endTime,
        ...(s.breakMinutes ? { breakMinutes: s.breakMinutes } : {}),
        ...(s.templateId ? { templateId: s.templateId } : {}),
      });
    }
  }
  return { shifts: shifts.slice(0, BULK_SHIFT_MAX), skipped };
}

/** Apply template (§7.4): one shift per member × day, in member then day order. */
export function applyTemplatePayload(
  template: Pick<ShiftTemplate, 'id' | 'startTime' | 'endTime' | 'breakMinutes'>,
  memberIds: readonly string[],
  dateKeys: readonly string[],
): ShiftInput[] {
  const out: ShiftInput[] = [];
  for (const businessUserId of memberIds) {
    for (const date of dateKeys) {
      out.push({
        businessUserId,
        date,
        templateId: template.id,
        startTime: template.startTime,
        endTime: template.endTime,
        ...(template.breakMinutes ? { breakMinutes: template.breakMinutes } : {}),
      });
    }
  }
  return out;
}

/**
 * Whether a rostered start has passed in the business's wall time
 * (`nowWall` = minutes past midnight today there): drives "Not in".
 */
export function startHasPassed(startTime: string, nowWall: number): boolean {
  const s = wallMinutes(startTime);
  return s !== null && nowWall >= s;
}
