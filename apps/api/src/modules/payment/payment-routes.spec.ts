// Load PaymentModule's real controller classes (and its real controller
// registration order) without their heavy runtime deps.
// payment.service imports RefundRestockService from the inventory barrel,
// which loads controllers/guards the stubbed src/lib/common lacks.
jest.mock('src/modules/inventory', () => ({
  RefundRestockService: class RefundRestockService {},
}));
jest.mock('src/modules/inventory/inventory.module', () => ({
  InventoryModule: class InventoryModule {},
}));
// Loyalty settles refunds inside the refund transaction (BE-CUS-21).
jest.mock('src/modules/loyalty/loyalty.module', () => ({
  LoyaltyModule: class LoyaltyModule {},
}));
jest.mock('src/modules/loyalty/loyalty.service', () => ({
  LoyaltyService: class LoyaltyService {},
}));
jest.mock('@thallesp/nestjs-better-auth', () => ({
  AllowAnonymous: () => () => undefined,
  Session: () => () => undefined,
}));
jest.mock('src/lib/common', () => ({
  GuestContactInterceptor: jest.requireActual(
    'src/lib/common/interceptors/guest-contact.interceptor',
  ).GuestContactInterceptor,
  ActorThrottle: () => () => undefined,
  BusinessRoles: () => () => undefined,
  generateCsv: jest.fn(),
  clampPagination: jest.fn(),
  generatePaymentNumber: jest.fn(),
  generateReceiptNumber: jest.fn(),
}));
jest.mock('src/modules/prisma/prisma.module', () => ({
  PrismaModule: class PrismaModule {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/business/business.module', () => ({
  BusinessModule: class BusinessModule {},
}));
jest.mock('src/modules/tax', () => ({
  TaxModule: class TaxModule {},
  TaxService: class TaxService {},
}));
jest.mock('src/modules/cash-drawer', () => ({
  CashDrawerModule: class CashDrawerModule {},
  CashDrawerService: class CashDrawerService {},
}));
jest.mock('src/modules/payment-credentials', () => ({
  PaymentCredentialsModule: class PaymentCredentialsModule {},
  PaymentCredentialsService: class PaymentCredentialsService {},
}));
jest.mock('./gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));

import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { match } from 'path-to-regexp';
import { PaymentModule } from './payment.module';

/**
 * Router inspection for B1: Express matches routes in registration order
 * (PaymentModule's `controllers` order, then method order), so a parametric
 * PaymentController route can swallow a static route of a later controller.
 * This rebuilds that table from the real decorators and asks which handler a
 * request actually reaches.
 */

type Route = {
  controller: string;
  handler: string;
  method: RequestMethod;
  path: string;
};

const join = (...parts: string[]) =>
  '/' +
  parts
    .flatMap((p) => p.split('/'))
    .filter(Boolean)
    .join('/');

function routeTable(): Route[] {
  const controllers = Reflect.getMetadata(
    'controllers',
    PaymentModule,
  ) as Array<new (...args: never[]) => unknown>;
  const routes: Route[] = [];
  for (const ctrl of controllers) {
    const base = Reflect.getMetadata(PATH_METADATA, ctrl) as string;
    const proto = ctrl.prototype as Record<string, unknown>;
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === 'constructor') continue;
      const handler = proto[name];
      if (typeof handler !== 'function') continue;
      const path = Reflect.getMetadata(PATH_METADATA, handler) as
        string | undefined;
      if (path === undefined) continue;
      routes.push({
        controller: ctrl.name,
        handler: name,
        method: Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod,
        path: join(base, path),
      });
    }
  }
  return routes;
}

function resolve(method: RequestMethod, url: string): Route | undefined {
  return routeTable().find(
    (r) => r.method === method && match(r.path)(url) !== false,
  );
}

describe('PaymentModule route table', () => {
  it('POST …/payments/stripe/confirm reaches StripeController, not a PaymentController param route', () => {
    const hit = resolve(
      RequestMethod.POST,
      '/business/biz-1/payments/stripe/confirm',
    );
    expect(hit).toMatchObject({
      controller: 'StripeController',
      handler: 'confirmPayment',
    });
  });

  it('POST …/payments/stripe/create-intent reaches StripeController', () => {
    const hit = resolve(
      RequestMethod.POST,
      '/business/biz-1/payments/stripe/create-intent',
    );
    expect(hit?.controller).toBe('StripeController');
  });

  it('self-report confirm/reject reach their PaymentController handlers', () => {
    expect(
      resolve(
        RequestMethod.POST,
        '/business/biz-1/payments/self-reports/p-1/confirm',
      ),
    ).toMatchObject({
      controller: 'PaymentController',
      handler: 'confirmSelfReportedPayment',
    });
    expect(
      resolve(
        RequestMethod.POST,
        '/business/biz-1/payments/self-reports/p-1/reject',
      ),
    ).toMatchObject({
      controller: 'PaymentController',
      handler: 'rejectSelfReportedPayment',
    });
  });

  it('no PaymentController route shadows a later controller route', () => {
    const routes = routeTable();
    const shadowed = routes.flatMap((later, i) =>
      routes
        .slice(0, i)
        .filter(
          (earlier) =>
            earlier.controller !== later.controller &&
            earlier.method === later.method &&
            // Substitute each `:param` with a literal and see whether the
            // earlier route claims the later route's URL.
            match(earlier.path)(later.path.replace(/:[^/]+/g, 'x')) !== false,
        )
        .map((earlier) => `${earlier.path} shadows ${later.path}`),
    );
    expect(shadowed).toEqual([]);
  });

  it('sanity: the old `:paymentId/confirm` pattern would have collided', () => {
    expect(
      match('/business/:businessId/payments/:paymentId/confirm')(
        '/business/biz-1/payments/stripe/confirm',
      ),
    ).not.toBe(false);
  });
});
