/**
 * In-memory orders table with the `(restaurantId, idempotencyKey)` unique
 * constraint and transaction rollback, for the order-creation idempotency
 * specs (POS, online, QR). Side-effect rows written inside the transaction
 * (audit logs, outbox events, order items, coupon redemptions) are recorded
 * in `sideEffects` and rolled back with it, so a test can assert that a
 * replay or a lost race wrote nothing twice.
 */

type Row = Record<string, any>;

export interface FakeOrderStore {
  orders: Row[];
  sideEffects: Array<{ table: string; data: Row }>;
  client: any;
  /** Called once before the next `order.create` runs (models a racing commit). */
  beforeNextCreate(hook: () => void): void;
}

const keyOf = (r: Row) =>
  r.idempotencyKey ? `${r.restaurantId}:${r.idempotencyKey}` : null;

export function createFakeOrderStore(extra: Record<string, any> = {}) {
  const store: FakeOrderStore = {
    orders: [],
    sideEffects: [],
    client: null,
    beforeNextCreate: (hook) => {
      pendingHook = hook;
    },
  };
  let pendingHook: (() => void) | null = null;
  let seq = 0;
  /** Ids this (single, non-nested) fake transaction inserted. */
  let txInserted: Set<string> | null = null;

  const insertOrder = (data: Row): Row => {
    const row: Row = {
      id: `o-${++seq}`,
      createdAt: new Date(),
      deletedAt: null,
      idempotencyKey: null,
      idempotencyHash: null,
      ...data,
    };
    const k = keyOf(row);
    if (
      (k && store.orders.some((o) => keyOf(o) === k)) ||
      // `orders.tracking_token` is globally unique (NULLs don't collide).
      (row.trackingToken &&
        store.orders.some((o) => o.trackingToken === row.trackingToken))
    ) {
      throw Object.assign(new Error('Unique constraint failed'), {
        code: 'P2002',
      });
    }
    store.orders.push(row);
    return row;
  };

  const record = (table: string) => ({
    create: jest.fn(({ data }: { data: Row }) => {
      store.sideEffects.push({ table, data });
      return Promise.resolve({ id: `${table}-${store.sideEffects.length}` });
    }),
    createMany: jest.fn(({ data }: { data: Row[] }) => {
      for (const d of data) store.sideEffects.push({ table, data: d });
      return Promise.resolve({ count: data.length });
    }),
  });

  const client: any = {
    order: {
      create: jest.fn(({ data, include }: { data: Row; include?: Row }) => {
        if (pendingHook) {
          const hook = pendingHook;
          pendingHook = null;
          hook();
        }
        const row = insertOrder(data);
        txInserted?.add(row.id);
        return Promise.resolve(
          include?.table ? { ...row, table: null } : { ...row },
        );
      }),
      findUnique: jest.fn(({ where }: { where: Row }) => {
        if (where.trackingToken !== undefined) {
          const byToken = store.orders.find(
            (o) => o.trackingToken && o.trackingToken === where.trackingToken,
          );
          return Promise.resolve(byToken ? { ...byToken, table: null } : null);
        }
        const k = where.restaurantId_idempotencyKey;
        if (!k) return Promise.resolve(null);
        const row = store.orders.find(
          (o) =>
            o.restaurantId === k.restaurantId &&
            o.idempotencyKey === k.idempotencyKey,
        );
        return Promise.resolve(row ? { ...row, table: null } : null);
      }),
      count: jest.fn().mockResolvedValue(0),
      // QR anti-abuse reads (BE-OO-25..28): no other orders by default.
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
    },
    // No QR spam blocks unless a test sets some (BE-OO-29).
    qrBlock: { findFirst: jest.fn().mockResolvedValue(null) },
    auditLog: record('auditLog'),
    outboxEvent: record('outboxEvent'),
    orderItem: record('orderItem'),
    staffCommission: record('staffCommission'),
    delivery: record('delivery'),
    // No delivery zones unless a test sets some (`client.deliveryZone.findMany`).
    deliveryZone: { findMany: jest.fn().mockResolvedValue([]) },
    // No distance bands unless a test sets some (CX5).
    deliveryBand: { findMany: jest.fn().mockResolvedValue([]) },
    // Rolls back only what this transaction wrote: a row another request
    // committed meanwhile (`beforeNextCreate`) survives, as it would.
    $transaction: jest.fn(async (cb: (tx: any) => Promise<unknown>) => {
      const effects = store.sideEffects.length;
      txInserted = new Set();
      try {
        return await cb(client);
      } catch (error) {
        const mine = txInserted;
        store.orders.splice(
          0,
          store.orders.length,
          ...store.orders.filter((o) => !mine.has(o.id)),
        );
        store.sideEffects.splice(effects);
        throw error;
      } finally {
        txInserted = null;
      }
    }),
    ...extra,
  };
  store.client = client;
  return {
    store,
    /** Insert an order directly, as if another request had committed it. */
    insertOrder,
  };
}
