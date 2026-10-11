import { describe, expect, it } from 'vitest';
import { BUSINESS_GATEWAYS, ONLINE_PAYMENT_METHODS, isCheckoutMethodAccepted } from '../src';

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
