/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- a dynamic, schemaless test double: rows and query args are deliberately untyped. */
/**
 * In-memory Prisma stand-in for the loyalty + coupon specs, built to expose
 * RACES rather than to mirror call sequences.
 *
 *  - Every model call yields to the event loop (`setImmediate`) before it
 *    runs, then executes atomically. Two `Promise.all`-ed service calls
 *    therefore interleave between their reads and writes, exactly where a
 *    read-check-write bug would bite. A conditional `updateMany` stays atomic,
 *    like a single SQL statement.
 *  - `$transaction(cb)` keeps an undo log and reverts this transaction's own
 *    writes if `cb` throws (relative undo for increments, so concurrent
 *    transactions' increments survive).
 *  - Unique constraints (`idempotencyKey`, coupon redemption `orderId`, …)
 *    throw a real `PrismaClientKnownRequestError` P2002.
 *  - `$queryRaw` `SELECT … FOR [NO KEY] UPDATE` takes a real per-row async
 *    mutex held until the transaction ends; `lockSql` records each statement.
 *    LIMIT: it does not model Postgres lock MODES or FK-implied locks (an
 *    inserted child row's FOR KEY SHARE on its parent), so it cannot show a
 *    lock-mode deadlock; specs assert the mode on `lockSql` instead.
 */

import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import type { PrismaService } from 'src/modules/prisma/prisma.service';

type Row = Record<string, any>;
type Where = Record<string, any>;

const yieldTick = () => new Promise<void>((r) => setImmediate(r));

const TABLES = [
  'restaurant',
  'customer',
  'order',
  'payment',
  'refund',
  'loyaltyAccount',
  'loyaltyTransaction',
  'loyaltyTier',
  'loyaltyReferral',
  'coupon',
  'couponRedemption',
  'auditLog',
] as const;
export type TableName = (typeof TABLES)[number];

const UNIQUES: Partial<Record<TableName, string[][]>> = {
  loyaltyAccount: [['customerId']],
  loyaltyTransaction: [['idempotencyKey']],
  loyaltyReferral: [['referralCode'], ['restaurantId', 'referredCustomerId']],
  coupon: [['restaurantId', 'code']],
  couponRedemption: [['orderId']],
};

const DEFAULTS: Partial<Record<TableName, Row>> = {
  restaurant: { settings: {}, timezone: 'UTC' },
  loyaltyAccount: {
    points: 0,
    lifetimePoints: 0,
    tier: 'bronze',
    tierId: null,
    pointsExpireAt: null,
  },
  loyaltyTransaction: {
    orderId: null,
    idempotencyKey: null,
    createdBy: null,
    expiresAt: null,
    expired: false,
  },
  loyaltyReferral: {
    referredCustomerId: null,
    rewardPoints: 0,
    status: 'pending',
    completedAt: null,
  },
  coupon: {
    description: null,
    discountValue: 0,
    maxDiscount: null,
    minOrderValue: 0,
    firstOrderOnly: false,
    totalRedemptionLimit: null,
    perCustomerLimit: null,
    redemptionCount: 0,
    validFrom: null,
    validUntil: null,
    active: true,
  },
  couponRedemption: { endCustomerId: null, orderId: null, customerKey: null },
};

/** relation field -> [target table, foreign key on this row] */
const RELATIONS: Partial<
  Record<TableName, Record<string, [TableName, string]>>
> = {
  loyaltyTransaction: { account: ['loyaltyAccount', 'loyaltyAccountId'] },
  refund: { payment: ['payment', 'paymentId'] },
  loyaltyAccount: { customer: ['customer', 'customerId'] },
};

const SQL_TABLES: Record<string, TableName> = {
  loyalty_accounts: 'loyaltyAccount',
  coupons: 'coupon',
  customers: 'customer',
};

let clock = Date.parse('2026-01-01T00:00:00.000Z');
const nextTime = () => new Date((clock += 1000));

/**
 * Realm-safe Date check: `structuredClone` returns Dates from Node's main
 * realm, which are not `instanceof` the Date of jest's sandboxed realm.
 */
