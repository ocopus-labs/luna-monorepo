import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { orderEventJobId } from './order-event-job';
import { OutboxPollerService } from './outbox-poller.service';
import { OrderEventsProcessor } from './order-events.processor';
import { OrderEventListener } from 'src/lib/events/order.listener';
import { OrderCreatedEvent } from 'src/lib/events/order.events';
import { DistributedLock, setCronLockForTests } from 'src/lib/locks';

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

    const pollerQueue = {
      add: jest.fn(() => Promise.resolve({})),
      addBulk: jest.fn(() => Promise.resolve([])),
    };
    const prisma = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          {
            id: 'e1',
            type: 'order.created',
            payload: { businessId: 'b1', orderId: 'o1' },
            attempts: 0,
            created_at: new Date('2026-10-10T08:00:00.000Z'),
          },
        ])
        .mockResolvedValue([]),
      outboxEvent: { updateMany: jest.fn(), update: jest.fn() },
    };
    await new OutboxPollerService(
      prisma as never,
      pollerQueue as never,
      pollerQueue as never,
    ).pollOutbox();

    const listenerCall = listenerQueue.add.mock.calls[0] as unknown[];
    const [pollerJob] = (
      pollerQueue.addBulk.mock.calls[0] as unknown as [
        Array<{ name: string; data: unknown; opts: unknown }>,
      ]
    )[0];
    expect(listenerCall[2]).toEqual({ jobId: 'order.created-o1' });
    expect(pollerJob.opts).toEqual(listenerCall[2]);
    // Same usage month whichever path delivers it.
    expect(listenerCall[1]).toMatchObject({
      occurredAt: '2026-10-10T08:00:00.000Z',
    });
    expect(pollerJob.data).toMatchObject({
      occurredAt: '2026-10-10T08:00:00.000Z',
    });
  });
});
