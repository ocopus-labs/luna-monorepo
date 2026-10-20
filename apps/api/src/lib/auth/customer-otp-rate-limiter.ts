import { Injectable, Logger, HttpException, HttpStatus } from '@nestjs/common';
import { phoneKey } from '../common/utils';

// TODO: swap in-memory Maps for Redis when we scale to multi-instance.

type Bucket = { count: number; windowStart: number };

const HOUR_MS = 60 * 60 * 1_000;

/** Customer OTP send limits (QA P0-2). */
export const OTP_LIMITS = {
  phoneHour: { max: 3, windowMs: HOUR_MS },
  phoneDay: { max: 10, windowMs: 24 * HOUR_MS },
  deviceHour: { max: 5, windowMs: HOUR_MS },
  /** A ceiling for one address: a restaurant's Wi-Fi or a carrier NAT. */
  ipHour: { max: 30, windowMs: HOUR_MS },
} as const;

interface LimiterOptions {
  max: number;
  windowMs: number;
}

@Injectable()
export class CustomerOtpRateLimiter {
  private readonly logger = new Logger(CustomerOtpRateLimiter.name);
  private readonly phoneHour = new Map<string, Bucket>();
  private readonly phoneDay = new Map<string, Bucket>();
  private readonly ipHour = new Map<string, Bucket>();
  private readonly deviceHour = new Map<string, Bucket>();

  private check(
    store: Map<string, Bucket>,
    key: string,
    opts: LimiterOptions,
    now: number,
    reason: 'phone_hour' | 'phone_day' | 'ip_hour' | 'device_hour',
  ): void {
    const bucket = store.get(key);
    if (!bucket || now - bucket.windowStart >= opts.windowMs) {
      store.set(key, { count: 1, windowStart: now });
      return;
    }
    if (bucket.count >= opts.max) {
      const phoneSuffix = reason.startsWith('phone')
        ? key.slice(-4)
        : undefined;
      this.logger.warn(
        {
          event: 'customer.otp_rate_limited',
          reason,
          ...(phoneSuffix && { phoneSuffix }),
        },
        `OTP rate limit breached (max=${opts.max} per ${opts.windowMs}ms)`,
      );
      throw new HttpException(
        'Too many OTP requests. Please try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    bucket.count += 1;
  }

  /**
   * OTP sends are limited by who is asking (QA P0-2): the phone (3 an hour,
   * 10 a day, the SMS-pumping guard) and the guest device (`x-device-id` /
   * `qr_did`, 5 an hour). The IP keeps only a ceiling (30 an hour): guests
   * on one restaurant Wi-Fi or a carrier NAT share it, so the old 5 an hour
   * per IP refused the sixth guest signing in. A device id is the client's
   * to choose; the phone caps and the IP ceiling still hold without it.
   */
  assertCanSend(
    phone: string,
    ip: string | null | undefined,
    now: number = Date.now(),
    deviceId?: string | null,
  ): void {
    // Bucket on the canonical number. Keyed on the raw string these caps are
    // bypassed by reformatting — `+91 98765 43210`, `+91-9876543210` and
    // `9876543210` are one handset but three buckets, which turns the OTP
    // endpoint into an SMS-pumping vector against any number an attacker picks.
    const key = phoneKey(phone);
    this.check(
      this.phoneHour,
      key,
      OTP_LIMITS.phoneHour,
      now,
      'phone_hour',
    );
    this.check(this.phoneDay, key, OTP_LIMITS.phoneDay, now, 'phone_day');
    if (deviceId) {
      this.check(
        this.deviceHour,
        deviceId,
        OTP_LIMITS.deviceHour,
        now,
        'device_hour',
      );
    }
    if (ip) {
      this.check(this.ipHour, ip, OTP_LIMITS.ipHour, now, 'ip_hour');
    }
  }
}
