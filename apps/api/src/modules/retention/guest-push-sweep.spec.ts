/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unused-vars -- jest mock call args are untyped */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { Prisma } from '@prisma/client';
import { RETENTION, RETENTION_SWEEPS } from '@ocopus/domain';
import { sweepGuestPush } from './retention-sweeps';

/**
 * CX10 retention: guest push subscriptions go after 180 idle days, or 30
 * days after the order they follow ended. Count first, delete in batches,
 * and a dry run never writes.
 */

const NOW = new Date('2026-10-22T00:00:00Z');
const OPTS = { dryRun: false, batchSize: 500, maxBatches: 10 };

/** The full SQL text of a tagged-template `$executeRaw` call (fragments inlined). */
const executeText = (call: any[]): string => {
  const [strings, ...values] = call;
  return Prisma.sql(strings, ...values).sql;
};

function fakeDb(due: number, deleted: number[]) {
  const queue = [...deleted];
  return {
    $queryRaw: jest.fn((..._a: any[]) => Promise.resolve([{ n: due }])),
    $executeRaw: jest.fn((..._a: any[]) => Promise.resolve(queue.shift() ?? 0)),
  };
}

describe('sweepGuestPush', () => {
  it('is one of the retention sweeps', () => {
    expect(RETENTION_SWEEPS).toContain('guest-push');
  });

  it('counts, then deletes in batches until a short batch', async () => {
    const db = fakeDb(700, [500, 200]);
    const res = await sweepGuestPush(db as never, NOW, OPTS);
    expect(res).toMatchObject({
      sweep: 'guest-push',
      dryRun: false,
      due: 700,
      affected: 700,
      batches: 2,
      capped: false,
    });
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
    expect(db.$executeRaw).toHaveBeenCalledTimes(2);
    // the count ran before any delete
    expect(db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      db.$executeRaw.mock.invocationCallOrder[0],
    );
  });

  it('a dry run counts but never calls $executeRaw', async () => {
    const db = fakeDb(42, [42]);
    const res = await sweepGuestPush(db as never, NOW, {
      ...OPTS,
      dryRun: true,
    });
    expect(res).toMatchObject({
      dryRun: true,
      due: 42,
      affected: 0,
      batches: 0,
    });
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });

  it('nothing due → no delete', async () => {
    const db = fakeDb(0, []);
    await sweepGuestPush(db as never, NOW, OPTS);
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });

  it('the SQL names guest_push_subscriptions, the terminal statuses and both cut-offs', async () => {
    const db = fakeDb(1, [1]);
    await sweepGuestPush(db as never, NOW, OPTS);
    const count = db.$queryRaw.mock.calls[0][0] as Prisma.Sql;
    const del = executeText(db.$executeRaw.mock.calls[0]);
    for (const text of [count.sql, del]) {
      expect(text).toContain('"guest_push_subscriptions"');
      expect(text).toContain("'completed', 'cancelled', 'refunded'");
      expect(text).toContain('"last_used_at" <');
      expect(text).toContain('"order_id" IS NOT NULL');
    }
    expect(del).toMatch(/^\s*DELETE FROM "guest_push_subscriptions"/);
    expect(del).toContain('LIMIT');
    // the cut-offs are the policy's days before now, bound as parameters
    const values = count.values.map((v) =>
      v instanceof Date ? v.toISOString() : typeof v === 'string' ? v : '',
    );
    const idle = new Date(
      NOW.getTime() - RETENTION.guestPushIdleDays * 86_400_000,
    );
    const ended = new Date(
      NOW.getTime() - RETENTION.guestPushOrderEndDays * 86_400_000,
    );
    expect(
      values.some((v) => v.startsWith(idle.toISOString().slice(0, 10))),
    ).toBe(true);
    expect(
      values.some((v) => v.startsWith(ended.toISOString().slice(0, 10))),
    ).toBe(true);
  });
});
