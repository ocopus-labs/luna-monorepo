/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unused-vars -- hand-built async mocks are untyped */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import { BUSINESS_ROLES_KEY } from 'src/lib/common/decorators/business-roles.decorator';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { PushController } from './push.controller';
import { PushBusinessController } from './push-business.controller';
import { PushEventsListener, readyActorOf } from './push-events.listener';
import { escalationJobId } from './push-queues';

const session = (over: any = {}) =>
  ({
    user: { id: 'u1', email: 'a@b.c' },
    session: { id: 's1', ...over },
  }) as any;

describe('PushController (user-scoped)', () => {
  it('passes the session user and the SIGNED device id, never a body value', async () => {
    const push = { upsert: jest.fn(async () => ({})) } as any;
    const c = new PushController(push);
    const dto = {
      channel: 'fcm',
      token: 't'.repeat(40),
      deviceId: 'body-device',
      deviceLabel: 'x',
      platform: 'android',
    } as any;
    await c.upsert(dto, session(), {
      ocopusDevice: { id: 'signed-device' },
    } as any);
    expect(push.upsert).toHaveBeenCalledWith('u1', dto, 'signed-device');
    await c.upsert(dto, session(), {} as any);
    expect(push.upsert).toHaveBeenLastCalledWith('u1', dto, null);
  });

  it('refuses to register during a support (impersonation) session', async () => {
    const push = { upsert: jest.fn() } as any;
    const c = new PushController(push);
    await expect(
      c.upsert({} as any, session({ impersonatedBy: 'admin-1' }), {} as any),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(push.upsert).not.toHaveBeenCalled();
  });

  it('every route uses the session user id', async () => {
    const push = {
      list: jest.fn(),
      rename: jest.fn(),
      remove: jest.fn(),
      test: jest.fn(),
      removeByAddress: jest.fn(),
    } as any;
    const c = new PushController(push);
    await c.list(session());
    await c.rename('sub-1', { deviceLabel: 'x' }, session());
    await c.remove('sub-1', session());
    await c.test('sub-1', session());
    await c.removeByAddress({ token: 't' }, session());
    expect(push.list).toHaveBeenCalledWith('u1');
    expect(push.rename).toHaveBeenCalledWith('u1', 'sub-1', 'x');
    expect(push.remove).toHaveBeenCalledWith('u1', 'sub-1');
    expect(push.test).toHaveBeenCalledWith('u1', 'sub-1');
    expect(push.removeByAddress).toHaveBeenCalledWith('u1', { token: 't' });
  });
});

describe('PushBusinessController (business-scoped)', () => {
  const proto = PushBusinessController.prototype as unknown as Record<
    string,
    () => unknown
  >;
  const roles = (m: string): string[] =>
    Reflect.getMetadata(BUSINESS_ROLES_KEY, proto[m]);

  it.each(['get', 'put', 'remove'])(
    '%s is open to members, never platform roles',
    (m) => {
      expect(roles(m)).toEqual(
        expect.arrayContaining([
          USER_ROLES.STAFF,
          USER_ROLES.ACCOUNTANT,
          USER_ROLES.MANAGER,
          USER_ROLES.RESTAURANT_OWNER,
          USER_ROLES.FRANCHISE_OWNER,
        ]),
      );
      expect(roles(m)).not.toContain(USER_ROLES.SUPER_ADMIN);
    },
  );

  it('scopes by the route business, the session user and the guard-proven role', async () => {
    const push = {
      getPrefs: jest.fn(),
      putPrefs: jest.fn(),
      deletePrefs: jest.fn(),
    } as any;
    const c = new PushBusinessController(push);
    const req = {
      businessUser: {
        role: USER_ROLES.STAFF,
        permissions: [],
        restaurant: { enabledFeatures: ['qr-ordering'] },
      },
    };
    await c.get('biz-A', 'sub-1', session(), req);
    expect(push.getPrefs).toHaveBeenCalledWith(
      {
        businessId: 'biz-A',
        userId: 'u1',
        role: USER_ROLES.STAFF,
        enabledFeatures: ['qr-ordering'],
      },
      'sub-1',
    );
    // Business B's prefs can't be reached through business A's route: the
    // scope always carries the route's business id.
    await c.remove('biz-B', 'sub-1', session(), req);
    expect((push.deletePrefs.mock.calls as any[][])[0][0].businessId).toBe(
      'biz-B',
    );
  });
});

describe('PushEventsListener', () => {
  function harness(
    order: any = { orderSource: 'customer_qr', orderType: 'dine_in' },
    enabled = true,
  ) {
    const fanout = {
      add: jest.fn(async (..._a: any[]) => ({})),
      remove: jest.fn(async (..._a: any[]) => 1),
    };
    const prisma = {
      order: { findFirst: jest.fn(async (..._a: any[]) => order) },
      pushSubscription: { deleteMany: jest.fn(async () => ({ count: 2 })) },
    };
    const l = new PushEventsListener(
      prisma as any,
      { enabled } as any,
      fanout as any,
    );
    return { l, fanout, prisma };
  }

  it('a QR dine-in order → E1 now and the E2 escalation in 3 minutes', async () => {
    const { l, fanout, prisma } = harness();
    await l.onAwaitingApproval({ businessId: 'biz', orderId: 'o1' });
    expect(prisma.order.findFirst.mock.calls[0][0].where).toEqual({
      id: 'o1',
      restaurantId: 'biz',
    });
    expect(fanout.add).toHaveBeenCalledWith(
      'qr_waiting',
      expect.objectContaining({ event: 'qr_waiting' }),
      {
        jobId: 'push-e1-o1',
      },
    );
    expect(fanout.add).toHaveBeenCalledWith(
      'manager_approval',
      expect.objectContaining({ escalation: true }),
      { jobId: escalationJobId('o1'), delay: 180_000 },
    );
  });

  it('a till’s remote approval request → E8 once per request, the requester suppressed', async () => {
    const { l, fanout } = harness();
    await l.onApprovalRequested({
      businessId: 'biz',
      requestId: 'mar-1',
      actorUserId: 'u-staff',
    });
    expect(fanout.add).toHaveBeenCalledWith(
      'approval_request',
      {
        event: 'approval_request',
        businessId: 'biz',
        requestId: 'mar-1',
        actorUserId: 'u-staff',
      },
      { jobId: 'push-e8-mar-1' },
    );
  });

  it('an online order → E2 straight away, no escalation', async () => {
    const { l, fanout } = harness({
      orderSource: 'online',
      orderType: 'online',
    });
    await l.onAwaitingApproval({ businessId: 'biz', orderId: 'o1' });
    expect(fanout.add).toHaveBeenCalledTimes(1);
    expect(fanout.add.mock.calls[0][0]).toBe('manager_approval');
  });

  it('deciding the order cancels the escalation; ready → E3 with the actor suppressed', async () => {
    const { l, fanout } = harness();
    await l.onStatusChanged({
      businessId: 'biz',
      orderId: 'o1',
      previousStatus: 'pending_approval',
      newStatus: 'active',
      order: {},
    });
    expect(fanout.remove).toHaveBeenCalledWith(escalationJobId('o1'));
    await l.onStatusChanged({
      businessId: 'biz',
      orderId: 'o1',
      previousStatus: 'preparing',
      newStatus: 'ready',
      order: {
        auditTrail: [{ action: 'order.status_ready', performedBy: 'chef-1' }],
      },
    });
    expect(fanout.add).toHaveBeenCalledWith(
      'order_ready',
      expect.objectContaining({ event: 'order_ready', actorUserId: 'chef-1' }),
      expect.anything(),
    );
  });

  it('L2: accepting an order that goes straight to ready never tells the acceptor', async () => {
    const { l, fanout } = harness();
    await l.onStatusChanged({
      businessId: 'biz',
      orderId: 'o1',
      previousStatus: 'pending_approval',
      newStatus: 'ready',
      order: {
        acceptedById: 'waiter-1',
        auditTrail: [
          { action: 'order.status_active', performedBy: 'waiter-1' },
          { action: 'order.auto_status_ready', performedBy: 'system' },
        ],
      },
    });
    expect(fanout.add).toHaveBeenCalledWith(
      'order_ready',
      expect.objectContaining({ actorUserId: 'waiter-1' }),
      expect.anything(),
    );
  });

  it('never throws, and does nothing while push is off', async () => {
    const { l, fanout } = harness(undefined, false);
    await l.onAwaitingApproval({ businessId: 'biz', orderId: 'o1' });
    await l.onCountVariance({ restaurantId: 'biz', countId: 'c1' } as any);
    expect(fanout.add).not.toHaveBeenCalled();
    const broken = harness();
    broken.fanout.add.mockRejectedValue(new Error('redis down'));
    await expect(
      broken.l.onCountVariance({ restaurantId: 'biz', countId: 'c1' } as any),
    ).resolves.toBeUndefined();
  });

  it('E5 only for low/out changes, batched per business window', async () => {
    const { l, fanout } = harness();
    await l.onStockState({
      businessId: 'biz',
      changes: [{ state: 'ok' }],
    } as any);
    expect(fanout.add).not.toHaveBeenCalled();
    await l.onStockState({
      businessId: 'biz',
      changes: [{ state: 'low' }],
    } as any);
    expect(fanout.add.mock.calls[0][2]).toMatchObject({ delay: 600_000 });
  });

  it('a revoked device loses its subscriptions', async () => {
    const { l, prisma } = harness();
    await l.onDeviceRevoked({ deviceId: 'dev-1', businessId: 'biz' });
    expect(prisma.pushSubscription.deleteMany).toHaveBeenCalledWith({
      where: { deviceId: 'dev-1' },
    });
  });

  it('readyActorOf ignores system and customer actors', () => {
    expect(
      readyActorOf({
        auditTrail: [
          { action: 'order.auto_status_ready', performedBy: 'system' },
        ],
      }),
    ).toBeNull();
    expect(readyActorOf({ auditTrail: [] })).toBeNull();
    expect(readyActorOf(null)).toBeNull();
  });
});
