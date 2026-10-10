import 'reflect-metadata';
import { HttpException, HttpStatus } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { ThrottlerStorageService } from '@nestjs/throttler';
import {
  ACTOR_THROTTLE_KEY,
  ActorThrottle,
  ActorThrottlerGuard,
  actorThrottleTracker,
  type ActorThrottleOptions,
} from './actor-throttler.guard';

/**
 * Load benchmark bug #4: payment limits keyed on client IP throttled the tills
 * of one restaurant (one NAT address) against each other. The actor throttle
 * keys on the signed-in user + business instead.
 */

const LIMITS: ActorThrottleOptions = {
  scope: 'payments',
  limits: {
    short: { ttl: 2_000, limit: 4 },
    medium: { ttl: 10_000, limit: 15 },
  },
};

class Routes {
  @ActorThrottle(LIMITS)
  pay(this: void) {}

  @ActorThrottle(LIMITS)
  split(this: void) {}

  unthrottled(this: void) {}
}

const req = (userId: string | null, ip: string, businessId = 'biz-1') => ({
  user: userId ? { id: userId } : undefined,
  params: { businessId },
  ip,
  headers: {},
  socket: { remoteAddress: ip },
});

function ctx(
  request: Record<string, unknown>,
  handler: keyof Routes = 'pay',
): { context: ExecutionContext; headers: Record<string, string> } {
  const headers: Record<string, string> = {};
  const response = {
    setHeader: (name: string, value: string) => {
      headers[name] = value;
    },
  };
  const context = {
    getHandler: () => Routes.prototype[handler],
    getClass: () => Routes,
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;
  return { context, headers };
}

describe('actorThrottleTracker', () => {
  it('differs per user, behind the same IP', () => {
    expect(actorThrottleTracker(req('u-1', '203.0.113.7'))).not.toBe(
      actorThrottleTracker(req('u-2', '203.0.113.7')),
    );
  });

  it('is the same for one user across IPs (a till that changes network)', () => {
    expect(actorThrottleTracker(req('u-1', '203.0.113.7'))).toBe(
      actorThrottleTracker(req('u-1', '198.51.100.9')),
    );
  });

  it('differs per business for the same user', () => {
    expect(actorThrottleTracker(req('u-1', '203.0.113.7', 'biz-1'))).not.toBe(
      actorThrottleTracker(req('u-1', '203.0.113.7', 'biz-2')),
    );
  });

  it('falls back to the client IP without a user, never a per-request key', () => {
    const anon = actorThrottleTracker(req(null, '203.0.113.7'));
    expect(anon).toContain('203.0.113.7');
    expect(anon).toBe(actorThrottleTracker(req(null, '203.0.113.7')));
  });
});

describe('ActorThrottle decorator', () => {
  it('records the limits and attaches the guard to the route', () => {
    expect(Reflect.getMetadata(ACTOR_THROTTLE_KEY, Routes.prototype.pay)).toBe(
      LIMITS,
    );
    expect(Reflect.getMetadata(GUARDS_METADATA, Routes.prototype.pay)).toEqual([
      ActorThrottlerGuard,
    ]);
  });
});

describe('ActorThrottlerGuard', () => {
  let storage: ThrottlerStorageService;
  let guard: ActorThrottlerGuard;

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-10-10T12:00:00Z') });
    storage = new ThrottlerStorageService();
    guard = new ActorThrottlerGuard(storage, new Reflector());
  });

  afterEach(() => {
    storage.onApplicationShutdown();
    jest.useRealTimers();
  });

  const hit = (request: Record<string, unknown>, handler?: keyof Routes) =>
    guard.canActivate(ctx(request, handler).context);

  it('passes routes without @ActorThrottle untouched', async () => {
    const spy = jest.spyOn(storage, 'increment');
    for (let i = 0; i < 50; i++) {
      await expect(hit(req('u-1', '1.1.1.1'), 'unthrottled')).resolves.toBe(
        true,
      );
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('enforces the short window per user with RATE_LIMITED and Retry-After', async () => {
    for (let i = 0; i < 4; i++) {
      await expect(hit(req('u-1', '1.1.1.1'))).resolves.toBe(true);
    }
    const { context, headers } = ctx(req('u-1', '1.1.1.1'));
    const err = await guard.canActivate(context).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(
      HttpStatus.TOO_MANY_REQUESTS,
    );
    expect((err as HttpException).getResponse()).toMatchObject({
      code: 'RATE_LIMITED',
    });
    expect(Number(headers['Retry-After'])).toBeGreaterThanOrEqual(1);

    // The window rolls over.
    jest.advanceTimersByTime(2_100);
    await expect(hit(req('u-1', '1.1.1.1'))).resolves.toBe(true);
  });

  it('two cashiers behind one NAT IP do not throttle each other', async () => {
    const nat = '203.0.113.7';
    for (let i = 0; i < 4; i++) {
      await expect(hit(req('cashier-a', nat))).resolves.toBe(true);
    }
    await expect(hit(req('cashier-a', nat))).rejects.toBeInstanceOf(
      HttpException,
    );
    // Cashier A is over their limit; cashier B on the next till is not.
    for (let i = 0; i < 4; i++) {
      await expect(hit(req('cashier-b', nat))).resolves.toBe(true);
    }
  });

  it('one user cannot dodge the limit by changing IP', async () => {
    for (let i = 0; i < 4; i++) {
      await expect(hit(req('u-1', `10.0.0.${i}`))).resolves.toBe(true);
    }
    await expect(hit(req('u-1', '10.0.0.99'))).rejects.toBeInstanceOf(
      HttpException,
    );
  });

  it('routes in one scope share the bucket (single + split payments)', async () => {
    await hit(req('u-1', '1.1.1.1'), 'pay');
    await hit(req('u-1', '1.1.1.1'), 'split');
    await hit(req('u-1', '1.1.1.1'), 'pay');
    await hit(req('u-1', '1.1.1.1'), 'split');
    await expect(hit(req('u-1', '1.1.1.1'), 'pay')).rejects.toBeInstanceOf(
      HttpException,
    );
  });

  it('enforces the medium window on a sustained client under the short limit', async () => {
    // 4 per 2 s fits the short window; the 16th request in 10 s does not.
    let passed = 0;
    let blocked = false;
    for (let burst = 0; burst < 5 && !blocked; burst++) {
      for (let i = 0; i < 4; i++) {
        try {
          await hit(req('u-1', '1.1.1.1'));
          passed += 1;
        } catch {
          blocked = true;
          break;
        }
      }
      jest.advanceTimersByTime(2_001);
    }
    expect(blocked).toBe(true);
    expect(passed).toBe(15);
  });

  it('lets a realistic two-till rush through for both cashiers', async () => {
    // Each cashier closes a bill every 3 s for a minute; every fourth bill is
    // a two-leg split posted back to back. Same restaurant IP.
    const nat = '203.0.113.7';
    for (let t = 0; t < 20; t++) {
      for (const cashier of ['cashier-a', 'cashier-b']) {
        const legs = t % 4 === 3 ? 2 : 1;
        for (let l = 0; l < legs; l++) {
          await expect(hit(req(cashier, nat))).resolves.toBe(true);
        }
      }
      jest.advanceTimersByTime(3_000);
    }
  });
});
