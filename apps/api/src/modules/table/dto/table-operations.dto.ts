import {
  IsBoolean,
  IsString,
  IsOptional,
  IsInt,
  IsEnum,
  Min,
  Max,
  MaxLength,
} from 'class-validator';
import { TABLE_STATUSES, TableStatus } from '../interfaces';

export class UpdateTableStatusDto {
  @IsEnum(Object.values(TABLE_STATUSES))
  status: TableStatus;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  notes?: string;
}

/**
 * `POST …/tables/:id/session/start`. The order is optional (BE-TBL-06): seat
 * the party first, and the first dine-in order for the table attaches to the
 * session. POS dine-in orders start the session themselves (BE-POS-02), so
 * the POS does not call this after creating an order.
 */
export class StartTableSessionDto {
  @IsString()
  @IsOptional()
  orderId?: string;

  @IsString()
  @IsOptional()
  orderNumber?: string;

  /** Guests at the table (1–50). */
  @IsInt()
  @IsOptional()
  @Min(1)
  @Max(50)
  customerCount?: number;
}

export class EndTableSessionDto {
  @IsString()
  @IsOptional()
  @MaxLength(500)
  notes?: string;

  /**
   * QA P1-4: the table still has an unpaid open order and a MANAGER or
   * above ends the session anyway (the bills stay open on the till). Without
   * it the API answers 409 `TABLE_SESSION_UNPAID`; below MANAGER it is 403
   * `TABLE_SESSION_UNPAID_REQUIRES_MANAGER` either way.
   */
  @IsOptional()
  @IsBoolean()
  confirmUnpaid?: boolean;
}

export class AddMaintenanceLogDto {
  @IsString()
  @MaxLength(200)
  action: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  notes?: string;
}
