/**
 * A tiny in-memory stand-in for the slice of Prisma the money path uses
 * (orders, payments, audit logs, refunds), for unit specs that need to assert
 * on resulting STATE rather than on which mock was called.
 *
 * Semantics that matter for the money-path tests:
 *  - `$transaction(cb)` runs `cb` against this same db and rolls every table
 *    back if `cb` throws (snapshot/restore), like a real transaction.
 *  - The `(businessId, idempotencyKey)` unique constraint on payments is
 *    enforced on create/update/updateMany (throws `{ code: 'P2002' }`).
 *  - `updatedAt` is bumped on every payment write, so pinned-version writes
 *    (`where: { updatedAt }`) behave like the real thing.
 *  - `$queryRawUnsafe` is the `SELECT … FOR UPDATE` row lock (it asserts the
 *    SQL really says FOR UPDATE). `db.onLock('orders' | 'payments', hook)`
 *    registers a one-shot hook fired when THAT table's lock is requested —
 *    tests use it to model "another transaction committed while we waited
 *    for this lock". `db.lockLog` records the lock order.
 *  - Also modelled: refunds (with the pending/completed/failed status the
 *    gateway-refund flow uses), the cash drawer (`push` appends), restaurants
 *    + invoice counters (invoice numbering inside the tx), tables and audit
 *    logs — all rolled back with the transaction.
 */

import { Prisma } from '@prisma/client';

/** `webhook_events` is unique per (provider, event_id) (BE-RZP-07). */
type WebhookKey =
  | { eventId: string }
  | { provider_eventId: { provider: string; eventId: string } };
const keyOf = (w: WebhookKey) =>
  'eventId' in w ? w.eventId : w.provider_eventId.eventId;

type Row = Record<string, any>;
type Where = Record<string, any>;
export type LockTable =
  'orders' | 'payments' | 'cash_drawer' | 'tables' | 'sales_returns';

let clock = Date.parse('2026-10-01T00:00:00.000Z');
const tick = () => new Date((clock += 1000));

const toCmp = (v: unknown): number | string =>
  v instanceof Date ? v.getTime() : (v as number | string);

function matchesValue(actual: unknown, expected: any): boolean {
  if (expected instanceof Date) {
    return actual instanceof Date && actual.getTime() === expected.getTime();
  }
  if (expected === null) return actual === null || actual === undefined;
  if (expected && typeof expected === 'object') {
    // Prisma filter operators used by the money path.
    return Object.entries(expected as Record<string, unknown>).every(
      ([op, v]) => {
        if (actual === null || actual === undefined) {
          if (op === 'not') return v !== null;
          if (op === 'notIn') return true;
          return false;
        }
        switch (op) {
          case 'in':
            return (v as unknown[]).includes(actual);
          case 'notIn':
            return !(v as unknown[]).includes(actual);
          case 'not':
            return !matchesValue(actual, v);
          case 'lt':
            return toCmp(actual) < toCmp(v);
          case 'lte':
            return toCmp(actual) <= toCmp(v);
          case 'gt':
            return toCmp(actual) > toCmp(v);
          case 'gte':
            return toCmp(actual) >= toCmp(v);
          case 'startsWith':
            return typeof actual === 'string' && actual.startsWith(String(v));
          default:
            return false;
        }
      },
    );
  }
  return actual === expected;
}

function matches(row: Row, where: Where = {}): boolean {
  return Object.entries(where).every(([key, expected]) => {
    if (key === 'OR') {
      return (expected as Where[]).some((w) => matches(row, w));
    }
    if (key === 'AND') {
      return (expected as Where[]).every((w) => matches(row, w));
    }
    return matchesValue(row[key], expected);
  });
}

const clone = <T>(v: T): T => structuredClone(v);

/**
 * `groupBy` / `aggregate` over in-memory rows (the finance summaries,
 * BE-FIN-10/-25): `_count._all` and `_sum.<field>` (null for an empty set,
 * like Postgres).
 */
