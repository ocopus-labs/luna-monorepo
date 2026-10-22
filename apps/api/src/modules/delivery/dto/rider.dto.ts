import {
  IsIn,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  DELIVERY_LIMITS,
  RIDER_FAIL_REASONS,
  RIDER_TARGET_STATUSES,
  type RiderFailReason,
  type RiderTargetStatus,
} from '@ocopus/domain';

/**
 * The rider link's bodies and answers (`public/rider/:token`, CX7, plan
 * §4.9–§4.10, §12.2).
 */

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
