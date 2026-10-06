import {
  ArrayNotEmpty,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { SLOT_GRANULARITY_MINUTES } from '../availability';

/**
 * `YYYY-MM-DD`, resolved against the outlet's timezone rather than parsed as
 * UTC. The frontend produces browser-local date strings in dozens of places, so
 * the API takes a bare calendar date and never an instant for "which day".
 */
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The statuses an appointment moves through. Only `cancelled` and `no_show`
 * free the slot -- see the exclusion constraint in
 * `20260729000001_add_appointment_overlap_constraint`. Adding a status that
 * should also free one means a new forward migration, not just a change here.
 */
export const APPOINTMENT_STATUSES = [
  'scheduled',
  'confirmed',
  'checked_in',
  'in_progress',
  'completed',
  'cancelled',
  'no_show',
] as const;

export const APPOINTMENT_SOURCES = [
  'pos',
  'online',
  'phone',
  'walk_in',
] as const;

export class AvailabilityQueryDto {
  @Matches(DATE_ONLY, { message: 'date must be YYYY-MM-DD' })
  date: string;

  /** Catalog id of the service being booked. Supplies duration and buffers. */
  @IsString()
  serviceId: string;

  /** Restrict to one staff member. Omit to see everyone who could perform it. */
  @IsOptional()
  @IsString()
  staffId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsIn([...SLOT_GRANULARITY_MINUTES])
  granularityMinutes?: number;
}

export class AppointmentServiceLineDto {
  @IsString()
  menuItemId: string;

  /**
   * Optional per-line staff override, for a booking split across people. Not
   * used in this phase -- the appointment carries one `staffId` -- but accepted
   * so the snapshot shape does not change when Phase 4 adds it.
   */
  @IsOptional()
  @IsString()
  staffId?: string;
}

export class CreateAppointmentDto {
  @Matches(DATE_ONLY, { message: 'date must be YYYY-MM-DD' })
  date: string;

  /** Service start on the outlet's wall clock. Buffers are derived, not sent. */
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'startTime must be a 24-hour HH:mm time',
  })
  startTime: string;

  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => AppointmentServiceLineDto)
  services: AppointmentServiceLineDto[];

  @IsOptional()
  @IsString()
  staffId?: string;

  /**
   * The chair or room to occupy. Omit and the server picks the first eligible
   * one that is free -- which is what the booking screen does, because a
   * receptionist should not have to solve the packing problem by hand.
   */
  @IsOptional()
  @IsString()
  resourceId?: string;

  @IsOptional()
  @IsString()
  customerId?: string;

  @IsOptional()
  @IsIn([...APPOINTMENT_SOURCES])
  source?: string;

  /**
   * Operational notes only. Customer contact details belong on the `Customer`
   * record, which encrypts them; putting a phone number here would create an
   * unencrypted copy no erasure path knows about.
   */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

export class RescheduleAppointmentDto {
  @Matches(DATE_ONLY, { message: 'date must be YYYY-MM-DD' })
  date: string;

  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'startTime must be a 24-hour HH:mm time',
  })
  startTime: string;

  /** Move the booking to a different staff member at the same time. */
  @IsOptional()
  @IsString()
  staffId?: string;

  /** Move it to a different chair or room. */
  @IsOptional()
  @IsString()
  resourceId?: string;
}

export class UpdateAppointmentStatusDto {
  @IsIn([...APPOINTMENT_STATUSES])
  status: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ListAppointmentsQueryDto {
  /** Inclusive calendar dates, resolved in the outlet timezone. */
  @Matches(DATE_ONLY, { message: 'from must be YYYY-MM-DD' })
  from: string;

  @Matches(DATE_ONLY, { message: 'to must be YYYY-MM-DD' })
  to: string;

  @IsOptional()
  @IsString()
  staffId?: string;

  @IsOptional()
  @IsString()
  resourceId?: string;

  @IsOptional()
  @IsIn([...APPOINTMENT_STATUSES])
  status?: string;
}
