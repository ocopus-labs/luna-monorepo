import {
  IsIn,
  IsInt,
  IsNumber,
  ValidateIf,
  IsOptional,
  Max,
  Min,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  MANAGER_APPROVAL_ACTIONS,
  REMOTE_APPROVAL_REAUTH_METHODS,
  REMOTE_APPROVAL_STATUSES,
} from '@ocopus/domain';
import { ManagerApprovalDiscountDto } from './manager-approval.dto';

/** `POST …/manager-approvals/requests` (BE-NAT-01): the till asks a manager's phone. */
export class CreateRemoteApprovalDto {
  /**
   * What is asked for (CQ-11): `discount` (the default), `void_after_kot` or
   * `cancel_order`. An order action needs `orderId` (and a void its
   * `itemId`); the token claimed later is valid for that action on that
   * order (and line and quantity) only, exactly like the PIN path's.
   */
  @IsOptional()
  @IsIn(MANAGER_APPROVAL_ACTIONS)
  action?: 'discount' | 'void_after_kot' | 'cancel_order';

  /** The exact discount to approve; the token issued later is valid for it only. Required for `discount`. */
  @ValidateIf((o: { action?: string }) => !o.action || o.action === 'discount')
  @ValidateNested()
  @Type(() => ManagerApprovalDiscountDto)
  discount?: ManagerApprovalDiscountDto;

  /** Bind the request to an existing open order; omit for a new sale. Required for an order action. */
  @ValidateIf(
    (o: { action?: string; orderId?: unknown }) =>
      (!!o.action && o.action !== 'discount') || o.orderId !== undefined,
  )
  @IsString()
  @MaxLength(64)
  orderId?: string;

  /** The line a `void_after_kot` voids (the order item id): required for it, refused otherwise. */
  @ValidateIf(
    (o: { action?: string; itemId?: unknown }) =>
      o.action === 'void_after_kot' || o.itemId !== undefined,
  )
  @IsString()
  @MaxLength(64)
  itemId?: string;

  /** CQ-8: a `void_after_kot` for part of the line: this many units. Omit for the whole line. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(999)
  quantity?: number;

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

/** CQ-11: the line a `void_after_kot` request voids. */
export class RemoteApprovalPendingItemDto {
  id: string;
  /** The line's name on the order; null when the line is gone. */
  name: string | null;
  /** The units the void takes off; null = the whole line. */
  quantity: number | null;
  /** The units the line holds now. */
  lineQuantity: number | null;
}

export class RemoteApprovalPendingDto {
  id: string;
  /** CQ-11: a discount or an order action (`void_after_kot`, `cancel_order`). */
  action: 'discount' | 'void_after_kot' | 'cancel_order';
  /** The discount asked for; null for an order action. */
  discount: RemoteApprovalPendingDiscountDto | null;
  /** The line a void acts on; null otherwise. */
  item: RemoteApprovalPendingItemDto | null;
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
