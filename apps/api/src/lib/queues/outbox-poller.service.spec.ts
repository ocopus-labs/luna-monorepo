import { Logger } from '@nestjs/common';
import {
  OUTBOX_BATCH_SIZE,
  OUTBOX_LEASE_SECONDS,
  OUTBOX_MAX_ATTEMPTS,
  OUTBOX_MAX_BATCHES_PER_TICK,
  OUTBOX_PRUNE_BATCH,
  OUTBOX_RETENTION_DAYS,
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

type StoredRow = Row & {
  processed: boolean;
  nextAttemptAt: number;
  deadLetteredAt: Date | null;
  lastError?: string;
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

/**
 * An in-memory `outbox_events` that behaves like the claim statement: due,
 * live, unprocessed rows oldest first, each pushed out by the lease. `clock`
 * stands in for the database's now().
 */
function fakeOutbox(rows: Row[]) {
  let clock = Date.parse('2026-10-17T10:00:00.000Z');
  const table: StoredRow[] = rows.map((r, i) => ({
    attempts: 0,
    created_at: new Date(Date.parse('2026-10-17T09:00:00.000Z') + i * 1000),
    ...r,
    processed: false,
    nextAttemptAt: 0,
    deadLetteredAt: null,
  }));
  const prisma = {
    $transaction: jest.fn(),
    $queryRaw: jest.fn(
      (strings: TemplateStringsArray, ...values: unknown[]) => {
        const limit = values.find((v) => v === OUTBOX_BATCH_SIZE) as number;
        const due = table
          .filter(
            (r) =>
              !r.processed && !r.deadLetteredAt && r.nextAttemptAt <= clock,
          )
          .sort((a, b) => a.created_at!.getTime() - b.created_at!.getTime())
          .slice(0, limit ?? OUTBOX_BATCH_SIZE);
        for (const r of due)
          r.nextAttemptAt = clock + OUTBOX_LEASE_SECONDS * 1000;
        // RETURNING has no order: hand them back shuffled.
        return Promise.resolve(
          [...due]
            .reverse()
            .map(({ id, type, payload, attempts, created_at }) => ({
              id,
              type,
              payload,
              attempts,
              created_at,
            })),
        );
      },
    ),
    $executeRaw: jest.fn(() => Promise.resolve(0)),
    outboxEvent: {
      updateMany: jest.fn(
        (args: {
          where: { id: { in: string[] } };
          data: { processed: boolean };
        }) => {
          let count = 0;
          for (const r of table) {
            if (args.where.id.in.includes(r.id)) {
              r.processed = args.data.processed;
              count++;
            }
          }
          return Promise.resolve({ count });
        },
      ),
      update: jest.fn<Promise<unknown>, [FailureUpdate]>((args) => {
        const r = table.find((x) => x.id === args.where.id)!;
        r.attempts = args.data.attempts;
        r.lastError = args.data.lastError;
        r.nextAttemptAt = args.data.nextAttemptAt.getTime();
        r.deadLetteredAt = args.data.deadLetteredAt;
        return Promise.resolve({});
      }),
    },
  };
  const queue = {
    add: jest.fn(() => Promise.resolve({})),
    addBulk: jest.fn(() => Promise.resolve([])),
  };
  const analyticsQueue = {
    add: jest.fn(() => Promise.resolve({})),
    addBulk: jest.fn(() => Promise.resolve([])),
  };
  const guestQueue = {
    add: jest.fn(() => Promise.resolve({})),
    addBulk: jest.fn(() => Promise.resolve([])),
  };
  const service = new OutboxPollerService(
    prisma as never,
    queue as never,
    analyticsQueue as never,
    guestQueue as never,
  );
  return {
    service,
    prisma,
    queue,
    analyticsQueue,
    guestQueue,
    table,
    advance: (ms: number) => (clock += ms),
    now: () => clock,
  };
}

const claimSql = (prisma: { $queryRaw: jest.Mock }, call = 0) =>
  (prisma.$queryRaw.mock.calls[call] as unknown as [string[]])[0].join('?');

describe('OutboxPollerService (claim under a lease, enqueue outside any transaction)', () => {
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

  it('claims with one committed statement: SKIP LOCKED + a lease, never an interactive transaction', async () => {
    const { service, prisma } = fakeOutbox([]);

    await service.pollOutbox();

    const sql = claimSql(prisma);
    expect(sql).toMatch(/^\s*UPDATE "outbox_events"/);
    expect(sql).toMatch(
      /SET "next_attempt_at" = \(now\(\) AT TIME ZONE 'UTC'\) \+/,
    );
    expect(sql).toMatch(/FOR UPDATE SKIP LOCKED/);
    expect(sql).toMatch(
      /RETURNING "id", "type", "payload", "attempts", "created_at"/,
    );
    expect(prisma.$queryRaw.mock.calls[0]).toContain(OUTBOX_LEASE_SECONDS);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.outboxEvent.updateMany).not.toHaveBeenCalled();
  });

  it('only claims live rows that are due, oldest first', async () => {
    const { service, prisma } = fakeOutbox([]);

    await service.pollOutbox();

    const sql = claimSql(prisma);
    expect(sql).toContain('"processed" = false');
    expect(sql).toContain('"dead_lettered_at" IS NULL');
    expect(sql).toContain(`"next_attempt_at" <= (now() AT TIME ZONE 'UTC')`);
    expect(sql).toContain('ORDER BY "created_at" ASC');
  });

  it('enqueues the batch in one addBulk, oldest first, with BullMQ-safe job ids and the row time', async () => {
    const { service, prisma, queue, table } = fakeOutbox([
      {
        id: 'e1',
        type: 'order.created',
        payload: { businessId: 'b1', orderId: 'o1' },
        created_at: new Date('2026-07-14T10:00:00.000Z'),
      },
      {
        id: 'e2',
        type: 'order.completed',
        payload: { businessId: 'b1', orderId: 'o2' },
        created_at: new Date('2026-07-14T10:00:05.000Z'),
      },
    ]);

    await service.pollOutbox();

    expect(queue.addBulk).toHaveBeenCalledTimes(1);
    expect(queue.addBulk).toHaveBeenCalledWith([
      {
        name: 'order.created',
        data: {
          businessId: 'b1',
          orderId: 'o1',
          type: 'order.created',
          occurredAt: '2026-07-14T10:00:00.000Z',
        },
        opts: { jobId: 'order.created-o1' },
      },
      {
        name: 'order.completed',
        data: {
          businessId: 'b1',
          orderId: 'o2',
          type: 'order.completed',
          occurredAt: '2026-07-14T10:00:05.000Z',
        },
        opts: { jobId: 'order.completed-o2' },
      },
    ]);
    expect(queue.add).not.toHaveBeenCalled();
    expect(prisma.outboxEvent.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['e1', 'e2'] } },
      data: { processed: true },
    });
    expect(table.every((r) => r.processed)).toBe(true);
  });

  it('marks a row with no queue (not order.*) processed without enqueuing it', async () => {
    const { service, queue, table } = fakeOutbox([
      { id: 'p1', type: 'payment.received', payload: {} },
    ]);

    await service.pollOutbox();

    expect(queue.addBulk).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
    expect(table[0].processed).toBe(true);
  });

  it('routes analytics.* to the product-analytics queue with a per-person job id; order rows are unchanged', async () => {
    const { service, queue, analyticsQueue, table } = fakeOutbox([
      {
        id: 'e1',
        type: 'order.created',
        payload: { businessId: 'b1', orderId: 'o1' },
        created_at: new Date('2026-10-21T10:00:00.000Z'),
      },
      {
        id: 'e2',
        type: 'analytics.person_delete',
        payload: { distinctId: 'user-1' },
        created_at: new Date('2026-10-21T10:00:01.000Z'),
      },
    ]);

    await service.pollOutbox();

    expect(queue.addBulk).toHaveBeenCalledTimes(1);
    expect(queue.addBulk).toHaveBeenCalledWith([
      {
        name: 'order.created',
        data: {
          businessId: 'b1',
          orderId: 'o1',
          type: 'order.created',
          occurredAt: '2026-10-21T10:00:00.000Z',
        },
        opts: { jobId: 'order.created-o1' },
      },
    ]);
    expect(analyticsQueue.addBulk).toHaveBeenCalledTimes(1);
    expect(analyticsQueue.addBulk).toHaveBeenCalledWith([
      {
        name: 'analytics.person_delete',
        data: {
          distinctId: 'user-1',
          type: 'analytics.person_delete',
          occurredAt: '2026-10-21T10:00:01.000Z',
        },
        opts: { jobId: 'analytics.person_delete-user-1' },
      },
    ]);
    expect(table.every((r) => r.processed)).toBe(true);
  });

  it('routes booking.* to the guest-notify queue with the listener’s job id (CX11)', async () => {
    const { service, queue, guestQueue, table } = fakeOutbox([
      {
        id: 'e1',
        type: 'booking.requested',
        payload: { businessId: 'b1', reservationId: 'r1' },
      },
      { id: 'e2', type: 'booking.bogus', payload: { businessId: 'b1' } },
    ]);

    await service.pollOutbox();

    expect(queue.addBulk).not.toHaveBeenCalled();
    expect(guestQueue.addBulk).toHaveBeenCalledWith([
      {
        name: 'event',
        data: {
          kind: 'booking',
          event: 'booking_requested',
          businessId: 'b1',
          reservationId: 'r1',
        },
        opts: { jobId: 'gn-booking_requested-r1' },
      },
    ]);
    // An unreadable booking row has nothing to send: marked done as is.
    expect(table.every((r) => r.processed)).toBe(true);
  });

  it('an analytics queue outage backs off only the analytics row; the order row is still processed', async () => {
    const { service, queue, analyticsQueue, table } = fakeOutbox([
      {
        id: 'e1',
        type: 'analytics.person_delete',
        payload: { distinctId: 'user-1' },
      },
      { id: 'e2', type: 'order.created', payload: { orderId: 'o1' } },
    ]);
    analyticsQueue.addBulk.mockRejectedValueOnce(new Error('redis down'));
    analyticsQueue.add.mockRejectedValueOnce(new Error('redis down'));

    await service.pollOutbox();

    expect(queue.addBulk).toHaveBeenCalledTimes(1);
    expect(table[1].processed).toBe(true);
    const failed = table[0];
    expect(failed.processed).toBe(false);
    expect(failed.attempts).toBe(1);
    expect(failed.lastError).toBe('redis down');
  });

  it('an order-only batch never touches the analytics queue', async () => {
    const { service, analyticsQueue } = fakeOutbox([
      { id: 'e1', type: 'order.created', payload: { orderId: 'o1' } },
    ]);
    await service.pollOutbox();
    expect(analyticsQueue.addBulk).not.toHaveBeenCalled();
    expect(analyticsQueue.add).not.toHaveBeenCalled();
  });

  it('when addBulk fails, adds row by row: a poison row backs off, the newer rows behind it are processed', async () => {
    const { service, queue, table, now } = fakeOutbox([
      { id: 'poison', type: 'order.created', payload: { orderId: 'p' } },
      { id: 'newer', type: 'order.created', payload: { orderId: 'n' } },
      { id: 'noid', type: 'order.created', payload: {} },
    ]);
    queue.addBulk.mockRejectedValueOnce(
      new Error('Custom Id cannot contain :'),
    );
    queue.add.mockImplementation(((name: string, data: { orderId?: string }) =>
      data.orderId === 'p'
        ? Promise.reject(new Error('Custom Id cannot contain :'))
        : Promise.resolve({})) as any);

    await service.pollOutbox();

    expect(queue.add).toHaveBeenCalledTimes(3);
    // A row without an order id is added without a job id, as before.
    expect(queue.add).toHaveBeenCalledWith(
      'order.created',
      expect.objectContaining({ type: 'order.created' }),
      undefined,
    );
    const poison = table.find((r) => r.id === 'poison')!;
    expect(poison.processed).toBe(false);
    expect(poison.attempts).toBe(1);
    expect(poison.lastError).toBe('Custom Id cannot contain :');
    expect(poison.deadLetteredAt).toBeNull();
    // Out of the head of the queue until its backoff has passed (the backoff
    // replaces the lease).
    expect(poison.nextAttemptAt).toBeGreaterThanOrEqual(
      Date.now() + outboxBackoffMs(1) - 1000,
    );
    expect(poison.nextAttemptAt).not.toBe(now() + OUTBOX_LEASE_SECONDS * 1000);
    expect(table.find((r) => r.id === 'newer')!.processed).toBe(true);
    expect(table.find((r) => r.id === 'noid')!.processed).toBe(true);
  });

  it('dead-letters a row on its last attempt so it is never claimed again', async () => {
    const { service, prisma, queue, table } = fakeOutbox([
      {
        id: 'poison',
        type: 'order.created',
        payload: { orderId: 'p' },
        attempts: OUTBOX_MAX_ATTEMPTS - 1,
      },
    ]);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    queue.addBulk.mockRejectedValue(new Error('boom'));
    queue.add.mockRejectedValue(new Error('boom'));

    await service.pollOutbox();

    expect(table[0].attempts).toBe(OUTBOX_MAX_ATTEMPTS);
    expect(table[0].deadLetteredAt).toBeInstanceOf(Date);
    expect(prisma.outboxEvent.updateMany).not.toHaveBeenCalled();
    queue.addBulk.mockReset();
    queue.add.mockReset();
  });

  it('at-least-once: rows enqueued but never marked (crash, DB blip) come back after the lease, with the same job ids', async () => {
    const { service, prisma, queue, table, advance } = fakeOutbox([
      { id: 'e1', type: 'order.created', payload: { orderId: 'o1' } },
    ]);
    prisma.outboxEvent.updateMany.mockRejectedValueOnce(
      new Error('connection reset'),
    );

    await expect(service.pollOutbox()).rejects.toThrow('connection reset');
    expect(table[0].processed).toBe(false);

    // Still leased: the next tick doesn't take it again.
    await service.pollOutbox();
    expect(queue.addBulk).toHaveBeenCalledTimes(1);

    // Lease over: enqueued again with the same job id (a no-op in BullMQ if
    // the first job is still there), then marked.
    advance(OUTBOX_LEASE_SECONDS * 1000);
    await service.pollOutbox();
    expect(queue.addBulk).toHaveBeenCalledTimes(2);
    const [first, second] = queue.addBulk.mock.calls as unknown as Array<
      [Array<{ opts: unknown }>]
    >;
    expect(second[0][0].opts).toEqual(first[0][0].opts);
    expect(table[0].processed).toBe(true);
  });

  it('a row whose enqueue hangs past the lease may be enqueued twice, never lost', async () => {
    const { service, queue, analyticsQueue, table, advance } = fakeOutbox([
      { id: 'e1', type: 'order.created', payload: { orderId: 'o1' } },
    ]);
    let releaseFirst!: () => void;
    queue.addBulk.mockImplementationOnce(
      () => new Promise((r) => (releaseFirst = () => r([]))) as any,
    );
    const first = service.pollOutbox();
    await new Promise((r) => setImmediate(r));
    advance(OUTBOX_LEASE_SECONDS * 1000);
    // A second instance (no shared lock here) claims the expired lease.
    setCronLockForTests(null);
    setCronLockForTests(new DistributedLock(null));
    const other = new OutboxPollerService(
      (service as any).prisma,
      queue as any,
      analyticsQueue as never,
    );
    await other.pollOutbox();
    releaseFirst();
    await first;

    expect(queue.addBulk).toHaveBeenCalledTimes(2);
    expect(table[0].processed).toBe(true);
  });

  it('drains full batches back to back within a tick, and stops on a short batch', async () => {
    const rows = Array.from({ length: OUTBOX_BATCH_SIZE * 2 + 7 }, (_, i) => ({
      id: `e${i}`,
      type: 'order.created',
      payload: { orderId: `o${i}` },
    }));
    const { service, prisma, queue, table } = fakeOutbox(rows);

    await service.pollOutbox();

    expect(queue.addBulk).toHaveBeenCalledTimes(3);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(3);
    expect(table.every((r) => r.processed)).toBe(true);
  });

  it('caps the batches per tick', async () => {
    const rows = Array.from(
      { length: OUTBOX_BATCH_SIZE * (OUTBOX_MAX_BATCHES_PER_TICK + 1) },
      (_, i) => ({
        id: `e${i}`,
        type: 'order.created',
        payload: { orderId: `o${i}` },
      }),
    );
    const { service, queue, table } = fakeOutbox(rows);

    await service.pollOutbox();

    expect(queue.addBulk).toHaveBeenCalledTimes(OUTBOX_MAX_BATCHES_PER_TICK);
    expect(table.filter((r) => !r.processed)).toHaveLength(OUTBOX_BATCH_SIZE);
  });

  it('backs off exponentially, capped at 15 minutes', () => {
    expect(outboxBackoffMs(1)).toBe(5_000);
    expect(outboxBackoffMs(2)).toBe(10_000);
    expect(outboxBackoffMs(4)).toBe(40_000);
    expect(outboxBackoffMs(30)).toBe(15 * 60 * 1000);
  });

  it('skips a tick that overlaps a still-running poll', async () => {
    const { service, prisma } = fakeOutbox([]);
    let release!: () => void;
    prisma.$queryRaw.mockImplementationOnce(
      () => new Promise((r) => (release = () => r([]))) as any,
    );

    const first = service.pollOutbox();
    await service.pollOutbox();
    release();
    await first;

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  describe('pruneOutbox', () => {
    it('deletes processed rows past retention in batches until a short batch', async () => {
      const { service, prisma } = fakeOutbox([]);
      prisma.$executeRaw
        .mockResolvedValueOnce(OUTBOX_PRUNE_BATCH)
        .mockResolvedValueOnce(OUTBOX_PRUNE_BATCH)
        .mockResolvedValueOnce(12);
      const now = new Date('2026-10-17T00:00:00.000Z');

      const deleted = await service.pruneOutbox(now);

      expect(deleted).toBe(OUTBOX_PRUNE_BATCH * 2 + 12);
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(3);
      const call = prisma.$executeRaw.mock.calls[0] as unknown as [
        string[],
        ...unknown[],
      ];
      const sql = call[0].join('?');
      expect(sql).toMatch(/DELETE FROM "outbox_events"/);
      // Only processed rows: pending and dead-lettered rows are kept.
      expect(sql).toContain('"processed" = true');
      expect(sql).not.toMatch(/dead_lettered_at/);
      expect(call[1]).toEqual(
        new Date(now.getTime() - OUTBOX_RETENTION_DAYS * 24 * 60 * 60 * 1000),
      );
      expect(call[2]).toBe(OUTBOX_PRUNE_BATCH);
    });
  });
});
