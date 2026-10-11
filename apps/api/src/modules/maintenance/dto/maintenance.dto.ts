import {
  IsBoolean,
  IsDate,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { Type } from 'class-transformer';

/** Public maintenance status (pa20 `/maintenance`, pa18). */
export class MaintenanceStatusDto {
  on: boolean;
  /** Shown to users; at most 200 characters. */
  message: string | null;
  /** Expected end (informational: maintenance stays on until turned off). */
  until: Date | null;
  /**
   * Planned start (BE-PUB-11), set ahead while maintenance is off; drives the
   * staff-only "planned maintenance" banner. Informational: it never turns
   * maintenance on by itself.
   */
  startsAt: Date | null;
}

/** `PUT /admin/maintenance` (pa18). Turning it on needs step-up. */
export class UpdateMaintenanceDto {
  @IsBoolean()
  on: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  message?: string | null;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  until?: Date | null;

  /** Planned start (BE-PUB-11); omitted or null clears it. */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  startsAt?: Date | null;
}
