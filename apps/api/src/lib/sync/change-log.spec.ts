import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { decodeChangeCursor, encodeChangeCursor } from '@ocopus/domain';
import {
  headCursor,
  minCursor,
  pruneChangeLog,
  readChanges,
  recordChange,
} from './change-log';

/**
 * OFF-02a: the change log must never skip a row whose transaction took a
 * lower id (or a lower xid) but committed after a reader moved past it.
 *
 * The first block models Postgres (xids handed out at first write, ids from
 * a sequence at insert, visibility at commit, snapshot xmin = oldest
 * in-flight xid) and runs `readChanges`' predicate over it, next to the naive
 * `id > cursor` read that the brief warns about. The second block runs the
 * real SQL against Postgres when `CHANGE_FEED_DB_TEST=1` (needs the
 * `20261116100000_change_feed` migration; use pos_test).
 */

interface ModelRow {
  id: bigint;
  xid: bigint;
  restaurantId: string;
  entity: string;
  entityId: string;
}

function modelDb() {
  let nextXid = 100n;
  let nextId = 1n;
  const rows: ModelRow[] = [];
  const inFlight = new Set<bigint>();
  const committed = new Set<bigint>();

  const begin = () => {
    let xid: bigint | null = null;
    const ensureXid = () => {
      if (xid === null) {
        xid = nextXid++;
        inFlight.add(xid);
      }
      return xid;
    };
    return {
      /** Any write: takes the transaction id (like pg_current_xact_id()). */
      touch: () => void ensureXid(),
      insert: (restaurantId: string, entityId: string) => {
        const x = ensureXid();
        rows.push({
          id: nextId++,
          xid: x,
          restaurantId,
          entity: 'order',
          entityId,
        });
      },
      commit: () => {
        if (xid === null) return;
        inFlight.delete(xid);
        committed.add(xid);
      },
    };
  };

  const xmin = () =>
    inFlight.size ? [...inFlight].reduce((a, b) => (a < b ? a : b)) : nextXid;

  /** A fake `$queryRaw` that answers readChanges / headCursor / minCursor. */
  const client = {
    $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      if (sql.includes('change_log_watermark')) return Promise.resolve([]);
      const snapXmin = xmin();
      if (!sql.includes('"change_log"')) {
        return Promise.resolve([{ xmin: snapXmin.toString() }]);
      }
      const [restaurantId, afterXid, afterId, limit] = values as [
        string,
        string,
        string,
        number,
      ];
      const ax = BigInt(afterXid);
      const ai = BigInt(afterId);
      const hits = rows
        .filter((r) => committed.has(r.xid))
        .filter((r) => r.restaurantId === restaurantId)
        .filter((r) => r.xid > ax || (r.xid === ax && r.id > ai))
        .filter((r) => r.xid < snapXmin)
        .sort((a, b) =>
          a.xid === b.xid ? Number(a.id - b.id) : Number(a.xid - b.xid),
        )
        .slice(0, limit);
      const base = { xmin: snapXmin.toString() };
      if (!hits.length) return Promise.resolve([{ ...base, id: null }]);
      return Promise.resolve(
        hits.map((r) => ({
          ...base,
          id: r.id,
          xid: r.xid.toString(),
          entity: r.entity,
          entity_id: r.entityId,
          op: 'upsert',
          version: 1n,
        })),
      );
    },
    $executeRaw: () => Promise.resolve(0),
  };

  /** What a reader using `id > cursor` over committed rows would see. */
  const naiveRead = (afterId: bigint) =>
    rows
      .filter((r) => committed.has(r.xid) && r.id > afterId)
      .sort((a, b) => Number(a.id - b.id));

  return { begin, client, naiveRead };
}

/** Read the feed to the end from `cursor`, returning entity ids and the new cursor. */
async function drain(
  client: ReturnType<typeof modelDb>['client'],
  restaurantId: string,
  cursor: string,
) {
  const seen: string[] = [];
  let at = cursor;
  for (;;) {
    const after = decodeChangeCursor(at) as { xid: string; id: string };
    const { rows, xmin } = await readChanges(
      client as never,
      restaurantId,
      after,
      2,
    );
    for (const r of rows) seen.push(r.entityId);
    if (rows.length) {
      const last = rows[rows.length - 1];
      at = encodeChangeCursor(last.xid, last.id);
    }
    if (rows.length < 2) {
      const head = encodeChangeCursor(xmin, 0);
      if (head > at) at = head;
      return { seen, cursor: at };
    }
  }
}

