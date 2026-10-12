import {
  fetchLeaveRequests,
  fetchRoster,
  fetchShiftTemplates,
  formatDateKey,
  formatDayKey,
  formatTime,
  scheduleKeys,
  shiftDayKey,
  wallMinutes,
  type LeaveFilters,
  type LeaveRequest,
  type RosterRange,
  type ShiftConflict,
} from '@ocopus/client-core';
import { LEAVE_STATUS_META, templateTone, type ShiftTemplateTone } from '@ocopus/domain/browser';
import type { QueryClient } from '@tanstack/svelte-query';
import type { TeamWorkspace } from './workspace';

/**
 * Rota and leave queries and words (team-brief §7, §8). The week is seven
 * business date keys from its Monday; nothing here reads the browser's zone.
 * No sockets: the rota refetches on focus, and every write refetches the
 * schedule views (and the member sheet's upcoming shifts, which read them).
 */

/**
 * TanStack's tracked results only notify on properties the component has
 * already read. A screen that reads one query's state behind another's
 * (`a.isPending || b.isPending` short-circuits) can then miss the second
 * query's result for good, so the rota's queries notify on every change.
 */
const NOTIFY_ALL = { notifyOnChangeProps: 'all' as const };

export const weekRange = (monday: string): RosterRange => ({
  startDate: monday,
  endDate: shiftDayKey(monday, 6),
});

/**
 * Today and the next 41 days (the API's widest range): the member sheet's
 * "Upcoming shifts" and the remove dialog's count read this one query.
 */
export const upcomingRange = (today: string): RosterRange => ({
  startDate: today,
  endDate: shiftDayKey(today, 41),
});

export function rosterQuery(w: TeamWorkspace, range: RosterRange, enabled = true) {
  return {
    queryKey: scheduleKeys.roster(w.page.businessId, range),
    queryFn: () => fetchRoster(w.client, w.page.businessId, range),
    refetchOnWindowFocus: true,
    ...NOTIFY_ALL,
    enabled: w.page.access.schedule.rota && enabled,
  };
}

export function templatesQuery(w: TeamWorkspace, enabled = true) {
  return {
    queryKey: scheduleKeys.templates(w.page.businessId),
    queryFn: () => fetchShiftTemplates(w.client, w.page.businessId),
    staleTime: 60_000,
    ...NOTIFY_ALL,
    enabled: w.page.access.schedule.templates && enabled,
  };
}

export function leaveQuery(w: TeamWorkspace, filters: LeaveFilters, enabled = true) {
  return {
    queryKey: scheduleKeys.leave(w.page.businessId, filters),
    queryFn: () => fetchLeaveRequests(w.client, w.page.businessId, filters),
    refetchOnWindowFocus: true,
    ...NOTIFY_ALL,
    enabled: w.page.access.schedule.leave && enabled,
  };
}

/** After any rota or leave write. */
export async function refreshSchedule(queryClient: QueryClient, businessId: string): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: scheduleKeys.all(businessId) });
}

/** "12 – 18 Oct 2026", "29 Sep – 5 Oct 2026", "29 Dec 2026 – 4 Jan 2027". */
export function weekRangeLabel(monday: string): string {
  const sunday = shiftDayKey(monday, 6);
  const [d1, m1, y1] = formatDateKey(monday).split(' ');
  const end = formatDateKey(sunday);
  const [, m2, y2] = end.split(' ');
  if (y1 !== y2) return `${formatDateKey(monday)} – ${end}`;
  if (m1 !== m2) return `${d1} ${m1} – ${end}`;
  return `${d1} – ${end}`;
}

/** "Mon" and "12" for a day column header. */
export function dayHeader(key: string): { weekday: string; day: string; month: string } {
  const [weekday = '', day = '', month = ''] = formatDayKey(key).split(' ');
  return { weekday, day, month };
}

/** Minutes past midnight now, in the business's wall time. */
export const wallNow = (timeZone: string, now = Date.now()): number =>
  wallMinutes(formatTime(now, { timeZone })) ?? 0;

/** "8 h", "7 h 30", "45 m": scheduled hours under a name (never decimals). */
export function hoursLabel(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (h === 0) return `${rest} m`;
  return rest === 0 ? `${h} h` : `${h} h ${String(rest).padStart(2, '0')}`;
}

// Literal classes so Tailwind sees them; the chart tokens carry their dark values.
const TONE_BAR: Record<ShiftTemplateTone, string> = {
  'chart-1': 'bg-chart-1',
  'chart-2': 'bg-chart-2',
  'chart-3': 'bg-chart-3',
  'chart-4': 'bg-chart-4',
  'chart-5': 'bg-chart-5',
  'chart-6': 'bg-chart-6',
};

/** The 3 px bar / swatch class for a template colour (D14); none → a quiet border tone. */
export const toneBar = (color: string | null | undefined): string => {
  const tone = templateTone(color);
  return tone ? TONE_BAR[tone] : 'bg-muted-foreground/35';
};

export const TONE_NAMES: Record<ShiftTemplateTone, string> = {
  'chart-1': 'Teal',
  'chart-2': 'Amber',
  'chart-3': 'Blue',
  'chart-4': 'Pink',
  'chart-5': 'Green',
  'chart-6': 'Coral',
};

export interface LeaveMeta {
  readonly label: string;
  /** Text colour class for the status word. */
  readonly text: string;
  readonly dot: string;
}

export function leaveMeta(status: string): LeaveMeta {
  const meta =
    LEAVE_STATUS_META[status as keyof typeof LEAVE_STATUS_META] ?? LEAVE_STATUS_META.pending;
  if (meta.tone === 'warning')
    return { label: meta.label, text: 'text-warning-soft-foreground', dot: 'bg-warning' };
  if (meta.tone === 'success')
    return { label: meta.label, text: 'text-success-soft-foreground', dot: 'bg-success' };
  return { label: meta.label, text: 'text-muted-foreground', dot: 'bg-muted-foreground/50' };
}

/** "Sat 11 – Sun 12 Oct", or "Sat 11 Oct" for one day. */
export function leaveSpanLabel(leave: Pick<LeaveRequest, 'startDate' | 'endDate'>): string {
  if (leave.startDate === leave.endDate) return formatDayKey(leave.startDate);
  const a = formatDayKey(leave.startDate).split(' ');
  const b = formatDayKey(leave.endDate);
  return a[2] === b.split(' ')[2] ? `${a[0]} ${a[1]} – ${b}` : `${a.join(' ')} – ${b}`;
}

/** "Tue 13 Oct 22:00–02:00" for a clash. */
export const conflictLabel = (c: ShiftConflict): string =>
  `${formatDayKey(c.date)} ${c.startTime}–${c.endTime}`;
