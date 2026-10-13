import { ApiError, unwrap, type Schema } from '@ocopus/contract';
import { BULK_SHIFT_MAX, type LeaveStatus } from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';

/**
 * The rota and leave (PRD 11 §6, team-brief §7, §8, §11). Shifts are business
 * date keys plus `HH:mm` wall times, so nothing here touches a timezone; the
 * caller derives the week from the business's own "today". Reads are
 * uncached on the server, and every write returns the changed row.
 */

export type RosterEntry = Schema<'RosterEntryDto'>;
export type RosterShift = Schema<'ScheduleShiftDto'>;
export type ShiftTemplate = Schema<'ShiftTemplateDto'>;
export type ShiftConflict = Schema<'ShiftConflictDto'>;
export type BulkShiftResult = Schema<'BulkShiftResultDto'>;
export type BulkShiftError = Schema<'BulkShiftErrorDto'>;
export type LeaveRequest = Schema<'LeaveRequestDto'>;
export type ShiftInput = Schema<'CreateShiftDto'>;
export type ShiftPatch = Schema<'UpdateShiftDto'>;
export type TemplateInput = Schema<'CreateShiftTemplateDto'>;
export type LeaveInput = Schema<'CreateLeaveRequestDto'>;

export interface RosterRange {
  /** Inclusive date keys, at most 42 days apart. */
  readonly startDate: string;
  readonly endDate: string;
}

export interface LeaveFilters {
  readonly status?: LeaveStatus;
  /** Overlap window (BE-TEAM-25): leave with any day inside it. */
  readonly startDate?: string;
  readonly endDate?: string;
}

export interface ConflictArgs {
  readonly businessUserId: string;
  readonly date: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly excludeShiftId?: string;
}

/** Query keys under `biz:<id>:schedule…`, released with the business. */
export const scheduleKeys = {
  all: (businessId: string) => ['biz', businessId, 'schedule'] as const,
  roster: (businessId: string, range: RosterRange) =>
    ['biz', businessId, 'schedule', 'roster', range.startDate, range.endDate] as const,
  templates: (businessId: string) => ['biz', businessId, 'schedule', 'templates'] as const,
  leave: (businessId: string, filters: LeaveFilters = {}) =>
    ['biz', businessId, 'schedule', 'leave', filters] as const,
  conflicts: (businessId: string, args: ConflictArgs) =>
    ['biz', businessId, 'schedule', 'conflicts', args] as const,
} as const;

const biz = (businessId: string) => ({ params: { path: { businessId } } });
const byId = (businessId: string, id: string) => ({ params: { path: { businessId, id } } });

// ── Reads ──────────────────────────────────────────────────────────────

export async function fetchRoster(
  client: PolicyClient,
  businessId: string,
  range: RosterRange,
): Promise<RosterEntry[]> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/schedule/roster', {
      params: { path: { businessId }, query: { startDate: range.startDate, endDate: range.endDate } },
    }),
  );
  return res.roster;
}

export async function fetchShiftTemplates(client: PolicyClient, businessId: string): Promise<ShiftTemplate[]> {
  const res = await unwrap(client.api.GET('/api/v1/business/{businessId}/schedule/templates', biz(businessId)));
  return res.templates;
}

export async function checkShiftConflicts(
  client: PolicyClient,
  businessId: string,
  args: ConflictArgs,
): Promise<ShiftConflict[]> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/schedule/conflicts', {
      params: {
        path: { businessId },
        query: {
          businessUserId: args.businessUserId,
          date: args.date,
          startTime: args.startTime,
          endTime: args.endTime,
          ...(args.excludeShiftId ? { excludeShiftId: args.excludeShiftId } : {}),
        },
      },
    }),
  );
  return res.conflicts;
}

export async function fetchLeaveRequests(
  client: PolicyClient,
  businessId: string,
  filters: LeaveFilters = {},
): Promise<LeaveRequest[]> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/schedule/leave-requests', {
      params: {
        path: { businessId },
        query: {
          ...(filters.status ? { status: filters.status } : {}),
          ...(filters.startDate ? { startDate: filters.startDate } : {}),
          ...(filters.endDate ? { endDate: filters.endDate } : {}),
        },
      },
    }),
  );
  return res.leaveRequests;
}

