jest.mock('better-auth/node', () => ({
  fromNodeHeaders: (h: unknown) => h,
}));
jest.mock('@thallesp/nestjs-better-auth', () => ({
  AuthService: class AuthService {},
}));

import type { Server, Socket } from 'socket.io';
import { OrderGateway } from './order.gateway';
import {
  CatalogChangedEvent,
  MemberChangedEvent,
  SettingsChangedEvent,
  TableUpdatedEvent,
} from 'src/lib/events';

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
  restaurantBySlug?: {
    id: string;
    name?: string;
    status?: string;
    settings?: unknown;
  } | null;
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
    business: {
      findUnique: jest.fn(
        ({ where }: { where: { id?: string; slug?: string } }) =>
          Promise.resolve(
            where.slug !== undefined
              ? (opts.restaurantBySlug ?? null)
              : {
                  franchiseId: opts.franchiseIdOfBusiness ?? null,
                  status: opts.status ?? 'active',
                  slug: 'cafe',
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
  const socketsLeave = jest.fn();
  const inRoom = jest.fn(() => ({ socketsLeave }));
  gateway.server = { to, in: inRoom } as unknown as Server;
  return { gateway, prisma, getSession, to, roomEmit, inRoom, socketsLeave };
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
  describe('remote approval relay (BE-NAT-01)', () => {
    it('tells the business room the request id and status only', () => {
      const { gateway, to, roomEmit } = makeGateway({});
      gateway.handleManagerApprovalChanged({
        businessId: 'biz-1',
        requestId: 'mar-1',
        status: 'approved',
      });
      expect(to).toHaveBeenCalledWith('business:biz-1');
      expect(roomEmit).toHaveBeenCalledWith('approval:changed', {
        requestId: 'mar-1',
        status: 'approved',
      });
    });
  });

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
        where: { userId: 'u1', businessId: 'biz-other', status: 'active' },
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
      expect(prisma.franchiseUser.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: 'u1', franchiseId: 'fr-1', status: 'active' },
        }),
      );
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
    const board = (over: Record<string, unknown> = {}) => ({
      id: 'biz-1',
      name: 'Cafe',
      status: 'active',
      settings: { display: { publicBoard: true } },
      ...over,
    });
    const flush = () => new Promise((r) => setImmediate(r));

    it('lets an anonymous socket join a public board by slug, in the public room', async () => {
      const { gateway } = makeGateway({
        user: null,
        restaurantBySlug: board(),
      });
      const client = makeClient();
      await gateway.handleConnection(asSocket(client));
      const res = await gateway.handleJoinDisplay(asSocket(client), 'cafe');
      expect(client.join).toHaveBeenCalledWith('display-public:biz-1');
      expect(client.join).not.toHaveBeenCalledWith('display:biz-1');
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

    it('sends the display room only numbers and status, never the order object', async () => {
      const { gateway, to, roomEmit } = makeGateway();
      const order = {
        id: 'o1',
        status: 'ready',
        orderNumber: 'ORD-AB12-9F21',
        dailyNumber: 41,
        timestamps: { readyAt: '2026-10-11T10:00:00.000Z' },
        customerPhone: '+15550001',
        customerInfo: { name: 'Priya' },
        deliveryAddress: '1 Main St',
        trackingToken: 'secret',
      };
      gateway.emitOrderUpdated('biz-1', order);
      await flush();
      expect(to).toHaveBeenCalledWith('business:biz-1');
      expect(to).toHaveBeenCalledWith('display:biz-1');
      // trackingToken is the guest's bearer capability: stripped like PII.
      expect(roomEmit).toHaveBeenCalledWith(
        'order:updated',
        expect.objectContaining({ id: 'o1', status: 'ready' }),
      );
      // BE-PUB-06: the ping adds only the call number and readyAt.
      const calls = roomEmit.mock.calls as unknown as [string, unknown][];
      const ping = calls.find(([e]) => e === 'display:changed')?.[1];
      expect(ping).toEqual({
        orderId: 'o1',
        status: 'ready',
        callNumber: '41',
        readyAt: '2026-10-11T10:00:00.000Z',
      });
      expect(JSON.stringify(ping)).not.toMatch(/Priya|5550001|Main St|secret/);
    });

    it('drops the queue memo before the ping goes out (BE-PUB-05)', async () => {
      const { gateway, roomEmit } = makeGateway();
      const order: string[] = [];
      const display = (gateway as unknown as { display: { changed: unknown } })
        .display;
      jest
        .spyOn(display as { changed: (id: string) => Promise<void> }, 'changed')
        .mockImplementation((id: string) => {
          order.push(`changed:${id}`);
          return Promise.resolve();
        });
      roomEmit.mockImplementation((e: string) => order.push(e));
      gateway.emitOrderCompleted('biz-1', 'o1');
      await flush();
      expect(order.slice(0, 3)).toEqual([
        'order:completed',
        'changed:biz-1',
        'display:changed',
      ]);
    });

    it('answers NOT_FOUND to an anonymous socket when the board is off (BE-PUB-01)', async () => {
      const { gateway } = makeGateway({
        user: null,
        restaurantBySlug: board({ settings: {} }),
      });
      const client = makeClient();
      const res = await gateway.handleJoinDisplay(asSocket(client), 'cafe');
      expect(res).toMatchObject({
        event: 'error',
        data: { code: 'NOT_FOUND' },
      });
      expect(client.join).not.toHaveBeenCalled();
    });

    it('lets a member join with the board off (staff hall board)', async () => {
      const { gateway } = makeGateway({
        user: { id: 'u1' },
        businessUser: { id: 'bu-1', role: 'staff', permissions: [] },
        restaurantBySlug: board({ settings: {} }),
      });
      const client = makeClient();
      const res = await gateway.handleJoinDisplay(asSocket(client), 'cafe');
      expect(client.join).toHaveBeenCalledWith('display:biz-1');
      expect(res).toEqual({ event: 'joined:display', data: { slug: 'cafe' } });
    });

    it('judges a public screen as a passer-by, whatever cookie it carries', async () => {
      // A TV a manager once signed in on: the session is a member, but the
      // screen says it is public, so a board that is off stays closed.
      const off = makeGateway({
        user: { id: 'u1' },
        businessUser: { id: 'bu-1', role: 'manager', permissions: [] },
        restaurantBySlug: board({ settings: {} }),
      });
      const tv = makeClient();
      expect(
        await off.gateway.handleJoinDisplay(asSocket(tv), {
          slug: 'cafe',
          audience: 'public',
        }),
      ).toMatchObject({ data: { code: 'NOT_FOUND' } });
      expect(tv.join).not.toHaveBeenCalled();

      const on = makeGateway({
        user: { id: 'u1' },
        businessUser: { id: 'bu-1', role: 'manager', permissions: [] },
        restaurantBySlug: board(),
      });
      const tv2 = makeClient();
      await on.gateway.handleJoinDisplay(asSocket(tv2), {
        slug: 'cafe',
        audience: 'public',
      });
      expect(tv2.join).toHaveBeenCalledWith('display-public:biz-1');
    });

    it('answers an off board NOT_FOUND before revealing a suspension', async () => {
      const { gateway } = makeGateway({
        user: null,
        restaurantBySlug: board({ status: 'suspended', settings: {} }),
      });
      expect(
        await gateway.handleJoinDisplay(asSocket(makeClient()), 'cafe'),
      ).toMatchObject({ data: { code: 'NOT_FOUND' } });
    });

    it('pings public screens like the public feed: no delivery, nothing awaiting approval', async () => {
      const { gateway, to, roomEmit } = makeGateway({
        restaurantBySlug: board(),
      });
      const sentTo = () =>
        (to.mock.calls as unknown as [string][]).map(([room]) => room);
      gateway.emitOrderUpdated('biz-1', {
        id: 'd1',
        status: 'preparing',
        orderType: 'delivery',
      });
      gateway.emitOrderCreated('biz-1', {
        id: 'p1',
        status: 'pending_approval',
        orderType: 'takeaway',
      });
      await flush();
      await flush();
      expect(sentTo()).toContain('display:biz-1');
      expect(sentTo()).not.toContain('display-public:biz-1');

      to.mockClear();
      roomEmit.mockClear();
      gateway.emitOrderUpdated('biz-1', {
        id: 't1',
        status: 'ready',
        orderType: 'takeaway',
      });
      await flush();
      await flush();
      expect(sentTo()).toEqual(
        expect.arrayContaining(['display:biz-1', 'display-public:biz-1']),
      );
    });

    it('empties the public room instead of pinging once the board is off (BE-PUB-01)', async () => {
      const { gateway, to, inRoom, socketsLeave } = makeGateway({
        restaurantBySlug: board({ settings: {} }),
      });
      gateway.emitOrderUpdated('biz-1', {
        id: 't1',
        status: 'ready',
        orderType: 'takeaway',
      });
      await flush();
      await flush();
      expect(inRoom).toHaveBeenCalledWith('display-public:biz-1');
      expect(socketsLeave).toHaveBeenCalledWith('display-public:biz-1');
      expect(
        (to.mock.calls as unknown as [string][]).map(([room]) => room),
      ).not.toContain('display-public:biz-1');
    });

    it('refuses a signed-in non-member with the board off', async () => {
      const { gateway } = makeGateway({
        user: { id: 'u2' },
        businessUser: null,
        restaurantBySlug: board({ settings: {} }),
      });
      const client = makeClient();
      expect(
        await gateway.handleJoinDisplay(asSocket(client), 'cafe'),
      ).toMatchObject({ data: { code: 'NOT_FOUND' } });
    });

    it.each([
      ['suspended', 'BUSINESS_SUSPENDED'],
      ['deleted', 'BUSINESS_DELETED'],
    ])('refuses a %s business with %s (BE-PUB-04)', async (status, code) => {
      const { gateway } = makeGateway({
        user: null,
        restaurantBySlug: board({ status }),
      });
      const client = makeClient();
      expect(
        await gateway.handleJoinDisplay(asSocket(client), 'cafe'),
      ).toMatchObject({ event: 'error', data: { code } });
      expect(client.join).not.toHaveBeenCalled();
    });

    it('limits a socket to 10 joins a minute (BE-PUB-04)', async () => {
      const { gateway } = makeGateway({
        user: null,
        restaurantBySlug: board(),
      });
      const client = makeClient();
      for (let i = 0; i < 10; i++) {
        expect(
          await gateway.handleJoinDisplay(asSocket(client), 'cafe'),
        ).toMatchObject({ event: 'joined:display' });
      }
      expect(
        await gateway.handleJoinDisplay(asSocket(client), 'cafe'),
      ).toMatchObject({ event: 'error', data: { code: 'RATE_LIMITED' } });
      // Another socket has its own budget.
      expect(
        await gateway.handleJoinDisplay(asSocket(makeClient()), 'cafe'),
      ).toMatchObject({ event: 'joined:display' });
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

  describe('business-room order payloads carry no table secrets', () => {
    const withTable = () => ({
      id: 'o1',
      status: 'preparing',
      tableId: 't-4',
      table: {
        id: 't-4',
        tableNumber: '4',
        displayName: 'Window 4',
        capacity: 4,
        status: 'occupied',
        qrToken: 'qr_secret_token',
        qrCode: {
          url: 'https://x/order/cafe/4?t=qr_secret_token',
          dataUrl: 'data:image/png;base64,AAA',
        },
        currentSession: { qrPin: '4821', qrPinDevices: ['hmac-1'] },
        maintenanceLog: [{ action: 'cleaned' }],
      },
    });

    it.each([
      ['order:created', 'emitOrderCreated'],
      ['order:updated', 'emitOrderUpdated'],
    ] as const)(
      '%s reduces the table to its display fields',
      (event, method) => {
        const { gateway, roomEmit } = makeGateway();
        gateway[method]('biz-1', withTable());
        const [, payload] = roomEmit.mock.calls.find(([e]) => e === event)!;
        expect((payload as { table: unknown }).table).toEqual({
          id: 't-4',
          tableNumber: '4',
          displayName: 'Window 4',
          capacity: 4,
          status: 'occupied',
        });
        expect(JSON.stringify(payload)).not.toMatch(
          /qr_secret_token|qrToken|qrCode|4821|hmac-1|currentSession/,
        );
      },
    );

    it('item:status reduces the nested order table too', () => {
      const { gateway, roomEmit } = makeGateway();
      gateway.emitItemStatusChanged('biz-1', {
        orderId: 'o1',
        itemId: 'i1',
        status: 'ready',
        order: withTable(),
      });
      const [, payload] = roomEmit.mock.calls.find(
        ([e]) => e === 'item:status',
      )!;
      expect(JSON.stringify(payload)).not.toMatch(
        /qr_secret_token|4821|hmac-1/,
      );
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

  describe('catalog signals (BE-READ-02, FND-FR-63)', () => {
    it('relays a committed catalog write to its own business room only', () => {
      const { gateway, to, roomEmit } = makeGateway();
      gateway.handleCatalogChanged(
        new CatalogChangedEvent('biz-1', 7, ['items']),
      );
      expect(to).toHaveBeenCalledTimes(1);
      expect(to).toHaveBeenCalledWith('business:biz-1');
      expect(roomEmit).toHaveBeenCalledWith('catalog:changed', {
        businessId: 'biz-1',
        revision: 7,
        scopes: ['items'],
      });
    });

    it('coalesces a burst into one trailing emit per business', () => {
      jest.useFakeTimers();
      try {
        const { gateway, to, roomEmit } = makeGateway();
        gateway.handleCatalogChanged(
          new CatalogChangedEvent('biz-1', 1, ['items']),
        );
        gateway.handleCatalogChanged(
          new CatalogChangedEvent('biz-1', 2, ['categories']),
        );
        gateway.handleCatalogChanged(
          new CatalogChangedEvent('biz-1', 3, ['items']),
        );
        gateway.handleCatalogChanged(
          new CatalogChangedEvent('biz-2', 9, ['layout']),
        );
        expect(roomEmit).toHaveBeenCalledTimes(2);
        jest.advanceTimersByTime(500);
        expect(roomEmit).toHaveBeenCalledTimes(3);
        expect(roomEmit).toHaveBeenLastCalledWith('catalog:changed', {
          businessId: 'biz-1',
          revision: 3,
          scopes: ['items', 'categories'],
        });
        expect(to.mock.calls.map((c: unknown[]) => c[0])).toEqual([
          'business:biz-1',
          'business:biz-2',
          'business:biz-1',
        ]);
      } finally {
        jest.useRealTimers();
      }
    });

    it('menu:published goes to the business room with the id only', () => {
      const { gateway, to, roomEmit } = makeGateway();
      gateway.handleMenuPublished({ businessId: 'biz-1' });
      expect(to).toHaveBeenCalledWith('business:biz-1');
      expect(roomEmit).toHaveBeenCalledWith('menu:published', {
        businessId: 'biz-1',
      });
    });

    it('member:changed goes to the member’s own room with the business id only (BE-READ-05)', () => {
      const { gateway, to, roomEmit, inRoom, socketsLeave } = makeGateway();
      gateway.handleMemberChanged(new MemberChangedEvent('u1', 'biz-1', false));
      expect(to).toHaveBeenCalledWith('user:u1');
      expect(roomEmit).toHaveBeenCalledWith('member:changed', {
        businessId: 'biz-1',
      });
      expect(inRoom).not.toHaveBeenCalled();

      gateway.handleMemberChanged(new MemberChangedEvent('u1', 'biz-1', true));
      expect(inRoom).toHaveBeenCalledWith('user:u1');
      expect(socketsLeave).toHaveBeenCalledWith([
        'business:biz-1',
        'display:biz-1',
      ]);
    });

    it('settings:changed carries section versions only, to its own room (BE-READ-03)', () => {
      const { gateway, to, roomEmit } = makeGateway();
      gateway.handleSettingsChanged(
        new SettingsChangedEvent('biz-1', { paymentMethods: 4, tax: 2 }, [
          'paymentMethods',
        ]),
      );
      expect(to).toHaveBeenCalledTimes(1);
      expect(to).toHaveBeenCalledWith('business:biz-1');
      expect(roomEmit).toHaveBeenCalledWith('settings:changed', {
        businessId: 'biz-1',
        versions: { paymentMethods: 4, tax: 2 },
        sections: ['paymentMethods'],
      });
    });
  });
});
