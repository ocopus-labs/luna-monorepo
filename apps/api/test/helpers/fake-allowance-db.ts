/**
 * An in-memory stand-in for the slice of Prisma the assistant allowance uses
 * (`AgentAllowanceService`): the period counter, the ledger, the per-person
 * daily rollup and the owner list for the warning emails.
 *
 * It models the two Postgres behaviours the metering relies on, so the
 * concurrency specs prove something:
 *
 *  - `SELECT … FOR UPDATE` takes a row lock held until the transaction ends;
 *    a second transaction asking for it waits;
 *  - a transaction that throws rolls back every write it made;
 *  - inserting a period row holds that row's lock too, as Postgres makes a
 *    concurrent conflicting insert wait for the inserting transaction (so a
 *    rolled-back creator never pulls the row out from under another).
 *
 * Every statement yields to the event loop first (`await tick()`), so
 * concurrent transactions genuinely interleave: without the lock, twenty
 * reservations at 999/1,000 would all read 999 and all pass.
 */

export interface FakePeriod {
  id: string;
  restaurantId: string;
  periodKey: string;
  periodStart: Date;
  periodEnd: Date;
  planLimit: number;
  bonus: number;
  used: number;
  warned80At: Date | null;
  warned100At: Date | null;
}

export interface FakeLedgerRow {
  restaurantId: string;
  periodKey: string;
  kind: string;
  source: string;
  messages: number;
  userId?: string | null;
  sessionId?: string | null;
  createdById?: string | null;
  note?: string | null;
}

export interface FakeDaily {
  restaurantId: string;
  userId: string;
  /** `YYYY-MM-DD` */
  day: string;
  messages: number;
}

const tick = () => new Promise<void>((r) => setImmediate(r));

class Mutex {
  private tail: Promise<void> = Promise.resolve();
  acquire(): Promise<() => void> {
    let release!: () => void;
    const next = new Promise<void>((r) => (release = r));
    const prev = this.tail;
    this.tail = prev.then(() => next);
    return prev.then(() => release);
  }
}