// ── Shifts ─────────────────────────────────────────────────────────────

export async function createShift(
  client: PolicyClient,
  businessId: string,
  input: ShiftInput,
): Promise<RosterShift> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/schedule/shifts', { ...biz(businessId), body: input }),
  );
  return res.shift;
}

/** Edit or move a shift (member, date, times). `templateId: null` unlinks it. */
export async function updateShift(
  client: PolicyClient,
  businessId: string,
  id: string,
  patch: ShiftPatch,
): Promise<RosterShift> {
  const res = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/schedule/shifts/{id}', { ...byId(businessId, id), body: patch }),
  );
  return res.shift;
}

/** Cancel (kept as `cancelled`; it leaves the roster). */
export async function cancelShift(client: PolicyClient, businessId: string, id: string): Promise<RosterShift> {
  const res = await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/schedule/shifts/{id}', byId(businessId, id)),
  );
  return res.shift;
}

/**
 * One bulk request (≤ 200 rows, BE-TEAM-22): each row succeeds or fails on its
 * own. More than 200 is refused here rather than silently split, so the
 * caller says how many it sends.
 */
export async function bulkCreateShifts(
  client: PolicyClient,
  businessId: string,
  shifts: readonly ShiftInput[],
): Promise<BulkShiftResult> {
  if (shifts.length === 0) throw new RangeError('Nothing to create');
  if (shifts.length > BULK_SHIFT_MAX) throw new RangeError(`At most ${BULK_SHIFT_MAX} shifts per request`);
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/schedule/shifts/bulk', {
      ...biz(businessId),
      body: { shifts: [...shifts] },
    }),
  );
}

// ── Templates ──────────────────────────────────────────────────────────

export async function createShiftTemplate(
  client: PolicyClient,
  businessId: string,
  input: TemplateInput,
): Promise<ShiftTemplate> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/schedule/templates', { ...biz(businessId), body: input }),
  );
  return res.template;
}

export async function updateShiftTemplate(
  client: PolicyClient,
  businessId: string,
  id: string,
  patch: Partial<TemplateInput>,
): Promise<ShiftTemplate> {
  const res = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/schedule/templates/{id}', {
      ...byId(businessId, id),
      body: patch,
    }),
  );
  return res.template;
}

/** Shifts that used it keep their times and are unlinked. */
export async function deleteShiftTemplate(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<{ unlinkedShifts: number }> {
  const res = await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/schedule/templates/{id}', byId(businessId, id)),
  );
  return { unlinkedShifts: res.unlinkedShifts };
}

// ── Leave ──────────────────────────────────────────────────────────────

export async function requestLeave(
  client: PolicyClient,
  businessId: string,
  input: LeaveInput,
): Promise<LeaveRequest> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/schedule/leave-requests', { ...biz(businessId), body: input }),
  );
  return res.leaveRequest;
}

/** Approve or reject (MANAGER+, never one's own) or withdraw one's own pending request. */
export async function decideLeave(
  client: PolicyClient,
  businessId: string,
  id: string,
  decision: 'approve' | 'reject' | 'cancel',
): Promise<LeaveRequest> {
  const init = byId(businessId, id);
  const res =
    decision === 'approve'
      ? await unwrap(client.api.PATCH('/api/v1/business/{businessId}/schedule/leave-requests/{id}/approve', init))
      : decision === 'reject'
        ? await unwrap(client.api.PATCH('/api/v1/business/{businessId}/schedule/leave-requests/{id}/reject', init))
        : await unwrap(client.api.PATCH('/api/v1/business/{businessId}/schedule/leave-requests/{id}/cancel', init));
  return res.leaveRequest;
}

/** The clashing shifts on a 409 `SHIFT_CONFLICT` (BE-TEAM-20), or `[]`. */
export function shiftConflictsOf(failure: unknown): ShiftConflict[] {
  if (!(failure instanceof ApiError) || failure.code !== 'SHIFT_CONFLICT') return [];
  const details = (failure.details ?? {}) as { conflicts?: unknown };
  return Array.isArray(details.conflicts) ? (details.conflicts as ShiftConflict[]) : [];
}
