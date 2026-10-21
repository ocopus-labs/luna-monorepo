import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { Client } from 'pg';
import { decodeChangeCursor, encodeChangeCursor } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { OutboxPollerService } from 'src/lib/queues/outbox-poller.service';
import { DistributedLock, setCronLockForTests } from 'src/lib/locks';
import { readChanges, recordChange } from 'src/lib/sync/change-log';

/**
 * perf PR 3: the API under PgBouncer transaction pooling, against a real
 * PgBouncer (>= 1.21, pool_mode=transaction, max_prepared_statements > 0) in
 * front of a throwaway database.
 *
 * Opt-in, never in CI:
 *
 *   PGBOUNCER_DB_TEST=1
 *   DATABASE_URL=<PgBouncer URL to pos_test>
 *   DIRECT_DATABASE_URL=<Postgres URL to pos_test>
 *   DATABASE_PGBOUNCER=1
 *   REDIS_URL=redis://localhost:6379/12            (optional: the CronLock race)
 *   pnpm --filter api exec jest src/lib/db/pgbouncer.integration.spec.ts
 *
 * It refuses to run unless both URLs name a database containing `test`.
 * See docs/benchmarks/2026-10-19-pgbouncer.md for the run.
 */
const pooledUrl = process.env.DATABASE_URL ?? '';
const directUrl = process.env.DIRECT_DATABASE_URL ?? '';
const enabled =
  process.env.PGBOUNCER_DB_TEST === '1' &&
  /\/[^/?]*test[^/?]*(\?|$)/.test(pooledUrl) &&
  /\/[^/?]*test[^/?]*(\?|$)/.test(directUrl) &&
  pooledUrl !== directUrl;
const dbDescribe = enabled ? describe : describe.skip;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** PgBouncer's admin console: same host/credentials, database `pgbouncer`. */
function adminUrl(): string {
  const u = new URL(pooledUrl);
  u.pathname = '/pgbouncer';
  u.search = '';
  return u.toString();
}

async function admin<T = Record<string, string>>(sql: string): Promise<T[]> {
  const c = new Client({ connectionString: adminUrl() });
  await c.connect();
  try {
    // The console speaks the simple protocol only: no parameters.
    return (await c.query(sql)).rows as T[];
  } finally {
    await c.end();
  }
}

