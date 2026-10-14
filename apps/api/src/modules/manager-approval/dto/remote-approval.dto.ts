import {
  IsIn,
  IsNumber,
  IsOptional,
  Max,
  Min,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  REMOTE_APPROVAL_REAUTH_METHODS,
  REMOTE_APPROVAL_STATUSES,
} from '@ocopus/domain';
import { ManagerApprovalDiscountDto } from './manager-approval.dto';

/** `POST …/manager-approvals/requests` (BE-NAT-01): the till asks a manager's phone. */
export class CreateRemoteApprovalDto {
  /** The exact discount to approve; the token issued later is valid for it only. */
  @ValidateNested()
  @Type(() => ManagerApprovalDiscountDto)
  discount: ManagerApprovalDiscountDto;

  /** Bind the request to an existing open order; omit for a new sale. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  orderId?: string;

  /**
   * A new sale only (no `orderId`): the cart subtotal the till's last server
   * quote returned. Required with a percentage. The approver is shown what
   * the discount takes off it, and the token never allows more than that.
   */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9999999.99)
  subtotal?: number;
}

export class RemoteApprovalCreatedDto {
  id: string;
  status: 'pending';
  expiresAt: Date;
}

/** `GET …/manager-approvals/requests/:requestId`: the till's own request. */
export class RemoteApprovalRequestStatusDto {
  id: string;
  status: (typeof REMOTE_APPROVAL_STATUSES)[number];
  /** The approval token was already issued for it. */
  claimed: boolean;
  /** Pending: decide by. Approved: claim by. */
  expiresAt: Date;
  decidedAt: Date | null;
  decidedByName: string | null;
}

export class RemoteApprovalCancelledDto {
  id: string;
  status: 'cancelled';
}

/** Fresh re-auth for an approval (native-apps-brief §7.2). */
export class RemoteApprovalReauthDto {
  /** `device` (biometric-unlocked, signed by your own phone), `password`, or `session` (signed in within 5 minutes). */
  @IsIn(REMOTE_APPROVAL_REAUTH_METHODS)
  method: (typeof REMOTE_APPROVAL_REAUTH_METHODS)[number];

  /** With `method: password` only. Checked, never stored or logged. */
  @IsOptional()
  @IsString()
  @MaxLength(256)
  password?: string;
}

/** `POST …/manager-approvals/:requestId/approve`. */
export class RemoteApprovalDecisionDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => RemoteApprovalReauthDto)
  reauth?: RemoteApprovalReauthDto;
}

export class RemoteApprovalDecidedDto {
  id: string;
  status: 'approved' | 'denied';
  decidedAt: Date | null;
}

export class RemoteApprovalPendingDiscountDto {
  type: 'percentage' | 'fixed';
  value: number;
  /**
   * The most it takes off: the cap the issued token carries. The order
   * routes refuse a discount worth more (so the cart can't grow after the
   * approval).
   */
  amount: number | null;
}

export class RemoteApprovalPendingRequesterDto {
  userId: string;
  name: string | null;
}

export class RemoteApprovalPendingOrderDto {
  id: string;
  orderNumber: string;
  /** The server's order subtotal, in the order's currency. */
  subtotal: number | null;
  currency: string;
}

export class RemoteApprovalPendingDto {
  id: string;
  action: 'discount';
  discount: RemoteApprovalPendingDiscountDto;
  /** The subtotal the cap was computed on. */
  subtotal: number | null;
  /** `order`: the bound order's own subtotal; `till`: the till's quoted cart subtotal. */
  subtotalSource: 'order' | 'till';
  requestedBy: RemoteApprovalPendingRequesterDto;
  /** The order it is bound to; null for a new sale not yet saved. */
  order: RemoteApprovalPendingOrderDto | null;
  /** The caller's own request (they can't decide it). */
  own: boolean;
  createdAt: Date;
  expiresAt: Date;
}

export class RemoteApprovalPendingListDto {
  requests: RemoteApprovalPendingDto[];
}
