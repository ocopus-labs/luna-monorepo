import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  SERVICE_REQUEST_LIMITS,
  SERVICE_REQUEST_STATUSES,
  SERVICE_REQUEST_TYPES,
  type ServiceRequestStatus,
  type ServiceRequestType,
} from '@ocopus/domain';

// ── Guest (public, no session) ─────────────────────────────────────────────

/**
 * Which table the guest is at: the QR's table number and token (`/order/:slug/
 * :table?t=`), or the tracking token of a table-QR order (the tracker page).
 * One of the two is required; the token is checked like a QR order's.
 */
export class GuestTableAuthDto {
  /** The QR URL's table segment. */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  table?: string;

  /** The QR URL's `t` (the table's QR token). */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  t?: string;

  /** A table-QR order's tracking token, instead of `table` + `t`. */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  trackingToken?: string;
}

export class GuestServiceRequestsQueryDto extends GuestTableAuthDto {}

export class CreateServiceRequestDto extends GuestTableAuthDto {
  @ApiProperty({ enum: SERVICE_REQUEST_TYPES })
  @IsIn(SERVICE_REQUEST_TYPES)
  type: ServiceRequestType;

  /**
   * The table session PIN, only when the business asks for one (BE-OO-26)
   * and this device hasn't entered it yet.
   */
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}$/)
  tablePin?: string;
}

export class CancelServiceRequestDto extends GuestTableAuthDto {}

/** A call as the guest sees it: no staff names, no other tables. */
export class GuestServiceRequestDto {
  id: string;
  @ApiProperty({ enum: SERVICE_REQUEST_TYPES })
  type: ServiceRequestType;
  @ApiProperty({ enum: SERVICE_REQUEST_STATUSES })
  status: ServiceRequestStatus;
  /** ISO time. */
  createdAt: string;
  /** ISO time someone tapped "On my way", else null. */
  acknowledgedAt: string | null;
  /** This device made the call (only it may cancel). */
  mine: boolean;
}

/**
 * With a live "Bring the bill" call, the balance of this device's accepted
 * table-QR order and its tracker, so the guest can pay there too. Never in
 * any staff or socket payload.
 */
export class GuestBillDto {
  balanceDue: number;
  currency: string;
  trackingToken: string;
}

/**
 * CQ-22 (R-18): this device's open table-QR order on this table, so a guest
 * who scans the table again finds their order and bill instead of a fresh
 * menu. Never another phone's order (matched by this device's QR hash, or by
 * the tracker that opened the page).
 */
export class GuestYourOrderDto {
  trackingToken: string;
  /** What is still due on the order, in the business currency. */
  balanceDue: number;
  currency: string;
  /** Staff haven't accepted it yet. */
  awaitingApproval: boolean;
}

export class GuestServiceRequestsResponseDto {
  /** The business takes calls from this table QR. */
  enabled: boolean;
  /** A manager muted calls from this table for now. */
  muted: boolean;
  @ApiProperty({ type: [GuestServiceRequestDto] })
  requests: GuestServiceRequestDto[];
  @ApiProperty({ type: GuestBillDto, nullable: true })
  bill: GuestBillDto | null;
  @ApiProperty({ type: GuestYourOrderDto, nullable: true })
  yourOrder: GuestYourOrderDto | null;
  /** ISO time on the server, for the strip's timer. */
  serverTime: string;
  /** Poll this often (ms) while a call is open. */
  pollMs: number;
}

export class CreateServiceRequestResponseDto {
  request: GuestServiceRequestDto;
  /** The same call was already live; nothing new was created. */
  deduplicated: boolean;
}

export class CancelServiceRequestResponseDto {
  request: GuestServiceRequestDto;
}

// ── Staff ──────────────────────────────────────────────────────────────────

export class ListServiceRequestsQueryDto {
  /** Comma-separated statuses; default `open,acknowledged`. */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  status?: string;
}

export class MuteTableCallsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(SERVICE_REQUEST_LIMITS.muteMinutesMax)
  minutes?: number;
}

/** A call as staff see it: money-free and guest-identifier-free. */
export class StaffServiceRequestDto {
  id: string;
  tableId: string;
  /** "T4", or the table's display name. */
  tableLabel: string;
  @ApiProperty({ enum: SERVICE_REQUEST_TYPES })
  type: ServiceRequestType;
  @ApiProperty({ enum: SERVICE_REQUEST_STATUSES })
  status: ServiceRequestStatus;
  ackById: string | null;
  ackByName: string | null;
  createdAt: string;
  acknowledgedAt: string | null;
}

export class MutedTableDto {
  tableId: string;
  /** ISO time the mute ends. */
  until: string;
}

export class StaffServiceRequestsResponseDto {
  @ApiProperty({ type: [StaffServiceRequestDto] })
  requests: StaffServiceRequestDto[];
  @ApiProperty({ type: [MutedTableDto] })
  mutedTables: MutedTableDto[];
  serverTime: string;
}

export class StaffServiceRequestResponseDto {
  request: StaffServiceRequestDto;
}

export class ServiceRequestSpamResponseDto {
  request: StaffServiceRequestDto;
  /** The device was blocked from QR ordering and calls for 30 days. */
  blocked: boolean;
}

export class TableCallsMuteResponseDto {
  tableId: string;
  /** ISO time the mute ends; null when calls are on. */
  @ApiProperty({ type: String, nullable: true })
  callsMutedUntil: string | null;
}
