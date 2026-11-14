import { describe, expect, it } from 'vitest';
import {
  BUSINESS_GATEWAYS,
  ONLINE_PAYMENT_METHODS,
  ONLINE_PAYMENT_METHOD_LABELS,
  defaultOnlinePaymentMethods,
  expectedTenderOf,
  isCheckoutMethodAccepted,
  isPayAtDoorMethod,
} from '../src';

describe('isCheckoutMethodAccepted', () => {
  it('accepts a method the store lists as is', () => {
    for (const m of ONLINE_PAYMENT_METHODS) expect(isCheckoutMethodAccepted([m], m)).toBe(true);
  });

  it('lets the owner’s `online` cover the business’s own gateways', () => {
    for (const g of BUSINESS_GATEWAYS) {
      expect(isCheckoutMethodAccepted(['cash', 'online'], g)).toBe(true);
    }
  });

  it('refuses a gateway when the store does not accept online payment', () => {
    expect(isCheckoutMethodAccepted(['cash'], 'razorpay')).toBe(false);
    expect(isCheckoutMethodAccepted(['cash', 'card'], 'stripe')).toBe(false);
    expect(isCheckoutMethodAccepted([], 'razorpay')).toBe(false);
  });

  it('does not stretch `online` to methods that are not business gateways', () => {
    // Dodo is platform billing, not the business's own gateway (BE-RZP-20).
    expect(isCheckoutMethodAccepted(['online'], 'dodo')).toBe(false);
    expect(isCheckoutMethodAccepted(['online'], 'cash')).toBe(false);
    expect(isCheckoutMethodAccepted(['online'], 'card')).toBe(false);
  });
});

describe('CQ-15: storefront payment defaults and UPI on pickup', () => {
  it('lists UPI on pickup as a storefront method', () => {
    expect(ONLINE_PAYMENT_METHODS).toContain('upi');
    expect(ONLINE_PAYMENT_METHOD_LABELS.upi).toBe('UPI on pickup');
    expect(isCheckoutMethodAccepted(['cash', 'upi'], 'upi')).toBe(true);
    expect(isCheckoutMethodAccepted(['cash'], 'upi')).toBe(false);
    // `online` never stretches to UPI at the counter.
    expect(isCheckoutMethodAccepted(['online'], 'upi')).toBe(false);
  });

  it('defaults to cash, adding Pay online only when payments are ready', () => {
    expect(defaultOnlinePaymentMethods(false)).toEqual(['cash']);
    expect(defaultOnlinePaymentMethods(true)).toEqual(['cash', 'online']);
  });

  it('UPI on pickup is paid in person and expects the UPI tender', () => {
    expect(isPayAtDoorMethod('upi')).toBe(true);
    expect(expectedTenderOf('upi')).toBe('upi');
    expect(expectedTenderOf('cash')).toBe('cash');
    expect(expectedTenderOf('card')).toBe('card');
    for (const prepaid of ['online', 'razorpay', 'stripe', 'dodo', '', null, undefined, 3]) {
      expect(expectedTenderOf(prepaid)).toBeNull();
    }
  });
});
