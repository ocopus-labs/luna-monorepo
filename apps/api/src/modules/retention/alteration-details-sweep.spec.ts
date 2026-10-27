/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unused-vars -- jest mock call args are untyped */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { Prisma } from '@prisma/client';
import { RETENTION, RETENTION_SWEEPS } from '@ocopus/domain';
import { sweepAlterationDetails } from './retention-sweeps';

/**
 * RX-49 retention: an alteration ticket's sealed measurements and notes are
 * cleared a year after the garment was collected or the ticket cancelled,
 * or a year after its due date when it was never collected. Count first,
 * clear in batches, and a dry run never writes.
 */

const NOW = new Date('2026-10-27T00:00:00Z');
const OPTS = { dryRun: false, batchSize: 500, maxBatches: 10 };

const sqlText = (call: any[]): { sql: string; values: unknown[] } => {
  const [strings, ...values] = call;
  const s = Prisma.sql(strings, ...values);
  return { sql: s.sql, values: s.values };
};

function fakeDb(due: number, cleared: number[]) {
  const queue = [...cleared];
  return {
    $queryRaw: jest.fn((..._a: any[]) => Promise.resolve([{ n: due }])),
    $executeRaw: jest.fn((..._a: any[]) => Promise.resolve(queue.shift() ?? 0)),
  };
}

describe('sweepAlterationDetails', () => {
  it('is one of the retention sweeps, a year by default', () => {
    expect(RETENTION_SWEEPS).toContain('alteration-details');
    expect(RETENTION.alterationDetailDays).toBe(365);
  });

  it('counts, then clears in batches; nulls measurements and notes only', async () => {
    const db = fakeDb(600, [500, 100]);
    const res = await sweepAlterationDetails(db as never, NOW, OPTS);
    expect(res).toMatchObject({
      sweep: 'alteration-details',
      due: 600,
      affected: 600,
      batches: 2,
    });
    const { sql, values } = sqlText(db.$executeRaw.mock.calls[0]);
    expect(sql).toContain(
      'UPDATE "alteration_tickets" SET "measurements" = NULL, "notes" = NULL',
    );
    // collected/cancelled a year ago, or open and due a year ago
    expect(sql).toMatch(/"status" IN \('collected', 'cancelled'\)/);
    expect(sql).toMatch(/"status" IN \('received', 'in_progress', 'ready'\)/);
    expect(values).toContain('2025-10-27T00:00:00.000Z');
    expect(values).toContain('2025-10-27');
  });

  it('a dry run counts but never writes', async () => {
    const db = fakeDb(7, [7]);
    const res = await sweepAlterationDetails(db as never, NOW, {
      ...OPTS,
      dryRun: true,
    });
    expect(res).toMatchObject({ due: 7, affected: 0, dryRun: true });
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });
});
