/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unused-vars -- jest mock call args are untyped */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { Prisma } from '@prisma/client';
import { RETENTION, RETENTION_SWEEPS } from '@ocopus/domain';
import { sweepEstimateDetails } from './retention-sweeps';

/**
 * RX-70 retention: an estimate's walk-in name and notes (sealed) and its
 * public link are cleared a year after its validity date; the estimate row
 * (number, lines, totals, its order) stays. Count first, clear in batches,
 * and a dry run never writes.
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

describe('sweepEstimateDetails', () => {
  it('is one of the retention sweeps, a year by default', () => {
    expect(RETENTION_SWEEPS).toContain('estimate-details');
    expect(RETENTION.estimateDetailDays).toBe(365);
  });

  it('counts, then clears in batches; nulls the name, notes and link only', async () => {
    const db = fakeDb(600, [500, 100]);
    const res = await sweepEstimateDetails(db as never, NOW, OPTS);
    expect(res).toMatchObject({
      sweep: 'estimate-details',
      due: 600,
      affected: 600,
      batches: 2,
    });
    const { sql, values } = sqlText(db.$executeRaw.mock.calls[0]);
    const set = sql.split('WHERE')[0];
    expect(set).toContain(
      'UPDATE "estimates" SET "walk_in_name" = NULL, "notes" = NULL,',
    );
    expect(set).toContain(
      '"share_token_hash" = NULL, "share_expires_at" = NULL',
    );
    for (const kept of [
      '"number"',
      '"lines"',
      '"pricing"',
      '"total"',
      '"converted_order_id"',
    ]) {
      expect(set).not.toContain(kept);
    }
    // a year after the validity date (a business date)
    expect(sql).toMatch(/"valid_until" < \?::date/);
    expect(values).toContain('2025-10-27');
  });

  it('only rows that still hold something are due; none due, no write', async () => {
    const db = fakeDb(0, []);
    await sweepEstimateDetails(db as never, NOW, OPTS);
    const { sql } = db.$queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(sql).toContain(
      '("walk_in_name" IS NOT NULL OR "notes" IS NOT NULL OR "share_token_hash" IS NOT NULL)',
    );
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });

  it('a dry run counts but never writes', async () => {
    const db = fakeDb(7, [7]);
    const res = await sweepEstimateDetails(db as never, NOW, {
      ...OPTS,
      dryRun: true,
    });
    expect(res).toMatchObject({ due: 7, affected: 0, dryRun: true });
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });
});