type AggArgs = {
  by?: string[];
  _sum?: Record<string, boolean>;
};
function aggregateRows(rows: Row[], args: AggArgs, keepEmpty: boolean): Row[] {
  const by = args.by ?? [];
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const key = JSON.stringify(by.map((k) => r[k] ?? null));
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  if (keepEmpty && groups.size === 0) groups.set('[]', []);
  return [...groups.values()].map((rs) => ({
    ...Object.fromEntries(by.map((k) => [k, rs[0]?.[k] ?? null])),
    _count: { _all: rs.length },
    _sum: Object.fromEntries(
      Object.keys(args._sum ?? {}).map((f) => [
        f,
        rs.length ? rs.reduce((sum, r) => sum + Number(r[f] ?? 0), 0) : null,
      ]),
    ),
  }));
}

export interface FakeMoneyDb {
  orders: Row[];
  /** ORD-5: `sales_returns` rows holding return credit (creditBalance…). */
  salesReturns: Row[];
  /** ORD-5: `return_credit_redemptions`. */
  creditRedemptions: Row[];
  payments: Row[];
  auditLogs: Row[];
  refunds: Row[];
  webhookEvents: Row[];
  cashDrawerSessions: Row[];
  restaurants: Row[];
  invoiceCounters: Row[];
  tables: Row[];
  /** Bookings (QA P1-1 / P1-6: the release rule and the walk-in choice read them). */
  reservations: Row[];
  /** BE-POS-06 pending gateway attempts (one per order). */
  gatewayAttempts: Row[];
  /** BE-ORD-11 daily number counters. */
  dayCounters: Row[];
  /** GST note counters (credit notes), per business, FY and kind. */
  noteCounters: Row[];
  /** `order_rounds`: round idempotency keys, unique per business. */
  orderRounds: Row[];
  /**
   * Register a one-shot hook fired when a lock on `table` is requested. It
   * models a concurrent transaction that commits before we get the lock, so
   * it is applied to the committed state as well (survives our rollback).
   */
  onLock: (table: LockTable, hook: (id: string) => void) => void;
  /** Number of row locks taken. */
  locks: number;
  /** Tables locked, in order, e.g. ['orders', 'payments']. */
  lockLog: LockTable[];
  /**
   * Sales-rollup markers written in a transaction (BE-ANA-10): the bound
   * values of each `INSERT INTO sales_daily_events` (restaurant, order ids…).
   */
  rollupMarks: unknown[][];
  client: any;
}

/**
 * A unique violation as Prisma 7 + adapter-pg reports it: P2002 with the
 * constraint's index name in `meta.driverAdapterError.cause` (CH-FX1: the
 * payment path tells a request-key clash from any other by that name).
 */
function uniqueViolation(index: string) {
  return new Prisma.PrismaClientKnownRequestError(
    `Unique constraint failed on ${index}`,
    {
      code: 'P2002',
      clientVersion: 'fake',
      meta: {
        driverAdapterError: {
          cause: {
            kind: 'UniqueConstraintViolation',
            constraint: { index },
          },
        },
      },
    },
  );
}