describe('change log reads (modelled Postgres)', () => {
  it('a lower id committing after a higher one is not skipped', async () => {
    const db = modelDb();
    const start = await headCursor(db.client as never);
    const a = db.begin();
    a.insert('biz-1', 'order-A'); // id 1, xid 100, still open
    const b = db.begin();
    b.insert('biz-1', 'order-B'); // id 2, xid 101
    b.commit();

    // The naive reader sees id 2 and moves its cursor past id 1 for good.
    expect(db.naiveRead(0n).map((r) => r.entityId)).toEqual(['order-B']);
    expect(db.naiveRead(2n)).toEqual([]);

    // The feed holds B back until A is no longer in flight.
    const first = await drain(db.client, 'biz-1', start);
    expect(first.seen).toEqual([]);

    a.commit();
    const second = await drain(db.client, 'biz-1', first.cursor);
    expect(second.seen).toEqual(['order-A', 'order-B']);
  });

  it('a transaction with an older xid but a later insert is still delivered', async () => {
    // B takes its xid first, A then inserts (id 1), B inserts (id 2) and
    // commits: B's row is visible and below the xmin while A is open. A
    // cursor on (B.xid, 2) must still let A's (A.xid, 1) through.
    const db = modelDb();
    const start = await headCursor(db.client as never);
    const b = db.begin();
    b.touch(); // xid 100
    const a = db.begin();
    a.insert('biz-1', 'order-A'); // xid 101, id 1
    b.insert('biz-1', 'order-B'); // xid 100, id 2
    b.commit();

    const first = await drain(db.client, 'biz-1', start);
    expect(first.seen).toEqual(['order-B']);
    // The naive id cursor (2) would now skip A forever.
    a.commit();
    expect(db.naiveRead(2n)).toEqual([]);

    const second = await drain(db.client, 'biz-1', first.cursor);
    expect(second.seen).toEqual(['order-A']);
  });

  it('random interleavings never lose or repeat a committed row', async () => {
    for (let round = 0; round < 50; round++) {
      const db = modelDb();
      let cursor = await headCursor(db.client as never);
      const open: ReturnType<ReturnType<typeof modelDb>['begin']>[] = [];
      const written: string[] = [];
      const seen: string[] = [];
      for (let step = 0; step < 60; step++) {
        const r = Math.random();
        if (r < 0.3 || open.length === 0) {
          const tx = db.begin();
          if (Math.random() < 0.3) tx.touch();
          open.push(tx);
        } else if (r < 0.65) {
          const tx = open[Math.floor(Math.random() * open.length)];
          const id = `o${round}-${step}`;
          tx.insert('biz-1', id);
          written.push(id);
        } else if (r < 0.85) {
          open.splice(Math.floor(Math.random() * open.length), 1)[0].commit();
        } else {
          const out = await drain(db.client, 'biz-1', cursor);
          seen.push(...out.seen);
          cursor = out.cursor;
        }
      }
      for (const tx of open) tx.commit();
      const out = await drain(db.client, 'biz-1', cursor);
      seen.push(...out.seen);
      expect([...seen].sort()).toEqual([...written].sort());
      expect(new Set(seen).size).toBe(seen.length);
    }
  });

  it('never returns another business’s rows', async () => {
    const db = modelDb();
    const start = await headCursor(db.client as never);
    const tx = db.begin();
    tx.insert('biz-1', 'mine');
    tx.insert('biz-2', 'theirs');
    tx.commit();
    expect((await drain(db.client, 'biz-1', start)).seen).toEqual(['mine']);
    expect((await drain(db.client, 'biz-2', start)).seen).toEqual(['theirs']);
  });
});

describe('recordChange', () => {
  it('writes one row through the caller’s transaction client', async () => {
    const tx = { $executeRaw: jest.fn().mockResolvedValue(1) };
    await recordChange(tx as never, {
      restaurantId: 'biz-1',
      entity: 'menu',
      entityId: 'm-1',
      op: 'upsert',
      version: 7,
    });
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = tx.$executeRaw.mock.calls[0] as [
      string[],
      ...unknown[],
    ];
    expect(strings.join('?')).toContain('INSERT INTO "change_log"');
    expect(values).toEqual(['biz-1', 'menu', 'm-1', 'upsert', 7n]);
  });
});

const dbDescribe =
  process.env.CHANGE_FEED_DB_TEST === '1' && process.env.DATABASE_URL
    ? describe
    : describe.skip;

