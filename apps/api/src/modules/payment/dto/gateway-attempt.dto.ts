import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

/**
 * BE-POS-06: the client reports that the gateway may have taken the money
 * (Stripe `succeeded`, Razorpay handler fired) before its confirm call lands.
 * The reference must be the one our server created for this order.
 */
export class ArmGatewayAttemptDto {
  @IsIn(['stripe', 'razorpay'])
  gateway: 'stripe' | 'razorpay';

  /** Stripe PaymentIntent id, or the Razorpay order id. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  reference: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  razorpayPaymentId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  razorpaySignature?: string;
}

/** MANAGER+ manual clear of a stuck guard (ORD-FR-72). Audited. */
export class ClearGatewayAttemptDto {
  /** Why it is safe to take another payment (required, ≤ 500). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;
}

export class GatewayAttemptDto {
  orderId: string;
  gateway: 'stripe' | 'razorpay';
  /** Stripe PaymentIntent id or Razorpay order id. */
  reference: string;
  /** Major units, in `currency`. */
  amount: number;
  currency: string;
  startedAt: string;
  /** When the gateway may have taken the money. */
  armedAt: string | null;
  /** Who started the charge; null when unknown. */
  startedByName: string | null;
}

export class GatewayAttemptResponseDto {
  /** The armed attempt guarding this order, or null (take payment freely). */
  attempt: GatewayAttemptDto | null;
}

export class GatewayAttemptCheckResponseDto {
  /**
   * `settled`: the charge is recorded (refetch the order). `failed`: no money
   * was taken; the guard is gone. `pending`: still unknown; keep the guard.
   * `none`: nothing was guarding the order.
   */
  state: 'settled' | 'failed' | 'pending' | 'none';
  message: string;
  attempt: GatewayAttemptDto | null;
  /** Present when `settled`. */
  paymentId?: string;
  alreadyRecorded?: boolean;
  refundRequired?: boolean;
  excessAmount?: number;
}

export class GatewayAttemptClearResponseDto {
  cleared: true;
  message: string;
}
