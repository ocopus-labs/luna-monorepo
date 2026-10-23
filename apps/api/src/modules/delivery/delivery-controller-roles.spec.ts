import { ConflictException } from '@nestjs/common';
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
      { status: 'delivered' },
      { user: { id: 'u' } } as never,
      { role: USER_ROLES.STAFF } as never,
    );
    expect(res.delivery.customerPhone).toBeNull();
    expect(res.delivery.location).toBeNull();
  });

  it('STAFF: a dispatch-block 409 loses the order balance; MANAGER keeps it', async () => {
    const block = () =>
      new ConflictException({
        code: 'DELIVERY_AWAITING_ONLINE_PAYMENT',
        message: 'Wait for the payment.',
        details: { balanceDue: '540.00', canConvert: true },
      });
    const service = {
      updateDeliveryStatus: jest.fn().mockRejectedValue(block()),
      issueRiderLink: jest.fn().mockRejectedValue(block()),
    };
    const c = new DeliveryController(service as never, {} as never);
    const staff = { role: USER_ROLES.STAFF } as never;
    const err = await c
      .issueRiderLink('biz', 'd-1', { user: { id: 'u' } } as never, staff)
      .catch((e: ConflictException) => e);
    expect((err as ConflictException).getResponse()).toEqual({
      code: 'DELIVERY_AWAITING_ONLINE_PAYMENT',
      message: 'Wait for the payment.',
      details: { canConvert: false },
    });
    const err2 = await c
      .updateDeliveryStatus(
        'biz',
        'd-1',
        { status: 'picked_up' } as never,
        { user: { id: 'u' } } as never,
        staff,
      )
      .catch((e: ConflictException) => e);
    expect(
      JSON.stringify((err2 as ConflictException).getResponse()),
    ).not.toContain('540');
    const err3 = await c
      .issueRiderLink(
        'biz',
        'd-1',
        { user: { id: 'u' } } as never,
        {
          role: USER_ROLES.MANAGER,
        } as never,
      )
      .catch((e: ConflictException) => e);
    expect(
      (err3 as ConflictException).getResponse() as { details: unknown },
    ).toMatchObject({ details: { balanceDue: '540.00' } });
  });
});
