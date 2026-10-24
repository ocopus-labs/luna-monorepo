// OFF-03b against a REAL running API on the throwaway test database
// (pos_test), never the dev DB. Opt-in: skipped unless OUTBOX_E2E_API is set.
//
//   OUTBOX_E2E_API=http://localhost:3102 OUTBOX_E2E_ORIGIN=http://localhost:5202 \
//   OUTBOX_E2E_DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/offline-outbox.e2e-spec.ts
// (OUTBOX_E2E_TRACE=1 prints each step and auth call.)
//
// The API needs FRONTEND_URL and NATIVE_APP_ORIGINS to include the origin,
// and MAIL_DELIVERY=off (sign-up codes are read from the database).
//
// What it proves, through the same client-core code the apps run:
// 1. An owner signs up, creates a restaurant and a menu; a shared counter is
//    paired (device-signed registration with a WebCrypto P-256 key, as the
//    Android Keystore / Windows CNG keys sign), the owner signs in on it
//    (device-bound bearer session), registers a device PIN and receives a
//    signed offline grant.
// 2. An offline session is captured into the outbox on SQLite (the shared
//    named statements): create → round → KOT → cash, signed with the device
//    key and hash-chained.
// 3. The replayer sends it to POST /business/:id/sync/commands; the app is
//    killed after the server applied the first batch but before the answer
//    was stored, restarted from the same database, and drains the rest.
// 4. On the server: one order with the device's ids, both rounds' lines once,
//    one KOT, one cash payment, every command applied once, the chain
//    unbroken; on the device: everything synced, the order number back on
//    the projection.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import type { DatabaseSync } from 'node:sqlite';
import { createStaffClient } from '../../../packages/client-core/src/http/clients';
import { createBearerTransport } from '../../../packages/client-core/src/native/bearer-transport';
import {
  memoryDeviceIdStore,
  memoryDeviceKeyStore,
  memorySessionTokenStore,
} from '../../../packages/client-core/src/native/stores';
import { createOutbox } from '../../../packages/client-core/src/outbox/outbox';
import { createReplayer } from '../../../packages/client-core/src/outbox/replayer';
import { createOutboxStore } from '../../../packages/client-core/src/outbox/store';
import { createSyncTransport } from '../../../packages/client-core/src/outbox/transport';
import { nodeBridge } from '../../../packages/client-core/test/node-bridge';

const API = process.env.OUTBOX_E2E_API;
const ORIGIN = process.env.OUTBOX_E2E_ORIGIN ?? 'http://localhost:5202';
const DB_URL = process.env.OUTBOX_E2E_DATABASE_URL ?? '';
const PASSWORD = 'qa-e2e-pass-2026';
const run = API && /\/pos_test(\?|$)/.test(DB_URL) ? describe : describe.skip;

type Json = Record<string, any>;