export function createFakeMoneyDb(seed: {
  orders?: Row[];
  payments?: Row[];
  refunds?: Row[];
  cashDrawerSessions?: Row[];
  restaurants?: Row[];
  tables?: Row[];
  gatewayAttempts?: Row[];
  reservations?: Row[];
  salesReturns?: Row[];
}): FakeMoneyDb {
  const lockHooks: Record<LockTable, Array<(id: string) => void>> = {
    orders: [],
    payments: [],
    cash_drawer: [],
    tables: [],
    sales_returns: [],
  };
  const db: FakeMoneyDb = {
    salesReturns: (seed.salesReturns ?? []).map((r) => ({
      currency: 'INR',
      creditExpiresAt: null,
      ...r,
    })),
    creditRedemptions: [],
    orders: (seed.orders ?? []).map((o) => ({
      deletedAt: null,
      status: 'active',
      auditTrail: [],
      currency: 'INR',
      ...o,
    })),
    payments: (seed.payments ?? []).map((p) => ({
      deletedAt: null,
      currency: 'INR',
      refunds: [],
      idempotencyKey: null,
      updatedAt: tick(),
      ...p,
    })),
    auditLogs: [],
    refunds: (seed.refunds ?? []).map((r) => ({
      status: 'completed',
      createdAt: tick(),
      ...r,
    })),
    webhookEvents: [],
    cashDrawerSessions: (seed.cashDrawerSessions ?? []).map((c) => ({
      cashIn: [],
      cashOut: [],
      ...c,
    })),
    restaurants: seed.restaurants ?? [],
    invoiceCounters: [],
    tables: seed.tables ?? [],
    reservations: seed.reservations ?? [],
    dayCounters: [],
    noteCounters: [],
    orderRounds: [],
    gatewayAttempts: (seed.gatewayAttempts ?? []).map((a) => ({
      state: 'armed',
      armedAt: null,
      gatewayPaymentId: null,
      gatewaySignature: null,
      currency: 'INR',
      startedBy: null,
      startedAt: tick(),
      ...a,
    })),
    onLock: (table, hook) => {
      lockHooks[table].push(hook);
    },
    locks: 0,
    lockLog: [],
    rollupMarks: [],
    client: null,
  };

  const assertUnique = (candidate: Row, selfId?: string) => {
    if (!candidate.idempotencyKey) return;
    const clash = db.payments.find(
      (p) =>
        p.id !== selfId &&
        p.businessId === candidate.businessId &&
        p.idempotencyKey === candidate.idempotencyKey,
    );
    if (clash) {
      throw uniqueViolation('payments_business_id_idempotency_key_key');
    }
  };

  const applyPaymentWrite = (row: Row, data: Row) => {
    const next = { ...row, ...data, updatedAt: tick() };
    assertUnique(next, row.id);
    Object.assign(row, next);
  };

  const TXN_TABLES = [
    'orders',
    'payments',
    'auditLogs',
    'refunds',
    'cashDrawerSessions',
    'invoiceCounters',
    'tables',
    'reservations',
    'gatewayAttempts',
    'dayCounters',
    'noteCounters',
    'salesReturns',
    'creditRedemptions',
    'orderRounds',
  ] as const;
  const liveTables = () =>
    Object.fromEntries(TXN_TABLES.map((t) => [t, db[t]])) as Record<
      (typeof TXN_TABLES)[number],
      Row[]
    >;
  const takeSnapshot = () => clone(liveTables());
  let activeSnapshot: ReturnType<typeof takeSnapshot> | null = null;

  let paymentSeq = 0;
  let refundSeq = 0;
  const pick = (row: Row | null, select?: Record<string, boolean>) => {
    if (!row || !select) return row;
    return Object.fromEntries(
      Object.keys(select).map((k) => [k, (row as Row)[k]]),
    );
  };
  // A refund `where` may filter on its payment (`payment: { deletedAt: null }`).
  const refundsMatching = (where: Where = {}) => {
    const { payment: paymentWhere, ...rest } = where;
    return db.refunds.filter((r) => {
      if (!matches(r, rest)) return false;
      if (!paymentWhere) return true;
      const p = db.payments.find((x) => x.id === r.paymentId);
      return !!p && matches(p, paymentWhere);
    });
  };
  const client = {
    // UI-4d: the summary's channel flows and the UPI ageing are tagged raw
    // reads (unit-tested on their own: payment-summary-flows.spec.ts,
    // upi-ageing.spec.ts); here they read as no rows.
    $queryRaw: () => Promise.resolve([]),
    // Only the rollup marker uses tagged raw SQL here (SAVEPOINT / INSERT /
    // RELEASE): record the inserts, accept the rest.
    $executeRaw: (q: { text?: string; values?: unknown[] }) => {
      if (q?.text?.includes('INSERT INTO sales_daily_events')) {
        db.rollupMarks.push([...(q.values ?? [])]);
      }
      return Promise.resolve(0);
    },
    $queryRawUnsafe: (
      sql: string,
      id: string,
      businessId: string,
      ...more: string[]
    ) => {
      // GST credit/debit-note counter (INSERT … ON CONFLICT … RETURNING).
      if (sql.includes('"gst_note_counters"')) {
        const [rid, financialYear, kind] = [id, businessId, more[0]];
        let row = db.noteCounters.find(
          (c) =>
            c.businessId === rid &&
            c.financialYear === financialYear &&
            c.kind === kind,
        );
        if (row) row.lastNumber += 1;
        else {
          row = { businessId: rid, financialYear, kind, lastNumber: 1 };
          db.noteCounters.push(row);
        }
        return Promise.resolve([{ last_number: row.lastNumber }]);
      }
      // BE-ORD-11: the daily order number counter (INSERT … ON CONFLICT).
      if (sql.includes('"order_day_counters"')) {
        const [rid, day] = [id, businessId];
        const row = db.dayCounters.find(
          (c) => c.businessId === rid && c.day === day,
        );
        if (row) row.lastNumber += 1;
        else db.dayCounters.push({ businessId: rid, day, lastNumber: 1 });
        const n = db.dayCounters.find(
          (c) => c.businessId === rid && c.day === day,
        )!.lastNumber;
        return Promise.resolve([{ last_number: n }]);
      }
      if (!/FOR UPDATE/i.test(sql)) {
        throw new Error(`fake-money-db: lock query is not FOR UPDATE: ${sql}`);
      }
      // QA-3 follow-up: the table lock an auto-accept takes (`"id" = $1 AND business_id = $2`).
      if (sql.includes('"tables"')) {
        db.locks += 1;
        db.lockLog.push('tables');
        const row = db.tables.find(
          (t) => t.id === id && t.businessId === businessId,
        );
        return Promise.resolve(row ? [{ id: row.id }] : []);
      }
      // BE-FIN-03: the open drawer session lock (`business_id = $1`).
      if (sql.includes('"cash_drawer_sessions"')) {
        db.locks += 1;
        db.lockLog.push('cash_drawer');
        // OFF-06 / QA P0-3: one session by id (`"id" = $1 AND business_id = $2`).
        if (/WHERE "id" = \$1/.test(sql)) {
          const row = db.cashDrawerSessions.find(
            (c) => c.id === id && c.businessId === businessId,
          );
          return Promise.resolve(row ? [{ id: row.id }] : []);
        }
        const open = db.cashDrawerSessions.find(
          (c) => c.businessId === id && c.status === 'open',
        );
        return Promise.resolve(open ? [{ id: open.id }] : []);
      }
      // ORD-5: the return-credit row lock (`"id" = $1 AND "business_id" = $2`).
      if (sql.includes('"sales_returns"')) {
        const billOf = (r: Row) => {
          if (!sql.includes('"bill_customer_id"')) return {};
          const bill = db.orders.find(
            (o) => o.id === r.orderId && o.businessId === r.businessId,
          );
          return {
            bill_id: (bill?.id as string | undefined) ?? null,
            bill_customer_id: (bill?.customerId as string | undefined) ?? null,
          };
        };
        db.locks += 1;
        db.lockLog.push('sales_returns');
        const hook = lockHooks.sales_returns.shift();
        if (hook) {
          if (activeSnapshot) {
            const live = liveTables();
            Object.assign(db, activeSnapshot);
            hook(id);
            Object.assign(db, live);
          }
          hook(id);
        }
        const row = db.salesReturns.find(
          (r) =>
            r.id === id &&
            r.businessId === businessId &&
            r.creditBalance !== null &&
            r.creditBalance !== undefined,
        );
        return Promise.resolve(
          row
            ? [
                {
                  id: row.id,
                  order_id: row.orderId,
                  currency: row.currency,
                  credit_amount: row.creditAmount,
                  credit_balance: row.creditBalance,
                  credit_expires_at: row.creditExpiresAt ?? null,
                  // CQ-14: the bill's customer, joined in the same statement.
                  ...billOf(row),
                },
              ]
            : [],
        );
      }
      const lockTable: LockTable = sql.includes('"orders"')
        ? 'orders'
        : 'payments';
      db.locks += 1;
      db.lockLog.push(lockTable);
      const hook = lockHooks[lockTable].shift();
      if (hook) {
        // ANOTHER transaction committed while we waited: apply it to the
        // committed snapshot too, so our own rollback can't undo it.
        if (activeSnapshot) {
          const live = liveTables();
          Object.assign(db, activeSnapshot);
          hook(id);
          Object.assign(db, live);
        }
        hook(id);
      }
      const table = lockTable === 'orders' ? db.orders : db.payments;
      const row = table.find(
        (r) =>
          r.id === id && r.businessId === businessId && r.deletedAt == null,
      );
      return Promise.resolve(row ? [{ id: row.id }] : []);
    },
    $transaction: async (cb: (tx: any) => Promise<unknown>) => {
      activeSnapshot = takeSnapshot();
      try {
        return await cb(client);
      } catch (error) {
        Object.assign(db, activeSnapshot);
        throw error;
      } finally {
        activeSnapshot = null;
      }
    },
    order: {
      findFirst: ({ where }: { where: Where }) =>
        Promise.resolve(
          clone(db.orders.find((o) => matches(o, where)) ?? null),
        ),
      count: ({ where }: { where: Where }) =>
        Promise.resolve(db.orders.filter((o) => matches(o, where)).length),
      findMany: ({ where }: { where: Where }) =>
        Promise.resolve(clone(db.orders.filter((o) => matches(o, where)))),
      update: ({ where, data }: { where: Where; data: Row }) => {
        const row = db.orders.find((o) => matches(o, where));
        if (!row) throw new Error('order not found');
        Object.assign(row, data);
        return Promise.resolve(clone(row));
      },
      updateMany: ({ where, data }: { where: Where; data: Row }) => {
        const rows = db.orders.filter((o) => matches(o, where));
        rows.forEach((r) => Object.assign(r, data));
        return Promise.resolve({ count: rows.length });
      },
    },
    payment: {
      findFirst: ({
        where,
        include,
      }: {
        where: Where;
        include?: { order?: boolean };
      }) => {
        const row = db.payments.find((p) => matches(p, where));
        if (!row) return Promise.resolve(null);
        const out = clone(row);
        if (include?.order) {
          out.order = clone(db.orders.find((o) => o.id === row.orderId));
        }
        return Promise.resolve(out);
      },
      // ORD-4: the return refunds read and re-read payments with their order.
      findFirstOrThrow: ({
        where,
        include,
      }: {
        where: Where;
        include?: { order?: boolean };
      }) => {
        const row = db.payments.find((p) => matches(p, where));
        if (!row) return Promise.reject(new Error('No Payment found'));
        const out = clone(row);
        if (include?.order) {
          out.order = clone(db.orders.find((o) => o.id === row.orderId));
        }
        return Promise.resolve(out);
      },
      findMany: ({
        where,
        include,
      }: {
        where: Where;
        include?: { order?: boolean };
      }) =>
        Promise.resolve(
          clone(db.payments.filter((p) => matches(p, where))).map((p: Row) =>
            include?.order
              ? {
                  ...p,
                  order: clone(db.orders.find((o) => o.id === p.orderId)),
                }
              : p,
          ),
        ),
      count: ({ where }: { where: Where }) =>
        Promise.resolve(db.payments.filter((p) => matches(p, where)).length),
      groupBy: (args: AggArgs & { where: Where }) =>
        Promise.resolve(
          aggregateRows(
            db.payments.filter((p) => matches(p, args.where)),
            args,
            false,
          ),
        ),
      aggregate: (args: AggArgs & { where: Where }) =>
        Promise.resolve(
          aggregateRows(
            db.payments.filter((p) => matches(p, args.where)),
            args,
            true,
          )[0],
        ),
      create: ({ data }: { data: Row }) => {
        const row = {
          id: `p-new-${++paymentSeq}`,
          deletedAt: null,
          refunds: [],
          idempotencyKey: null,
          ...data,
          createdAt: tick(),
          updatedAt: tick(),
        };
        assertUnique(row);
        db.payments.push(row);
        return Promise.resolve(clone(row));
      },
      update: ({ where, data }: { where: Where; data: Row }) => {
        const row = db.payments.find((p) => matches(p, where));
        if (!row) throw new Error('payment not found');
        applyPaymentWrite(row, data);
        return Promise.resolve(clone(row));
      },
      updateMany: ({ where, data }: { where: Where; data: Row }) => {
        const rows = db.payments.filter((p) => matches(p, where));
        rows.forEach((r) => applyPaymentWrite(r, data));
        return Promise.resolve({ count: rows.length });
      },
    },
    webhookEvent: {
      update: ({ where, data }: { where: WebhookKey; data: Row }) => {
        const row = db.webhookEvents.find((e) => e.eventId === keyOf(where));
        if (!row) throw new Error('webhook event not found');
        const { retryCount, ...rest } = data;
        Object.assign(row, rest);
        if (retryCount?.increment) {
          row.retryCount = (row.retryCount ?? 0) + retryCount.increment;
        }
        return Promise.resolve(clone(row));
      },
      findUnique: ({ where }: { where: WebhookKey }) =>
        Promise.resolve(
          clone(
            db.webhookEvents.find((e) => e.eventId === keyOf(where)) ?? null,
          ),
        ),
      upsert: ({
        where,
        create,
        update,
      }: {
        where: WebhookKey;
        create: Row;
        update: Row;
      }) => {
        const row = db.webhookEvents.find((e) => e.eventId === keyOf(where));
        if (row) {
          const { retryCount, ...rest } = update;
          Object.assign(row, rest);
          if (retryCount?.increment) {
            row.retryCount = (row.retryCount ?? 0) + retryCount.increment;
          }
          return Promise.resolve(clone(row));
        }
        const created = { retryCount: 0, ...create };
        db.webhookEvents.push(created);
        return Promise.resolve(clone(created));
      },
    },
    auditLog: {
      create: ({ data }: { data: Row }) => {
        db.auditLogs.push(data);
        return Promise.resolve(data);
      },
      findFirst: ({
        where,
        orderBy,
      }: {
        where: Where;
        orderBy?: { createdAt?: 'asc' | 'desc' };
      }) => {
        const rows = db.auditLogs.filter((a) => matches(a, where));
        if (orderBy?.createdAt) {
          const dir = orderBy.createdAt === 'desc' ? -1 : 1;
          rows.sort(
            (x, y) =>
              dir *
              (new Date(x.createdAt ?? 0).getTime() -
                new Date(y.createdAt ?? 0).getTime()),
          );
        }
        return Promise.resolve(clone(rows[0] ?? null));
      },
    },
    // ORD-4: returns are written by the returns service (its own specs); the
    // order path only asks whether a bill has any (recall refuses then).
    salesReturn: {
      count: () => Promise.resolve(0),
      // ORD-5: the conditional credit decrement (`creditBalance: { gte }`).
      updateMany: ({ where, data }: { where: Where; data: Row }) => {
        const rows = db.salesReturns.filter((r) => matches(r, where));
        for (const r of rows) Object.assign(r, data);
        return Promise.resolve({ count: rows.length });
      },
    },
    orderRound: {
      findUnique: ({
        where,
        select,
      }: {
        where: {
          businessId_idempotencyKey: {
            businessId: string;
            idempotencyKey: string;
          };
        };
        select?: Record<string, boolean>;
      }) => {
        const k = where.businessId_idempotencyKey;
        const row = db.orderRounds.find(
          (r) =>
            r.businessId === k.businessId &&
            r.idempotencyKey === k.idempotencyKey,
        );
        return Promise.resolve(clone(pick(row ?? null, select)));
      },
      create: ({ data }: { data: Row }) => {
        if (
          db.orderRounds.some(
            (r) =>
              r.businessId === data.businessId &&
              r.idempotencyKey === data.idempotencyKey,
          )
        ) {
          throw uniqueViolation('order_rounds_business_id_idempotency_key_key');
        }
        const row = {
          id: `round-${db.orderRounds.length + 1}`,
          createdAt: tick(),
          ...data,
        };
        db.orderRounds.push(row);
        return Promise.resolve(clone(row));
      },
    },
    returnCreditRedemption: {
      findFirst: ({ where }: { where: Where }) =>
        Promise.resolve(
          clone(db.creditRedemptions.find((r) => matches(r, where)) ?? null),
        ),
      create: ({ data }: { data: Row }) => {
        if (db.creditRedemptions.some((r) => r.paymentId === data.paymentId)) {
          throw uniqueViolation('return_credit_redemptions_payment_id_key');
        }
        const row = { id: `rcr-${db.creditRedemptions.length + 1}`, ...data };
        db.creditRedemptions.push(row);
        return Promise.resolve(clone(row));
      },
    },
    refund: {
      create: ({ data }: { data: Row }) => {
        const row: Row = {
          id: `ref-new-${++refundSeq}`,
          status: 'completed',
          createdAt: tick(),
          refundedAt: tick(),
          updatedAt: tick(),
          ...data,
        };
        if (
          row.idempotencyKey &&
          db.refunds.some(
            (r) =>
              r.businessId === row.businessId &&
              r.idempotencyKey === row.idempotencyKey,
          )
        ) {
          throw uniqueViolation('refunds_business_id_idempotency_key_key');
        }
        if (
          row.clientKey &&
          db.refunds.some(
            (r) =>
              r.businessId === row.businessId && r.clientKey === row.clientKey,
          )
        ) {
          throw uniqueViolation('refunds_business_id_client_key_key');
        }
        if (
          row.creditNoteNumber &&
          db.refunds.some(
            (r) =>
              r.businessId === row.businessId &&
              r.creditNoteNumber === row.creditNoteNumber,
          )
        ) {
          throw uniqueViolation('refunds_business_id_credit_note_number_key');
        }
        db.refunds.push(row);
        return Promise.resolve(clone(row));
      },
      findFirst: ({ where }: { where: Where }) =>
        Promise.resolve(
          clone(db.refunds.find((r) => matches(r, where)) ?? null),
        ),
      findUnique: ({
        where,
      }: {
        where: {
          businessId_clientKey: { businessId: string; clientKey: string };
        };
      }) => {
        const k = where.businessId_clientKey;
        return Promise.resolve(
          clone(
            db.refunds.find(
              (r) =>
                r.businessId === k.businessId && r.clientKey === k.clientKey,
            ) ?? null,
          ),
        );
      },
      findMany: ({
        where,
        select,
      }: {
        where: Where;
        select?: Record<string, boolean>;
      }) =>
        Promise.resolve(
          clone(
            db.refunds
              .filter((r) => matches(r, where))
              .map((r) => pick(r, select)),
          ),
        ),
      count: ({ where }: { where: Where }) =>
        Promise.resolve(db.refunds.filter((r) => matches(r, where)).length),
      groupBy: (args: AggArgs & { where: Where }) =>
        Promise.resolve(
          aggregateRows(refundsMatching(args.where), args, false),
        ),
      aggregate: (args: AggArgs & { where: Where }) =>
        Promise.resolve(
          aggregateRows(refundsMatching(args.where), args, true)[0],
        ),
      updateMany: ({ where, data }: { where: Where; data: Row }) => {
        const rows = db.refunds.filter((r) => matches(r, where));
        // @updatedAt: the loyalty refund-reversal cron pages on it.
        rows.forEach((r) => Object.assign(r, data, { updatedAt: tick() }));
        return Promise.resolve({ count: rows.length });
      },
    },
    cashDrawerSession: {
      findFirst: ({
        where,
        select,
        orderBy,
      }: {
        where: Where;
        select?: Record<string, boolean>;
        orderBy?: { openedAt?: 'asc' | 'desc' };
      }) => {
        let rows = db.cashDrawerSessions.filter((c) => matches(c, where));
        if (orderBy?.openedAt) {
          const dir = orderBy.openedAt === 'desc' ? -1 : 1;
          rows = [...rows].sort(
            (a, b) =>
              dir *
              (new Date(a.openedAt ?? 0).getTime() -
                new Date(b.openedAt ?? 0).getTime()),
          );
        }
        return Promise.resolve(clone(pick(rows[0] ?? null, select)));
      },
      update: ({ where, data }: { where: Where; data: Row }) => {
        const row = db.cashDrawerSessions.find((c) => matches(c, where));
        if (!row) throw new Error('cash drawer session not found');
        for (const [key, value] of Object.entries(data)) {
          if (value && typeof value === 'object' && 'push' in value) {
            row[key] = [...(row[key] ?? []), clone(value.push)];
          } else {
            row[key] = value;
          }
        }
        return Promise.resolve(clone(row));
      },
    },
    business: {
      findUnique: ({
        where,
        select,
      }: {
        where: Where;
        select?: Record<string, boolean>;
      }) =>
        Promise.resolve(
          clone(
            pick(db.restaurants.find((r) => matches(r, where)) ?? null, select),
          ),
        ),
    },
    invoiceCounter: {
      upsert: ({
        where,
      }: {
        where: {
          businessId_financialYear: {
            businessId: string;
            financialYear: string;
          };
        };
      }) => {
        const key = where.businessId_financialYear;
        let row = db.invoiceCounters.find(
          (c) =>
            c.businessId === key.businessId &&
            c.financialYear === key.financialYear,
        );
        if (row) row.lastNumber += 1;
        else {
          row = { ...key, lastNumber: 1 };
          db.invoiceCounters.push(row);
        }
        return Promise.resolve(clone(row));
      },
    },
    // Bookings, as far as the table release rule and the walk-in choice
    // read them (QA P1-1, P1-6).
    reservation: {
      findFirst: ({ where }: { where: Where }) =>
        Promise.resolve(
          clone(
            [...db.reservations]
              .filter((r) => matches(r, where))
              .sort((a, b) =>
                String(a.reservationTime).localeCompare(
                  String(b.reservationTime),
                ),
              )[0] ?? null,
          ),
        ),
      count: ({ where }: { where: Where }) =>
        Promise.resolve(
          db.reservations.filter((r) => matches(r, where)).length,
        ),
      updateMany: ({ where, data }: { where: Where; data: Row }) => {
        const rows = db.reservations.filter((r) => matches(r, where));
        rows.forEach((r) => Object.assign(r, data));
        return Promise.resolve({ count: rows.length });
      },
    },
    table: {
      findFirst: ({ where }: { where: Where }) =>
        Promise.resolve(
          clone(db.tables.find((t) => matches(t, where)) ?? null),
        ),
      updateMany: ({ where, data }: { where: Where; data: Row }) => {
        const rows = db.tables.filter((t) => matches(t, where));
        rows.forEach((t) => Object.assign(t, data));
        return Promise.resolve({ count: rows.length });
      },
      // The order list / KDS read their tables in one `IN` (perf PR 2).
      findMany: ({
        where,
        select,
      }: {
        where: Where;
        select?: Record<string, boolean>;
      }) =>
        Promise.resolve(
          clone(
            db.tables
              .filter((t) => matches(t, where))
              .map((t) => pick(t, select)),
          ),
        ),
    },
    // No users are modelled: a listed order's `staff` resolves to null.
    user: {
      findMany: () => Promise.resolve([]),
    },
    // BE-POS-06: one pending gateway attempt per order (unique orderId).
    pendingGatewayAttempt: {
      findFirst: ({
        where,
        select,
      }: {
        where: Where;
        select?: Record<string, boolean>;
      }) =>
        Promise.resolve(
          clone(
            pick(
              db.gatewayAttempts.find((a) => matches(a, where)) ?? null,
              select,
            ),
          ),
        ),
      findMany: ({
        where,
        select,
      }: {
        where: Where;
        select?: Record<string, boolean>;
      }) =>
        Promise.resolve(
          clone(
            db.gatewayAttempts
              .filter((a) => matches(a, where))
              .map((a) => pick(a, select)),
          ),
        ),
      create: ({ data }: { data: Row }) => {
        if (db.gatewayAttempts.some((a) => a.orderId === data.orderId)) {
          throw uniqueViolation('pending_gateway_attempts_order_id_key');
        }
        const row = {
          id: `ga-${db.gatewayAttempts.length + 1}`,
          state: 'created',
          armedAt: null,
          gatewayPaymentId: null,
          gatewaySignature: null,
          startedAt: tick(),
          ...data,
        };
        db.gatewayAttempts.push(row);
        return Promise.resolve(clone(row));
      },
      updateMany: ({ where, data }: { where: Where; data: Row }) => {
        const rows = db.gatewayAttempts.filter((a) => matches(a, where));
        rows.forEach((a) => Object.assign(a, data));
        return Promise.resolve({ count: rows.length });
      },
      deleteMany: ({ where }: { where: Where }) => {
        const before = db.gatewayAttempts.length;
        db.gatewayAttempts = db.gatewayAttempts.filter(
          (a) => !matches(a, where),
        );
        return Promise.resolve({ count: before - db.gatewayAttempts.length });
      },
    },
  };
  db.client = client;
  return db;
}

/** Net money held on an order: settled rows only, minus refunds. */
export function netHeld(db: FakeMoneyDb, orderId: string): number {
  return db.payments
    .filter(
      (p) =>
        p.orderId === orderId &&
        p.deletedAt == null &&
        ['completed', 'partially_refunded'].includes(p.status),
    )
    .reduce(
      (sum, p) =>
        sum +
        Number(p.amount) -
        (p.refunds as Array<{ amount: number }>).reduce(
          (s, r) => s + r.amount,
          0,
        ),
      0,
    );
}
