import { describe, expect, it } from 'vitest';
import { gatewayAttemptKey, gatewayLabel, parseGatewayAttempt, parseGatewayCheck } from '../src';

// BE-POS-06: the server's pending gateway attempt, as the guard reads it.
describe('gateway attempt', () => {
  const raw = {
    orderId: 'o-1',
    gateway: 'razorpay',
    reference: 'order_rzp1',
    amount: 512.5,
    currency: 'INR',
    startedAt: '2026-10-07T06:30:00.000Z',
    armedAt: '2026-10-07T06:31:00.000Z',
    startedByName: 'Asha',
  };

  it('parses the attempt with the amount in minor units', () => {
    expect(parseGatewayAttempt(raw)).toEqual({
      orderId: 'o-1',
      gateway: 'razorpay',
      reference: 'order_rzp1',
      amountMinor: 51250n,
      currency: 'INR',
      startedAt: '2026-10-07T06:30:00.000Z',
      armedAt: '2026-10-07T06:31:00.000Z',
      startedByName: 'Asha',
    });
  });

  it('null for no attempt or an unknown gateway', () => {
    expect(parseGatewayAttempt(null)).toBeNull();
    expect(parseGatewayAttempt({ ...raw, gateway: 'dodo' })).toBeNull();
  });

  it('a check result: unknown states read as pending (keep the guard)', () => {
    expect(parseGatewayCheck({ state: 'settled', message: 'ok', attempt: null, refundRequired: true })).toEqual({
      state: 'settled',
      message: 'ok',
      attempt: null,
      refundRequired: true,
    });
    expect(parseGatewayCheck({ state: 'weird' }).state).toBe('pending');
    expect(parseGatewayCheck({ state: 'pending', attempt: raw }).attempt?.amountMinor).toBe(51250n);
  });

  it('keys sit under the orders key so an orders invalidation refreshes the guard', () => {
    expect(gatewayAttemptKey('b-1', 'o-1').slice(0, 3)).toEqual(['biz', 'b-1', 'orders']);
    expect(gatewayLabel('stripe')).toBe('Stripe');
  });
});
