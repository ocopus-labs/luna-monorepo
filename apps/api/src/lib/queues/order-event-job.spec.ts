import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { orderEventJobId } from './order-event-job';
import { OutboxPollerService } from './outbox-poller.service';
import { OrderEventsProcessor } from './order-events.processor';
import { OrderEventListener } from 'src/lib/events/order.listener';
import { OrderCreatedEvent } from 'src/lib/events/order.events';
import { DistributedLock, setCronLockForTests } from 'src/lib/locks';
import { UsageTrackingService } from 'src/modules/subscription/usage-tracking.service';

/** Runs BullMQ's own job-option validation (what `queue.add` throws from). */
function bullmqAccepts(jobId: string): void {
  const queue = { opts: {}, qualifiedName: 'bull:t', toKey: () => '' };
  const job = new Job(queue as never, 'order.created', {}, { jobId });
  (job as unknown as { validateOptions(json: object): void }).validateOptions(
    {},
  );
}

describe('order-events job id (load-benchmark bug #2)', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    setCronLockForTests(new DistributedLock(null));
  });
  afterAll(() => {
    setCronLockForTests(null);
    jest.restoreAllMocks();
  });

  it('the old `type:orderId` id is what BullMQ rejected', () => {
    expect(() => bullmqAccepts('order.created:clx1')).toThrow(
      'Custom Id cannot contain :',
    );
  });

  it('builds an id BullMQ accepts, without a colon', () => {
    const id = orderEventJobId('order.created', 'clx1abc');
    expect(id).toBe('order.created-clx1abc');
    expect(id).not.toContain(':');
    expect(() => bullmqAccepts(id)).not.toThrow();
  });

  it('never lets a colon through, and is never a bare integer', () => {
    const id = orderEventJobId('order.created', 'a:b');
    expect(id).not.toContain(':');
    expect(() => bullmqAccepts(id)).not.toThrow();
    expect(() =>
      bullmqAccepts(orderEventJobId('order.created', '42')),
    ).not.toThrow();
  });

  it('the listener and the outbox poller enqueue the same job id for one order', async () => {
    const listenerQueue = { add: jest.fn(() => Promise.resolve({})) };
    const listener = new OrderEventListener(
      { emitOrderCreated: jest.fn() } as never,
      listenerQueue as never,
      {} as never,
    );
    await listener.handleOrderCreated(
      new OrderCreatedEvent('b1', 'o1', 'ORD-1', 'dine_in', 1, 100, null, {
        createdAt: new Date('2026-10-10T08:00:00.000Z'),
      }),
    );

    const pollerQueue = { add: jest.fn(() => Promise.resolve({})) };
    const tx = {
      $queryRaw: jest.fn(() =>
        Promise.resolve([
          {
            id: 'e1',
            type: 'order.created',
            payload: { businessId: 'b1', orderId: 'o1' },
            attempts: 0,
            created_at: new Date('2026-10-10T08:00:00.000Z'),
          },
        ]),
      ),
      outboxEvent: { updateMany: jest.fn(), update: jest.fn() },
    };
    const prisma = {
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) =>
        Promise.resolve(fn(tx)),
      ),
    };
    await new OutboxPollerService(
      prisma as never,
      pollerQueue as never,
    ).pollOutbox();

    const listenerCall = listenerQueue.add.mock.calls[0] as unknown[];
    const pollerCall = pollerQueue.add.mock.calls[0] as unknown[];
    expect(listenerCall[2]).toEqual({ jobId: 'order.created-o1' });
    expect(pollerCall[2]).toEqual(listenerCall[2]);
    // Same usage month whichever path delivers it.
    expect(listenerCall[1]).toMatchObject({
      occurredAt: '2026-10-10T08:00:00.000Z',
    });
    expect(pollerCall[1]).toMatchObject({
      occurredAt: '2026-10-10T08:00:00.000Z',
    });
  });
});

describe('order.created usage lands in the order month', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());

  it('the processor passes the event time to incrementOrderUsage', async () => {
    const usage = { incrementOrderUsage: jest.fn(() => Promise.resolve()) };
    const processor = new OrderEventsProcessor(usage as never, {} as never);

    await processor.process({
      id: 'order.created-o1',
      data: {
        type: 'order.created',
        businessId: 'b1',
        orderId: 'o1',
        occurredAt: '2026-07-14T10:00:00.000Z',
      },
    } as never);

    expect(usage.incrementOrderUsage).toHaveBeenCalledWith(
      'b1',
      new Date('2026-07-14T10:00:00.000Z'),
    );
  });

  it('falls back to now (undefined) when the job has no event time', async () => {
    const usage = { incrementOrderUsage: jest.fn(() => Promise.resolve()) };
    const processor = new OrderEventsProcessor(usage as never, {} as never);

    await processor.process({
      id: 'j',
      data: { type: 'order.created', businessId: 'b1', orderId: 'o1' },
    } as never);

    expect(usage.incrementOrderUsage).toHaveBeenCalledWith('b1', undefined);
  });

  it('counts a late order in its own calendar month, not the current one', async () => {
    const usageRecord = {
      findFirst: jest.fn(() => Promise.resolve(null)),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'u1', ordersCount: 0, ...data }),
      ),
      update: jest.fn(() => Promise.resolve({})),
    };
    const prisma = {
      restaurant: {
        findUnique: jest.fn(() =>
          Promise.resolve({ franchiseId: null, ownerId: 'owner' }),
        ),
      },
      subscription: {
        findFirst: jest.fn(() => Promise.resolve({ id: 's1' })),
      },
      usageRecord,
    };
    const service = new UsageTrackingService(prisma as never);

    await service.incrementOrderUsage('b1', new Date(2026, 6, 14, 12));

    const created = usageRecord.create.mock.calls[0][0].data;
    expect(created.periodStart).toEqual(new Date(2026, 6, 1));
    expect(created.periodEnd).toEqual(new Date(2026, 6, 31, 23, 59, 59));
    expect(usageRecord.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { ordersCount: { increment: 1 } },
    });
  });
});
