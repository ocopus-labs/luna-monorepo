import { describe, expect, it } from 'vitest';
import { providerLabel, webhookEventLabel } from './webhook-words';

describe('webhook words', () => {
  it('turns provider event names into sentences', () => {
    expect(webhookEventLabel('subscription.renewed')).toBe('Subscription renewed');
    expect(webhookEventLabel('payment_link.paid')).toBe('Payment link paid');
    expect(webhookEventLabel('SUBSCRIPTION.ON_HOLD')).toBe('Subscription on hold');
    expect(webhookEventLabel('smoke.test')).toBe('Test delivery');
    expect(webhookEventLabel('')).toBe('');
  });

  it('names providers', () => {
    expect(providerLabel('razorpay_billing')).toBe('Razorpay billing');
    expect(providerLabel('dodo')).toBe('Dodo');
    expect(providerLabel('new_gateway')).toBe('New gateway');
  });
});
