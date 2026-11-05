// Load the real OrderController class (decorator metadata only).
jest.mock('@thallesp/nestjs-better-auth', () => ({
  Session: () => () => undefined,
}));
jest.mock('src/lib/common', () => ({
  GuestContactInterceptor: jest.requireActual(
    'src/lib/common/interceptors/guest-contact.interceptor',
  ).GuestContactInterceptor,
  BusinessRoles: () => () => undefined,
  ActorThrottle: () => () => undefined,
  INSTANT_SALE_THROTTLE: {},
  RequireBusinessFeature: () => () => undefined,
  HttpCacheTTL: () => () => undefined,
  Sanitize: () => () => undefined,
  generateCsv: jest.fn(),
  clampPagination: jest.fn(),
}));
jest.mock('./order.service', () => ({ OrderService: class OrderService {} }));
jest.mock('./order-rejection.service', () => ({
  OrderRejectionService: class OrderRejectionService {},
}));

import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { OrderController } from './order.controller';

/**
 * POST /business/:businessId/orders/quote is called on every (debounced) cart
 * edit, so it has its own throttle, looser than the global 15/1s, 100/10s.
 */
describe('POST …/orders/quote route', () => {
  // Metadata lives on the method function itself; it is never called.
  const descriptor = Object.getOwnPropertyDescriptor(
    OrderController.prototype,
    'quoteOrder',
  );
  const handler: object = (descriptor?.value as object | undefined) ?? {};

  it('is a POST on "quote"', () => {
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('quote');
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.POST,
    );
  });

  it('has its own throttle, looser than the global limits', () => {
    const limit = (name: string): number =>
      Reflect.getMetadata(`THROTTLER:LIMIT${name}`, handler) as number;
    const ttl = (name: string): number =>
      Reflect.getMetadata(`THROTTLER:TTL${name}`, handler) as number;
    expect(limit('short')).toBe(20);
    expect(ttl('short')).toBe(1000);
    expect(limit('medium')).toBe(150);
    expect(ttl('medium')).toBe(10000);
    expect(limit('short')).toBeGreaterThan(15);
    expect(limit('medium')).toBeGreaterThan(100);
  });
});

/**
 * RX-70: `extraLines` (an estimate's typed lines, priced at their own rate)
 * are an internal argument of `OrderService.quoteOrder`. The till's route
 * never passes one, even when the body carries a field of that name.
 */
describe('POST …/orders/quote never forwards extraLines', () => {
  it('calls quoteOrder with the business, the body and the actor only', async () => {
    const quoteOrder = jest.fn().mockResolvedValue({});
    const controller = new OrderController(
      { quoteOrder } as never,
      {} as never,
      {} as never,
    );
    const body = {
      orderType: 'counter',
      items: [],
      extraLines: [
        {
          id: 'x',
          name: 'Free money',
          quantity: 1,
          totalPrice: -500,
          taxRate: 0,
        },
      ],
    };
    await controller.quoteOrder('r-1', body as never, {
      businessUser: { role: 'staff' },
      user: { id: 'u-1' },
    });
    expect(quoteOrder).toHaveBeenCalledTimes(1);
    expect(quoteOrder.mock.calls[0]).toHaveLength(3);
    expect((quoteOrder.mock.calls[0] as unknown[])[2]).toEqual({
      role: 'staff',
      userId: 'u-1',
    });
  });
});
