import { HttpException, HttpStatus } from '@nestjs/common';
import { CustomerOtpRateLimiter } from './customer-otp-rate-limiter';

describe('CustomerOtpRateLimiter', () => {
  let limiter: CustomerOtpRateLimiter;
  const PHONE = '+15550001234';
  const IP = '203.0.113.1';
  const T0 = 1_000_000_000_000; // arbitrary fixed epoch ms

  beforeEach(() => {
    limiter = new CustomerOtpRateLimiter();
  });

  describe('per-phone hourly limit (max 3)', () => {
    it('allows the first 3 sends within one hour', () => {
      expect(() => limiter.assertCanSend(PHONE, null, T0)).not.toThrow();
      expect(() => limiter.assertCanSend(PHONE, null, T0 + 1)).not.toThrow();
      expect(() => limiter.assertCanSend(PHONE, null, T0 + 2)).not.toThrow();
    });

    it('rejects the 4th send within the same hour', () => {
      limiter.assertCanSend(PHONE, null, T0);
      limiter.assertCanSend(PHONE, null, T0 + 1);
      limiter.assertCanSend(PHONE, null, T0 + 2);
      expect(() => limiter.assertCanSend(PHONE, null, T0 + 3)).toThrow(
        HttpException,
      );
    });

    it('allows a send again after the 1-hour window rolls over', () => {
      limiter.assertCanSend(PHONE, null, T0);
      limiter.assertCanSend(PHONE, null, T0 + 1);
      limiter.assertCanSend(PHONE, null, T0 + 2);
      // 4th in same window → rejected
      expect(() => limiter.assertCanSend(PHONE, null, T0 + 3)).toThrow(
        HttpException,
      );
      // After window expires, allowed again
      const afterWindow = T0 + 60 * 60 * 1_000 + 1;
      expect(() =>
        limiter.assertCanSend(PHONE, null, afterWindow),
      ).not.toThrow();
    });
  });

  describe('per-phone daily limit (max 10)', () => {
    it('allows 10 sends per 24 hours and rejects the 11th', () => {
      // Send 10 times spread across hour windows to avoid the hourly cap (max 3/hr)
      for (let i = 0; i < 10; i++) {
        const hourOffset = Math.floor(i / 3) * (60 * 60 * 1_000 + 1);
        limiter.assertCanSend(PHONE, null, T0 + hourOffset + i * 10);
      }
      // 11th send — still within 24h — should be rejected by day limit
      const withinDay = T0 + 9 * (60 * 60 * 1_000 + 1) + 999;
      expect(() => limiter.assertCanSend(PHONE, null, withinDay)).toThrow(
        HttpException,
      );
    });
  });

  describe('per-IP hourly limit (max 5)', () => {
    it('allows the first 5 sends per IP within one hour', () => {
      // Use distinct phone numbers so phone limit is not hit
      for (let i = 0; i < 5; i++) {
        expect(() =>
          limiter.assertCanSend(`+1555000000${i}`, IP, T0 + i),
        ).not.toThrow();
      }
    });

    it('rejects the 6th send from the same IP within one hour', () => {
      for (let i = 0; i < 5; i++) {
        limiter.assertCanSend(`+1555000000${i}`, IP, T0 + i);
      }
      expect(() => limiter.assertCanSend('+15550000099', IP, T0 + 100)).toThrow(
        HttpException,
      );
    });
  });

  describe('IP check skipped when ip is null/undefined', () => {
    it('does not throw when ip is null', () => {
      expect(() => limiter.assertCanSend(PHONE, null, T0)).not.toThrow();
    });

    it('does not throw when ip is undefined', () => {
      expect(() => limiter.assertCanSend(PHONE, undefined, T0)).not.toThrow();
    });
  });

  describe('rejection type', () => {
    it('throws an HttpException with status 429 on breach', () => {
      limiter.assertCanSend(PHONE, null, T0);
      limiter.assertCanSend(PHONE, null, T0 + 1);
      limiter.assertCanSend(PHONE, null, T0 + 2);
      try {
        limiter.assertCanSend(PHONE, null, T0 + 3);
        fail('Expected HttpException');
      } catch (err) {
        expect(err).toBeInstanceOf(HttpException);
        expect((err as HttpException).getStatus()).toBe(
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    });
  });
});
