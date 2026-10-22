import 'reflect-metadata';
import { USER_ROLES } from '@ocopus/domain';
import { WaitlistController } from './waitlist.controller';
import type { WaitlistService } from './waitlist.service';

/**
 * CX13 follow-up: every waitlist entry the staff routes return passes the
 * contact rule. STAFF get the phone's last four digits only; MANAGER+ get
 * the full number. (There is no edit route, so no form can send a masked
 * phone back and wipe the stored one.)
 */
const stored = () => ({
  id: 'w-1',
  restaurantId: 'biz-1',
  customerName: 'Priya',
  customerPhone: '+919876543210',
  partySize: 2,
  status: 'waiting',
  position: 1,
});

const makeController = () => {
  const service = {
    addToWaitlist: jest.fn().mockResolvedValue(stored()),
    getActiveQueue: jest.fn().mockResolvedValue([stored()]),
    notifyCustomer: jest.fn().mockResolvedValue(stored()),
    seatCustomer: jest.fn().mockResolvedValue(stored()),
    cancelEntry: jest.fn().mockResolvedValue(stored()),
    markNoShow: jest.fn().mockResolvedValue(stored()),
  };
  const controller = new WaitlistController(
    service as unknown as WaitlistService,
  );
  return { controller, service };
};

const session = { user: { id: 'u-1', name: 'Asha' } } as never;
const staff = { role: USER_ROLES.STAFF, permissions: [] } as never;
const manager = { role: USER_ROLES.MANAGER, permissions: [] } as never;
const owner = { role: USER_ROLES.RESTAURANT_OWNER, permissions: [] } as never;

type Row = Record<string, unknown>;
const expectMasked = (r: Row) => {
  expect(r.customerPhone).toBeNull();
  expect(r.customerPhoneMasked).toBe('•••• 3210');
  expect(JSON.stringify(r)).not.toContain('9876543210');
};
const expectFull = (r: Row) => {
  expect(r.customerPhone).toBe('+919876543210');
  expect(r.customerPhoneMasked).toBe('•••• 3210');
};

const echoes = (
  c: WaitlistController,
  bu: never,
): Promise<{ entry: unknown }>[] => [
  c.addToWaitlist('biz-1', bu, { customerName: 'Priya', partySize: 2 }),
  c.notifyCustomer('biz-1', bu, 'w-1'),
  c.seatCustomer('biz-1', bu, 'w-1', {}, session),
  c.cancelEntry('biz-1', bu, 'w-1'),
  c.markNoShow('biz-1', bu, 'w-1'),
];

describe('WaitlistController guest contact by role (CX13 follow-up)', () => {
  it('STAFF: the active queue shows the last four digits only', async () => {
    const { controller } = makeController();
    const { queue } = await controller.getActiveQueue('biz-1', staff);
    expectMasked(queue[0]);
  });

  it('STAFF: every action echo is masked', async () => {
    const { controller } = makeController();
    for (const res of await Promise.all(echoes(controller, staff))) {
      expectMasked(res.entry as Row);
    }
  });

  it.each([
    ['MANAGER', manager],
    ['OWNER', owner],
  ])('%s: the queue and every echo keep the full phone', async (_n, bu) => {
    const { controller } = makeController();
    const { queue } = await controller.getActiveQueue('biz-1', bu);
    expectFull(queue[0]);
    for (const res of await Promise.all(echoes(controller, bu))) {
      expectFull(res.entry as Row);
    }
  });

  it('an unknown role fails closed', async () => {
    const { controller } = makeController();
    const { queue } = await controller.getActiveQueue('biz-1', undefined);
    expectMasked(queue[0]);
  });

  it('an entry without a phone gives an empty mask, not a crash', async () => {
    const { controller, service } = makeController();
    service.getActiveQueue.mockResolvedValue([
      { ...stored(), customerPhone: null },
    ]);
    const { queue } = await controller.getActiveQueue('biz-1', staff);
    expect(queue[0]).toMatchObject({
      customerPhone: null,
      customerPhoneMasked: '',
    });
  });
});
