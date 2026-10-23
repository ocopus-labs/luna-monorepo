import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  presentDeliveryBoard,
  presentDeliveryBoardItem,
  staffCollectAmount,
} from './delivery-board-view';
import type { DeliveryBoardItemDto } from './dto/delivery-board.dto';

/** QA-6 P1-2: the board as each role may read it. */
function item(over: Partial<DeliveryBoardItemDto> = {}): DeliveryBoardItemDto {
  return {
    id: 'd1',
    orderId: 'o1',
    status: 'assigned',
    order: {
      id: 'o1',
      orderNumber: 'ORD-1',
      dailyNumber: 7,
      status: 'preparing',
      orderType: 'delivery',
      paymentStatus: 'pending',
      balanceDue: '540.00',
      paymentMethod: 'cash',
      createdAt: '2026-10-23T10:00:00.000Z',
    },
    customerName: 'Asha',
    customerPhone: '+919876543210',
    customerPhoneMasked: '',
    customerAddress: '12 MG Road',
    location: { lat: 12.971599, lng: 77.594566 },
    pinHidden: false,
    notes: null,
    deliveryFee: '40.00',
    feeTax: '7.20',
    zone: null,
    band: null,
    estimatedMinutes: 30,
    etaFrom: null,
    etaTo: null,
    driver: {
      id: 'r1',
      name: 'Ravi',
      phone: '+919800000001',
      vehicleType: 'bike',
    },
    assignedAt: null,
    pickedUpAt: null,
    deliveredAt: null,
    endedAt: null,
    failedReason: null,
    createdAt: '2026-10-23T10:00:00.000Z',
    trackingToken: 'tok-secret',
    trackingExpiresAt: '2026-10-24T10:00:00.000Z',
    riderLinkActive: false,
    riderLinkExpiresAt: null,
    riderLocation: null,
    resolution: null,
    needsAction: false,
    dispatchBlock: null,
    ...over,
  };
}

describe('presentDeliveryBoardItem (QA-6 P1-2)', () => {
  it.each([
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  ])('%s reads everything, plus the masked phone', (role) => {
    const out = presentDeliveryBoardItem(item(), role);
    expect(out.customerPhone).toBe('+919876543210');
    expect(out.customerPhoneMasked).toBe('•••• 3210');
    expect(out.location).toEqual({ lat: 12.971599, lng: 77.594566 });
    expect(out.pinHidden).toBe(false);
    expect(out.deliveryFee).toBe('40.00');
    expect(out.feeTax).toBe('7.20');
    expect(out.order.balanceDue).toBe('540.00');
    expect(out.trackingToken).toBe('tok-secret');
  });

  it.each([USER_ROLES.STAFF, USER_ROLES.ACCOUNTANT, 'SOMETHING_NEW', null])(
    '%s gets last four, no pin, no fee, no token',
    (role) => {
      const out = presentDeliveryBoardItem(item(), role);
      expect(out.customerPhone).toBeNull();
      expect(out.customerPhoneMasked).toBe('•••• 3210');
      expect(out.location).toBeNull();
      expect(out.pinHidden).toBe(true);
      expect(out.deliveryFee).toBeNull();
      expect(out.feeTax).toBeNull();
      expect(out.trackingToken).toBeNull();
      expect(out.trackingExpiresAt).toBeNull();
      // Nothing of the guest's exact contact anywhere in the payload.
      const json = JSON.stringify(out);
      expect(json).not.toContain('9876543210');
      expect(json).not.toContain('12.971599');
      expect(json).not.toContain('tok-secret');
      // Their own work stays: address, driver, status, ids.
      expect(out.customerAddress).toBe('12 MG Road');
      expect(out.driver?.phone).toBe('+919800000001');
      expect(out.status).toBe('assigned');
    },
  );

  it('STAFF keep the cash to collect on an open pay-at-door delivery (QA-5)', () => {
    expect(
      presentDeliveryBoardItem(item(), USER_ROLES.STAFF).order.balanceDue,
    ).toBe('540.00');
  });

  it.each([
    [
      'an online order',
      { order: { ...item().order, paymentMethod: 'razorpay' } },
    ],
    ['a delivered one', { status: 'delivered' }],
    ['a failed one waiting for staff', { status: 'failed', needsAction: true }],
    ['a blocked one', { dispatchBlock: 'not_accepted' }],
    ['nothing due', { order: { ...item().order, balanceDue: '0.00' } }],
  ])('STAFF get no balance on %s', (_label, over) => {
    const out = presentDeliveryBoardItem(item(over), USER_ROLES.STAFF);
    expect(out.order.balanceDue).toBeNull();
  });

  it('no pin → pinHidden false; no phone → empty mask', () => {
    const out = presentDeliveryBoardItem(
      item({ location: null, customerPhone: null }),
      USER_ROLES.STAFF,
    );
    expect(out.pinHidden).toBe(false);
    expect(out.customerPhoneMasked).toBe('');
  });

  it('staffCollectAmount matches the panel rule', () => {
    expect(staffCollectAmount(item())).toBe('540.00');
    // No method (a till order) is paid in person, as the rider page says.
    expect(
      staffCollectAmount(
        item({ order: { ...item().order, paymentMethod: null } }),
      ),
    ).toBe('540.00');
    expect(
      staffCollectAmount(
        item({ order: { ...item().order, paymentMethod: 'online' } }),
      ),
    ).toBeNull();
  });

  it('STAFF: the rider point shows on the way, not once delivered', () => {
    const at = { lat: 12.9716, lng: 77.5946, at: '2026-10-23T10:20:00.000Z' };
    expect(
      presentDeliveryBoardItem(
        item({ status: 'in_transit', riderLocation: at }),
        USER_ROLES.STAFF,
      ).riderLocation,
    ).toEqual(at);
    expect(
      presentDeliveryBoardItem(
        item({ status: 'delivered', riderLocation: at }),
        USER_ROLES.STAFF,
      ).riderLocation,
    ).toBeNull();
    expect(
      presentDeliveryBoardItem(
        item({ status: 'delivered', riderLocation: at }),
        USER_ROLES.MANAGER,
      ).riderLocation,
    ).toEqual(at);
  });

  it('presentDeliveryBoard shapes both columns', () => {
    const board = presentDeliveryBoard(
      { deliveries: [item()], recent: [item({ status: 'delivered' })] },
      USER_ROLES.STAFF,
    );
    expect(board.deliveries[0].customerPhone).toBeNull();
    expect(board.recent[0].customerPhone).toBeNull();
    expect(board.recent[0].location).toBeNull();
  });
});
