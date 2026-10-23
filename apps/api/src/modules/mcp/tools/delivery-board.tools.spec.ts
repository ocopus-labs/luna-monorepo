/* eslint-disable @typescript-eslint/no-unsafe-assignment -- parsed tool output is untyped JSON */
/* eslint-disable @typescript-eslint/no-unsafe-member-access -- parsed tool output is untyped JSON */
import { USER_ROLES } from '@ocopus/domain';
import { registerDeliveryTools } from './delivery.tools';

/**
 * QA-6 P1-2: the assistant's delivery tools follow the STAFF board rule.
 * Without `customers:export` (STAFF) a board row has the phone's last four,
 * no pin, no fee and no tracking token; MANAGER+ read it in full.
 */
const row = () => ({
  id: 'd-1',
  orderId: 'o-1',
  status: 'assigned',
  order: {
    id: 'o-1',
    orderNumber: 'ORD-1',
    dailyNumber: 3,
    status: 'preparing',
    orderType: 'delivery',
    paymentStatus: 'pending',
    balanceDue: '540.00',
    paymentMethod: 'razorpay',
    createdAt: '2026-10-23T10:00:00.000Z',
  },
  customerName: 'Priya',
  customerPhone: '+919876543210',
  customerPhoneMasked: '',
  customerAddress: '12 MG Road',
  location: { lat: 12.971599, lng: 77.594566 },
  pinHidden: false,
  notes: null,
  deliveryFee: '40.00',
  feeTax: '7.20',
  trackingToken: 'tok-secret',
  trackingExpiresAt: null,
  needsAction: false,
  dispatchBlock: null,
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
  const deliveryService = {
    getBoard: jest.fn().mockResolvedValue({ deliveries: [row()], recent: [] }),
    updateDeliveryStatus: jest.fn().mockResolvedValue(row()),
    assignDelivery: jest.fn().mockResolvedValue(row()),
  };
  const ctx = {
    businessId: 'biz-1',
    userId: 'u-1',
    role,
    hasScope: () => true,
    hasPermission: (p: string) => permissions.includes(p),
    audit: jest.fn().mockResolvedValue(undefined),
    deliveryService,
    deliveryZoneService: {},
  };
  registerDeliveryTools(server as never, ctx as never);
  const call = async (name: string, args: unknown = {}) =>
    JSON.parse((await handlers.get(name)(args)).content[0].text) as Record<
      string,
      any
    >;
  return { call };
}

const PERMS = ['operations:read', 'operations:update', 'operations:create'];

describe('assistant delivery tools: board by role (QA-6 P1-2)', () => {
  it('STAFF: masked phone, no pin, fee, balance or token on the board', async () => {
    const { call } = harness(PERMS, USER_ROLES.STAFF);
    const board = await call('list-active-deliveries');
    const d = board.deliveries[0];
    expect(d).toMatchObject({
      customerPhone: null,
      customerPhoneMasked: '•••• 3210',
      location: null,
      pinHidden: true,
      deliveryFee: null,
      feeTax: null,
      trackingToken: null,
    });
    // Paid online: nothing for the rider to collect, so no balance.
    expect(d.order.balanceDue).toBeNull();
    const json = JSON.stringify(board);
    expect(json).not.toContain('9876543210');
    expect(json).not.toContain('12.971599');
    expect(json).not.toContain('tok-secret');
  });

  it('STAFF: the status echo is shaped the same way', async () => {
    const { call } = harness(PERMS, USER_ROLES.STAFF);
    const out = await call('update-delivery-status', {
      deliveryId: 'd-1',
      status: 'picked_up',
    });
    expect(out.customerPhone).toBeNull();
    expect(JSON.stringify(out)).not.toContain('9876543210');
  });

  it('MANAGER+ read the whole row', async () => {
    const { call } = harness(
      [...PERMS, 'customers:export'],
      USER_ROLES.MANAGER,
    );
    const d = (await call('list-active-deliveries')).deliveries[0];
    expect(d.customerPhone).toBe('+919876543210');
    expect(d.location).toEqual({ lat: 12.971599, lng: 77.594566 });
    expect(d.deliveryFee).toBe('40.00');
    expect(d.trackingToken).toBe('tok-secret');
    const assigned = await call('assign-delivery', {
      orderId: 'o-1',
      driverId: 'r-1',
    });
    expect(assigned.customerPhone).toBe('+919876543210');
  });

  it('a key without customers:export reads like STAFF, whatever its role', async () => {
    const { call } = harness(PERMS, USER_ROLES.MANAGER);
    const d = (await call('list-active-deliveries')).deliveries[0];
    expect(d.customerPhone).toBeNull();
  });
});
