import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { DeliveryController } from './delivery.controller';

/** QA-6 P1-2: the HTTP board and the status echo read the caller's role. */
const row = () =>
  ({
    id: 'd-1',
    orderId: 'o-1',
    status: 'in_transit',
    order: {
      id: 'o-1',
      balanceDue: '540.00',
      paymentMethod: 'cash',
    },
    customerPhone: '+919876543210',
    customerPhoneMasked: '',
    location: { lat: 12.971599, lng: 77.594566 },
    pinHidden: false,
    deliveryFee: '40.00',
    feeTax: '7.20',
    trackingToken: 'tok-secret',
    trackingExpiresAt: null,
    needsAction: false,
    dispatchBlock: null,
  }) as never;

function controller() {
  const service = {
    getBoard: jest
      .fn()
      .mockResolvedValue({ deliveries: [row()], recent: [row()] }),
    updateDeliveryStatus: jest.fn().mockResolvedValue(row()),
  };
  return new DeliveryController(service as never, {} as never);
}

describe('DeliveryController board by role (QA-6 P1-2)', () => {
  it('STAFF: GET active is masked, with the cash to collect kept', async () => {
    const board = await controller().getActiveDeliveries('biz', {
      role: USER_ROLES.STAFF,
    } as never);
    const d = board.deliveries[0];
    expect(d.customerPhone).toBeNull();
    expect(d.customerPhoneMasked).toBe('•••• 3210');
    expect(d.location).toBeNull();
    expect(d.deliveryFee).toBeNull();
    expect(d.feeTax).toBeNull();
    expect(d.trackingToken).toBeNull();
    expect(d.order.balanceDue).toBe('540.00');
    expect(JSON.stringify(board)).not.toContain('9876543210');
  });

  it('MANAGER: GET active is full', async () => {
    const board = await controller().getActiveDeliveries('biz', {
      role: USER_ROLES.MANAGER,
    } as never);
    expect(board.deliveries[0].customerPhone).toBe('+919876543210');
    expect(board.deliveries[0].trackingToken).toBe('tok-secret');
  });

  it('no business user (fail closed) reads like STAFF', async () => {
    const board = await controller().getActiveDeliveries('biz', undefined);
    expect(board.recent[0].customerPhone).toBeNull();
  });

  it('STAFF: the status change echo is masked', async () => {
    const res = await controller().updateDeliveryStatus(
      'biz',
      'd-1',
      { status: 'delivered' } as never,
      { user: { id: 'u' } } as never,
      { role: USER_ROLES.STAFF } as never,
    );
    expect(res.delivery.customerPhone).toBeNull();
    expect(res.delivery.location).toBeNull();
  });
});
