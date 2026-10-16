import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
} from 'class-validator';
import {
  OFFLINE_SETTINGS_BOUNDS as B,
  OFFLINE_TENDERS,
  type OfflineTender,
} from '@ocopus/domain';

// ── Offline settings (owners write, MANAGER+ read) ─────────────────────────

/** `PUT /business/:businessId/offline/settings`: fields sent are changed. */
export class UpdateOfflineSettingsDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  /** 24–120 hours (1–5 days). */
  @IsOptional()
  @IsInt()
  @Min(B.windowHours.min)
  @Max(B.windowHours.max)
  windowHours?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(B.cashPerPeriod.min)
  @Max(B.cashPerPeriod.max)
  cashPerPeriod?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(B.upiPerTxn.min)
  @Max(B.upiPerTxn.max)
  upiPerTxn?: number;

  @IsOptional()
  @ApiProperty({ enum: OFFLINE_TENDERS, isArray: true, required: false })
  @IsArray()
  @ArrayUnique()
  @IsIn(OFFLINE_TENDERS, { each: true })
  tenders?: OfflineTender[];

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(B.approveMaxPct.min)
  @Max(B.approveMaxPct.max)
  approveMaxPct?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(B.approveMaxPerOrder.min)
  @Max(B.approveMaxPerOrder.max)
  approveMaxPerOrder?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(B.approvePerPeriod.min)
  @Max(B.approvePerPeriod.max)
  approvePerPeriod?: number;

  /** The version loaded; a stale one is 409 SETTINGS_CONFLICT. */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}

export class OfflineSettingsResponseDto {
  enabled: boolean;
  windowHours: number;
  cashPerPeriod: number;
  upiPerTxn: number;
  @ApiProperty({ enum: OFFLINE_TENDERS, isArray: true })
  tenders: OfflineTender[];
  approveMaxPct: number;
  approveMaxPerOrder: number;
  approvePerPeriod: number;
  /** ISO 4217 code the amounts are in (the business currency). */
  currency: string;
  /** `settings.versions.offline`; send back as `expectedVersion`. */
  version: number;
}

// ── Grant ──────────────────────────────────────────────────────────────────

/**
 * `POST /devices/:deviceId/offline-grant` body. A shared device sends none
 * (its business is its pairing). A personal device of an owner or manager
 * (OFF-04b) names the business it wants to sell offline for.
 */
export class OfflineGrantRequestDto {
  @IsOptional()
  @IsString()
  @Length(1, 64)
  businessId?: string;
}

/** `POST /devices/:deviceId/offline-grant`. */
export class OfflineGrantResponseDto {
  /** Compact JWS (`EdDSA`): verify with `GET /devices/grant-keys`, then store. */
  grant: string;
  grantId: string;
  kid: string;
  issuedAt: string;
  expiresAt: string;
  serverTime: string;
  /** How many people can unlock this device offline. */
  staffCount: number;
}

export class OfflineGrantPublicKeyDto {
  kid: string;
  @ApiProperty({ enum: ['OKP'] })
  kty: 'OKP';
  @ApiProperty({ enum: ['Ed25519'] })
  crv: 'Ed25519';
  @ApiProperty({ enum: ['EdDSA'] })
  alg: 'EdDSA';
  /** base64url raw 32-byte public key. */
  x: string;
  /** The key new grants are signed with. */
  active: boolean;
}

/** `GET /devices/grant-keys`. */
export class OfflineGrantKeysResponseDto {
  keys: OfflineGrantPublicKeyDto[];
}

// ── Device PIN registration ────────────────────────────────────────────────

/** `PUT /devices/:deviceId/pin-users/me`. */
export class DevicePinUserResponseDto {
  deviceId: string;
  userId: string;
  setAt: string;
}

/** `DELETE /devices/:deviceId/pin-users/me`. */
export class DevicePinUserRemovedResponseDto {
  deviceId: string;
  removed: boolean;
}