dbDescribe('change log (Postgres)', () => {
  let prisma: PrismaClient;
  const bizA = `t-${randomUUID()}`;
  const bizB = `t-${randomUUID()}`;

  beforeAll(() => {
    prisma = new PrismaClient({
      adapter: new PrismaPg({
        connectionString: process.env.DATABASE_URL ?? '',
        max: 5,
      }),
    });
  });
  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM "change_log" WHERE "restaurant_id" IN (${bizA}, ${bizB})`;
    await prisma.$disconnect();
  });

  const change = (restaurantId: string, entityId: string) => ({
    restaurantId,
    entity: 'order' as const,
    entityId,
    op: 'upsert' as const,
    version: 1,
  });

  /** Read to the end, like the feed does. */
  async function drainDb(restaurantId: string, cursor: string) {
    const seen: string[] = [];
    let at = cursor;
    for (;;) {
      const after = decodeChangeCursor(at);
      if (!after) throw new Error('bad cursor');
      const { rows, xmin } = await readChanges(
        prisma,
        restaurantId,
        after,
        500,
      );
      seen.push(...rows.map((r) => r.entityId));
      if (rows.length) {
        const last = rows[rows.length - 1];
        at = encodeChangeCursor(last.xid, last.id);
      }
      if (rows.length < 500) {
        const head = encodeChangeCursor(xmin, 0);
        if (head > at) at = head;
        return { seen, cursor: at };
      }
    }
  }

  /**
   * Drain until `n` rows arrived (or 5 s). Other suites' transactions on the
   * same cluster can hold the snapshot xmin back for a moment: the feed then
   * waits (correct), so the test waits too instead of reading once.
   */
  async function settle(restaurantId: string, cursor: string, n: number) {
    const seen: string[] = [];
    let at = cursor;
    const until = Date.now() + 5_000;
    for (;;) {
      const out = await drainDb(restaurantId, at);
      seen.push(...out.seen);
      at = out.cursor;
      if (seen.length >= n || Date.now() > until) return { seen, cursor: at };
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => (resolve = r));
    return { promise, resolve };
  };

  it('holds back a committed row while a lower-id transaction is open, then delivers both', async () => {
    const start = await headCursor(prisma);
    const aInserted = deferred();
    const releaseA = deferred();

    const txA = prisma.$transaction(
      async (tx) => {
        await recordChange(tx, change(bizA, 'lower-id'));
        aInserted.resolve();
        await releaseA.promise;
      },
      { timeout: 20_000 },
    );
    await aInserted.promise;
    // B takes a higher id and commits first.
    await prisma.$transaction((tx) =>
      recordChange(tx, change(bizA, 'higher-id')),
    );

    const during = await drainDb(bizA, start);
    expect(during.seen).not.toContain('higher-id');
    expect(during.seen).not.toContain('lower-id');

    releaseA.resolve();
    await txA;
    const after = await settle(bizA, during.cursor, 2);
    expect(after.seen).toEqual(['lower-id', 'higher-id']);
  }, 30_000);

  it('an older xid that inserts later is delivered after a newer row was read', async () => {
    const start = await headCursor(prisma);
    const bHasXid = deferred();
    const aInserted = deferred();
    const releaseA = deferred();

    // B takes its transaction id first (an unrelated write in real life).
    const txB = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT pg_current_xact_id()::text`;
        bHasXid.resolve();
        await aInserted.promise;
        await recordChange(tx, change(bizA, 'B-older-xid-higher-id'));
      },
      { timeout: 20_000 },
    );
    await bHasXid.promise;
    const txA = prisma.$transaction(
      async (tx) => {
        await recordChange(tx, change(bizA, 'A-newer-xid-lower-id'));
        aInserted.resolve();
        await releaseA.promise;
      },
      { timeout: 20_000 },
    );
    await txB;

    const during = await settle(bizA, start, 1);
    expect(during.seen).toEqual(['B-older-xid-higher-id']);

    releaseA.resolve();
    await txA;
    const after = await settle(bizA, during.cursor, 1);
    expect(after.seen).toEqual(['A-newer-xid-lower-id']);
  }, 30_000);

  it('a rolled-back change never appears', async () => {
    const start = await headCursor(prisma);
    await prisma
      .$transaction(async (tx) => {
        await recordChange(tx, change(bizA, 'rolled-back'));
        throw new Error('abort');
      })
      .catch(() => undefined);
    expect((await drainDb(bizA, start)).seen).toEqual([]);
  });

  it('another business’s changes never appear', async () => {
    const start = await headCursor(prisma);
    await prisma.$transaction(async (tx) => {
      await recordChange(tx, change(bizA, 'a-1'));
      await recordChange(tx, change(bizB, 'b-1'));
    });
    expect((await settle(bizA, start, 1)).seen).toEqual(['a-1']);
    expect((await settle(bizB, start, 1)).seen).toEqual(['b-1']);
  });

  it('pruning moves the watermark past every deleted row', async () => {
    const before = await minCursor(prisma);
    await prisma.$transaction((tx) => recordChange(tx, change(bizB, 'old')));
    await prisma.$executeRaw`
      UPDATE "change_log" SET "created_at" = now() - interval '30 days'
      WHERE "restaurant_id" = ${bizB} AND "entity_id" = 'old'`;
    const n = await pruneChangeLog(
      prisma,
      new Date(Date.now() - 7 * 86_400_000),
      10_000,
    );
    expect(n).toBeGreaterThanOrEqual(1);
    const after = await minCursor(prisma);
    expect(after > before).toBe(true);
  });
});
