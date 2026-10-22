/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await, @typescript-eslint/no-unused-vars -- hand-built async mocks are untyped */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { Logger } from '@nestjs/common';
import {
  GuestNotifyListener,
  deliveryMomentOf,
  orderMomentOf,
} from './guest-notify.listener';

/**
 * CX10: which status change is a guest moment, the one job id per moment (so
 * a repeated event is a no-op), the refund lookup scoped to the event's
 * business, and that a queue failure never reaches the emitter.
 */

const BIZ = 'biz-A';

function makeMocks(refund: any = null) {
  const prisma = {
    refund: { findFirst: jest.fn(async (..._a: any[]) => refund) },
  };
  const queue = { add: jest.fn(async (..._a: any[]) => ({})) };
  const listener = new GuestNotifyListener(prisma as any, queue as any);
  return { listener, prisma, queue };
}

describe('orderMomentOf', () => {
  const online = { orderChannel: 'online', orderType: 'takeaway' };
  const delivery = { orderChannel: 'online', orderType: 'delivery' };
  const qr = { orderChannel: 'qr', orderType: 'dine_in' };
  it.each<[string, string, any, string | null]>([
    ['pending_approval', 'active', online, 'order_accepted'],
    ['pending', 'active', online, 'order_accepted'],
    ['active', 'active', online, null],
    ['preparing', 'active', online, null],
    ['active', 'ready', online, 'order_ready'],
    ['active', 'ready', delivery, null], // delivery has its own moments
    ['active', 'ready', qr, null], // staff serve a table order
    ['active', 'ready', undefined, null],
    ['active', 'cancelled', online, 'order_cancelled'],
    ['pending', 'cancelled', qr, 'order_cancelled'],
    ['active', 'completed', online, null],
    ['active', 'preparing', online, null],
  ])('%s → %s (%j) = %s', (prev, next, order, expected) => {
    expect(orderMomentOf(prev, next, order)).toBe(expected);
  });
});

describe('deliveryMomentOf', () => {
  it.each<[string | null, string | null]>([
    ['picked_up', 'order_out_for_delivery'],
    ['in_transit', 'order_out_for_delivery'],
    ['delivered', 'order_delivered'],
    ['assigned', null],
    ['failed', null],
    [null, null],
  ])('%s = %s', (status, expected) => {
    expect(deliveryMomentOf(status)).toBe(expected);
  });
});

