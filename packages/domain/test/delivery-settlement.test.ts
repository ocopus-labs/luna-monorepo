import { describe, expect, it } from 'vitest';
import {
  RIDER_COLLECT_METHODS,
  collectionMatches,
  deliveryDispatchBlock,
  deliveryHoldsOrder,
  deliveryNeedsAction,
  isPayAtDoorMethod,
  isRiderCollectMethod,
} from '../src';

describe('delivery settlement (QA-5)', () => {
  it('a rider collects cash or UPI only', () => {
    expect(RIDER_COLLECT_METHODS).toEqual(['cash', 'upi']);
    expect(isRiderCollectMethod('cash')).toBe(true);
    expect(isRiderCollectMethod('upi')).toBe(true);
    expect(isRiderCollectMethod('card')).toBe(false);
    expect(isRiderCollectMethod(undefined)).toBe(false);
  });

  it('pay at the door: cash, card, or no method (a till order)', () => {
    expect(isPayAtDoorMethod('cash')).toBe(true);
    expect(isPayAtDoorMethod('card')).toBe(true);
    expect(isPayAtDoorMethod(null)).toBe(true);
    expect(isPayAtDoorMethod('online')).toBe(false);
    expect(isPayAtDoorMethod('razorpay')).toBe(false);
  });

  it('dispatch blocks: not accepted, or online payment still due', () => {
    expect(deliveryDispatchBlock({ status: 'pending_approval', paymentMethod: 'cash', balanceDue: 100 })).toBe(
      'not_accepted',
    );
    expect(deliveryDispatchBlock({ status: 'active', paymentMethod: 'online', balanceDue: '669.90' })).toBe(
      'awaiting_online_payment',
    );
    expect(deliveryDispatchBlock({ status: 'active', paymentMethod: 'online', balanceDue: 0 })).toBeNull();
    expect(deliveryDispatchBlock({ status: 'active', paymentMethod: 'cash', balanceDue: 586.96 })).toBeNull();
    expect(deliveryDispatchBlock({ status: 'serving', paymentMethod: null, balanceDue: 10 })).toBeNull();
  });

  it('holds a settled order while the rider has it or a failure waits for staff', () => {
    expect(deliveryHoldsOrder('pending')).toBe(false);
    expect(deliveryHoldsOrder('assigned')).toBe(true);
    expect(deliveryHoldsOrder('picked_up')).toBe(true);
    expect(deliveryHoldsOrder('in_transit')).toBe(true);
    expect(deliveryHoldsOrder('failed')).toBe(true);
    expect(deliveryHoldsOrder('failed', 'pickup')).toBe(false);
    expect(deliveryHoldsOrder('delivered')).toBe(false);
    expect(deliveryHoldsOrder('cancelled')).toBe(false);
    expect(deliveryHoldsOrder(null)).toBe(false);
  });

  it('needs action: failed, undecided, order not cancelled', () => {
    expect(deliveryNeedsAction({ status: 'failed', orderStatus: 'serving' })).toBe(true);
    expect(deliveryNeedsAction({ status: 'failed', resolution: 'pickup', orderStatus: 'serving' })).toBe(false);
    expect(deliveryNeedsAction({ status: 'failed', orderStatus: 'cancelled' })).toBe(false);
    expect(deliveryNeedsAction({ status: 'delivered', orderStatus: 'serving' })).toBe(false);
  });

  it('a collection must match the balance due to the paisa', () => {
    expect(collectionMatches(586.96, 586.96)).toBe(true);
    expect(collectionMatches(586.961, 586.96)).toBe(true);
    expect(collectionMatches(586.9, 586.96)).toBe(false);
    expect(collectionMatches(600, 586.96)).toBe(false);
    expect(collectionMatches(Number.NaN, 586.96)).toBe(false);
  });
});
