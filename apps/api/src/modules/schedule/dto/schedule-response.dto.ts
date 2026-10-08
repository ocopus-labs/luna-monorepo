/**
 * Response shapes for `…/schedule/*` (BE-TEAM-17). Names only for people:
 * no emails on roster, shift, leave or overtime payloads (BE-TEAM-29, D8).
 */

export class ScheduleMemberUserDto {
  id: string;
  name: string | null;
}

export class ScheduleMemberDto {
  /** `BusinessUser` id. */
  id: string;
  role: string;
  user: ScheduleMemberUserDto;
}

export class ShiftTemplateDto {
  id: string;
  name: string;
  startTime: string;
  endTime: string;
  breakMinutes: number;
  color: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export class ShiftTemplateRefDto {
  id: string;
  name: string;
  color: string | null;
}

export class ScheduleShiftDto {
  id: string;
  businessUserId: string;
  templateId: string | null;
  /** Date key, `YYYY-MM-DD`. */
  date: string;
  startTime: string;
  endTime: string;
  breakMinutes: number;
  /** `scheduled` | `cancelled`. */
  status: string;
  notes: string | null;
  /** End at or before start: the shift ends the next day. */
  overnight: boolean;
  template: ShiftTemplateRefDto | null;
  businessUser?: ScheduleMemberDto;
}

export class ShiftTemplateResponseDto {
  message: string;
  template: ShiftTemplateDto;
}

export class ShiftTemplateListResponseDto {
  templates: ShiftTemplateDto[];
}

export class ShiftTemplateDeletedResponseDto {
  message: string;
  /** Shifts that pointed at the template and were unlinked. */
  unlinkedShifts: number;
}

export class ScheduleShiftResponseDto {
  message: string;
  shift: ScheduleShiftDto;
}

export class ShiftConflictDto {
  shiftId: string;
  /** Date key of the clashing shift. */
  date: string;
  startTime: string;
  endTime: string;
}

export class ConflictCheckResponseDto {
  hasConflicts: boolean;
  conflicts: ShiftConflictDto[];
}

export class BulkShiftErrorDto {
  /** Index into the request's `shifts`. */
  index: number;
  code: string;
  message: string;
  conflicts?: ShiftConflictDto[];
}

export class BulkShiftResultDto {
  message: string;
  created: ScheduleShiftDto[];
  errors: BulkShiftErrorDto[];
}

export class RosterEntryDto {
  businessUserId: string;
  businessUser: ScheduleMemberDto;
  /** This member's non-cancelled shifts in the range, by date then start. */
  shifts: ScheduleShiftDto[];
}

export class RosterResponseDto {
  roster: RosterEntryDto[];
}

export class LeaveRequestDto {
  id: string;
  businessUserId: string;
  type: string;
  /** Date key. */
  startDate: string;
  /** Date key (inclusive). */
  endDate: string;
  reason: string | null;
  /** `pending` | `approved` | `rejected` | `cancelled`. */
  status: string;
  /** User id of whoever approved or rejected it. */
  approvedBy: string | null;
  approvedAt: Date | null;
  createdAt: Date;
  businessUser: ScheduleMemberDto;
}

export class LeaveRequestResponseDto {
  message: string;
  leaveRequest: LeaveRequestDto;
}

export class LeaveRequestListResponseDto {
  leaveRequests: LeaveRequestDto[];
}

export class OvertimeShiftRefDto {
  id: string;
  date: string;
  startTime: string;
  endTime: string;
}

export class OvertimeEntryDto {
  id: string;
  shift: OvertimeShiftRefDto;
  extraMinutes: number;
  rate: string | null;
  approved: boolean;
}

export class OvertimeStaffDto {
  businessUserId: string;
  businessUser: ScheduleMemberDto;
  totalExtraMinutes: number;
  totalExtraHours: number;
  entries: OvertimeEntryDto[];
}

export class OvertimeReportDto {
  startDate: string;
  endDate: string;
  totalOvertimeMinutes: number;
  staffOvertime: OvertimeStaffDto[];
}

export class OvertimeReportResponseDto {
  report: OvertimeReportDto;
}
