import { Logger } from '@nestjs/common';
import {
  OUTBOX_MAX_ATTEMPTS,
  OutboxPollerService,
  outboxBackoffMs,
} from './outbox-poller.service';
import { DistributedLock, setCronLockForTests } from 'src/lib/locks';

type Row = {
  id: string;
  type: string;
  payload: unknown;
  attempts?: number;
  created_at?: Date;
};

type FailureUpdate = {
  where: { id: string };
  data: {
    attempts: number;
    lastError: string;
    nextAttemptAt: Date;
    deadLetteredAt: Date | null;
  };
};

function setup(rows: Row[]) {
  const tx = {
    $queryRaw: jest.fn(() => Promise.resolve(rows)),
    outboxEvent: {
      updateMany: jest.fn(() => Promise.resolve({ count: 0 })),
      update: jest.fn<Promise<unknown>, [FailureUpdate]>(() =>
        Promise.resolve({}),
      ),
    },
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
      expect.objectContaining({ orderId: 'o1', type: 'order.created' }),
      { jobId: 'order.created-o1' },
    );
    expect(tx.outboxEvent.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['e1', 'e3'] } },
      data: { processed: true },
    });
  });

  it('only polls live rows that are due, oldest first', async () => {
    const { service, tx } = setup([]);

    await service.pollOutbox();

    const sql = (tx.$queryRaw.mock.calls[0] as unknown as [string[]])[0].join(
      '?',
    );
    expect(sql).toContain('"dead_lettered_at" IS NULL');
    expect(sql).toContain(`"next_attempt_at" <= (now() AT TIME ZONE 'UTC')`);
    expect(sql).toContain('ORDER BY "created_at" ASC');
  });

  it('enqueues with a BullMQ-safe job id and the row time, then marks it processed', async () => {
    const { service, tx, queue } = setup([
      {
        id: 'e1',
        type: 'order.created',
        payload: { businessId: 'b1', orderId: 'o1' },
        attempts: 0,
        created_at: new Date('2026-07-14T10:00:00.000Z'),
      },
    ]);

    await service.pollOutbox();

    expect(queue.add).toHaveBeenCalledWith(
      'order.created',
      {
        businessId: 'b1',
        orderId: 'o1',
        type: 'order.created',
        occurredAt: '2026-07-14T10:00:00.000Z',
      },
      { jobId: 'order.created-o1' },
    );
    expect(tx.outboxEvent.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['e1'] } },
      data: { processed: true },
    });
    expect(tx.outboxEvent.update).not.toHaveBeenCalled();
  });

  it('records a failed attempt with backoff and still processes the newer rows behind it', async () => {
    const { service, tx, queue } = setup([
      { id: 'poison', type: 'order.created', payload: { orderId: 'p' } },
      { id: 'newer', type: 'order.created', payload: { orderId: 'n' } },
    ]);
    queue.add.mockRejectedValueOnce(new Error('Custom Id cannot contain :'));
    const before = Date.now();

    await service.pollOutbox();

    expect(queue.add).toHaveBeenCalledTimes(2);
    expect(tx.outboxEvent.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['newer'] } },
      data: { processed: true },
    });
    expect(tx.outboxEvent.update).toHaveBeenCalledTimes(1);
    const [{ where, data }] = tx.outboxEvent.update.mock.calls[0];
    expect(where).toEqual({ id: 'poison' });
    expect(data.attempts).toBe(1);
    expect(data.lastError).toBe('Custom Id cannot contain :');
    expect(data.deadLetteredAt).toBeNull();
    // Out of the head of the queue until its backoff has passed.
    expect(data.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(
      before + outboxBackoffMs(1),
    );
  });

  it('dead-letters a row on its last attempt so it is never polled again', async () => {
    const { service, tx, queue } = setup([
      {
        id: 'poison',
        type: 'order.created',
        payload: { orderId: 'p' },
        attempts: OUTBOX_MAX_ATTEMPTS - 1,
      },
    ]);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    queue.add.mockRejectedValueOnce(new Error('boom'));

    await service.pollOutbox();

    const [{ data }] = tx.outboxEvent.update.mock.calls[0];
    expect(data.attempts).toBe(OUTBOX_MAX_ATTEMPTS);
    expect(data.deadLetteredAt).toBeInstanceOf(Date);
    expect(tx.outboxEvent.updateMany).not.toHaveBeenCalled();
  });

  it('backs off exponentially, capped at 15 minutes', () => {
    expect(outboxBackoffMs(1)).toBe(5_000);
    expect(outboxBackoffMs(2)).toBe(10_000);
    expect(outboxBackoffMs(4)).toBe(40_000);
    expect(outboxBackoffMs(30)).toBe(15 * 60 * 1000);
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
