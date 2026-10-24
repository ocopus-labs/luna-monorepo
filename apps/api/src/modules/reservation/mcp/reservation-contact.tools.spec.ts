/* eslint-disable @typescript-eslint/no-unsafe-member-access -- parsed tool output is untyped JSON */
import { USER_ROLES } from '@ocopus/domain';
import { registerReservationTools } from './reservation.tools';

/**
 * CX13: the assistant's reservation tools follow the Reservations screen's
 * contact rule. Without `customers:export` (STAFF) the guest's phone is its
 * last four digits only; MANAGER+ see it in full.
 */
const booking = () => ({
  id: 'res-1',
  customerName: 'Priya',
  customerPhone: '+919876543210',
  customerEmail: 'priya@example.test',
});

function harness(permissions: string[], role?: string) {
  const handlers = new Map<
    string,
    (args: unknown) => Promise<{ content: { text: string }[] }>
  >();
  const server = {
    tool: (name: string, ...rest: unknown[]) => {
      handlers.set(name, rest[rest.length - 1] as never);
    },
  };
  const reservationService = {
    findAll: jest.fn().mockResolvedValue({
      reservations: [booking()],
      total: 1,
      limit: 25,
      offset: 0,
    }),
    findById: jest.fn().mockResolvedValue(booking()),
    confirm: jest.fn().mockResolvedValue(booking()),
  };
  const ctx = {
    businessId: 'biz-1',
    userId: 'u-1',
    role,
    hasScope: () => true,
    canDestruct: () => false,
    hasPermission: (p: string) => permissions.includes(p),
    audit: jest.fn().mockResolvedValue(undefined),
    reservationService,
  };
  registerReservationTools(server as never, ctx as never);
  const call = async (name: string, args: unknown = {}) =>
    JSON.parse((await handlers.get(name)(args)).content[0].text) as Record<
      string,
      any
    >;
  return { call };
}

const READ = ['scheduling:read', 'scheduling:update', 'scheduling:create'];

describe('assistant reservation tools: guest contact by role (CX13)', () => {
  it('STAFF (no customers:export) get the last four digits only', async () => {
    const { call } = harness(READ, USER_ROLES.STAFF);
    const list = await call('list-reservations', { limit: 25, offset: 0 });
    expect(list.reservations[0]).toMatchObject({
      customerPhone: null,
      customerEmail: null,
      customerPhoneMasked: '•••• 3210',
    });
    const one = await call('get-reservation', { reservationId: 'res-1' });
    expect(JSON.stringify(one)).not.toContain('9876543210');
  });

  it('MANAGER+ see the full phone', async () => {
    const { call } = harness([...READ, 'customers:export'], USER_ROLES.MANAGER);
    const one = await call('get-reservation', { reservationId: 'res-1' });
    expect(one.customerPhone).toBe('+919876543210');
  });
});
