import { QueryClient, QueryObserver } from '@tanstack/query-core';
import { describe, expect, it } from 'vitest';
import { ORDER_PII_FIELDS } from '@ocopus/domain';
import { createMemoryAdapter } from '../src/local/memory';
import { readJsonEntry, type Namespace } from '../src/local/store';
import { ReadCache } from '../src/read/cache';
import spec from '@ocopus/contract/openapi.json';
import {
  PAYMENT_ROW_KEPT,
  PAYMENT_ROW_NULLED,
  SKIP_PERSIST,
  UNCHANGED_REWRITE_MS,
  adoptPersisted,
  persistentQuery,
  projectForPersist,
  readFreshness,
} from '../src/read/persist';
import { posKeys } from '../src/pos/api';
import { parseOpenOrders, parsePosMenu } from '../src/pos/model';
import { kdsOrdersSelect } from '../src/orders/api';

const rcNs: Namespace = { scope: 'business', userId: 'u1', businessId: 'b1', area: 'rc' };

/** An open order as `GET …/orders/active` sends it, with every kind of guest data. */
const wireOrder = {
  id: 'o1',
  orderNumber: 'A-101',
  status: 'active',
  currency: 'INR',
  orderType: 'dine_in',
  createdAt: '2026-10-14T10:00:00.000Z',
  items: [{ id: 'i1', name: 'Paneer Tikka', quantity: 2, price: 250, status: 'pending' }],
  pricing: { subtotal: 500, total: 525 },
  customerInfo: { name: 'Asha Rao', phone: '+919812345678', email: 'asha@example.com' },
  deliveryAddress: { line1: '12 MG Road', pincode: '560001' },
  trackingToken: 'tok_secret',
  customerPhone: '+919812345678',
  customerEmail: 'asha@example.com',
  deliveryNotes: 'Ring twice',
  feedback: 'Great',
  customer: { id: 'c1', name: 'Asha Rao', phone: '+919812345678' },
  staff: { id: 's1', name: 'Ravi', email: 'ravi@example.com' },
  payments: [{ id: 'p1', amount: 525, gatewayPayload: { vpa: 'asha@upi' } }],
  auditTrail: [
    { action: 'created', details: { customerName: 'Asha Rao', deliveryAddress: '12 MG Road' } },
  ],
  idempotencyKey: 'idem_key',
  table: {
    id: 't1',
    tableNumber: '4',
    displayName: 'Window 4',
    qrToken: 'qr_secret_token',
    qrCode: { url: 'https://x/t/4?t=qr_secret_token' },
    currentSession: { qrPin: '4821', qrPinDevices: ['hmac1'] },
  },
};

const wireMenu = {
  revision: 7,
  items: [
    {
      id: 'm1',
      name: 'Paneer Tikka',
      price: 250,
      categoryId: 'c1',
      ingredients: [{ name: 'Paneer', costPerUnit: 40 }],
      foodCost: 80,
      commissionType: 'percent',
      commissionValue: 10,
    },
  ],
  categories: [{ id: 'c1', name: 'Starters' }],
};

