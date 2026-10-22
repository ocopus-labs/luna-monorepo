import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

// ─────────────────────────── Web push (guest) ───────────────────────────

/** The browser's subscription keys (base64url). */
export class GuestPushKeysDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  @Matches(/^[A-Za-z0-9_=-]+$/)
  p256dh: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @Matches(/^[A-Za-z0-9_=-]+$/)
  auth: string;
}

/**
 * `POST public/push/subscribe`: one browser turning updates on. With a
 * tracking token for one order (the tracker), or without one when signed in
 * (the account page).
 */
export class GuestPushSubscribeDto {
  /** The push service URL (an allow-listed host; sealed at rest, never logged). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  endpoint: string;

  @IsObject()
  @ValidateNested()
  @Type(() => GuestPushKeysDto)
  keys: GuestPushKeysDto;

  /** The order's tracking token, from the tracker. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  trackingToken?: string;

  /** "Chrome on Android", for the account's device list. */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  deviceLabel?: string;

  /** The page language (`en`, `hi`, `mr`); the order's language wins at send time. */
  @IsOptional()
  @IsString()
  @MaxLength(10)
  locale?: string;

  /**
   * A page load's quiet refresh: update the row if it still exists, never
   * create one (a browser removed from the account list stays removed).
   */
  @IsOptional()
  @IsBoolean()
  refresh?: boolean;
}

export class GuestPushRemoveQueryDto {
  /** The order's tracking token (a guest who isn't signed in). */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  trackingToken?: string;
}

export class GuestPushConfigDto {
  /** False when the server has no VAPID keys: hide the switch. */
  enabled: boolean;
  /** The VAPID public key for `pushManager.subscribe`. */
  vapidPublicKey: string | null;
}

export class GuestPushSubscriptionDto {
  id: string;
  /** `account`: every order of the signed-in guest; `order`: this order only. */
  @ApiProperty({ enum: ['account', 'order'] })
  scope: 'account' | 'order';
}

export class GuestPushRemovedDto {
  removed: true;
}

export class GuestPushDeviceDto {
  id: string;
  deviceLabel: string;
  createdAt: string;
  lastUsedAt: string;
}

// ─────────────────────────── Preferences ───────────────────────────

/** One type's switches. A channel the type doesn't use is ignored. */
export class GuestNotifyChannelsDto {
  @IsOptional()
  @IsBoolean()
  email?: boolean;

  @IsOptional()
  @IsBoolean()
  push?: boolean;

  @IsOptional()
  @IsBoolean()
  sms?: boolean;
}

export class GuestNotifyPrefsDto {
  @ValidateNested()
  @Type(() => GuestNotifyChannelsDto)
  orders: GuestNotifyChannelsDto;

  @ValidateNested()
  @Type(() => GuestNotifyChannelsDto)
  bookings: GuestNotifyChannelsDto;

  @ValidateNested()
  @Type(() => GuestNotifyChannelsDto)
  reviewReplies: GuestNotifyChannelsDto;
}

/** `PUT customer-auth/me/notifications`. */
export class UpdateGuestNotifyDto {
  @IsObject()
  @ValidateNested()
  @Type(() => GuestNotifyPrefsDto)
  prefs: GuestNotifyPrefsDto;
}

export class GuestNotifyEmailChannelDto {
  /** Only a verified account email gets messages. */
  available: boolean;
  /** "a•••@gmail.com" when available. */
  address: string | null;
}

export class GuestNotifyPushChannelDto {
  /** False when the server has no VAPID keys. */
  available: boolean;
}

/** `GET|PUT customer-auth/me/notifications`. */
export class GuestNotifySettingsDto {
  prefs: GuestNotifyPrefsDto;
  email: GuestNotifyEmailChannelDto;
  push: GuestNotifyPushChannelDto;
  devices: GuestPushDeviceDto[];
}

export class GuestNotifyUnsubscribedDto {
  /** The type that is now off for email. */
  @ApiProperty({ enum: ['reviewReplies'] })
  type: 'reviewReplies';
}
