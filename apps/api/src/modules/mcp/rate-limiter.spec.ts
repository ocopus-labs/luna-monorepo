import { HttpStatus } from '@nestjs/common';
import {
  AuthFailureLimiter,
  FixedWindowRateLimiter,
  RateLimitedException,
  RATE_LIMIT_WINDOW_MS,
} from './rate-limiter';

describe('FixedWindowRateLimiter', () => {
  const KEY = 'key-1';

  it('allows exactly `limit` calls in a window', () => {
    const limiter = new FixedWindowRateLimiter();
    for (let i = 0; i < 5; i++) {
      expect(() => limiter.check(KEY, 5, 1_000)).not.toThrow();
    }
    expect(() => limiter.check(KEY, 5, 1_000)).toThrow(RateLimitedException);
  });

  it('counts each key separately', () => {
    const limiter = new FixedWindowRateLimiter();
    limiter.check('a', 1, 0);
    expect(() => limiter.check('b', 1, 0)).not.toThrow();
    expect(() => limiter.check('a', 1, 0)).toThrow(RateLimitedException);
  });

  it('starts a fresh window once the old one has elapsed', () => {
    const limiter = new FixedWindowRateLimiter();
    limiter.check(KEY, 1, 0);
    expect(() => limiter.check(KEY, 1, 0)).toThrow();
    expect(() => limiter.check(KEY, 1, RATE_LIMIT_WINDOW_MS + 1)).not.toThrow();
  });

  // A 400 told the caller its request was malformed, which is the one thing
  // that was not wrong with it — so nothing backed off.
  it('answers 429, not 400', () => {
    const limiter = new FixedWindowRateLimiter();
    limiter.check(KEY, 1, 0);
    try {
      limiter.check(KEY, 1, 0);
      throw new Error('expected a rate-limit rejection');
    } catch (err) {
      expect(err).toBeInstanceOf(RateLimitedException);
      const e = err as RateLimitedException;
      expect(e.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(e.getResponse()).toMatchObject({ code: 'RATE_LIMITED' });
    }
  });

  it('reports the seconds remaining in the window', () => {
    const limiter = new FixedWindowRateLimiter();
    limiter.check(KEY, 1, 0);
    try {
      limiter.check(KEY, 1, 20_000);
      throw new Error('expected a rate-limit rejection');
    } catch (err) {
      expect((err as RateLimitedException).retryAfterSeconds).toBe(40);
    }
  });

  // `Retry-After: 0` reads as "go ahead", which is the opposite of the
  // instruction a caller at the very end of a window needs.
  it('never advises a retry of zero seconds', () => {
    const limiter = new FixedWindowRateLimiter();
    limiter.check(KEY, 1, 0);
    try {
      limiter.check(KEY, 1, RATE_LIMIT_WINDOW_MS);
      throw new Error('expected a rate-limit rejection');
    } catch (err) {
      expect((err as RateLimitedException).retryAfterSeconds).toBe(1);
    }
  });
});

describe('AuthFailureLimiter (BE-KEY-07)', () => {
  it('lets ten failures through, then 429s the address for the window', () => {
    const limiter = new AuthFailureLimiter(10, 60_000);
    const t0 = 1_000_000;
    for (let i = 0; i < 10; i++) {
      expect(() => limiter.assertAllowed('1.2.3.4', t0)).not.toThrow();
      limiter.recordFailure('1.2.3.4', t0);
    }
    expect(() => limiter.assertAllowed('1.2.3.4', t0 + 1000)).toThrow(
      RateLimitedException,
    );
    // Another address is unaffected, and the window ends.
    expect(() => limiter.assertAllowed('5.6.7.8', t0 + 1000)).not.toThrow();
    expect(() => limiter.assertAllowed('1.2.3.4', t0 + 60_001)).not.toThrow();
  });

  it('stays bounded under many addresses', () => {
    const limiter = new AuthFailureLimiter(10, 60_000, 100);
    for (let i = 0; i < 1000; i++) {
      limiter.recordFailure(`10.0.${i >> 8}.${i & 255}`, 5);
    }
    expect(
      (limiter as unknown as { windows: Map<string, unknown> }).windows.size,
    ).toBeLessThanOrEqual(100);
  });
});
