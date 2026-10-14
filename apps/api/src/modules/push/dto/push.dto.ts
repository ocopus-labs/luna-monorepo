import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  PUSH_BROWSERS,
  PUSH_CHANNELS,
  PUSH_EVENT_KEYS,
  PUSH_LIMITS,
  PUSH_PLATFORMS,
  PUSH_QUIET_TIME_PATTERN,
  type PushBrowser,
  type PushChannel,
  type PushEventKey,
  type PushPlatform,
} from '@ocopus/domain';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const BASE64URL = /^[A-Za-z0-9_-]+={0,2}$/;
/** FCM registration tokens (`[A-Za-z0-9_:-]`) and APNs device tokens (hex). */
const NATIVE_TOKEN = /^[A-Za-z0-9_:.-]+$/;

const isWebPush = (o: { channel?: string }) => o.channel === 'webpush';
const isNative = (o: { channel?: string }) =>
  o.channel === 'fcm' || o.channel === 'apns';

// ── Requests ───────────────────────────────────────────────────────────────

/** A Web Push subscription's keys (`PushSubscription.toJSON().keys`). */
export class PushKeysDto {
  /** The browser's P-256 public key, base64url (65 bytes → 87 chars). */
  @IsString()
  @Matches(BASE64URL)
  @Length(80, 100)
  p256dh: string;

  /** The 16-byte auth secret, base64url. Encrypted at rest. */
  @IsString()
  @Matches(BASE64URL)
  @Length(16, 32)
  auth: string;
}

/**
 * `PUT /push/subscriptions`: register or refresh this device. Discriminated
 * by `channel`: `webpush` sends `endpoint` + `keys` + `browser`; `fcm` and
 * `apns` send the opaque `token`. The endpoint/token is encrypted at rest and
 * never returned.
 */
export class UpsertPushSubscriptionDto {
  @ApiProperty({ enum: PUSH_CHANNELS })
  @IsIn(PUSH_CHANNELS)
  channel: PushChannel;

  /** webpush: the push service URL (allow-listed hosts only). */
  @ValidateIf(isWebPush)
  @IsUrl({ protocols: ['https'], require_protocol: true, require_tld: true })
  @MaxLength(1024)
  endpoint?: string;

  /** webpush only. */
  @ValidateIf(isWebPush)
  @ValidateNested()
  @Type(() => PushKeysDto)
  keys?: PushKeysDto;

  /**
   * webpush only: the endpoint this browser had before the push service
   * rotated it or the VAPID key changed (`pushsubscriptionchange`, the
   * start-up resubscribe; pwa-brief §6.6/§6.7). The caller's row for it is
   * moved to the new endpoint, so its per-business preferences are kept.
   * Hashed server-side; another user's row is never touched.
   */
  @ValidateIf(
    (o: UpsertPushSubscriptionDto) =>
      isWebPush(o) && o.previousEndpoint !== undefined,
  )
  @IsString()
  @MaxLength(1024)
  previousEndpoint?: string;

  /** webpush only: `PushSubscription.expirationTime` (unix ms), usually null. */
  @IsOptional()
  @IsInt()
  expirationTime?: number | null;

  /** fcm: the FCM registration token; apns: the APNs device token (hex). */
  @ValidateIf(isNative)
  @IsString()
  @Length(32, 4096)
  @Matches(NATIVE_TOKEN)
  token?: string;

  /**
   * The TAURI-03 device id this app runs on. Informational: the server links
   * the subscription to the device that **signed** the request, and ignores a
   * value that doesn't match it.
   */
  @IsOptional()
  @IsUUID()
  deviceId?: string;

  /** Native only: the installed app's version ("1.4.0"). */
  @IsOptional()
  @IsString()
  @Matches(/^[0-9A-Za-z.+() -]{1,32}$/)
  appVersion?: string;

  /** "Pixel 8 · Chrome", "Luna on Pixel Tablet". */
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(PUSH_LIMITS.deviceLabelMax)
  deviceLabel: string;

  @ApiProperty({ enum: PUSH_PLATFORMS })
  @IsIn(PUSH_PLATFORMS)
  platform: PushPlatform;

  /** webpush only. */
  @ApiPropertyOptional({ enum: PUSH_BROWSERS })
  @ValidateIf(isWebPush)
  @IsIn(PUSH_BROWSERS)
  browser?: PushBrowser;

  /** webpush: running as an installed app (display-mode standalone). */
  @IsOptional()
  @IsBoolean()
  standalone?: boolean;
}

