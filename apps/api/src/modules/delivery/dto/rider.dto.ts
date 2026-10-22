import { Type } from 'class-transformer';
import {
  IsIn,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  DELIVERY_LIMITS,
  RIDER_COLLECT_METHODS,
  RIDER_FAIL_REASONS,
  RIDER_TARGET_STATUSES,
  type RiderCollectMethod,
  type RiderFailReason,
  type RiderTargetStatus,
} from '@ocopus/domain';

/**
 * The rider link's bodies and answers (`public/rider/:token`, CX7, plan
 * §4.9–§4.10, §12.2).
 */

/**
 * QA-5: "Collected ₹X — Cash / UPI", sent with `delivered`. The amount is
 * checked against the order's balance due on the server (never trusted);
 * the key makes a resend from the rider page's offline queue a replay.
 */
export class RiderCollectedDto {
  @IsString()
  @IsIn(RIDER_COLLECT_METHODS)
  method: RiderCollectMethod;

  /** Decimal string, ≤ 2 dp (the page pre-fills the balance due). */
  @IsString()
  @Matches(DELIVERY_LIMITS.moneyPattern)
  amount: string;

  /** One per collection, minted by the rider page (UUID). */
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{8,64}$/)
  idempotencyKey: string;
}

export class RiderStatusDto {
  /** Picked up, On the way, Delivered or Couldn't deliver. */
  @IsString()
  @IsIn(RIDER_TARGET_STATUSES)
  status: RiderTargetStatus;

  /** With `failed`: why (the board shows the words). */
  @IsOptional()
  @IsString()
  @IsIn(RIDER_FAIL_REASONS)
  reason?: RiderFailReason;

  /** With `failed`: a short note (scrubbed, ≤ 200). */
  @IsOptional()
  @IsString()
  @MaxLength(DELIVERY_LIMITS.reasonMax)
  note?: string;

  /** With `delivered` on a cash-on-delivery order: what was collected. */
  @IsOptional()
  @ValidateNested()
  @Type(() => RiderCollectedDto)
  collected?: RiderCollectedDto;
}

export class RiderLocationDto {
  @IsLatitude()
  lat: number;

  @IsLongitude()
  lng: number;

  /** Metres (the browser's `coords.accuracy`). */
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(100_000)
  accuracy?: number;
}

export class RiderPointDto {
  lat: number;
  lng: number;
}

export class RiderWindowDto {
  from: string;
  to: string;
}

export class RiderOrderLineDto {
  name: string;
  quantity: number;
}

export class RiderCollectDto {
  /** Decimal string, 2 dp. */
  amount: string;
  currency: string;
}

export class RiderOrderDto {
  callNumber: string;
  lines: RiderOrderLineDto[];
  collect: RiderCollectDto | null;
}

export class RiderPickupDto {
  name: string;
  address: string | null;
  location: RiderPointDto | null;
  phone: string | null;
}

export class RiderDropoffDto {
  name: string | null;
  phone: string | null;
  address: string;
  location: RiderPointDto | null;
  notes: string | null;
}

export class RiderLiveLocationDto {
  allowed: boolean;
  accepting: boolean;
  sharing: boolean;
}

export class RiderBusinessDto {
  name: string;
  logo: string | null;
  timezone: string;
}

export class RiderJobDto {
  state: 'active' | 'ended';
  status: string;
  moves: RiderTargetStatus[];
  next: RiderTargetStatus | null;
  linkExpiresAt: string | null;
  eta: RiderWindowDto | null;
  order: RiderOrderDto;
  pickup: RiderPickupDto;
  dropoff: RiderDropoffDto | null;
  liveLocation: RiderLiveLocationDto;
  business: RiderBusinessDto;
}

export class RiderLocationResultDto {
  accepted: boolean;
  /** `not_allowed` | `not_on_the_way` | `imprecise`, else null. */
  reason: string | null;
}
