import { BadRequestException } from '@nestjs/common';
import { isPayAtDoorMethod } from '@ocopus/domain';
import { assertCheckoutMethodAccepted } from './online-checkout';
import { codRefusalError, deliverySettingsFrom } from './online-order-rules';
import { DEFAULT_ONLINE_ORDERING_CONFIG } from './interfaces';

/**
 * CQ-15: what the owner ticks is what a guest can place. UPI and card on
 * pickup / delivery are accepted only when ticked, are paid in person, and
 * follow the same cash-on-delivery rules as cash.
 */
describe('online checkout: in-person methods (CQ-15)', () => {
  it.each(['upi', 'card'])(
    'accepts %s when the owner ticks it, refuses it otherwise',
    (method) => {
      expect(() =>
        assertCheckoutMethodAccepted(['cash', method], method),
      ).not.toThrow();
      let err: unknown;
      try {
        assertCheckoutMethodAccepted(['cash'], method);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as BadRequestException).getResponse()).toMatchObject({
        code: 'PAYMENT_METHOD_NOT_ACCEPTED',
      });
    },
  );

  it.each(['cash', 'upi', 'card'])(
    '%s is paid in person (rider or counter)',
    (method) => {
      expect(isPayAtDoorMethod(method)).toBe(true);
    },
  );

  it.each(['cash', 'upi', 'card'])(
    '%s on delivery follows the COD cap; the gateway does not',
    (method) => {
      const rules = {
        ...deliverySettingsFrom({
          ...DEFAULT_ONLINE_ORDERING_CONFIG,
          acceptsDelivery: true,
        }),
        codCap: 500,
      };
      const input = {
        orderType: 'delivery',
        total: 900,
        verifiedPhone: true,
        isFirstOrder: false,
      };
      expect(
        codRefusalError(rules, method, input)?.getResponse(),
      ).toMatchObject({ code: 'COD_ABOVE_CAP' });
      expect(codRefusalError(rules, 'razorpay', input)).toBeNull();
    },
  );
});
