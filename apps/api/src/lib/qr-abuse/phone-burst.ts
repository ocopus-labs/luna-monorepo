import { HttpException, HttpStatus } from '@nestjs/common';
import { phoneKey } from 'src/lib/common/utils/phone.util';

/** Orders one phone may place at one business in {@link PHONE_BURST_WINDOW_MS}. */
export const PHONE_BURST_MAX_ORDERS = 3;
export const PHONE_BURST_WINDOW_MS = 10 * 60 * 1000;

/** The refusal's code per channel (QA P2-11). */
const PHONE_LIMIT = {
  qr: { code: 'QR_PHONE_LIMIT' },
  online: { code: 'ORDER_PHONE_LIMIT' },
} as const;

/**
 * The per-phone burst cap on guest orders (QR place and online checkout):
 * at most 3 orders per phone per business in 10 minutes. Keyed on the
 * canonical number, so `+91 98765 43210` and `9876543210` are one bucket.
 *
 * In process memory, like the cooldown it replaces (one instance today;
 * the hourly per-phone cap in Redis, BE-OO-27, holds across instances).
 * Only placed orders count (`record` after the order is written), so a
 * refused or failed attempt doesn't use the guest's budget.
 *
 * A refusal is a 429 with the route's code (QA P2-11: `QR_PHONE_LIMIT` for
 * a QR table, `ORDER_PHONE_LIMIT` online) and `Retry-After` in seconds.
 */
export class PhoneBurstLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly channel: keyof typeof PHONE_LIMIT,
    private readonly max = PHONE_BURST_MAX_ORDERS,
    private readonly windowMs = PHONE_BURST_WINDOW_MS,
  ) {}

  private key(businessId: string, phone: string): string {
    return `${businessId}:${phoneKey(phone)}`;
  }

  private live(key: string, now: number): number[] {
    const cutoff = now - this.windowMs;
    const kept = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (kept.length === 0) this.hits.delete(key);
    else this.hits.set(key, kept);
    return kept;
  }

  /** 429 when this phone already placed `max` orders here in the window. */
  assert(businessId: string, phone: string, now: number = Date.now()): void {
    const kept = this.live(this.key(businessId, phone), now);
    if (kept.length < this.max) return;
    const retryAfter = Math.max(
      1,
      Math.ceil((kept[0] + this.windowMs - now) / 1000),
    );
    throw new HttpException(
      {
        ...PHONE_LIMIT[this.channel],
        message:
          'Too many orders from this phone number. Please wait a few minutes or ask a staff member.',
        retryAfter,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /** Count a placed order. */
  record(businessId: string, phone: string, now: number = Date.now()): void {
    const key = this.key(businessId, phone);
    const kept = this.live(key, now);
    kept.push(now);
    this.hits.set(key, kept);
  }
}
