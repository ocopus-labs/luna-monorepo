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
