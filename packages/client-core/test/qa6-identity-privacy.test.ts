import { describe, expect, it } from 'vitest';
import { parseDeliveryBoardItem, parseLoyaltyView } from '../src';

/** QA-6: the STAFF board row and the rewards view's "not collecting" list. */

describe('parseDeliveryBoardItem (QA-6 P1-2)', () => {
  it('reads a STAFF row: masked phone, no pin but pinHidden, no fee', () => {
    const item = parseDeliveryBoardItem({
      id: 'd1',
      orderId: 'o1',
      status: 'assigned',
      order: { id: 'o1', balanceDue: null, paymentMethod: 'online' },
      customerName: 'Asha',
      customerPhone: null,
      customerPhoneMasked: '•••• 3210',
      customerAddress: '12 MG Road',
      location: null,
      pinHidden: true,
      deliveryFee: null,
      feeTax: null,
    });
    expect(item).not.toBeNull();
    expect(item!.customerPhone).toBeNull();
    expect(item!.customerPhoneMasked).toBe('•••• 3210');
    expect(item!.location).toBeNull();
    expect(item!.pinHidden).toBe(true);
    // Nothing to collect reads as zero, so the panel shows no "Collect" line.
    expect(item!.order.balanceDue).toBe('0.00');
  });

  it('reads a MANAGER row in full', () => {
    const item = parseDeliveryBoardItem({
      id: 'd1',
      status: 'assigned',
      order: { id: 'o1', balanceDue: '540.00' },
      customerPhone: '+919876543210',
      customerPhoneMasked: '•••• 3210',
      location: { lat: 12.97, lng: 77.59 },
      pinHidden: false,
      deliveryFee: '40.00',
      feeTax: '7.20',
    });
    expect(item!.customerPhone).toBe('+919876543210');
    expect(item!.location).toEqual({ lat: 12.97, lng: 77.59 });
    expect(item!.pinHidden).toBe(false);
    expect(item!.deliveryFee).toBe('40.00');
  });
});

describe('parseLoyaltyView (QA-6 P1-3)', () => {
  it('splits balances and the places not collecting yet', () => {
    const view = parseLoyaltyView({
      loyalty: [],
      notCollecting: [
        { businessId: 'b1', name: 'Apla Adda', slug: 'apla-adda', logo: null },
        { businessId: 'b2', name: 'No slug' },
      ],
    });
    expect(view.balances).toEqual([]);
    expect(view.notCollecting).toEqual([
      { businessId: 'b1', name: 'Apla Adda', slug: 'apla-adda', logo: null },
    ]);
  });

  it('an older API without the list reads as none', () => {
    expect(parseLoyaltyView({ loyalty: [] }).notCollecting).toEqual([]);
  });
});