const isDate = (v: unknown): v is Date =>
  Object.prototype.toString.call(v) === '[object Date]';

const cmp = (a: unknown, b: unknown): number => {
  const x = isDate(a) ? a.getTime() : (a as number);
  const y = isDate(b) ? b.getTime() : (b as number);
  if (x === y) return 0;
  return x < y ? -1 : 1;
};
const same = (a: unknown, b: unknown) =>
  isDate(a) || isDate(b) ? a != null && b != null && cmp(a, b) === 0 : a === b;

const isPlainObject = (v: unknown): v is Row =>
  !!v && typeof v === 'object' && !isDate(v) && !Array.isArray(v);

interface TxState {
  undo: Array<() => void>;
  held: Set<string>;
  releases: Array<() => void>;
}

export interface FakeLoyaltyDb {
  tables: Record<TableName, Row[]>;
  /** Drop-in for PrismaService (and for a transaction client). */
  client: PrismaService;
  /** Raw SQL of every row lock taken, in order. */
  lockSql: string[];
  /** Per-model call counters, e.g. calls['loyaltyAccount.updateMany']. */
  calls: Record<string, number>;
  insert: (table: TableName, row: Row) => Row;
}

export function createFakeLoyaltyDb(): FakeLoyaltyDb {
  const tables = Object.fromEntries(
    TABLES.map((t) => [t, [] as Row[]]),
  ) as Record<TableName, Row[]>;
  const calls: Record<string, number> = {};
  const lockSql: string[] = [];
  const lockChains = new Map<string, Promise<void>>();

  const related = (table: TableName, row: Row, field: string): Row | null => {
    const rel = RELATIONS[table]?.[field];
    if (!rel) return null;
    return tables[rel[0]].find((r) => r.id === row[rel[1]]) ?? null;
  };

  const matchValue = (actual: unknown, expected: unknown): boolean => {
    if (expected === null) return actual === null || actual === undefined;
    if (isDate(expected)) return same(actual, expected);
    if (isPlainObject(expected)) {
      return Object.entries(expected).every(([op, v]) => {
        switch (op) {
          case 'equals':
            return matchValue(actual, v);
          case 'in':
            return (v as unknown[]).some((x) => same(actual, x));
          case 'notIn':
            return !(v as unknown[]).some((x) => same(actual, x));
          case 'not':
            return !matchValue(actual, v);
          case 'gt':
            return actual != null && cmp(actual, v) > 0;
          case 'gte':
            return actual != null && cmp(actual, v) >= 0;
          case 'lt':
            return actual != null && cmp(actual, v) < 0;
          case 'lte':
            return actual != null && cmp(actual, v) <= 0;
          default:
            throw new Error(`fake db: unsupported operator ${op}`);
        }
      });
    }
    return same(actual, expected);
  };

  const matches = (table: TableName, row: Row, where: Where = {}): boolean =>
    Object.entries(where).every(([key, expected]) => {
      if (expected === undefined) return true;
      if (key === 'OR') {
        return (expected as Where[]).some((w) => matches(table, row, w));
      }
      if (key === 'AND') {
        return (expected as Where[]).every((w) => matches(table, row, w));
      }
      const rel = RELATIONS[table]?.[key];
      if (rel) {
        const target = related(table, row, key);
        return !!target && matches(rel[0], target, expected);
      }
      return matchValue(row[key], expected);
    });

  const project = (table: TableName, row: Row, args: Row = {}): Row => {
    const out: Row = structuredClone(row);
    const nested = { ...(args.include ?? {}), ...(args.select ?? {}) };
    for (const [field, spec] of Object.entries(nested)) {
      const rel = RELATIONS[table]?.[field];
      if (!rel) continue;
      const target = related(table, row, field);
      out[field] = target
        ? project(rel[0], target, isPlainObject(spec) ? spec : {})
        : null;
    }
    if (args.select) {
      return Object.fromEntries(
        Object.keys(args.select)
          .filter((k) => args.select[k])
          .map((k) => [k, out[k]]),
      );
    }
    return out;
  };

  const sortRows = (rows: Row[], orderBy: unknown): Row[] => {
    if (!orderBy) return rows;
    const keys = (Array.isArray(orderBy) ? orderBy : [orderBy]).flatMap(
      (o: Row) => Object.entries(o),
    );
    return [...rows].sort((a, b) => {
      for (const [k, dir] of keys) {
        const c = cmp(a[k], b[k]);
        if (c !== 0) return dir === 'desc' ? -c : c;
      }
      return 0;
    });
  };

  const assertUnique = (table: TableName, candidate: Row) => {
    for (const fields of UNIQUES[table] ?? []) {
      if (fields.some((f) => candidate[f] == null)) continue;
      const clash = tables[table].find(
        (r) =>
          r !== candidate &&
          r.id !== candidate.id &&
          fields.every((f) => same(r[f], candidate[f])),
      );
      if (clash) {
        throw new Prisma.PrismaClientKnownRequestError(
          `Unique constraint failed on ${table}(${fields.join(', ')})`,
          { code: 'P2002', clientVersion: 'fake' },
        );
      }
    }
  };

  const applyData = (table: TableName, row: Row, data: Row, tx?: TxState) => {
    const before: Row = {};
    const deltas: Record<string, number> = {};
    const next = { ...row };
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined) continue;
      if (isPlainObject(v) && ('increment' in v || 'decrement' in v)) {
        const d = 'increment' in v ? v.increment : -v.decrement;
        next[k] = (next[k] ?? 0) + d;
        deltas[k] = d;
      } else {
        before[k] = row[k];
        next[k] = v;
      }
    }
    if (table === 'refund' && !('updatedAt' in data)) {
      before.updatedAt = row.updatedAt;
      next.updatedAt = new Date(); // Prisma @updatedAt
    }
    assertUnique(table, next);
    Object.assign(row, next);
    tx?.undo.push(() => {
      for (const [k, d] of Object.entries(deltas)) row[k] -= d;
      Object.assign(row, before);
    });
  };

  const insert = (table: TableName, data: Row, tx?: TxState): Row => {
    const row: Row = {
      id: randomUUID(),
      createdAt: nextTime(),
      ...structuredClone(DEFAULTS[table] ?? {}),
      ...data,
    };
    if (table === 'refund') {
      row.status ??= 'completed';
      row.updatedAt ??= new Date();
    }
    assertUnique(table, row);
    tables[table].push(row);
    tx?.undo.push(() => {
      const i = tables[table].indexOf(row);
      if (i >= 0) tables[table].splice(i, 1);
    });
    return row;
  };

  const lock = async (key: string, tx?: TxState) => {
    if (!tx || tx.held.has(key)) return;
    const prev = lockChains.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((r) => (release = r));
    lockChains.set(
      key,
      prev.then(() => mine),
    );
    await prev;
    tx.held.add(key);
    tx.releases.push(release);
  };

  const model = (table: TableName, tx?: TxState) => {
    const call = async <T>(name: string, fn: () => T): Promise<T> => {
      calls[`${table}.${name}`] = (calls[`${table}.${name}`] ?? 0) + 1;
      await yieldTick();
      return fn();
    };
    const findAll = (args: Row = {}) => {
      let rows = sortRows(
        tables[table].filter((r) => matches(table, r, args.where)),
        args.orderBy,
      );
      if (args.distinct) {
        const seen = new Set<string>();
        rows = rows.filter((r) => {
          const k = JSON.stringify(
            (args.distinct as string[]).map((f) => r[f]),
          );
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
      }
      if (args.skip) rows = rows.slice(args.skip);
      if (args.take) rows = rows.slice(0, args.take);
      return rows;
    };
    const notFound = () =>
      new Prisma.PrismaClientKnownRequestError('Record not found', {
        code: 'P2025',
        clientVersion: 'fake',
      });

    return {
      findUnique: (args: Row) =>
        call('findUnique', () => {
          const r = findAll(args)[0];
          return r ? project(table, r, args) : null;
        }),
      findUniqueOrThrow: (args: Row) =>
        call('findUniqueOrThrow', () => {
          const r = findAll(args)[0];
          if (!r) throw notFound();
          return project(table, r, args);
        }),
      findFirst: (args: Row = {}) =>
        call('findFirst', () => {
          const r = findAll(args)[0];
          return r ? project(table, r, args) : null;
        }),
      findMany: (args: Row = {}) =>
        call('findMany', () =>
          findAll(args).map((r) => project(table, r, args)),
        ),
      count: (args: Row = {}) => call('count', () => findAll(args).length),
      aggregate: (args: Row) =>
        call('aggregate', () => {
          const rows = findAll(args);
          const _sum: Row = {};
          for (const f of Object.keys(args._sum ?? {})) {
            _sum[f] = rows.length
              ? rows.reduce((s, r) => s + Number(r[f] ?? 0), 0)
              : null;
          }
          return { _sum };
        }),
      create: (args: Row) =>
        call('create', () =>
          project(table, insert(table, args.data, tx), args),
        ),
      update: (args: Row) =>
        call('update', () => {
          const r = findAll({ where: args.where })[0];
          if (!r) throw notFound();
          applyData(table, r, args.data, tx);
          return project(table, r, args);
        }),
      updateMany: (args: Row) =>
        call('updateMany', () => {
          const rows = findAll({ where: args.where });
          for (const r of rows) applyData(table, r, args.data, tx);
          return { count: rows.length };
        }),
      upsert: (args: Row) =>
        call('upsert', () => {
          const r = findAll({ where: args.where })[0];
          if (r) {
            applyData(table, r, args.update, tx);
            return project(table, r, args);
          }
          return project(table, insert(table, args.create, tx), args);
        }),
      delete: (args: Row) =>
        call('delete', () => {
          const r = findAll({ where: args.where })[0];
          if (!r) throw notFound();
          tables[table].splice(tables[table].indexOf(r), 1);
          tx?.undo.push(() => tables[table].push(r));
          return structuredClone(r);
        }),
      deleteMany: (args: Row = {}) =>
        call('deleteMany', () => {
          const rows = findAll({ where: args.where });
          for (const r of rows) {
            tables[table].splice(tables[table].indexOf(r), 1);
            tx?.undo.push(() => tables[table].push(r));
          }
          return { count: rows.length };
        }),
    };
  };

  const makeClient = (tx?: TxState): any => {
    const client: any = Object.fromEntries(
      TABLES.map((t) => [t, model(t, tx)]),
    );
    client.$queryRaw = async (
      strings: TemplateStringsArray,
      ...values: any[]
    ) => {
      const sql = strings.join('?');
      lockSql.push(sql.replace(/\s+/g, ' ').trim());
      const m = /FROM\s+"(\w+)"/i.exec(sql);
      const table = m ? SQL_TABLES[m[1]] : undefined;
      if (!table || !/FOR (NO KEY )?UPDATE/i.test(sql)) {
        throw new Error(`fake db: unsupported raw SQL: ${sql}`);
      }
      const [id, restaurantId] = values as [string, string | undefined];
      await lock(`${table}:${id}`, tx);
      await yieldTick();
      return tables[table]
        .filter(
          (r) =>
            r.id === id &&
            (restaurantId === undefined || r.restaurantId === restaurantId),
        )
        .map((r) => ({ id: r.id }));
    };
    client.$transaction = async (cb: (c: any) => Promise<unknown>) => {
      if (tx) return cb(client);
      const state: TxState = { undo: [], held: new Set(), releases: [] };
      try {
        return await cb(makeClient(state));
      } catch (err) {
        for (const u of state.undo.reverse()) u();
        throw err;
      } finally {
        for (const r of state.releases) r();
      }
    };
    return client;
  };

  return {
    tables,
    calls,
    lockSql,
    client: makeClient() as PrismaService,
    insert: (table, row) => insert(table, row),
  };
}
