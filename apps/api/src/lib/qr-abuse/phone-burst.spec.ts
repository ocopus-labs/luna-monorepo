// The per-phone burst cap on guest orders (QA P2-10/P2-11): 3 placed orders
// per phone per business in 10 minutes, keyed on the canonical number, a 429
// with the channel's code and Retry-After. Only `record` (a placed order)
// uses the budget; `assert` alone never does.
import { HttpException } from '@nestjs/common';
import {
  PHONE_BURST_MAX_ORDERS,
  PHONE_BURST_WINDOW_MS,
  PhoneBurstLimiter,
} from './phone-burst';

const T0 = Date.parse('2026-10-20T10:00:00.000Z');
const MIN = 60_000;

/** The refusal `assert` throws, or null when it allows. */
function refusal(
  limiter: PhoneBurstLimiter,
  businessId: string,
  phone: string,
  now: number,
): HttpException | null {
  try {
    limiter.assert(businessId, phone, now);
    return null;
  } catch (err) {
    return err as HttpException;
  }
}

const bodyOf = (err: HttpException | null) =>
  err?.getResponse() as { code: string; retryAfter: number; message: string };

describe('PhoneBurstLimiter', () => {
  it('the cap is 3 orders in 10 minutes', () => {
    expect(PHONE_BURST_MAX_ORDERS).toBe(3);
    expect(PHONE_BURST_WINDOW_MS).toBe(10 * MIN);
  });

  it('allows 3 placed orders; the 4th within 10 minutes is a 429 QR_PHONE_LIMIT on the qr channel', () => {
    const limiter = new PhoneBurstLimiter('qr');
    for (let i = 0; i < 3; i++) {
      expect(refusal(limiter, 'r-1', '9876543210', T0 + i * MIN)).toBeNull();
      limiter.record('r-1', '9876543210', T0 + i * MIN);
    }
    const err = refusal(limiter, 'r-1', '9876543210', T0 + 3 * MIN);
    expect(err).toBeInstanceOf(HttpException);
    expect(err!.getStatus()).toBe(429);
    expect(bodyOf(err).code).toBe('QR_PHONE_LIMIT');
  });

  it('the online channel refuses with ORDER_PHONE_LIMIT', () => {
    const limiter = new PhoneBurstLimiter('online');
    for (let i = 0; i < 3; i++) limiter.record('r-1', '9876543210', T0);
    const err = refusal(limiter, 'r-1', '9876543210', T0 + MIN);
    expect(err!.getStatus()).toBe(429);
    expect(bodyOf(err).code).toBe('ORDER_PHONE_LIMIT');
  });

  it('retryAfter is the seconds until the oldest order leaves the window', () => {
    const limiter = new PhoneBurstLimiter('qr');
    limiter.record('r-1', '9876543210', T0);
    limiter.record('r-1', '9876543210', T0 + 2 * MIN);
    limiter.record('r-1', '9876543210', T0 + 4 * MIN);
    // At T0+5 min the oldest (T0) frees at T0+10 min: 300 s to go.
    expect(
      bodyOf(refusal(limiter, 'r-1', '9876543210', T0 + 5 * MIN)).retryAfter,
    ).toBe(300);
    // Never 0 or negative, even on the last millisecond.
    expect(
      bodyOf(refusal(limiter, 'r-1', '9876543210', T0 + 10 * MIN - 1))
        .retryAfter,
    ).toBe(1);
  });

  it('the window slides: once the oldest order is 10 minutes old, the phone may order again', () => {
    const limiter = new PhoneBurstLimiter('qr');
    limiter.record('r-1', '9876543210', T0);
    limiter.record('r-1', '9876543210', T0 + MIN);
    limiter.record('r-1', '9876543210', T0 + 2 * MIN);
    expect(refusal(limiter, 'r-1', '9876543210', T0 + 9 * MIN)).not.toBeNull();
    // Exactly 10 min after T0 that order no longer counts (strictly inside).
    expect(refusal(limiter, 'r-1', '9876543210', T0 + 10 * MIN)).toBeNull();
    limiter.record('r-1', '9876543210', T0 + 10 * MIN);
    // T0+1 and T0+2 are still in, plus the new one: full again.
    expect(
      refusal(limiter, 'r-1', '9876543210', T0 + 10 * MIN + 1),
    ).not.toBeNull();
    // Far later, everything has aged out.
    expect(refusal(limiter, 'r-1', '9876543210', T0 + 60 * MIN)).toBeNull();
  });

  it('one bucket per canonical number: +91 98765 43210, 09876543210 and 9876543210 are the same phone', () => {
    const limiter = new PhoneBurstLimiter('qr');
    limiter.record('r-1', '+91 98765 43210', T0);
    limiter.record('r-1', '09876543210', T0);
    limiter.record('r-1', '9876543210', T0);
    for (const phone of ['+919876543210', '98765-43210', ' 9876543210 ']) {
      expect(bodyOf(refusal(limiter, 'r-1', phone, T0 + MIN)).code).toBe(
        'QR_PHONE_LIMIT',
      );
    }
  });

  it('another phone, or the same phone at another business, has its own budget', () => {
    const limiter = new PhoneBurstLimiter('qr');
    for (let i = 0; i < 3; i++) limiter.record('r-1', '9876543210', T0);
    expect(refusal(limiter, 'r-1', '9876500000', T0 + MIN)).toBeNull();
    expect(refusal(limiter, 'r-2', '9876543210', T0 + MIN)).toBeNull();
  });

  it('only record counts: any number of assert calls (refused or failed attempts) use no budget', () => {
    const limiter = new PhoneBurstLimiter('qr');
    for (let i = 0; i < 20; i++) {
      expect(refusal(limiter, 'r-1', '9876543210', T0 + i)).toBeNull();
    }
    limiter.record('r-1', '9876543210', T0 + 100);
    limiter.record('r-1', '9876543210', T0 + 101);
    expect(refusal(limiter, 'r-1', '9876543210', T0 + 102)).toBeNull();
    limiter.record('r-1', '9876543210', T0 + 103);
    expect(refusal(limiter, 'r-1', '9876543210', T0 + 104)).not.toBeNull();
  });

  it('the refusal never echoes the phone number', () => {
    const limiter = new PhoneBurstLimiter('online');
    for (let i = 0; i < 3; i++) limiter.record('r-1', '9876543210', T0);
    const err = refusal(limiter, 'r-1', '9876543210', T0);
    expect(JSON.stringify(err!.getResponse())).not.toContain('9876543210');
  });

  it('a custom max and window are honoured', () => {
    const limiter = new PhoneBurstLimiter('qr', 1, MIN);
    limiter.record('r-1', '9876543210', T0);
    expect(refusal(limiter, 'r-1', '9876543210', T0 + 1)).not.toBeNull();
    expect(refusal(limiter, 'r-1', '9876543210', T0 + MIN)).toBeNull();
  });
});
