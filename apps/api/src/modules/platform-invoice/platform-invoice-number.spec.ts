import { randomUUID } from 'crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import {
  allocatePlatformNumber,
  type PlatformSeries,
} from './platform-invoice-number';

/**
 * BE-INV-05: gapless, consecutive numbers under concurrency, per IST
 * financial year. The first block models Postgres' row lock (a second
 * INSERT … ON CONFLICT DO UPDATE on the same key waits for the first
 * transaction to commit or roll back) to prove the allocator relies on
 * nothing else. The second block runs the real statement against Postgres
 * when `PLATFORM_INVOICE_DB_TEST=1` (it needs the migration applied).
 */

/** Postgres-like counter: per-key lock held until commit/rollback. */
function lockingCounterDb() {
  const committed = new Map<string, number>();
  const locks = new Map<string, Promise<void>>();

  async function transaction<T>(
    fn: (tx: {
      $queryRaw: (...args: unknown[]) => Promise<unknown>;
    }) => Promise<T>,
  ): Promise<T> {
    const held: Array<{ key: string; release: () => void }> = [];
    const pending = new Map<string, number>();
    const tx = {
      $queryRaw: async (
        strings: TemplateStringsArray,
        ...values: unknown[]
      ) => {
        expect(strings.join('?')).toMatch(/ON CONFLICT[\s\S]*RETURNING/);
        const key = `${values[0]}|${values[1]}`;
        if (!held.some((h) => h.key === key)) {
          while (locks.has(key)) await locks.get(key);
          let release!: () => void;
          locks.set(key, new Promise<void>((r) => (release = r)));
          held.push({ key, release });
        }
        const next = (pending.get(key) ?? committed.get(key) ?? 0) + 1;
        pending.set(key, next);
        // Yield so concurrent transactions really interleave.
        await new Promise((r) => setImmediate(r));
        return [{ last_number: next }];
      },
    };
    const unlock = () => {
      for (const h of held) {
        locks.delete(h.key);
        h.release();
      }
    };
    try {
      const out = await fn(tx);
      for (const [k, v] of pending) committed.set(k, v);
      unlock();
      return out;
    } catch (e) {
      unlock();
      throw e;
    }
  }
  return { transaction, committed };
}

const OCT = new Date('2026-10-12T06:00:00Z');

describe('allocatePlatformNumber (modelled row lock)', () => {
  it('50 parallel allocations give 50 distinct consecutive numbers', async () => {
    const db = lockingCounterDb();
    const numbers = await Promise.all(
      Array.from({ length: 50 }, () =>
        db.transaction((tx) =>
          allocatePlatformNumber(tx as never, 'invoice', 'OC', OCT),
        ),
      ),
    );
    const seqs = numbers.map((n) => n.sequence).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(new Set(numbers.map((n) => n.number)).size).toBe(50);
    expect(numbers.find((n) => n.sequence === 50)?.number).toBe(
      'OC/26-27/000050',
    );
  });

  it('a rolled-back issue leaves no gap', async () => {
    const db = lockingCounterDb();
    await db.transaction((tx) =>
      allocatePlatformNumber(tx as never, 'invoice', 'OC', OCT),
    );
    await expect(
      db.transaction(async (tx) => {
        await allocatePlatformNumber(tx as never, 'invoice', 'OC', OCT);
        throw new Error('payment transaction failed');
      }),
    ).rejects.toThrow('payment transaction failed');
    const third = await db.transaction((tx) =>
      allocatePlatformNumber(tx as never, 'invoice', 'OC', OCT),
    );
    expect(third.number).toBe('OC/26-27/000002');
  });

  it('31 Mar 23:59 IST and 1 Apr 00:10 IST land in different years, each from 1', async () => {
    const db = lockingCounterDb();
    const march = await db.transaction((tx) =>
      allocatePlatformNumber(
        tx as never,
        'invoice',
        'OC',
        new Date('2027-03-31T18:29:00Z'),
      ),
    );
    const april = await db.transaction((tx) =>
      allocatePlatformNumber(
        tx as never,
        'invoice',
        'OC',
        new Date('2027-03-31T18:40:00Z'),
      ),
    );
    expect(march.number).toBe('OC/26-27/000001');
    expect(april.number).toBe('OC/27-28/000001');
  });

  it('invoices and credit notes are separate series', async () => {
    const db = lockingCounterDb();
    await db.transaction((tx) =>
      allocatePlatformNumber(tx as never, 'invoice', 'OC', OCT),
    );
    const cn = await db.transaction((tx) =>
      allocatePlatformNumber(tx as never, 'credit_note', 'OCCN', OCT),
    );
    expect(cn.number).toBe('OCCN/26-27/00001');
  });
});

const dbDescribe =
  process.env.PLATFORM_INVOICE_DB_TEST === '1' && process.env.DATABASE_URL
    ? describe
    : describe.skip;

dbDescribe('allocatePlatformNumber (Postgres)', () => {
  let prisma: PrismaClient;
  // A throwaway series: never touches the real invoice counters.
  const series = `t${randomUUID().slice(0, 8)}` as unknown as PlatformSeries;

  beforeAll(() => {
    prisma = new PrismaClient({
      adapter: new PrismaPg({
        connectionString: process.env.DATABASE_URL!,
        max: 25,
      }),
    });
  });
  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM "platform_invoice_counters" WHERE "series" = ${series}`;
    await prisma.$disconnect();
  });

  it('50 concurrent transactions get 1..50 exactly once; a rollback leaves no gap', async () => {
    const results = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        prisma
          .$transaction(
            async (tx) => {
              const n = await allocatePlatformNumber(tx, series, 'OC', OCT);
              // Every 7th issue fails after taking a number.
              if (i % 7 === 3) throw new Error('rolled back');
              return n.sequence;
            },
            { maxWait: 30_000, timeout: 30_000 },
          )
          .catch(() => null),
      ),
    );
    const ok = results
      .filter((n): n is number => n !== null)
      .sort((a, b) => a - b);
    const failed = results.filter((n) => n === null).length;
    expect(failed).toBe(7);
    expect(ok).toEqual(Array.from({ length: 50 - failed }, (_, i) => i + 1));
  }, 60_000);
});
