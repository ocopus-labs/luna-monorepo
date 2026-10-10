jest.mock('better-auth/node', () => ({
  fromNodeHeaders: (h: unknown) => h,
}));
jest.mock('@thallesp/nestjs-better-auth', () => ({
  AuthService: class AuthService {},
}));

import type { Server, Socket } from 'socket.io';
import { OrderGateway } from './order.gateway';
import { TableUpdatedEvent } from 'src/lib/events';

type GatewayArgs = ConstructorParameters<typeof OrderGateway>;
const asSocket = (c: unknown) => c as Socket;

/**
 * The /orders socket namespace streams full order objects (customer phone,
 * address, tracking token). Global HTTP guards never run for sockets, so these
 * tests pin the gateway's own checks: no session -> no business room, no
 * membership -> no business room, and anonymous display rooms only ever get a
 * PII-free ping.
 */

type Opts = {
  user?: { id: string } | null;
  businessUser?: { id: string; role: string; permissions: string[] } | null;
  franchiseIdOfBusiness?: string | null;
  franchiseUser?: { role: string; permissions: string[] } | null;
  restaurantBySlug?: { id: string } | null;
  status?: string;
};

const makeGateway = (opts: Opts = {}) => {
  const getSession = jest
    .fn()
    .mockResolvedValue(opts.user ? { user: opts.user } : null);
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue({ banned: false }),
    },
    franchise: {
      findUnique: jest.fn().mockResolvedValue({ status: 'active' }),
    },
    businessUser: {
      findFirst: jest.fn().mockResolvedValue(opts.businessUser ?? null),
    },
    restaurant: {
      findUnique: jest.fn(
        ({ where }: { where: { id?: string; slug?: string } }) =>
          Promise.resolve(
            where.slug !== undefined
              ? (opts.restaurantBySlug ?? null)
              : {
                  franchiseId: opts.franchiseIdOfBusiness ?? null,
                  status: opts.status ?? 'active',
                },
          ),
      ),
    },
    franchiseUser: {
      findFirst: jest.fn().mockResolvedValue(opts.franchiseUser ?? null),
    },
  };
  const gateway = new OrderGateway(
    { api: { getSession } } as unknown as GatewayArgs[0],
    prisma as unknown as GatewayArgs[1],
  );
  const roomEmit = jest.fn();
  const to = jest.fn(() => ({ emit: roomEmit }));
  gateway.server = { to } as unknown as Server;
  return { gateway, prisma, getSession, to, roomEmit };
};

const makeClient = () => ({
  id: 'sock-1',
  data: {} as Record<string, unknown>,
  handshake: { headers: { cookie: 'better-auth.session_token=abc' } },
  join: jest.fn(),
  leave: jest.fn(),
  emit: jest.fn(),
  disconnect: jest.fn(),
});