dbDescribe('PgBouncer transaction pooling (pos_test)', () => {
  let prisma: PrismaService;
  let direct: Client;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.onModuleInit();
    direct = new Client({ connectionString: directUrl });
    await direct.connect();
  });

  afterAll(async () => {
    await prisma?.onModuleDestroy();
    await direct?.end();
  });

  it('the pooler is PgBouncer >= 1.21 in transaction mode with prepared statements', async () => {
    const config = await admin<{ key: string; value: string }>('SHOW CONFIG');
    const get = (k: string) => config.find((r) => r.key === k)?.value;
    expect(get('pool_mode')).toBe('transaction');
    expect(Number(get('max_prepared_statements'))).toBeGreaterThan(0);
    const [ver] = await admin<{ version: string }>('SHOW VERSION');
    const [, major, minor] = /PgBouncer (\d+)\.(\d+)/.exec(ver.version) ?? [];
    expect(Number(major) * 100 + Number(minor)).toBeGreaterThanOrEqual(121);
  });

  it('routing: the runtime client goes through PgBouncer, the direct URL does not', async () => {
    const tag = `pgb-${randomUUID().slice(0, 8)}`;
    // A transaction pins one server connection; while it is open, PgBouncer
    // shows this database with an active server link, and the direct
    // connection is invisible to it.
    await prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(`SELECT 1 AS "${tag}"`);
      const pools = await admin<{
        database: string;
        cl_active: string;
        sv_active: string;
      }>('SHOW POOLS');
      const pool = pools.find((p) => pooledUrl.includes(`/${p.database}`));
      expect(pool).toBeDefined();
      expect(Number(pool?.sv_active)).toBeGreaterThanOrEqual(1);
    });
    // The direct client's backend is a Postgres backend whose peer is this
    // process, not PgBouncer: its application_name is pg's default (unset).
    const { rows } = await direct.query<{ app: string }>(
      `SELECT current_setting('application_name') AS app`,
    );
    expect(rows[0].app).not.toMatch(/^luna-api-/);
  });

  it('named prepared statements: one hot statement, 400 runs, 24 at a time, on many server connections', async () => {
    const restaurantId = `pgb-${randomUUID()}`;
    const run = () =>
      prisma.order.findMany({
        where: { restaurantId, status: 'pending' },
        select: { id: true },
        take: 5,
      });
    const errors: unknown[] = [];
    const pids = new Set<number>();
    for (let wave = 0; wave < 400 / 24; wave++) {
      await Promise.all(
        Array.from({ length: 24 }, async () => {
          try {
            await run();
            const [r] = await prisma.$queryRaw<
              { pid: number }[]
            >`SELECT pg_backend_pid() AS pid`;
            pids.add(Number(r.pid));
          } catch (e) {
            errors.push(e);
          }
        }),
      );
    }
    expect(errors).toEqual([]);
    // Statements outside a transaction land on several server connections:
    // the pool really is shared per statement.
    expect(pids.size).toBeGreaterThan(1);
    // PgBouncer prepared them on the server side under its own names.
    const prepared = await prisma.$transaction(async (tx) => {
      await tx.order.findMany({
        where: { restaurantId, status: 'pending' },
        select: { id: true },
        take: 5,
      });
      return tx.$queryRaw<
        { n: bigint }[]
      >`SELECT count(*) AS n FROM pg_prepared_statements WHERE name LIKE 'PGBOUNCER_%'`;
    });
    expect(Number(prepared[0].n)).toBeGreaterThan(0);
    const servers = await admin<{ prepared_statements?: string }>(
      'SHOW SERVERS',
    );
    expect(
      servers.reduce((s, r) => s + Number(r.prepared_statements ?? 0), 0),
    ).toBeGreaterThan(0);
  });

  it('interactive transactions keep one server connection; SET LOCAL / set_config(..., true) never leaks', async () => {
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        prisma.$transaction(async (tx) => {
          const [a] = await tx.$queryRaw<
            { pid: number }[]
          >`SELECT pg_backend_pid() AS pid`;
          await tx.$queryRaw`SELECT set_config('luna.pgb_test', ${String(i)}, true)`;
          await sleep(5 + (i % 5) * 5);
          const [b] = await tx.$queryRaw<
            { pid: number; v: string }[]
          >`SELECT pg_backend_pid() AS pid, current_setting('luna.pgb_test', true) AS v`;
          return { i, a: a.pid, b: b.pid, v: b.v };
        }),
      ),
    );
    for (const r of results) {
      expect(r.b).toBe(r.a);
      expect(r.v).toBe(String(r.i));
    }
    // After commit no server connection carries the setting.
    const after = await Promise.all(
      Array.from(
        { length: 30 },
        () =>
          prisma.$queryRaw<
            { v: string | null }[]
          >`SELECT nullif(current_setting('luna.pgb_test', true), '') AS v`,
      ),
    );
    expect(after.every(([r]) => r.v === null)).toBe(true);
  });

  it('pg_advisory_xact_lock serialises across server connections and is released at commit', async () => {
    const key = `pgb-test:${randomUUID()}`;
    const order: string[] = [];
    const holder = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
      order.push('A locked');
      await sleep(300);
      order.push('A commits');
    });
    await sleep(50);
    const waiter = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
      order.push('B locked');
    });
    await Promise.all([holder, waiter]);
    expect(order).toEqual(['A locked', 'A commits', 'B locked']);
    // Nothing is still held on any server connection (seen from Postgres).
    const { rows } = await direct.query<{ n: string }>(
      `SELECT count(*) AS n FROM pg_locks l JOIN pg_stat_activity a USING (pid)
       WHERE l.locktype = 'advisory' AND a.datname = current_database()`,
    );
    expect(Number(rows[0].n)).toBe(0);
  });

  describe('outbox poller', () => {
    const type = `pgb-test.${randomUUID()}`;
    const N = 250;
    let second: PrismaService;

    beforeAll(async () => {
      second = new PrismaService();
      await second.onModuleInit();
      await prisma.outboxEvent.createMany({
        data: Array.from({ length: N }, (_, i) => ({
          type,
          payload: { i },
        })),
      });
    });

    afterAll(async () => {
      await prisma.outboxEvent.deleteMany({ where: { type } });
      await second?.onModuleDestroy();
      setCronLockForTests(null);
    });

    it('two instances claiming at once (CronLock lost) never claim a row twice', async () => {
      const fakeQueue = { addBulk: jest.fn(), add: jest.fn() };
      const a = new OutboxPollerService(
        prisma,
        fakeQueue as never,
        fakeQueue as never,
      );
      const b = new OutboxPollerService(
        second,
        fakeQueue as never,
        fakeQueue as never,
      );
      const claim = (p: OutboxPollerService) =>
        (
          p as unknown as {
            claim(): Promise<Array<{ id: string; type: string }>>;
          }
        ).claim();
      const seen = new Map<string, number>();
      const drain = async (p: OutboxPollerService) => {
        for (;;) {
          const rows = await claim(p);
          if (rows.length === 0) return;
          for (const r of rows) {
            if (r.type === type) seen.set(r.id, (seen.get(r.id) ?? 0) + 1);
          }
        }
      };
      await Promise.all([drain(a), drain(b), drain(a), drain(b)]);
      expect(seen.size).toBe(N);
      expect([...seen.values()].every((n) => n === 1)).toBe(true);
    });

    it('a full tick through PgBouncer delivers and marks every row', async () => {
      // Make our rows due again (the claim above leased them).
      await prisma.outboxEvent.updateMany({
        where: { type },
        data: { nextAttemptAt: new Date(Date.now() - 1000) },
      });
      setCronLockForTests(new DistributedLock(null));
      const queued: string[] = [];
      const fakeQueue = {
        addBulk: jest.fn((jobs: Array<{ data: { id?: string } }>) => {
          for (const j of jobs) queued.push(JSON.stringify(j.data));
          return Promise.resolve();
        }),
        add: jest.fn(),
      };
      const poller = new OutboxPollerService(
        prisma,
        fakeQueue as never,
        fakeQueue as never,
      );
      await poller.pollOutbox();
      const left = await prisma.outboxEvent.count({
        where: { type, processed: false },
      });
      expect(left).toBe(0);
    });
  });

  const redisUrl = process.env.REDIS_URL;
  (redisUrl ? it : it.skip)(
    'CronLock is Redis-only: two instances race one tick and exactly one runs while the DB goes through PgBouncer',
    async () => {
      const prefix = `lock:pgb-test:${randomUUID()}:`;
      const r1 = new Redis(redisUrl ?? '');
      const r2 = new Redis(redisUrl ?? '');
      try {
        const l1 = new DistributedLock(r1, prefix);
        const l2 = new DistributedLock(r2, prefix);
        let runs = 0;
        const job = async () => {
          runs++;
          await prisma.$executeRaw`SELECT pg_sleep(0.2)`;
        };
        const [o1, o2] = await Promise.all([
          l1.runExclusive('outbox:poll', job, { ttlMs: 10_000 }),
          l2.runExclusive('outbox:poll', job, { ttlMs: 10_000 }),
        ]);
        expect(runs).toBe(1);
        expect([o1.ran, o2.ran].sort()).toEqual([false, true]);
      } finally {
        r1.disconnect();
        r2.disconnect();
      }
    },
  );

  describe('change feed', () => {
    const biz = `pgb-${randomUUID()}`;

    afterAll(async () => {
      await prisma.$executeRaw`DELETE FROM "change_log" WHERE "restaurant_id" = ${biz}`;
    });

    async function drain(cursor: string) {
      const after = decodeChangeCursor(cursor);
      if (!after) throw new Error('bad cursor');
      const { rows, xmin } = await readChanges(prisma, biz, after, 500);
      return { ids: rows.map((r) => r.entityId), xmin, rows };
    }

    it('a later transaction that commits first stays hidden until the earlier one commits', async () => {
      const zero = encodeChangeCursor('0', 0);
      let releaseFirst!: () => void;
      const firstMayCommit = new Promise<void>((r) => (releaseFirst = r));
      let firstWrote!: () => void;
      const firstHasWritten = new Promise<void>((r) => (firstWrote = r));

      // T1 takes its xid first and stays open on its own server connection.
      const t1 = prisma.$transaction(
        async (tx) => {
          await recordChange(tx, {
            restaurantId: biz,
            entity: 'order',
            entityId: 'first',
            op: 'upsert',
            version: 1,
          });
          firstWrote();
          await firstMayCommit;
        },
        { timeout: 10_000 },
      );
      await firstHasWritten;

      // T2 writes and commits while T1 is open.
      await prisma.$transaction(async (tx) => {
        await recordChange(tx, {
          restaurantId: biz,
          entity: 'order',
          entityId: 'second',
          op: 'upsert',
          version: 1,
        });
      });

      // Read through the pooler, on whatever server connection: T2's row is
      // committed but must not be served yet (its xid >= the snapshot xmin).
      const early = await drain(zero);
      expect(early.ids).not.toContain('second');
      expect(early.ids).not.toContain('first');

      releaseFirst();
      await t1;

      // Other suites on the cluster can hold xmin back briefly; wait.
      let late = await drain(zero);
      for (let i = 0; i < 50 && late.ids.length < 2; i++) {
        await sleep(100);
        late = await drain(zero);
      }
      expect(late.ids).toEqual(['first', 'second']);
    });
  });
});
