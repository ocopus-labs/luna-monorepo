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

// Verifying accepts 4 to 8 digits (PINs set before BE-TEAM-28 may be
// longer); a new PIN is 4 to 6 (`PIN_PATTERN` in @ocopus/domain). Literal
// regexes so the swagger plugin puts them in the contract.
const PIN_MESSAGE = 'A PIN is 4 to 8 digits';
/** A new PIN is 4 to 6 digits (D15, BE-TEAM-28). */
const NEW_PIN_MESSAGE = 'A PIN is 4 to 6 digits';

export class SetManagerPinDto {
  /** The new PIN: 4 to 6 digits, not a repeated or sequential run. */
  @IsString()
  @Matches(/^\d{4,6}$/, { message: NEW_PIN_MESSAGE })
  pin: string;

  /** Required when changing an existing PIN. */
  @IsOptional()
  @IsString()
  @Matches(/^\d{4,8}$/, { message: PIN_MESSAGE })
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
  @Matches(/^\d{4,8}$/, { message: PIN_MESSAGE })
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
  name: string | null;
}

export class ManagerApprovalResponseDto {
  /** Send as `managerApprovalToken` on the quote, create or discount request. */
  approvalToken: string;
  expiresAt: Date;
  approver: ManagerApprovalResponseApproverDto;
}

export class ManagerApproverDto {
  memberId: string;
  name: string | null;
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

/** `GET …/manager-pin/status`: the caller's own PIN state (BE-TEAM-28). */
export class ManagerPinStatusDto {
  set: boolean;
  /** When it was last set or changed. */
  setAt: Date | null;
  locked: boolean;
  lockedUntil: Date | null;
  /** Managers and owners with a membership here may hold a PIN. */
  allowed: boolean;
}

/** `POST …/manager-approvals/kiosk-exit` (NAT-06): a manager lets a shared device leave kiosk. */
export class KioskExitApprovalDto {
  /** The approving manager's membership id (from `GET …/manager-pin/approvers`). */
  @IsString()
  approverMemberId: string;

  @IsString()
  @Matches(/^\d{4,8}$/, { message: PIN_MESSAGE })
  pin: string;
}

export class KioskExitApprovalResponseDto {
  approvedAt: Date;
  approver: ManagerApprovalResponseApproverDto;
}