describe('GuestNotifyListener', () => {
  it('onStatus enqueues order_accepted with jobId gn-order_accepted-<orderId>', async () => {
    const { listener, queue } = makeMocks();
    await listener.onStatus({
      businessId: BIZ,
      orderId: 'o-1',
      previousStatus: 'pending_approval',
      newStatus: 'active',
      order: { orderChannel: 'online', orderType: 'takeaway' },
    });
    expect(queue.add).toHaveBeenCalledWith(
      'event',
      {
        kind: 'order',
        event: 'order_accepted',
        businessId: BIZ,
        orderId: 'o-1',
      },
      { jobId: 'gn-order_accepted-o-1' },
    );
  });

  it('onStatus ignores a change that is no guest moment', async () => {
    const { listener, queue } = makeMocks();
    await listener.onStatus({
      businessId: BIZ,
      orderId: 'o-1',
      previousStatus: 'active',
      newStatus: 'preparing',
    } as any);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('a repeated event produces the same job id (BullMQ dedupes it)', async () => {
    const { listener, queue } = makeMocks();
    const e = {
      businessId: BIZ,
      orderId: 'o-1',
      previousStatus: 'active',
      newStatus: 'cancelled',
    } as any;
    await listener.onStatus(e);
    await listener.onStatus(e);
    const ids = queue.add.mock.calls.map((c: any[]) => c[2].jobId);
    expect(ids).toEqual(['gn-order_cancelled-o-1', 'gn-order_cancelled-o-1']);
  });

  it('onPlaced and onReply job ids', async () => {
    const { listener, queue } = makeMocks();
    await listener.onPlaced({ businessId: BIZ, orderId: 'o-9' });
    await listener.onReply({ businessId: BIZ, reviewId: 'r-1' });
    expect(queue.add.mock.calls[0][1]).toEqual({
      kind: 'order',
      event: 'order_placed',
      businessId: BIZ,
      orderId: 'o-9',
    });
    expect(queue.add.mock.calls[0][2]).toEqual({
      jobId: 'gn-order_placed-o-9',
    });
    expect(queue.add.mock.calls[1][1]).toEqual({
      kind: 'review_reply',
      businessId: BIZ,
      reviewId: 'r-1',
    });
    expect(queue.add.mock.calls[1][2]).toEqual({
      jobId: 'gn-review_reply-r-1',
    });
  });

  it('onDelivery: only status changes, mapped to the moment', async () => {
    const { listener, queue } = makeMocks();
    await listener.onDelivery({
      businessId: BIZ,
      orderId: 'o-1',
      reason: 'location',
      status: 'in_transit',
    } as any);
    expect(queue.add).not.toHaveBeenCalled();
    await listener.onDelivery({
      businessId: BIZ,
      orderId: 'o-1',
      reason: 'status',
      status: 'picked_up',
    } as any);
    expect(queue.add.mock.calls[0][2]).toEqual({
      jobId: 'gn-order_out_for_delivery-o-1',
    });
  });

  it('onMoney resolves the refund tenant-scoped and enqueues gn-refund_started-<orderId>-<refundId>', async () => {
    const { listener, prisma, queue } = makeMocks({
      id: 'rf-7',
      payment: { orderId: 'o-1' },
    });
    await listener.onMoney({
      businessId: BIZ,
      orderId: 'o-1',
      cause: 'refund',
    } as any);
    const where = prisma.refund.findFirst.mock.calls[0][0].where;
    expect(where).toEqual({
      restaurantId: BIZ,
      status: { in: ['pending', 'completed'] },
      payment: { restaurantId: BIZ, deletedAt: null, orderId: 'o-1' },
    });
    expect(queue.add).toHaveBeenCalledWith(
      'event',
      {
        kind: 'order',
        event: 'refund_started',
        businessId: BIZ,
        orderId: 'o-1',
        refundId: 'rf-7',
      },
      { jobId: 'gn-refund_started-o-1-rf-7' },
    );
  });

  it('onMoney by payment id still scopes the payment to the business', async () => {
    const { listener, prisma } = makeMocks(null);
    await listener.onMoney({
      businessId: BIZ,
      paymentId: 'p-1',
      cause: 'refund',
    } as any);
    expect(prisma.refund.findFirst.mock.calls[0][0].where.payment).toEqual({
      restaurantId: BIZ,
      deletedAt: null,
      id: 'p-1',
    });
  });

  it('onMoney: other causes and no refund row enqueue nothing', async () => {
    const { listener, prisma, queue } = makeMocks(null);
    await listener.onMoney({
      businessId: BIZ,
      orderId: 'o-1',
      cause: 'payment',
    } as any);
    expect(prisma.refund.findFirst).not.toHaveBeenCalled();
    await listener.onMoney({
      businessId: BIZ,
      orderId: 'o-1',
      cause: 'refund',
    } as any);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('a queue.add rejection (and a refund lookup failure) never throws', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      const { listener, queue, prisma } = makeMocks({
        id: 'rf-1',
        payment: { orderId: 'o-1' },
      });
      queue.add.mockRejectedValue(new Error('redis down'));
      await expect(
        listener.onPlaced({ businessId: BIZ, orderId: 'o-1' } as any),
      ).resolves.toBeUndefined();
      await expect(
        listener.onStatus({
          businessId: BIZ,
          orderId: 'o-1',
          previousStatus: 'pending',
          newStatus: 'active',
        } as any),
      ).resolves.toBeUndefined();
      await expect(
        listener.onMoney({
          businessId: BIZ,
          orderId: 'o-1',
          cause: 'refund',
        } as any),
      ).resolves.toBeUndefined();
      prisma.refund.findFirst.mockRejectedValueOnce(new Error('db down'));
      await expect(
        listener.onMoney({
          businessId: BIZ,
          orderId: 'o-1',
          cause: 'refund',
        } as any),
      ).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('no queue (Redis not configured) is a silent no-op', async () => {
    const listener = new GuestNotifyListener(
      { refund: { findFirst: jest.fn() } } as any,
      undefined,
    );
    await expect(
      listener.onPlaced({ businessId: BIZ, orderId: 'o-1' } as any),
    ).resolves.toBeUndefined();
  });
});