export function fakeAllowanceDb(
  init: {
    timezone?: string;
    settings?: Record<string, unknown>;
    owners?: string[];
  } = {},
) {
  const periods: FakePeriod[] = [];
  const ledger: FakeLedgerRow[] = [];
  const daily: FakeDaily[] = [];
  const locks = new Map<string, Mutex>();
  let seq = 0;

  const restaurant = {
    timezone: init.timezone ?? 'Asia/Kolkata',
    settings: init.settings ?? {},
    name: 'Spice Route',
    slug: 'spice-route',
    type: 'restaurant',
  };

  const findPeriod = (rid: string, key: string) =>
    periods.find((p) => p.restaurantId === rid && p.periodKey === key);
  const findDaily = (rid: string, uid: string, day: string) =>
    daily.find(
      (d) => d.restaurantId === rid && d.userId === uid && d.day === day,
    );

  /** One transaction's undo log and held locks. */
  function txContext() {
    const undo: (() => void)[] = [];
    const held: (() => void)[] = [];
    const heldKeys = new Set<string>();

    /** Take a row lock until the transaction ends (re-entrant). */
    const lock = async (key: string) => {
      if (heldKeys.has(key)) return;
      let m = locks.get(key);
      if (!m) locks.set(key, (m = new Mutex()));
      held.push(await m.acquire());
      heldKeys.add(key);
    };

    const sql = (strings: TemplateStringsArray) => strings.join('?');

    const queryRaw = async (
      strings: TemplateStringsArray,
      ...v: unknown[]
    ): Promise<unknown[]> => {
      await tick();
      const q = sql(strings);
      if (
        q.includes('INSERT INTO "ai_allowance_periods"') &&
        q.includes('DO NOTHING')
      ) {
        const [, rid, key, start, end, limit] = v as [
          string,
          string,
          string,
          Date,
          Date,
          number,
        ];
        await lock(`${rid}|${key}`);
        if (findPeriod(rid, key)) return [];
        const row: FakePeriod = {
          id: `p-${++seq}`,
          restaurantId: rid,
          periodKey: key,
          periodStart: start,
          periodEnd: end,
          planLimit: limit,
          bonus: 0,
          used: 0,
          warned80At: null,
          warned100At: null,
        };
        periods.push(row);
        undo.push(() => periods.splice(periods.indexOf(row), 1));
        return [{ id: row.id }];
      }
      if (q.includes('FOR UPDATE')) {
        const [rid, key] = v as [string, string];
        await lock(`${rid}|${key}`);
        const row = findPeriod(rid, key);
        return row
          ? [{ used: row.used, plan_limit: row.planLimit, bonus: row.bonus }]
          : [];
      }
      if (q.includes('INSERT INTO "agent_usage_daily"')) {
        const [, rid, uid, day, limit] = v as [
          string,
          string,
          string,
          string,
          number | null,
        ];
        const row = findDaily(rid, uid, day);
        if (!row) {
          const created = { restaurantId: rid, userId: uid, day, messages: 1 };
          daily.push(created);
          undo.push(() => daily.splice(daily.indexOf(created), 1));
          return [{ messages: 1 }];
        }
        if (limit !== null && row.messages >= limit) return [];
        row.messages += 1;
        undo.push(() => (row.messages -= 1));
        return [{ messages: row.messages }];
      }
      throw new Error(`fake-allowance-db: unhandled query ${q}`);
    };

    const executeRaw = async (
      strings: TemplateStringsArray,
      ...v: unknown[]
    ): Promise<number> => {
      await tick();
      const q = sql(strings);
      if (q.includes('SET "plan_limit"')) {
        const [limit, rid, key] = v as [number, string, string];
        const row = findPeriod(rid, key);
        if (!row) return 0;
        const before = row.planLimit;
        row.planLimit = limit;
        undo.push(() => (row.planLimit = before));
        return 1;
      }
      if (q.includes('SET "used" = "used" + 1')) {
        const [rid, key] = v as [string, string];
        const row = findPeriod(rid, key);
        if (!row) return 0;
        row.used += 1;
        undo.push(() => (row.used -= 1));
        return 1;
      }
      if (q.includes('SET "used" = GREATEST')) {
        const [rid, key] = v as [string, string];
        const row = findPeriod(rid, key);
        if (!row) return 0;
        const before = row.used;
        row.used = Math.max(row.used - 1, 0);
        undo.push(() => (row.used = before));
        return 1;
      }
      if (q.includes('UPDATE "agent_usage_daily"')) {
        const [rid, uid, day] = v as [string, string, string];
        const row = findDaily(rid, uid, day);
        if (!row) return 0;
        const before = row.messages;
        row.messages = Math.max(row.messages - 1, 0);
        undo.push(() => (row.messages = before));
        return 1;
      }
      if (q.includes('SET "bonus" = "bonus" +')) {
        const [bonus, rid, key] = v as [number, string, string];
        const row = findPeriod(rid, key);
        if (!row) return 0;
        const before = {
          bonus: row.bonus,
          w80: row.warned80At,
          w100: row.warned100At,
        };
        row.bonus += bonus;
        row.warned80At = null;
        row.warned100At = null;
        undo.push(() => {
          row.bonus = before.bonus;
          row.warned80At = before.w80;
          row.warned100At = before.w100;
        });
        return 1;
      }
      if (q.includes('DO UPDATE') && q.includes('"bonus"')) {
        const [, rid, key, start, end, limit, bonus] = v as [
          string,
          string,
          string,
          Date,
          Date,
          number,
          number,
        ];
        let row = findPeriod(rid, key);
        if (!row) {
          row = {
            id: `p-${++seq}`,
            restaurantId: rid,
            periodKey: key,
            periodStart: start,
            periodEnd: end,
            planLimit: limit,
            bonus,
            used: 0,
            warned80At: null,
            warned100At: null,
          };
          periods.push(row);
        } else {
          row.bonus += bonus;
        }
        return 1;
      }
      if (q.includes('"warned_100_at" = NOW()')) {
        const [rid, key] = v as [string, string];
        const row = findPeriod(rid, key);
        if (!row || row.warned100At) return 0;
        row.warned100At = new Date();
        row.warned80At ??= new Date();
        return 1;
      }
      if (q.includes('"warned_80_at" = NOW()')) {
        const [rid, key] = v as [string, string];
        const row = findPeriod(rid, key);
        if (!row || row.warned80At) return 0;
        row.warned80At = new Date();
        return 1;
      }
      throw new Error(`fake-allowance-db: unhandled statement ${q}`);
    };

    const client = {
      $queryRaw: queryRaw,
      $executeRaw: executeRaw,
      aiAllowanceLedger: {
        create: async ({ data }: { data: FakeLedgerRow }) => {
          await tick();
          const row = { ...data };
          ledger.push(row);
          undo.push(() => ledger.splice(ledger.indexOf(row), 1));
          return row;
        },
      },
    };
    return { client, undo, held };
  }

  const root = txContext().client;

  const prisma = {
    // Outside a transaction a statement commits on its own.
    $queryRaw: root.$queryRaw,
    $executeRaw: root.$executeRaw,
    async $transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      const ctx = txContext();
      try {
        return await fn(ctx.client);
      } catch (err) {
        for (const u of ctx.undo.reverse()) u();
        throw err;
      } finally {
        for (const release of ctx.held) release();
      }
    },
    restaurant: {
      findUnique: () => Promise.resolve({ ...restaurant }),
    },
    aiAllowancePeriod: {
      findUnique: ({
        where,
      }: {
        where: {
          restaurantId_periodKey: { restaurantId: string; periodKey: string };
        };
      }) => {
        const k = where.restaurantId_periodKey;
        const row = findPeriod(k.restaurantId, k.periodKey);
        return Promise.resolve(
          row ? { used: row.used, bonus: row.bonus } : null,
        );
      },
    },
    agentUsageDaily: {
      findUnique: ({
        where,
      }: {
        where: {
          restaurantId_userId_date: {
            restaurantId: string;
            userId: string;
            date: Date;
          };
        };
      }) => {
        const k = where.restaurantId_userId_date;
        const row = findDaily(
          k.restaurantId,
          k.userId,
          k.date.toISOString().slice(0, 10),
        );
        return Promise.resolve(row ? { messages: row.messages } : null);
      },
    },
    businessUser: {
      findMany: () =>
        Promise.resolve(
          (init.owners ?? ['owner@spice.in']).map((email, i) => ({
            user: { id: `owner-${i + 1}`, email },
          })),
        ),
    },
  };

  return { prisma, periods, ledger, daily, restaurant, findPeriod };
}

/** Let the fire-and-forget warning path finish. */
export async function flushAsync(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) await tick();
}
