// ORD-3b: an instant sale (`POST …/orders` with `settle`) records payments,
// so it is limited per cashier like a payment, in the same bucket. A plain
// create is not counted. Real controller decorators, real guard and storage.
jest.mock('./order.service', () => ({ OrderService: class OrderService {} }));
jest.mock('./order-rejection.service', () => ({
  OrderRejectionService: class OrderRejectionService {},
}));
jest.mock('@thallesp/nestjs-better-auth', () => ({
  Session: () => () => undefined,
}));

import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { ThrottlerStorageService } from '@nestjs/throttler';
import {
  ACTOR_THROTTLE_KEY,
  ActorThrottlerGuard,
  INSTANT_SALE_THROTTLE,
  PAYMENT_WRITE_THROTTLE,
  carriesSettle,
} from 'src/lib/common';
import { OrderController } from './order.controller';

const createOrder = Object.getOwnPropertyDescriptor(
  OrderController.prototype,
  'createOrder',
)?.value as object;

/** A route that is limited exactly like `POST …/payments`. */
class PaymentRoute {
  pay(this: void) {}
}
Reflect.defineMetadata(
  ACTOR_THROTTLE_KEY,
  PAYMENT_WRITE_THROTTLE,
  PaymentRoute.prototype.pay,
);

const request = (body: unknown, userId = 'cashier-a') => ({
  user: { id: userId },
  params: { businessId: 'biz-1' },
  ip: '203.0.113.7',
  headers: {},
  socket: { remoteAddress: '203.0.113.7' },
  body,
});

const SALE = {
  orderType: 'counter',
  idempotencyKey: 'k',
  items: [],
  settle: { payments: [{ method: 'cash', amount: 100 }] },
};
const PLAIN = { orderType: 'takeaway', items: [] };

function ctx(req: Record<string, unknown>, handler: object, cls: object) {
  return {
    getHandler: () => handler,
    getClass: () => cls,
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => ({ setHeader: () => undefined }),
    }),
  } as unknown as ExecutionContext;
}

describe('POST …/orders instant sale throttle (ORD-3b)', () => {
  let storage: ThrottlerStorageService;
  let guard: ActorThrottlerGuard;

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-10-25T12:00:00Z') });
    storage = new ThrottlerStorageService();
    guard = new ActorThrottlerGuard(storage, new Reflector());
  });

  afterEach(() => {
    storage.onApplicationShutdown();
    jest.useRealTimers();
  });

  const create = (body: unknown, userId?: string) =>
    guard.canActivate(
      ctx(request(body, userId), createOrder, OrderController),
    );
  const pay = (userId?: string) =>
    guard.canActivate(
      ctx(request({}, userId), PaymentRoute.prototype.pay, PaymentRoute),
    );

  it('the route carries the actor guard with the payments limits', () => {
    expect(Reflect.getMetadata(ACTOR_THROTTLE_KEY, createOrder)).toBe(
      INSTANT_SALE_THROTTLE,
    );
    expect(Reflect.getMetadata(GUARDS_METADATA, createOrder)).toContain(
      ActorThrottlerGuard,
    );
    expect(INSTANT_SALE_THROTTLE.scope).toBe(PAYMENT_WRITE_THROTTLE.scope);
    expect(INSTANT_SALE_THROTTLE.limits).toBe(PAYMENT_WRITE_THROTTLE.limits);
  });

  it('only a body with settle counts', () => {
    expect(carriesSettle(request(SALE))).toBe(true);
    expect(carriesSettle(request(PLAIN))).toBe(false);
    expect(carriesSettle(request({ ...PLAIN, settle: null }))).toBe(false);
    expect(carriesSettle(request(undefined))).toBe(false);
  });

  it('a plain create is never counted, however fast', async () => {
    const spy = jest.spyOn(storage, 'increment');
    for (let i = 0; i < 30; i++) {
      await expect(create(PLAIN)).resolves.toBe(true);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('instant sales are limited per cashier: the 5th in 2 s is a 429', async () => {
    for (let i = 0; i < 4; i++) await expect(create(SALE)).resolves.toBe(true);
    const err = await create(SALE).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(429);
    expect((err as HttpException).getResponse()).toMatchObject({
      code: 'RATE_LIMITED',
    });
    // The next till behind the same NAT address is not affected.
    await expect(create(SALE, 'cashier-b')).resolves.toBe(true);
    // Nor is a plain create by the throttled cashier.
    await expect(create(PLAIN)).resolves.toBe(true);
    jest.advanceTimersByTime(2_100);
    await expect(create(SALE)).resolves.toBe(true);
  });

  it('shares the bucket with payments, so alternating does not double it', async () => {
    await create(SALE);
    await pay();
    await create(SALE);
    await pay();
    await expect(pay()).rejects.toBeInstanceOf(HttpException);
    await expect(create(SALE)).rejects.toBeInstanceOf(HttpException);
  });
});