async function authPost(path: string, body: unknown): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(`${API}/api/auth${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify(body),
    });
    if (process.env.OUTBOX_E2E_TRACE)
      process.stdout.write(`auth ${path} ${r.status}\n`);
    if (r.status === 429 && attempt < 6) {
      await new Promise((res) => setTimeout(res, 15_000));
      continue;
    }
    return r;
  }
}

run('offline outbox → real sync endpoint (pos_test)', () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: DB_URL }),
    });
  });
  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('a device-signed outbox replays create → round → KOT → cash, survives a kill mid-batch, no duplicates', async () => {
    const [{ db }] = await prisma.$queryRawUnsafe<{ db: string }[]>(
      'select current_database() as db',
    );
    expect(db).toBe('pos_test');

    // ── 1. Owner, restaurant, menu ────────────────────────────────────
    if (process.env.OUTBOX_E2E_TRACE) process.stdout.write(`step 1\n`);
    const email = `qa.e2e+off03b-${Date.now()}@example.test`;
    expect(
      (
        await authPost('/sign-up/email', {
          name: 'QA Off03b',
          email,
          password: PASSWORD,
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await authPost('/email-otp/send-verification-otp', {
          email,
          type: 'email-verification',
        })
      ).ok,
    ).toBe(true);
    let otp = '';
    for (let i = 0; i < 20 && !otp; i++) {
      const rows = await prisma.$queryRawUnsafe<{ value: string }[]>(
        'select value from verification where identifier = $1 order by "createdAt" desc limit 1',
        `email-verification-otp-${email}`,
      );
      otp = rows[0]?.value.split(':')[0] ?? '';
      if (!otp) await new Promise((r) => setTimeout(r, 250));
    }
    expect((await authPost('/email-otp/verify-email', { email, otp })).ok).toBe(
      true,
    );
    const signIn = await authPost('/sign-in/email', {
      email,
      password: PASSWORD,
    });
    const cookie = signIn.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    const owner = async <T = Json>(
      method: string,
      path: string,
      body?: unknown,
    ): Promise<T> => {
      const r = await fetch(`${API}${path}`, {
        method,
        headers: {
          origin: ORIGIN,
          cookie,
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      if (!r.ok)
        throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
      return (await r.json()) as T;
    };
    await owner('POST', '/api/v1/users/consent', {
      consents: [
        { type: 'essential', granted: true },
        { type: 'data_processing', granted: true },
        { type: 'analytics', granted: false },
        { type: 'marketing', granted: false },
      ],
      version: '1.0',
    });
    const created = await owner('POST', '/api/v1/business', {
      name: 'QA Offline Outbox',
      type: 'restaurant',
      address: { country: 'IN', city: 'Bengaluru', state: 'KA' },
      contact: { phone: '+919800000000' },
      settings: { timezone: 'Asia/Kolkata', currency: 'INR' },
    });
    const businessId: string = (created.business ?? created).id;
    const base = `/api/v1/business/${businessId}`;
    const idOf = (r: Json, k: string) => (r[k] ?? r.data ?? r).id as string;
    const cat = idOf(
      await owner('POST', `${base}/menu/categories`, {
        name: 'Mains',
        requiresKitchen: true,
      }),
      'category',
    );
    idOf(
      await owner('POST', `${base}/menu/items`, {
        name: 'Masala dosa',
        price: 120,
        categoryId: cat,
      }),
      'item',
    );
    idOf(
      await owner('POST', `${base}/menu/items`, {
        name: 'Filter coffee',
        price: 50,
        categoryId: cat,
      }),
      'item',
    );

    // ── 2. Pair a shared counter, sign in on it, PIN, grant ───────────
    if (process.env.OUTBOX_E2E_TRACE) process.stdout.write(`step 2\n`);
    const tokens = memorySessionTokenStore();
    const keys = memoryDeviceKeyStore();
    const deviceIds = memoryDeviceIdStore();
    const transport = createBearerTransport({
      tokens,
      keys,
      deviceIds,
      platform: 'windows',
      deviceName: 'QA counter',
    });
    const withOrigin: typeof fetch = (input, init) => {
      const req = new Request(input as RequestInfo, init);
      const headers = new Headers(req.headers);
      headers.set('origin', ORIGIN);
      return fetch(new Request(req, { headers }));
    };
    const deviceFetch = transport.wrap(withOrigin);
    const device = createStaffClient({
      baseUrl: API!,
      fetch: (r) => deviceFetch(r),
    });
    const { code } = await owner<{ code: string }>(
      'POST',
      `${base}/devices/pair`,
      { mode: 'counter', name: 'Counter 1' },
    );
    const proof = await transport.pairingProof(code);
    const reg = await device.api.POST('/api/v1/devices/register', {
      body: { ...proof!, platform: 'windows', name: 'Counter 1' },
    });
    expect(reg.response.status).toBeLessThan(300);
    const deviceId: string =
      (reg.data as Json).device?.id ?? (reg.data as Json).id;
    await transport.adoptPairedDevice(deviceId);
    const devSignIn = await deviceFetch(
      new Request(`${API}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: PASSWORD }),
      }),
    );
    expect(devSignIn.ok).toBe(true);
    expect(await transport.hasSession()).toBe(true);
    const pin = await device.api.PUT(
      '/api/v1/devices/{deviceId}/pin-users/me',
      { params: { path: { deviceId } } },
    );
    expect(pin.response.status).toBeLessThan(300);
    const grantRes = await device.api.POST(
      '/api/v1/devices/{deviceId}/offline-grant',
      { params: { path: { deviceId } }, body: {} },
    );
    expect(grantRes.response.status).toBeLessThan(300);
    const grantId = (grantRes.data as Json).grantId as string;
    const me = await prisma.user.findFirstOrThrow({
      where: { email },
      select: { id: true },
    });

    // The menu the till caches (and its revision, cited by every command).
    const menuRes = await device.api.GET('/api/v1/business/{businessId}/menu', {
      params: { path: { businessId } },
    });
    const menu = menuRes.data as Json;
    const items = (menu.items ?? []) as Json[];
    const dosa = items.find((i) => i.name === 'Masala dosa')!;
    const coffee = items.find((i) => i.name === 'Filter coffee')!;
    const ctx = {
      menu: {
        revision: Number(menu.revision ?? 0),
        items: items as never,
        categories: menu.categories,
        modifierGroups: menu.modifierGroups,
      },
      tax: { mode: 'flat' as const },
      taxDefaults: { regimeDefaultRate: 0, flatRate: 0 },
    };

    // ── 3. Capture an offline session into the outbox ──────────────────
    if (process.env.OUTBOX_E2E_TRACE) process.stdout.write(`step 3\n`);
    const shared: { db: DatabaseSync | null } = { db: null };
    const key = (await keys.load())!;
    const boot = () => {
      const store = createOutboxStore(nodeBridge(':memory:', shared), deviceId);
      const outbox = createOutbox({
        store,
        businessId,
        deviceId,
        deviceKey: key,
        context: () => ctx,
      });
      return { store, outbox };
    };
    let dev = boot();
    const by = { actorUserId: me.id, grantId };
    const order = await dev.outbox.capture({
      kind: 'order.create',
      payload: {
        orderType: 'takeaway',
        items: [{ menuItemId: dosa.id, quantity: 1 }],
      },
      ...by,
    });
    const round = await dev.outbox.capture({
      kind: 'order.addItems',
      payload: {
        orderId: order.orderId!,
        items: [{ menuItemId: coffee.id, quantity: 2 }],
      },
      ...by,
    });
    const kot = await dev.outbox.capture({
      kind: 'order.kot',
      payload: { orderId: order.orderId! },
      ...by,
    });
    const local = await dev.outbox.order(order.orderId!);
    const cash = await dev.outbox.capture({
      kind: 'payment.record',
      payload: {
        orderId: order.orderId!,
        amount: local!.order.pricing.total,
        method: 'cash',
        cashReceived: 500,
      },
      ...by,
    });
    // ORD-3: a counter sale paid as it is rung up: one command carrying its
    // payment, at the server's own bill (its quote), so it settles exactly.
    const quote = await owner<Json>('POST', `${base}/orders/quote`, {
      orderType: 'counter',
      items: [
        {
          menuItemId: coffee.id,
          name: coffee.name,
          quantity: 1,
          basePrice: 50,
        },
      ],
    });
    const saleTotal = Number(quote.pricing?.total ?? quote.total);
    const sale = await dev.outbox.capture({
      kind: 'order.create',
      payload: {
        orderType: 'counter',
        items: [{ menuItemId: coffee.id, quantity: 1 }],
        settle: {
          payments: [{ method: 'cash', amount: saleTotal, cashReceived: 100 }],
        },
      },
      ...by,
    });
    expect(
      (await dev.store.unfinished(businessId, 10)).map((r) => r.seq),
    ).toEqual([1, 2, 3, 4, 5]);

    // ── 4. Replay: killed after the server applied batch 1 ─────────────
    if (process.env.OUTBOX_E2E_TRACE) process.stdout.write(`step 4\n`);
    const sync = createSyncTransport(device);
    const dying = {
      async send(biz: string, body: string) {
        await sync.send(biz, body); // the server applies it…
        throw new Error('app killed before the answer was stored');
      },
    };
    const r1 = createReplayer({
      store: dev.store,
      outbox: dev.outbox,
      transport: dying,
      maxBatch: 2,
    });
    await r1.kick();
    r1.dispose();
    expect(await prisma.syncCommand.count({ where: { businessId } })).toBe(2);
    expect((await dev.store.unfinished(businessId, 10)).length).toBe(5); // the device never heard

    // Restart: new process objects over the same database file.
    dev = boot();
    const r2 = createReplayer({
      store: dev.store,
      outbox: dev.outbox,
      transport: sync,
    });
    await r2.drain();
    const answers = new Map<string, string>();
    for (const id of [
      order.commandId,
      round.commandId,
      kot.commandId,
      cash.commandId,
      sale.commandId,
    ]) {
      const row = await dev.store.get(businessId, id);
      answers.set(id, row!.status);
    }
    r2.dispose();
    expect([...answers.values()]).toEqual([
      'synced',
      'synced',
      'synced',
      'synced',
      'synced',
    ]);

    // ── 5. The server: exactly once ────────────────────────────────────
    if (process.env.OUTBOX_E2E_TRACE) process.stdout.write(`step 5\n`);
    const rows = await prisma.syncCommand.findMany({
      where: { businessId },
      orderBy: { seq: 'asc' },
    });
    expect(
      rows.map((r) => [
        r.seq,
        r.kind,
        r.outcome === 'rejected' ? r.code : 'ok',
      ]),
    ).toEqual([
      [1, 'order.create', 'ok'],
      [2, 'order.addItems', 'ok'],
      [3, 'order.kot', 'ok'],
      [4, 'payment.record', 'ok'],
      [5, 'order.create', 'ok'],
    ]);
    // ORD-3: the counter sale, created + paid + invoiced + closed at once.
    const counterSale = await prisma.order.findFirstOrThrow({
      where: { businessId, id: sale.orderId! },
    });
    expect(counterSale).toMatchObject({
      orderType: 'counter',
      status: 'completed',
      paymentStatus: 'paid',
      idempotencyKey: sale.commandId,
    });
    expect(counterSale.suppliedAt).toBeInstanceOf(Date);
    const salePayments = await prisma.payment.findMany({
      where: { businessId, orderId: sale.orderId! },
    });
    expect(salePayments.map((p) => [p.method, Number(p.amount)])).toEqual([
      ['cash', saleTotal],
    ]);
    const saleRow = rows.find((r) => r.commandId === sale.commandId)!;
    expect(saleRow).toMatchObject({ orderId: sale.orderId, capBucket: 'cash' });
    const orders = await prisma.order.findMany({
      where: { businessId, NOT: { id: sale.orderId! } },
    });
    expect(orders).toHaveLength(1);
    const o = orders[0]!;
    expect(o.id).toBe(order.orderId);
    expect(o.idempotencyKey).toBe(order.commandId);
    const lineIds = (o.items as Json[]).map((i) => i.id).sort();
    expect(lineIds).toEqual([...order.lineIds, ...round.lineIds].sort());
    expect((o.items as Json[]).every((i) => !!i.kotPrintedAt)).toBe(true);
    const payments = await prisma.payment.findMany({
      where: { businessId, orderId: o.id },
    });
    expect(payments).toHaveLength(1);
    expect(payments[0]!.id).toBe(cash.paymentId);
    expect(Number(payments[0]!.amount)).toBeCloseTo(
      local!.order.pricing.total,
      2,
    );
    // The device priced with its cached settings (an estimate): the server's
    // bill stands; the cash settles it or leaves it partial, never twice.
    expect(['paid', 'partial']).toContain(o.paymentStatus);
    process.stdout.write(
      `off03b e2e: device total ${local!.order.pricing.total}, server total ${(o.pricing as Json).total}, status ${o.paymentStatus}, flags ${JSON.stringify(o.offlineFlags)}\n`,
    );
    const chain = await prisma.deviceSyncState.findFirstOrThrow({
      where: { deviceId },
    });
    expect(Number(chain.lastSeq)).toBe(5);
    expect(chain.chainBrokenAt).toBeNull();

    // ── 6. The device: the server number is back on the projection ────
    if (process.env.OUTBOX_E2E_TRACE) process.stdout.write(`step 6\n`);
    const view = await dev.outbox.order(order.orderId!);
    expect(view!.pendingCount).toBe(0);
    expect(view!.order.orderNumber).toBe(o.orderNumber);
    shared.db?.close();
  }, 180_000);
});
