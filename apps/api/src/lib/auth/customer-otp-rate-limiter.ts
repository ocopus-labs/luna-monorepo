import { Injectable, Logger, HttpException, HttpStatus } from '@nestjs/common';
import { phoneKey } from '../common/utils';

// TODO: swap in-memory Maps for Redis when we scale to multi-instance.

type Bucket = { count: number; windowStart: number };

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

  private check(
    store: Map<string, Bucket>,
    key: string,
    opts: LimiterOptions,
    now: number,
    reason: 'phone_hour' | 'phone_day' | 'ip_hour',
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

  assertCanSend(
    phone: string,
    ip: string | null | undefined,
    now: number = Date.now(),
  ): void {
    // Bucket on the canonical number. Keyed on the raw string these caps are
    // bypassed by reformatting — `+91 98765 43210`, `+91-9876543210` and
    // `9876543210` are one handset but three buckets, which turns the OTP
    // endpoint into an SMS-pumping vector against any number an attacker picks.
    const key = phoneKey(phone);
    this.check(
      this.phoneHour,
      key,
      { max: 3, windowMs: 60 * 60 * 1_000 },
      now,
      'phone_hour',
    );
    this.check(
      this.phoneDay,
      key,
      { max: 10, windowMs: 24 * 60 * 60 * 1_000 },
      now,
      'phone_day',
    );
    if (ip) {
      this.check(
        this.ipHour,
        ip,
        { max: 5, windowMs: 60 * 60 * 1_000 },
        now,
        'ip_hour',
      );
    }
  }
}
