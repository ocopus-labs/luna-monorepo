jest.mock('./dodo', () => ({ DodoService: class DodoService {} }));
jest.mock('src/lib/locks', () => ({
  CronLock: () => () => undefined,
}));

import { BadRequestException } from '@nestjs/common';
import { SubscriptionService } from './subscription.service';
import { DodoService } from './dodo/dodo.service';

/**
 * IDT-06: cancelling a paid plan keeps it until the end of the paid period, at
 * Dodo as well as here. The old code told the owner "cancelled at the end of
 * the billing period" while cancelling the Dodo subscription immediately.
 */

const PRO = {
  id: 's-1',
  userId: 'u-owner',
  dodoSubscriptionId: 'sub_dodo_1',
  cancelAtPeriodEnd: false,
  plan: { slug: 'pro' },
};

function makeService(active: Record<string, unknown> | null = PRO) {
  const prisma = {
    subscription: {
      findFirst: jest.fn().mockResolvedValue(active),
      update: jest.fn().mockResolvedValue({}),
    },
    restaurant: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const dodo = {
    cancelSubscription: jest.fn().mockResolvedValue({}),
    resumeSubscription: jest.fn().mockResolvedValue({}),
  };
  const planService = {
    getFreePlan: jest.fn().mockResolvedValue({ id: 'p-free' }),
  };
  const service = new SubscriptionService(
    prisma as never,
    dodo as never,
    planService as never,
    {} as never,
    { get: jest.fn() } as never,
    undefined,
  );
  return { service, prisma, dodo };
}

describe('cancelSubscription (IDT-06)', () => {
  it('schedules the cancellation at Dodo and keeps the plan', async () => {
    const { service, prisma, dodo } = makeService();

    const res = await service.cancelSubscription('u-owner');

    expect(dodo.cancelSubscription).toHaveBeenCalledWith('sub_dodo_1', {
      immediate: false,
    });
    expect(prisma.subscription.update).toHaveBeenCalledWith({
      where: { id: 's-1' },
      data: { cancelAtPeriodEnd: true },
    });
    expect(res).toEqual({ success: true, cancelAtPeriodEnd: true });
  });

  it('an immediate cancel still ends it now', async () => {
    const { service, dodo, prisma } = makeService();
    await service.cancelSubscription('u-owner', true);
    expect(dodo.cancelSubscription).toHaveBeenCalledWith('sub_dodo_1', {
      immediate: true,
    });
    expect(prisma.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'canceled', planId: 'p-free' }),
      }),
    );
  });

  it('resume undoes a scheduled cancellation', async () => {
    const { service, dodo, prisma } = makeService({
      ...PRO,
      cancelAtPeriodEnd: true,
    });
    await service.resumeSubscription('u-owner');
    expect(dodo.resumeSubscription).toHaveBeenCalledWith('sub_dodo_1');
    expect(prisma.subscription.update).toHaveBeenCalledWith({
      where: { id: 's-1' },
      data: { cancelAtPeriodEnd: false },
    });
  });

  it('resume without a scheduled cancellation is a 400', async () => {
    const { service } = makeService();
    await expect(service.resumeSubscription('u-owner')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('DodoService.cancelSubscription', () => {
  const dodoWith = () => {
    const update = jest.fn().mockResolvedValue({});
    const svc = Object.create(
      jest.requireActual<typeof import('./dodo/dodo.service')>(
        './dodo/dodo.service',
      ).DodoService.prototype,
    ) as DodoService;
    (svc as unknown as { client: unknown }).client = {
      subscriptions: { update },
    };
    return { svc, update };
  };

  it('defaults to cancel at the next billing date', async () => {
    const { svc, update } = dodoWith();
    await svc.cancelSubscription('sub_1');
    expect(update).toHaveBeenCalledWith('sub_1', {
      cancel_at_next_billing_date: true,
      cancel_reason: 'cancelled_by_customer',
    });
  });

  it('immediate sets the status to cancelled', async () => {
    const { svc, update } = dodoWith();
    await svc.cancelSubscription('sub_1', { immediate: true });
    expect(update).toHaveBeenCalledWith('sub_1', { status: 'cancelled' });
  });
});
