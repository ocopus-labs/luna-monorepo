import {
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ORDER_DISCOUNT_TYPES } from '@ocopus/domain';

const PIN = /^\d{4,8}$/;
const PIN_MESSAGE = 'A PIN is 4 to 8 digits';

export class SetManagerPinDto {
  /** The new PIN: 4 to 8 digits. */
  @IsString()
  @Matches(PIN, { message: PIN_MESSAGE })
  pin: string;

  /** Required when changing an existing PIN. */
  @IsOptional()
  @IsString()
  @Matches(PIN, { message: PIN_MESSAGE })
  currentPin?: string;
}

export class ManagerApprovalDiscountDto {
  @IsEnum(ORDER_DISCOUNT_TYPES)
  type: 'percentage' | 'fixed';

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(999999.99)
  value: number;
}

export class RequestManagerApprovalDto {
  /** The approving manager's membership id (from `GET …/manager-pin/approvers`). */
  @IsString()
  approverMemberId: string;

  @IsString()
  @Matches(PIN, { message: PIN_MESSAGE })
  pin: string;

  /** The exact discount being approved; the token is valid for it only. */
  @ValidateNested()
  @Type(() => ManagerApprovalDiscountDto)
  discount: ManagerApprovalDiscountDto;

  /** Bind the approval to an existing order (apply-discount); omit for a new order. */
  @IsOptional()
  @IsString()
  orderId?: string;
}

export class ManagerApprovalResponseApproverDto {
  memberId: string;
  name?: string | null;
}

export class ManagerApprovalResponseDto {
  /** Send as `managerApprovalToken` on the quote, create or discount request. */
  approvalToken: string;
  expiresAt: Date;
  approver: ManagerApprovalResponseApproverDto;
}

export class ManagerApproverDto {
  memberId: string;
  name?: string | null;
  role: string;
  /** Too many wrong PINs; locked for a while. */
  locked: boolean;
}

export class ManagerApproverListResponseDto {
  approvers: ManagerApproverDto[];
}

export class ManagerPinSetResponseDto {
  updatedAt: Date;
}