/** `PATCH /push/subscriptions/:id`. */
export class RenamePushSubscriptionDto {
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(PUSH_LIMITS.deviceLabelMax)
  deviceLabel: string;
}

/**
 * `DELETE /push/subscriptions` (sign-out when the client lost the id but
 * still has the address). Hashed server-side; only the caller's own rows.
 */
export class RemovePushAddressDto {
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  endpoint?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4096)
  token?: string;
}

/** `PUT /business/:businessId/push/subscriptions/:id`. */
export class UpdatePushBusinessPrefsDto {
  /** Alerts from this business on this device. */
  @IsBoolean()
  enabled: boolean;

  /**
   * Per-event toggles, keyed by `PUSH_EVENT_KEYS`. A missing key keeps the
   * role default. Unknown keys, or events this role can't receive here,
   * answer 400 `PUSH_EVENT_NOT_ALLOWED`.
   */
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'boolean' },
    example: { qr_waiting: true, order_ready: false },
  })
  @IsObject()
  events: Partial<Record<PushEventKey, boolean>>;

  /** "22:00" in the business timezone; null with quietEnd = off. */
  @IsOptional()
  @ValidateIf((o: UpdatePushBusinessPrefsDto) => o.quietStart !== null)
  @Matches(PUSH_QUIET_TIME_PATTERN)
  quietStart?: string | null;

  @IsOptional()
  @ValidateIf((o: UpdatePushBusinessPrefsDto) => o.quietEnd !== null)
  @Matches(PUSH_QUIET_TIME_PATTERN)
  quietEnd?: string | null;
}

// ── Responses ──────────────────────────────────────────────────────────────

export class PushChannelsDto {
  webpush: boolean;
  fcm: boolean;
  apns: boolean;
}

/** `GET /push/config`. */
export class PushConfigResponseDto {
  /** False: no channel can deliver; clients hide push entirely. */
  enabled: boolean;
  /** The VAPID public key for `pushManager.subscribe`, or null without Web Push. */
  vapidPublicKey: string | null;
  channels: PushChannelsDto;
}

/** One of the caller's devices. Never the endpoint, token or keys. */
export class PushDeviceDto {
  id: string;
  @ApiProperty({ enum: PUSH_CHANNELS })
  channel: PushChannel;
  deviceLabel: string;
  @ApiProperty({ enum: PUSH_PLATFORMS })
  platform: PushPlatform;
  @ApiPropertyOptional({ enum: PUSH_BROWSERS, nullable: true })
  browser: PushBrowser | null;
  standalone: boolean;
  appVersion: string | null;
  /** The TAURI-03 device it runs on (native), else null. */
  deviceId: string | null;
  createdAt: Date;
  lastSuccessAt: Date | null;
  failureCount: number;
  /** Disabled after repeated failures (server misconfiguration); re-register to retry. */
  disabled: boolean;
  /** Businesses this device gets alerts from. */
  businessIds: string[];
}

export class PushTestResponseDto {
  queued: boolean;
}

export class PushEventPrefDto {
  @ApiProperty({ enum: PUSH_EVENT_KEYS })
  key: PushEventKey;
  /** E1–E9. */
  id: string;
  label: string;
  description: string;
  enabled: boolean;
  default: boolean;
}

/** `GET|PUT /business/:businessId/push/subscriptions/:id`. */
export class PushBusinessPrefsDto {
  businessId: string;
  subscriptionId: string;
  enabled: boolean;
  quietStart: string | null;
  quietEnd: string | null;
  /** The business timezone quiet hours are in. */
  timezone: string;
  /** Only events this role can receive and whose feature is on. */
  @ApiProperty({ type: [PushEventPrefDto] })
  events: PushEventPrefDto[];
}

/** One push the caller got from this business (Owner home alerts, NAT-08). */
export class PushAlertDto {
  id: string;
  @ApiProperty({ enum: PUSH_EVENT_KEYS })
  event: PushEventKey;
  /** E1–E9. */
  eventId: string;
  title: string;
  /** The lock-screen text: never an amount, a name or an item (D-B7). */
  body: string;
  /** The in-app path the notification opened, under the tenant base. */
  path: string | null;
  createdAt: Date;
}

/** `GET /business/:businessId/push/alerts`: the caller's own pushes, last 7 days. */
export class PushAlertListDto {
  @ApiProperty({ type: [PushAlertDto] })
  alerts: PushAlertDto[];
  /** Start of the window (now − 7 days). */
  since: Date;
}
