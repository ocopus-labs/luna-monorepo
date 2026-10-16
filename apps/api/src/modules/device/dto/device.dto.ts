import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsIn,
  IsNumberString,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  DEVICE_KEY_ALGORITHMS,
  DEVICE_KINDS,
  DEVICE_LIMITS,
  DEVICE_MODES,
  DEVICE_PLATFORMS,
  type DeviceKeyAlgorithm,
  type DeviceKind,
  type DeviceMode,
  type DevicePlatform,
} from '@ocopus/domain';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

// ── Requests ───────────────────────────────────────────────────────────────

/** Settings › Devices › Pair a device (MANAGER+). */
export class CreatePairingCodeDto {
  /** What the device opens as. */
  @ApiProperty({ enum: DEVICE_MODES })
  @IsIn(DEVICE_MODES)
  mode: DeviceMode;

  /** Optional name ("Counter 2"); otherwise the device names itself. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(DEVICE_LIMITS.nameMaxLength)
  name?: string;
}

/** A device redeeming a pairing code (public; the code is the credential). */
export class RegisterDeviceDto {
  /** `ABCD-EFGH` or `ABCDEFGH`, any case. */
  @IsString()
  @MaxLength(16)
  code: string;

  /** base64 SPKI DER. */
  @IsString()
  @MaxLength(400)
  publicKey: string;

  @ApiProperty({ enum: DEVICE_KEY_ALGORITHMS })
  @IsIn(DEVICE_KEY_ALGORITHMS)
  keyAlgorithm: DeviceKeyAlgorithm;

  @ApiProperty({ enum: DEVICE_PLATFORMS })
  @IsIn(DEVICE_PLATFORMS)
  platform: DevicePlatform;

  /** The device's own name, used when the manager gave none. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(DEVICE_LIMITS.nameMaxLength)
  name?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[0-9A-Za-z.+-]{1,32}$/)
  appVersion?: string;

  /** Unix ms the signature was made at (±5 minutes). */
  @IsNumberString({ no_symbols: true })
  @MaxLength(16)
  timestamp: string;

  /** base64url signature of `devicePairingPayload({code, timestamp, publicKey})`. */
  @IsString()
  @MaxLength(200)
  signature: string;
}

/** Settings › Devices › rename or change what it opens as (MANAGER+). */
export class UpdateDeviceDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(DEVICE_LIMITS.nameMaxLength)
  name?: string;

  @IsOptional()
  @ApiProperty({ enum: DEVICE_MODES, required: false })
  @IsIn(DEVICE_MODES)
  mode?: DeviceMode;
}

/**
 * A shared device changing what it opens as, from its own device settings
 * (NAT-04). Signed by the device; only ever about itself.
 */
export class SetOwnDeviceModeDto {
  @ApiProperty({ enum: DEVICE_MODES })
  @IsIn(DEVICE_MODES)
  mode: DeviceMode;
}

/** `DELETE …/devices/:id?wipe=true` also asks the device to wipe its data. */
export class RevokeDeviceQueryDto {
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  wipe?: boolean;
}

export class DeviceHeartbeatDto {
  @IsOptional()
  @IsString()
  @Matches(/^[0-9A-Za-z.+-]{1,32}$/)
  appVersion?: string;

  /**
   * OFF-06 (offline-write-brief §8.3): commands waiting in this device's
   * outbox. The drawer close screen lists tills that may hold offline sales.
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100_000)
  outboxPending?: number;
}

// ── Responses ──────────────────────────────────────────────────────────────

export class DevicePersonDto {
  id: string;
  /** Display name; null for a user without one. */
  name: string | null;
}

export class DeviceSignedInDto {
  userId: string;
  name: string | null;
  /** ISO time the session was last refreshed. */
  lastActiveAt: string;
}

export class DeviceDto {
  id: string;
  name: string;
  @ApiProperty({ enum: DEVICE_KINDS })
  kind: DeviceKind;
  /** What it opens as; null for a personal device. */
  @ApiProperty({ enum: DEVICE_MODES, nullable: true, type: String })
  mode: DeviceMode | null;
  @ApiProperty({ enum: DEVICE_PLATFORMS })
  platform: DevicePlatform;
  appVersion: string | null;
  /** ISO time of the last heartbeat or sign-in; null if never. */
  lastSeenAt: string | null;
  /** ISO time it was paired. */
  createdAt: string;
  /** Who made the pairing code; null when that user is gone. */
  registeredBy: DevicePersonDto | null;
  /** ISO time it was revoked; null while active. */
  revokedAt: string | null;
  revokedBy: DevicePersonDto | null;
  /** A revoke that also asked it to wipe its local data. */
  wipeRequested: boolean;
  /** Live sessions on it. */
  activeSessions: number;
  /** The most recently active person signed in on it, if any. */
  signedIn: DeviceSignedInDto | null;
}

export class DeviceListResponseDto {
  /** Active first (newest first), then revoked in the last 30 days. */
  devices: DeviceDto[];
  /** Active devices / the cap (50). */
  activeCount: number;
  limit: number;
}

export class PairingCodeResponseDto {
  id: string;
  /** `ABCD-EFGH`. Shown once; only its hash is stored. */
  code: string;
  /**
   * What the QR encodes: `https://<web app>/pair/ABCD-EFGH` (the first
   * FRONTEND_URL), so a phone camera opens the app via App Links or the web
   * `/pair` page. Show `code` beside it for typing.
   */
  qrValue: string;
  @ApiProperty({ enum: DEVICE_MODES })
  mode: DeviceMode;
  name: string | null;
  /** ISO time it stops working (10 minutes). */
  expiresAt: string;
}

export class PairingCodeStatusResponseDto {
  id: string;
  @ApiProperty({ enum: ['pending', 'used', 'expired'] })
  status: 'pending' | 'used' | 'expired';
  expiresAt: string;
  /** The device that used it, once used. */
  device: DeviceDto | null;
}

export class RegisteredBusinessDto {
  id: string;
  name: string;
  slug: string;
  type: string;
}

export class RegisterDeviceResponseDto {
  device: DeviceDto;
  business: RegisteredBusinessDto;
}

export class DeviceHeartbeatResponseDto {
  id: string;
  name: string;
  @ApiProperty({ enum: DEVICE_KINDS })
  kind: DeviceKind;
  @ApiProperty({ enum: DEVICE_MODES, nullable: true, type: String })
  mode: DeviceMode | null;
  /** The paired business (shared devices); null for personal. */
  businessId: string | null;
  /** Server time (ISO) so the app can track its clock skew. */
  serverTime: string;
}

export class PersonalDeviceListResponseDto {
  devices: DeviceDto[];
  limit: number;
}
