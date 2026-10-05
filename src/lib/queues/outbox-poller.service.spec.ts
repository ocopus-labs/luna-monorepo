import { Logger } from '@nestjs/common';
import { OutboxPollerService } from './outbox-poller.service';
import { DistributedLock, setCronLockForTests } from 'src/lib/locks';

function setup(rows: { id: string; type: string; payload: unknown }[]) {
  const tx = {
    $queryRaw: jest.fn(() => Promise.resolve(rows)),
    outboxEvent: { updateMany: jest.fn(() => Promise.resolve({ count: 0 })) },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) =>
      Promise.resolve(fn(tx)),
    ),
  };
  const queue = { add: jest.fn(() => Promise.resolve({})) };
  const service = new OutboxPollerService(prisma as any, queue as any);
  return { service, prisma, tx, queue };
}

describe('OutboxPollerService (INF-14 claim)', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    setCronLockForTests(new DistributedLock(null));
  });
  afterAll(() => {
    setCronLockForTests(null);
    jest.restoreAllMocks();
  });

  it('claims rows with FOR UPDATE SKIP LOCKED inside a transaction', async () => {
    const { service, tx } = setup([]);

    await service.pollOutbox();

    const sql = (tx.$queryRaw.mock.calls[0] as unknown as [string[]])[0].join(
      '?',
    );
    expect(sql).toMatch(/FOR UPDATE SKIP LOCKED/);
    expect(sql).toMatch(/"processed" = false/);
    expect(tx.outboxEvent.updateMany).not.toHaveBeenCalled();
  });

  it('marks only successfully enqueued rows processed, in the same transaction', async () => {
    const { service, tx, queue } = setup([
      { id: 'e1', type: 'order.created', payload: { orderId: 'o1' } },
      { id: 'e2', type: 'order.completed', payload: { orderId: 'o2' } },
      { id: 'e3', type: 'payment.received', payload: {} },
    ]);
    queue.add
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('redis down'));

    await service.pollOutbox();

    expect(queue.add).toHaveBeenCalledWith(
      'order.created',
      { orderId: 'o1', type: 'order.created' },
      { jobId: 'order.created:o1' },
    );
    expect(tx.outboxEvent.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['e1', 'e3'] } },
      data: { processed: true },
    });
  });

  it('skips a tick that overlaps a still-running poll', async () => {
    const { service, prisma } = setup([]);
    let release!: () => void;
    prisma.$transaction.mockImplementationOnce(
      () => new Promise<number>((r) => (release = () => r(0))),
    );

    const first = service.pollOutbox();
    await service.pollOutbox();
    release();
    await first;

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });
});