async function setup() {
  const store = createMemoryAdapter();
  const cache = new ReadCache({ store, buster: 'v1' });
  await cache.setUser('u1');
  cache.openGate('b1', 'staff');
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { store, cache, queryClient };
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

async function persistedValue(
  store: ReturnType<typeof createMemoryAdapter>,
  key: readonly unknown[],
) {
  for (let i = 0; i < 20; i++) {
    const e = await store.get(rcNs, JSON.stringify(key));
    if (e) return readJsonEntry<unknown>(e);
    await tick(5);
  }
  return undefined;
}

describe('persistentQuery: OFF-04b owner figures (class B, MANAGER+ only)', () => {
  const todayKey = ['biz', 'b1', 'owner', 'today'] as const;
  const today = { orders: 7, netSales: { value: 4200 }, asOf: '2026-10-16T10:42:00.000Z' };

  async function withRole(role: string) {
    const store = createMemoryAdapter();
    const cache = new ReadCache({ store, buster: 'v1' });
    await cache.setUser('u1');
    cache.openGate('b1', role);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return { store, cache, queryClient };
  }

  it('a manager’s device keeps today’s figures and shows them from the device next time', async () => {
    const { store, cache, queryClient } = await withRole('manager');
    await queryClient.fetchQuery(
      persistentQuery({ queryKey: todayKey, queryFn: async () => today }, { cache, queryClient }),
    );
    expect(await persistedValue(store, todayKey)).toEqual(today);

    // A cold start: a new client, the network down; the saved copy shows.
    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const value = await qc2.fetchQuery(
      persistentQuery(
        {
          queryKey: todayKey,
          queryFn: async () => {
            throw new TypeError('offline');
          },
        },
        { cache, queryClient: qc2 },
      ),
    );
    expect(value).toEqual(today);
    expect(readFreshness(todayKey)?.source).toBe('persisted');
  });

  it('a STAFF or ACCOUNTANT device never writes them, and never reads a copy left behind', async () => {
    for (const role of ['staff', 'accountant']) {
      const { store, cache, queryClient } = await withRole(role);
      await queryClient.fetchQuery(
        persistentQuery({ queryKey: todayKey, queryFn: async () => today }, { cache, queryClient }),
      );
      await tick(30);
      expect(await store.get(rcNs, JSON.stringify(todayKey))).toBeUndefined();
    }
    // A copy written while the namespace was a manager's is not shown to staff.
    const { cache: mgrCache, queryClient: mgrQc, store } = await withRole('manager');
    await mgrQc.fetchQuery(
      persistentQuery(
        { queryKey: todayKey, queryFn: async () => today },
        { cache: mgrCache, queryClient: mgrQc },
      ),
    );
    expect(await persistedValue(store, todayKey)).toEqual(today);
    mgrCache.closeGate('b1');
    mgrCache.openGate('b1', 'staff');
    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await expect(
      qc2.fetchQuery(
        persistentQuery(
          {
            queryKey: todayKey,
            queryFn: async () => {
              throw new TypeError('offline');
            },
          },
          { cache: mgrCache, queryClient: qc2 },
        ),
      ),
    ).rejects.toThrow('offline');
  });

  it('the payments list is projected: no guest name or gateway references', () => {
    const projected = projectForPersist('paymentNoPii', {
      total: 1,
      payments: [
        {
          id: 'p1',
          amount: 525,
          customerName: 'Asha Rao',
          gatewayPaymentId: 'pay_123',
          transactionReference: '4111',
          method: 'card',
        },
      ],
    }, 'manager') as { payments: Record<string, unknown>[] };
    expect(projected.payments[0]).toMatchObject({
      id: 'p1',
      amount: 525,
      method: 'card',
      customerName: null,
      gatewayPaymentId: null,
      transactionReference: null,
    });
    expect(JSON.stringify(projected)).not.toMatch(/Asha|pay_123|4111/);
  });

  it('every payment row field in the API contract is reviewed: kept or nulled (a new one fails here)', () => {
    const row = (
      spec as unknown as {
        components: { schemas: Record<string, { properties: Record<string, unknown> }> };
      }
    ).components.schemas.PaymentListRowDto;
    const reviewed = new Set<string>([...PAYMENT_ROW_KEPT, ...PAYMENT_ROW_NULLED]);
    expect(Object.keys(row.properties).filter((k) => !reviewed.has(k))).toEqual([]);
  });

  it('an unknown field or shape is never written (fail closed)', () => {
    const projected = projectForPersist(
      'paymentNoPii',
      { payments: [{ id: 'p1', amount: 5, payerVpa: 'asha@upi' }] },
      'manager',
    ) as { payments: Record<string, unknown>[] };
    expect(projected.payments[0]).not.toHaveProperty('payerVpa');
    expect(projectForPersist('paymentNoPii', { rows: [] }, 'manager')).toBe(SKIP_PERSIST);
    expect(projectForPersist('paymentNoPii', null, 'manager')).toBe(SKIP_PERSIST);
  });

  it('outlets today keeps names and order counts, never money', () => {
    const projected = projectForPersist(
      'outletsNoMoney',
      {
        asOf: 'x',
        total: { netSales: 900, currency: 'INR' },
        outlets: [
          { businessId: 'b2', name: 'Other', orders: 3, netSales: 900, bills: 4, money: true },
        ],
      },
      'manager',
    ) as { total: unknown; outlets: Record<string, unknown>[] };
    expect(projected.total).toBeNull();
    expect(projected.outlets[0]).toMatchObject({
      businessId: 'b2',
      name: 'Other',
      orders: 3,
      netSales: null,
      bills: null,
      money: false,
    });
  });
});

describe('persistentQuery', () => {
  it('refuses a key that is not class A (deny-by-default)', async () => {
    const { cache, queryClient } = await setup();
    expect(() =>
      persistentQuery(
        { queryKey: ['biz', 'b1', 'finance', 'summary'], queryFn: async () => 1 },
        { cache, queryClient },
      ),
    ).toThrow(/class C/);
    expect(() =>
      persistentQuery(
        { queryKey: ['biz', 'b1', 'orders', 'active', {}], queryFn: async () => 1 },
        { cache, queryClient },
      ),
    ).toThrow(/class B/);
  });

  it('stores the projected wire DTO: no guest contact, name, notes or payments for open orders', async () => {
    const { store, cache, queryClient } = await setup();
    const key = posKeys.openOrders('b1');
    const def = persistentQuery(
      { queryKey: key, queryFn: async () => ({ orders: [wireOrder] }) },
      { cache, queryClient },
    );
    const raw = await queryClient.fetchQuery(def);
    // Memory keeps the full response for this session's own screens.
    expect((raw as { orders: unknown[] }).orders[0]).toHaveProperty('customerInfo');
    const stored = JSON.stringify(await persistedValue(store, key));
    for (const field of ORDER_PII_FIELDS) expect(stored).not.toContain(`"${field}"`);
    for (const needle of [
      'Asha',
      '+91981',
      'asha@',
      'MG Road',
      'tok_secret',
      'Ring twice',
      'ravi@',
      'gatewayPayload',
      'idem_key',
      'qr_secret_token',
      '4821',
      'hmac1',
    ]) {
      expect(stored).not.toContain(needle);
    }
    expect(stored).toContain('"customer":{"id":"c1"}');
    expect(stored).toContain('"staff":{"id":"s1","name":"Ravi"}');
    // The till still parses the stored copy.
    const view = parseOpenOrders(JSON.parse(stored));
    expect(view[0]?.id).toBe('o1');
  });

  it('a STAFF menu is stored without legacy cost or commission', async () => {
    const { store, cache, queryClient } = await setup();
    const key = posKeys.menu('b1');
    await queryClient.fetchQuery(
      persistentQuery({ queryKey: key, queryFn: async () => wireMenu }, { cache, queryClient }),
    );
    const stored = (await persistedValue(store, key)) as typeof wireMenu;
    const item = stored.items[0] as Record<string, unknown>;
    for (const f of ['ingredients', 'foodCost', 'commissionType', 'commissionValue']) {
      expect(item).not.toHaveProperty(f);
    }
    expect(stored.revision).toBe(7);
    const entry = await store.get(rcNs, JSON.stringify(key));
    expect(entry!.meta).toEqual({ revision: 7 });
  });

  it('warm boot: the persisted copy paints before the network answers, then the network replaces it', async () => {
    const { cache, queryClient } = await setup();
    const key = posKeys.menu('b1');
    await cache.write('b1', JSON.stringify(key), { ...wireMenu, revision: 6 }, 60_000);
    let release!: () => void;
    const network = new Promise<void>((r) => (release = r));
    let calls = 0;
    const def = persistentQuery(
      {
        queryKey: key,
        queryFn: async () => {
          calls += 1;
          await network;
          return { ...wireMenu, revision: 8 };
        },
      },
      { cache, queryClient },
    );
    const observer = new QueryObserver(queryClient, {
      ...def,
      select: (raw: unknown) => parsePosMenu(raw, 'INR'),
    });
    const seen: number[] = [];
    const stop = observer.subscribe((r) => {
      if (r.data) seen.push(r.data.items.length);
    });
    await tick(10);
    // Painted from the device; the network is still pending.
    expect(queryClient.getQueryData<{ revision: number }>(key)?.revision).toBe(6);
    expect(readFreshness(key)?.source).toBe('persisted');
    expect(calls).toBe(1);
    release();
    await tick(10);
    expect(queryClient.getQueryData<{ revision: number }>(key)?.revision).toBe(8);
    expect(readFreshness(key)?.source).toBe('server');
    expect(seen.length).toBeGreaterThan(0);
    stop();
  });

  it('a miss goes straight to the network and persists the answer', async () => {
    const { store, cache, queryClient } = await setup();
    const key = ['biz', 'b1', 'orders', 'kds', 'all'] as const;
    const raw = await queryClient.fetchQuery(
      persistentQuery({ queryKey: key, queryFn: async () => [wireOrder] }, { cache, queryClient }),
    );
    expect(kdsOrdersSelect(raw).map((o) => o.id)).toEqual(['o1']);
    const stored = JSON.stringify(await persistedValue(store, key));
    expect(stored).not.toContain('Asha');
    // The parsed view copies the guest name; only the raw DTO is ever written.
    expect(kdsOrdersSelect(JSON.parse(stored))[0]?.customerName ?? null).toBeNull();
  });

  it('the till tables key stores no reservations, QR token or session PIN', async () => {
    const { store, cache, queryClient } = await setup();
    const key = posKeys.tables('b1');
    await queryClient.fetchQuery(
      persistentQuery(
        {
          queryKey: key,
          queryFn: async () => [
            {
              id: 't1',
              tableNumber: '4',
              displayName: 'Window 4',
              status: 'occupied',
              capacity: 4,
              qrToken: 'qr_secret_token',
              qrCode: { url: '?t=qr_secret_token' },
              reservations: [{ customerName: 'Asha Rao', customerPhone: '+919812345678' }],
              currentSession: {
                orderId: 'o1',
                orderNumber: 'A-1',
                currentTotal: 640,
                qrPin: '4821',
              },
            },
          ],
        },
        { cache, queryClient },
      ),
    );
    const stored = JSON.stringify(await persistedValue(store, key));
    expect(stored).not.toMatch(/qr_secret_token|Asha|\+91981|4821|reservations/);
    expect(stored).toContain('"currentTotal":640');
  });

  it('errors are never written', async () => {
    const { store, cache, queryClient } = await setup();
    const key = posKeys.tables('b1');
    await expect(
      queryClient.fetchQuery(
        persistentQuery(
          {
            queryKey: key,
            queryFn: async () => {
              throw new Error('boom');
            },
          },
          { cache, queryClient },
        ),
      ),
    ).rejects.toThrow();
    await tick(10);
    expect((await store.usage({ userId: 'u1' })).entries).toBe(0);
  });

  it('every class-A projection is JSON-safe (no bigint, no Map)', () => {
    for (const [projection, raw] of [
      ['menuForRole', wireMenu],
      ['orderNoPii', { orders: [wireOrder] }],
      [
        'tableNoGuests',
        [
          {
            id: 't1',
            reservations: [{ guestName: 'X', phone: '9' }],
            currentSession: { total: 100 },
          },
        ],
      ],
    ] as const) {
      const out = projectForPersist(projection, raw, 'staff');
      expect(JSON.parse(JSON.stringify(out))).toEqual(out);
      expect(JSON.stringify(out)).not.toContain('reservations');
    }
  });

  it("another tab's write is adopted without the network (menu), never for stripped families", async () => {
    const { cache, queryClient } = await setup();
    const key = posKeys.menu('b1');
    let calls = 0;
    const def = persistentQuery(
      { queryKey: key, queryFn: async () => (calls++, { ...wireMenu, revision: 1 }) },
      { cache, queryClient },
    );
    const observer = new QueryObserver(queryClient, { ...def, staleTime: Infinity });
    const stop = observer.subscribe(() => {});
    await tick(10);
    await cache.write('b1', JSON.stringify(key), { ...wireMenu, revision: 9 }, 60_000);
    expect(await adoptPersisted(cache, queryClient, 'b1', JSON.stringify(key))).toBe(true);
    expect(queryClient.getQueryData<{ revision: number }>(key)?.revision).toBe(9);
    expect(calls).toBe(1);
    stop();
  });
});

describe('persistentQuery: RX-18 unchanged answers are not re-written', () => {
  it('the same object back skips the write while the last one is recent; a new object writes', async () => {
    const store = createMemoryAdapter();
    let now = 1_000_000;
    const cache = new ReadCache({ store, buster: 'v1', now: () => now });
    await cache.setUser('u1');
    cache.openGate('b1', 'staff');
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = posKeys.menu('b1');
    let answer: unknown = { ...wireMenu };
    const def = persistentQuery(
      // Like fetchPosMenuRawSince after an empty delta: the held object itself.
      { queryKey: key, queryFn: async () => answer },
      { cache, queryClient },
    );
    const writes = () => cache.metrics.writes;
    await queryClient.fetchQuery(def);
    await tick(10);
    expect(writes()).toBe(1);
    answer = queryClient.getQueryData(key);
    await queryClient.refetchQueries({ queryKey: key });
    await tick(10);
    expect(writes()).toBe(1);
    // Past the window the unchanged copy is written again (its age stays fresh).
    now += UNCHANGED_REWRITE_MS + 1;
    await queryClient.refetchQueries({ queryKey: key });
    await tick(10);
    expect(writes()).toBe(2);
    // A changed menu is written at once.
    answer = { ...wireMenu, revision: 8 };
    await queryClient.refetchQueries({ queryKey: key });
    await tick(10);
    expect(writes()).toBe(3);
    expect(((await persistedValue(store, key)) as { revision: number }).revision).toBe(8);
  });
});
