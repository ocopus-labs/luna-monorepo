import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Payments › UPI to verify (OFF-06, offline-write-brief §8.2, BE-OFF-11):
 * UPI a till recorded offline counts toward the order until a manager
 * confirms it arrived (`verified`) or marks it not received (`disputed`: the
 * order's balance is a receivable again, never a cancelled invoice).
 */
export const UPI_VERIFICATION_FILTERS = [
  'unverified',
  'verified',
  'disputed',
] as const;
export type UpiVerificationFilter = (typeof UPI_VERIFICATION_FILTERS)[number];

export class UpiVerificationQueryDto {
  @IsOptional()
  @IsIn(UPI_VERIFICATION_FILTERS)
  status?: UpiVerificationFilter;
}

export class UpiVerificationItemDto {
  paymentId: string;
  orderId: string;
  orderNumber: string;
  /** The till's reference (`A-0042`) printed on the provisional bill. */
  offlineRef: string | null;
  amount: number;
  currency: string;
  /** ISO, when the till took it (device time); null if unknown. */
  capturedAt: string | null;
  /** ISO, when it synced. */
  recordedAt: string;
  /** The 12-digit UTR or its last 4, when the cashier typed it. */
  upiReference: string | null;
  @ApiProperty({ enum: UPI_VERIFICATION_FILTERS })
  verification: UpiVerificationFilter;
  /** The till that took it (its name), when known. */
  deviceName: string | null;
}

/** UI-4d: one age bucket of the UPI still to verify. */
export class UpiAgeBucketDto {
  /** `recent` (today or yesterday), `week` (2–6 days), `older` (7+ days), on the business calendar. */
  @ApiProperty({ enum: ['recent', 'week', 'older'] })
  id: 'recent' | 'week' | 'older';
  count: number;
  amount: number;
}

/** UI-4d: every unverified offline UPI payment in one currency, by age. */
export class UpiAgeingDto {
  currency: string;
  count: number;
  amount: number;
  @ApiProperty({ type: [UpiAgeBucketDto] })
  buckets: UpiAgeBucketDto[];
}

export class UpiVerificationListResponseDto {
  @ApiProperty({ type: [UpiVerificationItemDto] })
  items: UpiVerificationItemDto[];
  /** Unverified UPI payments open now (the tab's count). */
  openCount: number;
  /** UI-4d: all of those (not only the rows listed) by days waiting, per currency. */
  @ApiProperty({ type: [UpiAgeingDto] })
  ageing: UpiAgeingDto[];
}

export class DisputeUpiPaymentDto {
  /** Why: what the bank statement or soundbox showed. Optional, ≤ 200. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;
}

export class UpiVerificationResultDto {
  paymentId: string;
  @ApiProperty({ enum: UPI_VERIFICATION_FILTERS })
  verification: UpiVerificationFilter;
  orderId: string;
  /** The order's balance and status after the decision. */
  balanceDue: number;
  paymentStatus: string;
}
