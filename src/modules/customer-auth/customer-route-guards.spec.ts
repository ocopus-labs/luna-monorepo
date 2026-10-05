import { GUARDS_METADATA } from '@nestjs/common/constants';
import { CustomerAuthGuard } from '../../lib/common/guards/customer-auth.guard';
import { CheckoutAuthGuard } from './checkout-auth.guard';
import { OptionalCustomerAuthGuard } from './optional-customer-auth.guard';
import { CustomerMeController } from './customer-me.controller';
import { OnlineOrderController } from '../customer-order/online-order.controller';
import { ReviewController } from '../review/review.controller';

/**
 * End customers never carry a staff session. The global staff AuthGuard runs
 * before any controller-level guard, so a route protected by a customer guard
 * but *not* marked PUBLIC is unreachable for every shopper (401 before the
 * customer guard ever runs). That shipped once for all of /customer-auth/me and
 * checkout; this pins it.
 */
const CUSTOMER_GUARDS = [
  CustomerAuthGuard,
  CheckoutAuthGuard,
  OptionalCustomerAuthGuard,
];
const CONTROLLERS = [
  CustomerMeController,
  OnlineOrderController,
  ReviewController,
];

type Handler = (...args: unknown[]) => unknown;

function guardsOf(target: object): unknown[] {
  return (Reflect.getMetadata(GUARDS_METADATA, target) as unknown[]) ?? [];
}

function isPublic(handler: Handler, cls: object): boolean {
  return (
    Reflect.getMetadata('PUBLIC', handler) === true ||
    Reflect.getMetadata('PUBLIC', cls) === true
  );
}

describe('customer-guarded routes bypass the staff AuthGuard', () => {
  const cases = CONTROLLERS.flatMap((cls) => {
    const proto = cls.prototype as unknown as Record<string, Handler>;
    return Object.getOwnPropertyNames(proto)
      .filter((name) => name !== 'constructor')
      .map((name) => ({ cls, name, handler: proto[name] }))
      .filter(({ cls, handler }) =>
        [...guardsOf(cls), ...guardsOf(handler)].some((g) =>
          CUSTOMER_GUARDS.includes(g as never),
        ),
      );
  });

  it('finds the customer-guarded routes (sanity)', () => {
    expect(cases.length).toBeGreaterThanOrEqual(15);
  });

  it.each(cases.map((c) => [`${c.cls.name}.${c.name}`, c]))(
    '%s is marked PUBLIC',
    (_label, { cls, handler }) => {
      expect(isPublic(handler, cls)).toBe(true);
    },
  );
});