describe('OrderGateway', () => {
  describe('handleConnection', () => {
    it('resolves the staff session from the handshake headers', async () => {
      const { gateway, getSession } = makeGateway({ user: { id: 'u1' } });
      const client = makeClient();
      await gateway.handleConnection(asSocket(client));
      expect(getSession).toHaveBeenCalledWith({
        headers: client.handshake.headers,
      });
      expect(client.data.user).toEqual({ id: 'u1' });
      expect(client.disconnect).not.toHaveBeenCalled();
    });

    it('keeps anonymous sockets connected (display board) but marks them anonymous', async () => {
      const { gateway } = makeGateway({ user: null });
      const client = makeClient();
      await gateway.handleConnection(asSocket(client));
      expect(client.data.user).toBeNull();
      expect(client.disconnect).not.toHaveBeenCalled();
    });

    it('treats a session lookup failure as anonymous', async () => {
      const { gateway, getSession } = makeGateway();
      getSession.mockRejectedValueOnce(new Error('db down'));
      const client = makeClient();
      await gateway.handleConnection(asSocket(client));
      expect(client.data.user).toBeNull();
    });
  });

  describe('join:business', () => {
    it('refuses an anonymous socket', async () => {
      const { gateway, prisma } = makeGateway({ user: null });
      const client = makeClient();
      await gateway.handleConnection(asSocket(client));
      const res = await gateway.handleJoinBusiness(asSocket(client), 'biz-1');
      expect(res).toMatchObject({
        event: 'error',
        data: { code: 'UNAUTHENTICATED' },
      });
      expect(client.join).not.toHaveBeenCalled();
      expect(prisma.businessUser.findFirst).not.toHaveBeenCalled();
    });

    it('re-checks the session on every join: a session revoked after connect cannot join', async () => {
      const { gateway, getSession, prisma } = makeGateway({
        user: { id: 'u1' },
        businessUser: { id: 'bu1', role: 'manager', permissions: [] },
      });
      const client = makeClient();
      await gateway.handleConnection(asSocket(client));
      expect(client.data.user).toEqual({ id: 'u1' });

      getSession.mockResolvedValue(null); // signed out / banned since connect
      const res = await gateway.handleJoinBusiness(asSocket(client), 'biz-1');

      expect(res).toMatchObject({
        event: 'error',
        data: { code: 'UNAUTHENTICATED' },
      });
      expect(client.join).not.toHaveBeenCalled();
      expect(prisma.businessUser.findFirst).not.toHaveBeenCalled();
      expect(client.data.user).toBeNull();
    });

    it.each([[''], ['   '], [undefined], [null], [42], [{ id: 'biz-1' }]])(
      'refuses a missing/blank/non-string businessId (%p)',
      async (businessId) => {
        const { gateway } = makeGateway({ user: { id: 'u1' } });
        const client = makeClient();
        const res = await gateway.handleJoinBusiness(
          asSocket(client),
          businessId,
        );
        expect(res).toMatchObject({
          event: 'error',
          data: { code: 'INVALID_BUSINESS_ID' },
        });
        expect(client.join).not.toHaveBeenCalled();
      },
    );

    it('refuses a signed-in user with no membership', async () => {
      const { gateway, prisma } = makeGateway({ user: { id: 'u1' } });
      const client = makeClient();
      await gateway.handleConnection(asSocket(client));
      const res = await gateway.handleJoinBusiness(
        asSocket(client),
        'biz-other',
      );
      expect(res).toMatchObject({
        event: 'error',
        data: { code: 'FORBIDDEN' },
      });
      expect(client.join).not.toHaveBeenCalled();
      expect(prisma.businessUser.findFirst).toHaveBeenCalledWith({
        where: { userId: 'u1', restaurantId: 'biz-other', status: 'active' },
        select: { id: true, role: true, permissions: true },
      });
    });

    it('joins the room for an active member', async () => {
      const { gateway } = makeGateway({
        user: { id: 'u1' },
        businessUser: { id: 'bu1', role: 'staff', permissions: [] },
      });
      const client = makeClient();
      await gateway.handleConnection(asSocket(client));
      const res = await gateway.handleJoinBusiness(asSocket(client), 'biz-1');
      expect(client.join).toHaveBeenCalledWith('business:biz-1');
      expect(res).toEqual({ event: 'joined', data: { businessId: 'biz-1' } });
    });

    it.each([
      ['suspended', 'BUSINESS_SUSPENDED'],
      ['deleted', 'BUSINESS_DELETED'],
    ])('refuses to join a %s business (L5)', async (status, code) => {
      const { gateway } = makeGateway({
        user: { id: 'u1' },
        businessUser: { id: 'bu1', role: 'manager', permissions: [] },
        status,
      });
      const client = makeClient();
      await gateway.handleConnection(asSocket(client));
      const res = await gateway.handleJoinBusiness(asSocket(client), 'biz-1');
      expect(client.join).not.toHaveBeenCalled();
      expect(res).toMatchObject({ data: { code } });
    });

    it('waits for the session when join arrives before handleConnection resolves', async () => {
      const { gateway, getSession } = makeGateway({
        user: { id: 'u1' },
        businessUser: { id: 'bu1', role: 'staff', permissions: [] },
      });
      const client = makeClient();
      const conn = gateway.handleConnection(asSocket(client));
      const res = await gateway.handleJoinBusiness(asSocket(client), 'biz-1');
      await conn;
      expect(res).toEqual({ event: 'joined', data: { businessId: 'biz-1' } });
      // Once at connect, once fresh for the join (revocation re-check).
      expect(getSession).toHaveBeenCalledTimes(2);
    });

    it('allows the franchise fallback for a business in the same franchise', async () => {
      const { gateway, prisma } = makeGateway({
        user: { id: 'u1' },
        businessUser: null,
        franchiseIdOfBusiness: 'fr-1',
        franchiseUser: { role: 'franchise_owner', permissions: [] },
      });
      const client = makeClient();
      const res = await gateway.handleJoinBusiness(asSocket(client), 'biz-1');
      expect(prisma.franchiseUser.findFirst).toHaveBeenCalledWith({
        where: { userId: 'u1', franchiseId: 'fr-1', status: 'active' },
      });
      expect(client.join).toHaveBeenCalledWith('business:biz-1');
      expect(res).toEqual({ event: 'joined', data: { businessId: 'biz-1' } });
    });

    it('refuses when the business has a franchise but the user is not in it', async () => {
      const { gateway } = makeGateway({
        user: { id: 'u1' },
        businessUser: null,
        franchiseIdOfBusiness: 'fr-1',
        franchiseUser: null,
      });
      const client = makeClient();
      const res = await gateway.handleJoinBusiness(asSocket(client), 'biz-1');
      expect(res).toMatchObject({ event: 'error' });
      expect(client.join).not.toHaveBeenCalled();
    });
  });

  describe('display rooms (anonymous order board)', () => {
    it('lets an anonymous socket join the display room by slug', async () => {
      const { gateway } = makeGateway({
        user: null,
        restaurantBySlug: { id: 'biz-1' },
      });
      const client = makeClient();
      await gateway.handleConnection(asSocket(client));
      const res = await gateway.handleJoinDisplay(asSocket(client), 'cafe');
      expect(client.join).toHaveBeenCalledWith('display:biz-1');
      expect(res).toEqual({ event: 'joined:display', data: { slug: 'cafe' } });
    });

    it('refuses an unknown or blank slug', async () => {
      const { gateway } = makeGateway({ restaurantBySlug: null });
      const client = makeClient();
      expect(
        await gateway.handleJoinDisplay(asSocket(client), 'nope'),
      ).toMatchObject({ event: 'error' });
      expect(
        await gateway.handleJoinDisplay(asSocket(client), ''),
      ).toMatchObject({ event: 'error' });
      expect(client.join).not.toHaveBeenCalled();
    });

    it('sends the display room only orderId + status, never the order object', () => {
      const { gateway, to, roomEmit } = makeGateway();
      const order = {
        id: 'o1',
        status: 'ready',
        customerPhone: '+15550001',
        deliveryAddress: '1 Main St',
        trackingToken: 'secret',
      };
      gateway.emitOrderUpdated('biz-1', order);
      expect(to).toHaveBeenCalledWith('business:biz-1');
      expect(to).toHaveBeenCalledWith('display:biz-1');
      // trackingToken is the guest's bearer capability: stripped like PII.
      expect(roomEmit).toHaveBeenCalledWith('order:updated', {
        id: 'o1',
        status: 'ready',
      });
      expect(roomEmit).toHaveBeenCalledWith('display:changed', {
        orderId: 'o1',
        status: 'ready',
      });
    });
  });

  describe('business-room order payloads carry no customer PII (BE-CUS-18)', () => {
    const order = () => ({
      id: 'o1',
      status: 'preparing',
      customerId: 'c1',
      customerInfo: {
        name: 'Priya',
        phone: '+919876543210',
        email: 'priya@gmail.com',
      },
      deliveryAddress: '12 MG Road, Bengaluru',
      customer: {
        id: 'c1',
        name: 'Priya',
        phone: '+919876543210',
        email: 'priya@gmail.com',
        address: { street: '12 MG Road' },
      },
      items: [{ id: 'i1', name: 'Dosa', quantity: 2 }],
    });

    const sent = (roomEmit: jest.Mock, event: string) =>
      JSON.stringify(
        roomEmit.mock.calls
          .filter(([e]) => e === event)
          .map(([, p]) => p as unknown),
      );

    it.each([
      ['order:created', 'emitOrderCreated'],
      ['order:updated', 'emitOrderUpdated'],
    ] as const)('%s has no phone, email or address', (event, method) => {
      const { gateway, roomEmit } = makeGateway();
      const input = order();
      gateway[method]('biz-1', input);
      const payload = sent(roomEmit, event);
      expect(payload).not.toContain('9876543210');
      expect(payload).not.toContain('priya@gmail.com');
      expect(payload).not.toContain('MG Road');
      expect(payload).not.toContain('customerInfo');
      expect(payload).not.toContain('deliveryAddress');
      // What the order screens key on survives.
      expect(payload).toContain('"customerId":"c1"');
      expect(payload).toContain('"customer":{"id":"c1","name":"Priya"}');
      expect(payload).toContain('Dosa');
      // The caller's object is not mutated.
      expect(input.customerInfo.phone).toBe('+919876543210');
    });

    it('item:status strips the nested order too', () => {
      const { gateway, roomEmit } = makeGateway();
      gateway.emitItemStatusChanged('biz-1', {
        orderId: 'o1',
        itemId: 'i1',
        status: 'ready',
        order: order(),
      });
      const payload = sent(roomEmit, 'item:status');
      expect(payload).not.toContain('9876543210');
      expect(payload).not.toContain('MG Road');
      expect(payload).toContain('"itemId":"i1"');
    });
  });

  describe('table:updated (BE-TBL-03)', () => {
    it('relays a table change to the business room only, without PII', () => {
      const { gateway, to, roomEmit } = makeGateway();
      gateway.handleTableUpdated(
        new TableUpdatedEvent('biz-1', 't-4', 'occupied', 'session_started'),
      );
      expect(to).toHaveBeenCalledTimes(1);
      expect(to).toHaveBeenCalledWith('business:biz-1');
      expect(roomEmit).toHaveBeenCalledWith('table:updated', {
        tableId: 't-4',
        status: 'occupied',
        reason: 'session_started',
      });
    });
  });
});
