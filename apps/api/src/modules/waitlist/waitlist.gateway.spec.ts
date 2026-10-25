jest.mock('better-auth/node', () => ({
  fromNodeHeaders: (h: unknown) => h,
}));
jest.mock('@thallesp/nestjs-better-auth', () => ({
  AuthService: class AuthService {},
}));

import type { Socket } from 'socket.io';
import { WaitlistGateway } from './waitlist.gateway';

type GatewayArgs = ConstructorParameters<typeof WaitlistGateway>;
const asSocket = (c: unknown) => c as Socket;

/**
 * The /waitlist namespace streams guest names and phone numbers and has no
 * anonymous consumer, so unauthenticated sockets are disconnected outright and
 * joins require active membership of the business.
 */

type Opts = {
  user?: { id: string } | null;
  businessUser?: { id: string; role: string; permissions: string[] } | null;
  franchiseIdOfBusiness?: string | null;
  franchiseUser?: { role: string; permissions: string[] } | null;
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
      findUnique: jest.fn().mockResolvedValue({
        franchiseId: opts.franchiseIdOfBusiness ?? null,
        status: opts.status ?? 'active',
      }),
    },
    franchiseUser: {
      findFirst: jest.fn().mockResolvedValue(opts.franchiseUser ?? null),
    },
  };
  const gateway = new WaitlistGateway(
    { api: { getSession } } as unknown as GatewayArgs[0],
    prisma as unknown as GatewayArgs[1],
  );
  return { gateway, prisma, getSession };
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

describe('WaitlistGateway', () => {
  it('disconnects a socket with no staff session', async () => {
    const { gateway } = makeGateway({ user: null });
    const client = makeClient();
    await gateway.handleConnection(asSocket(client));
    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('keeps an authenticated socket and records the user', async () => {
    const { gateway, getSession } = makeGateway({ user: { id: 'u1' } });
    const client = makeClient();
    await gateway.handleConnection(asSocket(client));
    expect(getSession).toHaveBeenCalledWith({
      headers: client.handshake.headers,
    });
    expect(client.disconnect).not.toHaveBeenCalled();
    expect(client.data.user).toEqual({ id: 'u1' });
  });

  it('refuses join from an anonymous socket', async () => {
    const { gateway } = makeGateway({ user: null });
    const client = makeClient();
    const res = await gateway.handleJoinBusiness(asSocket(client), 'biz-1');
    expect(res).toMatchObject({
      event: 'error',
      data: { code: 'UNAUTHENTICATED' },
    });
    expect(client.join).not.toHaveBeenCalled();
  });

  it.each([[''], ['  '], [undefined], [123]])(
    'refuses a blank/non-string businessId (%p)',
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

  it('refuses a non-member', async () => {
    const { gateway } = makeGateway({ user: { id: 'u1' } });
    const client = makeClient();
    const res = await gateway.handleJoinBusiness(asSocket(client), 'biz-1');
    expect(res).toMatchObject({ event: 'error', data: { code: 'FORBIDDEN' } });
    expect(client.join).not.toHaveBeenCalled();
  });

  it('joins for an active member', async () => {
    const { gateway } = makeGateway({
      user: { id: 'u1' },
      businessUser: { id: 'bu1', role: 'manager', permissions: [] },
    });
    const client = makeClient();
    await gateway.handleConnection(asSocket(client));
    const res = await gateway.handleJoinBusiness(asSocket(client), 'biz-1');
    expect(client.join).toHaveBeenCalledWith('business:biz-1:contact');
    expect(client.leave).toHaveBeenCalledWith('business:biz-1:masked');
    expect(res).toEqual({ event: 'joined', data: { businessId: 'biz-1' } });
  });

  it('puts a STAFF socket in the masked room (CX13 follow-up)', async () => {
    const { gateway } = makeGateway({
      user: { id: 'u1' },
      businessUser: { id: 'bu1', role: 'staff', permissions: [] },
    });
    const client = makeClient();
    await gateway.handleJoinBusiness(asSocket(client), 'biz-1');
    expect(client.join).toHaveBeenCalledWith('business:biz-1:masked');
    expect(client.join).not.toHaveBeenCalledWith('business:biz-1:contact');
    expect(client.leave).toHaveBeenCalledWith('business:biz-1:contact');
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

  it('joins via the franchise fallback', async () => {
    const { gateway, prisma } = makeGateway({
      user: { id: 'u1' },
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
    expect(client.join).toHaveBeenCalledWith('business:biz-1:contact');
    expect(res).toEqual({ event: 'joined', data: { businessId: 'biz-1' } });
  });

  it('sends the full phone to the contact room and last four to the masked room', () => {
    const { gateway } = makeGateway();
    const emits: Record<string, unknown> = {};
    gateway.server = {
      to: (room: string) => ({
        emit: (_event: string, payload: unknown) => {
          emits[room] = payload;
        },
      }),
    } as unknown as WaitlistGateway['server'];
    gateway.emitQueueUpdate('biz-1', [
      { id: 'w1', customerName: 'Asha', customerPhone: '+919876543210' },
      { id: 'w2', customerName: 'Ravi', customerPhone: null },
    ]);
    expect(emits['business:biz-1:contact']).toEqual([
      expect.objectContaining({
        customerPhone: '+919876543210',
        customerPhoneMasked: '•••• 3210',
      }),
      expect.objectContaining({ customerPhone: null, customerPhoneMasked: '' }),
    ]);
    expect(emits['business:biz-1:masked']).toEqual([
      expect.objectContaining({
        customerPhone: null,
        customerPhoneMasked: '•••• 3210',
      }),
      expect.objectContaining({ customerPhone: null, customerPhoneMasked: '' }),
    ]);
    expect(JSON.stringify(emits['business:biz-1:masked'])).not.toContain(
      '98765',
    );
  });

  it('leaves both rooms on leave:business', async () => {
    const { gateway } = makeGateway({ user: { id: 'u1' } });
    const client = makeClient();
    await gateway.handleLeaveBusiness(asSocket(client), 'biz-1');
    expect(client.leave).toHaveBeenCalledWith('business:biz-1:contact');
    expect(client.leave).toHaveBeenCalledWith('business:biz-1:masked');
  });
});
