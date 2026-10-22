import 'reflect-metadata';
import { USER_ROLES } from '@ocopus/domain';
import { ReservationController } from './reservation.controller';
import type { ReservationService } from './reservation.service';

/**
 * CX13 follow-up to CX12: every reservation the staff routes return passes
 * the contact rule. STAFF (the Reservations list, a booking's detail, the
 * Online requests queue, each action's echo) get the phone's last four
 * digits only; MANAGER+ get the full number. A STAFF edit can't wipe a
 * stored phone it never saw.
 */
const stored = () => ({
  id: 'res-1',
  restaurantId: 'biz-1',
  customerName: 'Priya',
  customerPhone: '+919876543210',
  customerEmail: 'priya@example.test',
  source: 'online',
  status: 'pending',
});

const makeController = () => {
  const service = {
    create: jest.fn().mockResolvedValue(stored()),
    findAll: jest.fn().mockResolvedValue({
      reservations: [stored()],
      total: 1,
      limit: 20,
      offset: 0,
    }),
    findById: jest.fn().mockResolvedValue(stored()),
    update: jest.fn().mockResolvedValue(stored()),
    confirm: jest.fn().mockResolvedValue(stored()),
    cancel: jest.fn().mockResolvedValue(stored()),
    reject: jest.fn().mockResolvedValue(stored()),
    seat: jest.fn().mockResolvedValue(stored()),
    complete: jest.fn().mockResolvedValue(stored()),
    markNoShow: jest.fn().mockResolvedValue(stored()),
  };
  const controller = new ReservationController(
    service as unknown as ReservationService,
  );
  return { controller, service };
};

const session = { user: { id: 'u-1', name: 'Asha' } } as never;
const staff = { role: USER_ROLES.STAFF, permissions: [] };
const manager = { role: USER_ROLES.MANAGER, permissions: [] };

type Row = Record<string, unknown>;
const expectMasked = (r: Row) => {
  expect(r.customerPhone).toBeNull();
  expect(r.customerEmail).toBeNull();
  expect(r.customerPhoneMasked).toBe('•••• 3210');
  expect(JSON.stringify(r)).not.toContain('9876543210');
};

describe('ReservationController guest contact by role (CX13)', () => {
  it('STAFF: the list and the online queue show the last four digits only', async () => {
    const { controller, service } = makeController();
    const list = await controller.findAll('biz-1', staff, {} as never);
    expectMasked(list.reservations[0] as Row);

    const queue = await controller.findAll('biz-1', staff, {
      source: 'online',
      status: 'pending',
    } as never);
    expect(service.findAll).toHaveBeenLastCalledWith(
      'biz-1',
      expect.objectContaining({ source: 'online' }),
    );
    expectMasked(queue.reservations[0] as Row);
  });

  it('STAFF: a booking detail and every action echo are masked', async () => {
    const { controller } = makeController();
    expectMasked(
      (await controller.findById('biz-1', staff, 'res-1')).reservation as Row,
    );
    expectMasked(
      (await controller.confirm('biz-1', staff, 'res-1', session))
        .reservation as Row,
    );
    expectMasked(
      (await controller.cancel('biz-1', staff, 'res-1', {}, session))
        .reservation as Row,
    );
    expectMasked(
      (await controller.seat('biz-1', staff, 'res-1', {}, session))
        .reservation as Row,
    );
    expectMasked(
      (await controller.complete('biz-1', staff, 'res-1', session))
        .reservation as Row,
    );
    expectMasked(
      (await controller.noShow('biz-1', staff, 'res-1', session))
        .reservation as Row,
    );
    expectMasked(
      (
        await controller.reject('biz-1', 'res-1', {}, session, {
          businessUser: { role: USER_ROLES.STAFF },
        })
      ).reservation as Row,
    );
    expectMasked(
      (
        await controller.create(
          'biz-1',
          staff,
          { customerName: 'Priya' } as never,
          session,
        )
      ).reservation as Row,
    );
  });

  it('ACCOUNTANT reads are masked too', async () => {
    const { controller } = makeController();
    const list = await controller.findAll(
      'biz-1',
      { role: USER_ROLES.ACCOUNTANT, permissions: [] },
      {} as never,
    );
    expectMasked(list.reservations[0] as Row);
  });

  it('MANAGER+ keep the full phone (for the call action)', async () => {
    const { controller } = makeController();
    const list = await controller.findAll('biz-1', manager, {} as never);
    expect(list.reservations[0]).toMatchObject({
      customerPhone: '+919876543210',
      customerEmail: 'priya@example.test',
      customerPhoneMasked: '•••• 3210',
    });
    const owner = await controller.findById(
      'biz-1',
      { role: USER_ROLES.RESTAURANT_OWNER, permissions: [] },
      'res-1',
    );
    expect(owner.reservation).toMatchObject({
      customerPhone: '+919876543210',
    });
  });

  it('a STAFF edit with an empty phone keeps the stored one; a new number still saves', async () => {
    const { controller, service } = makeController();
    await controller.update(
      'biz-1',
      staff,
      'res-1',
      { customerName: 'Priya', customerPhone: '', customerEmail: '' } as never,
      session,
    );
    const dto = service.update.mock.calls[0][2] as Row;
    expect(dto).not.toHaveProperty('customerPhone');
    expect(dto).not.toHaveProperty('customerEmail');

    await controller.update(
      'biz-1',
      staff,
      'res-1',
      { customerName: 'Priya', customerPhone: '+918888800001' } as never,
      session,
    );
    expect(service.update.mock.calls[1][2]).toMatchObject({
      customerPhone: '+918888800001',
    });
  });

  it('a MANAGER can clear a phone', async () => {
    const { controller, service } = makeController();
    await controller.update(
      'biz-1',
      manager,
      'res-1',
      { customerName: 'Priya', customerPhone: '' } as never,
      session,
    );
    expect(service.update.mock.calls[0][2]).toMatchObject({
      customerPhone: '',
    });
  });
});
