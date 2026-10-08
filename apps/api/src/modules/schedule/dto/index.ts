import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsInt,
  IsIn,
  IsArray,
  ArrayMaxSize,
  ArrayNotEmpty,
  ValidateIf,
  ValidateNested,
  Matches,
  Min,
  Max,
  MaxLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { PartialType } from '@nestjs/swagger';
import { LEAVE_STATUSES, type LeaveStatus } from '@ocopus/domain';

export * from './schedule-response.dto';

/** `HH:mm`, 24 h. */
export const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
/** A business date key, `YYYY-MM-DD` (never a full instant: BE-TEAM-21). */
export const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
/** Longest break a shift or template may carry (BE-TEAM-21). */
export const SHIFT_BREAK_MAX = 120;
/** Most shifts one bulk request may carry (BE-TEAM-22). */
export const BULK_SHIFT_MAX = 200;
/** Widest roster / overtime range, in days (BE-TEAM-24). */
export const SCHEDULE_RANGE_MAX_DAYS = 42;

// Literal limits (not the constants above) so the swagger plugin puts them in the contract.
const DATE_KEY_MESSAGE = (field: string) =>
  `${field} must be a date in YYYY-MM-DD format`;

export class CreateShiftTemplateDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  /** `HH:mm`, 24 h. */
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'startTime must be in HH:mm format',
  })
  startTime: string;

  /** `HH:mm`, 24 h; at or before `startTime` means it ends the next day. */
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'endTime must be in HH:mm format',
  })
  endTime: string;

  /** 0–120, and shorter than the shift. */
  @IsInt()
  @Min(0)
  @Max(120)
  @IsOptional()
  @Type(() => Number)
  breakMinutes?: number;

  @IsString()
  @IsOptional()
  @MaxLength(20)
  color?: string;
}

export class UpdateShiftTemplateDto extends PartialType(
  CreateShiftTemplateDto,
) {}

export class CreateShiftDto {
  /** The `BusinessUser` id; must be an active member of this business. */
  @IsString()
  @IsNotEmpty()
  businessUserId: string;

  @IsString()
  @IsOptional()
  templateId?: string;

  /** Business date key, `YYYY-MM-DD`. */
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: DATE_KEY_MESSAGE('date') })
  date: string;

  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'startTime must be in HH:mm format',
  })
  startTime: string;

  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'endTime must be in HH:mm format',
  })
  endTime: string;

  /** 0–120, and shorter than the shift. */
  @IsInt()
  @Min(0)
  @Max(120)
  @IsOptional()
  @Type(() => Number)
  breakMinutes?: number;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  notes?: string;
}

/** A partial edit (BE-TEAM-23). `templateId: null` unlinks the template. */
export class UpdateShiftDto {
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  businessUserId?: string;

  @ValidateIf((o: UpdateShiftDto) => o.templateId !== null)
  @IsString()
  @IsOptional()
  templateId?: string | null;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: DATE_KEY_MESSAGE('date') })
  @IsOptional()
  date?: string;

  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'startTime must be in HH:mm format',
  })
  @IsOptional()
  startTime?: string;

  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'endTime must be in HH:mm format',
  })
  @IsOptional()
  endTime?: string;

  @IsInt()
  @Min(0)
  @Max(120)
  @IsOptional()
  @Type(() => Number)
  breakMinutes?: number;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  notes?: string;
}

export class BulkCreateShiftsDto {
  /** 1–200 shifts; each row succeeds or fails on its own. */
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CreateShiftDto)
  shifts: CreateShiftDto[];
}

/** `startDate`..`endDate` (inclusive date keys), at most 42 days. */
export class ScheduleRangeQueryDto {
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: DATE_KEY_MESSAGE('startDate') })
  startDate: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: DATE_KEY_MESSAGE('endDate') })
  endDate: string;
}

export class ShiftConflictQueryDto {
  @IsString()
  @IsNotEmpty()
  businessUserId: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: DATE_KEY_MESSAGE('date') })
  date: string;

  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'startTime must be in HH:mm format',
  })
  startTime: string;

  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'endTime must be in HH:mm format',
  })
  endTime: string;

  @IsString()
  @IsOptional()
  excludeShiftId?: string;
}

export class CreateLeaveRequestDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  type: string;

  /** Date key, `YYYY-MM-DD`. */
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: DATE_KEY_MESSAGE('startDate') })
  startDate: string;

  /** Date key, on or after `startDate`. */
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: DATE_KEY_MESSAGE('endDate') })
  endDate: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  reason?: string;
}

/** Leave list filters. The dates are an overlap window (BE-TEAM-25). */
export class LeaveRequestQueryDto {
  @IsIn(LEAVE_STATUSES)
  @IsOptional()
  status?: LeaveStatus;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: DATE_KEY_MESSAGE('startDate') })
  @IsOptional()
  startDate?: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: DATE_KEY_MESSAGE('endDate') })
  @IsOptional()
  endDate?: string;
}
