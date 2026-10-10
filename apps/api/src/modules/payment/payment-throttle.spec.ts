// The payment write routes are throttled per cashier, not per IP (load
// benchmark bug #4), on the real controller decorators.
jest.mock('./payment.service', () => ({
  PaymentService: class PaymentService {},
}));

import 'reflect-metadata';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ACTOR_THROTTLE_KEY, ActorThrottlerGuard } from 'src/lib/common';
import {
  PaymentController,
  PAYMENT_WRITE_THROTTLE,
} from './payment.controller';

// `@Throttle` from @nestjs/throttler stores `THROTTLER:LIMIT<name>`.
const IP_THROTTLE_PREFIX = 'THROTTLER:LIMIT';

// Metadata lives on the prototype's function; read it by descriptor so the
// method is never detached from its instance.
const handler = (name: keyof PaymentController): object =>
  Object.getOwnPropertyDescriptor(PaymentController.prototype, name)
    ?.value as object;

describe('PaymentController payment throttling (bench #4)', () => {
  it.each(['createPayment', 'createSplitPayment'] as const)(
    '%s is limited per user + business, sharing the payments bucket',
    (name) => {
      expect(Reflect.getMetadata(ACTOR_THROTTLE_KEY, handler(name))).toBe(
        PAYMENT_WRITE_THROTTLE,
      );
      expect(Reflect.getMetadata(GUARDS_METADATA, handler(name))).toContain(
        ActorThrottlerGuard,
      );
    },
  );

  it.each(['createPayment', 'createSplitPayment'] as const)(
    '%s no longer overrides the global per-IP limits',
    (name) => {
      const ipOverrides = Reflect.getMetadataKeys(handler(name)).filter(
        (k: unknown) =>
          typeof k === 'string' && k.startsWith(IP_THROTTLE_PREFIX),
      );
      expect(ipOverrides).toEqual([]);
    },
  );

  it('limits: a fast cashier never hits them, a runaway client does', () => {
    const { scope, limits } = PAYMENT_WRITE_THROTTLE;
    expect(scope).toBe('payments');
    // Two tender legs, each retried once, inside 2 s.
    expect(limits.short.limit).toBeGreaterThanOrEqual(4);
    expect(limits.short.ttl).toBe(2_000);
    // Sustained ceiling well below a hot loop but above a stack-of-tabs settle.
    expect(limits.medium).toEqual({ ttl: 10_000, limit: 15 });
    expect(limits.long).toEqual({ ttl: 60_000, limit: 60 });
  });
});
