// NAT-12 (offline-write-brief §11) against a REAL running API on the
// throwaway test database (pos_test), never the dev DB. Opt-in: skipped
// unless OUTBOX_E2E_API is set (same variables as offline-outbox.e2e-spec.ts):
//
//   OUTBOX_E2E_API=http://localhost:3104 OUTBOX_E2E_ORIGIN=http://localhost:5205 \
//   OUTBOX_E2E_DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/android-drain.e2e-spec.ts
//
// On Android two senders share one outbox: the JS replayer in the WebView and
// the WorkManager drain (its Kotlin twin, `OutboxDrainer`). This proves, on
// Postgres with real concurrency, what the device relies on:
// 1. With the shared lock (the plugin's lease), both draining at once send
//    every command exactly once, in seq order: the chain stays whole.
// 2. Without it (a lease that expired mid-flight), the same stored bytes go
//    out twice at the same time: the server still applies each command once
//    (sync_commands primary key, payment idempotency): no order, line, KOT or
//    payment is lost or duplicated.
// 3. A large order (a canonical command well over 4 KB, which the Android
//    and Windows signers used to refuse) is captured, signed and applied.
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
import {
  createReplayer,
  type ReplayerLock,
  type SyncTransport,
} from '../../../packages/client-core/src/outbox/replayer';
import { createOutboxStore } from '../../../packages/client-core/src/outbox/store';
import { createSyncTransport } from '../../../packages/client-core/src/outbox/transport';
import { nodeBridge } from '../../../packages/client-core/test/node-bridge';

const API = process.env.OUTBOX_E2E_API;
const ORIGIN = process.env.OUTBOX_E2E_ORIGIN ?? 'http://localhost:5205';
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
    if (r.status === 429 && attempt < 6) {
      await new Promise((res) => setTimeout(res, 15_000));
      continue;
    }
    return r;
  }
}

/** The plugin's `DrainLock`: a lease with one holder. */
function leaseLock(): { as(owner: string): ReplayerLock; busy: number } {
  let holder: string | null = null;
  let until = 0;
  const state = {
    busy: 0,
    as(owner: string): ReplayerLock {
      return {
        async acquire() {
          const now = Date.now();
          if (holder && holder !== owner && until > now) {
            state.busy += 1;
            return false;
          }
          holder = owner;
          until = now + 120_000;
          return true;
        },
        async release() {
          if (holder === owner) holder = null;
        },
      };
    },
  };
  return state;
}

interface Wire {
  /** Sends per command id (a 429 or a lost answer is sent again: fine). */
  sent: Map<string, number>;
  /** A command that went out while another request still carried it. */
  overlaps: number;
  statuses: Map<number, number>;
}

function wire(): Wire {
  return { sent: new Map(), overlaps: 0, statuses: new Map() };
}

/** Count what goes over the wire, and whether one command is ever in flight twice. */
function counting(
  inner: SyncTransport,
  w: Wire,
  inFlight: Set<string>,
): SyncTransport {
  return {
    async send(biz, body) {
      const ids = (
        JSON.parse(body) as { commands: { id: string }[] }
      ).commands.map((c) => c.id);
      for (const id of ids) {
        w.sent.set(id, (w.sent.get(id) ?? 0) + 1);
        if (inFlight.has(id)) w.overlaps += 1;
        inFlight.add(id);
      }
      try {
        const res = await inner.send(biz, body);
        w.statuses.set(res.status, (w.statuses.get(res.status) ?? 0) + 1);
        return res;
      } finally {
        for (const id of ids) inFlight.delete(id);
      }
    },
  };
}

run(
  'NAT-12: two senders on one Android outbox → real sync endpoint (pos_test)',
  () => {
    let prisma: PrismaClient;

    beforeAll(() => {
      prisma = new PrismaClient({
        adapter: new PrismaPg({ connectionString: DB_URL }),
      });
    });
    afterAll(async () => {
      await prisma?.$disconnect();
    });

    it('with the shared lock every command goes out once; without it, duplicates are absorbed', async () => {
      const [{ db }] = await prisma.$queryRawUnsafe<{ db: string }[]>(
        'select current_database() as db',
      );
      expect(db).toBe('pos_test');

      // ── Owner, restaurant, menu ───────────────────────────────────────
      const email = `qa.e2e+nat12-${Date.now()}@example.test`;
      expect(
        (
          await authPost('/sign-up/email', {
            name: 'QA Nat12',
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
      expect(
        (await authPost('/email-otp/verify-email', { email, otp })).ok,
      ).toBe(true);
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
        name: 'QA Android Drain',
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
      for (const [name, price] of [
        ['Masala dosa', 120],
        ['Filter coffee', 50],
      ] as const) {
        await owner('POST', `${base}/menu/items`, {
          name,
          price,
          categoryId: cat,
        });
      }

      // ── Pair an Android counter, sign in on it, PIN, grant ────────────
      const tokens = memorySessionTokenStore();
      const keys = memoryDeviceKeyStore();
      const deviceIds = memoryDeviceIdStore();
      const transport = createBearerTransport({
        tokens,
        keys,
        deviceIds,
        platform: 'android',
        deviceName: 'QA tablet',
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
        {
          mode: 'counter',
          name: 'Tablet 1',
        },
      );
      const proof = await transport.pairingProof(code);
      const reg = await device.api.POST('/api/v1/devices/register', {
        body: { ...proof!, platform: 'android', name: 'Tablet 1' },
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
      const pin = await device.api.PUT(
        '/api/v1/devices/{deviceId}/pin-users/me',
        {
          params: { path: { deviceId } },
        },
      );
      expect(pin.response.status).toBeLessThan(300);
      const grantRes = await device.api.POST(
        '/api/v1/devices/{deviceId}/offline-grant',
        {
          params: { path: { deviceId } },
          body: {},
        },
      );
      expect(grantRes.response.status).toBeLessThan(300);
      const grantId = (grantRes.data as Json).grantId as string;
      const me = await prisma.user.findFirstOrThrow({
        where: { email },
        select: { id: true },
      });
      const devRow = await prisma.device.findUniqueOrThrow({
        where: { id: deviceId },
        select: { keyAlgorithm: true },
      });
      expect(devRow.keyAlgorithm).toBe('p256');

      const menuRes = await device.api.GET(
        '/api/v1/business/{businessId}/menu',
        {
          params: { path: { businessId } },
        },
      );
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

      // One device store, shared by both senders (the app's SQLCipher file).
      const shared: { db: DatabaseSync | null } = { db: null };
      const key = (await keys.load())!;
      const store = createOutboxStore(nodeBridge(':memory:', shared), deviceId);
      const outbox = createOutbox({
        store,
        businessId,
        deviceId,
        deviceKey: key,
        context: () => ctx,
      });
      const by = { actorUserId: me.id, grantId };
      const orderIds: string[] = [];
      const paymentIds: string[] = [];
      let biggest = 0;
      const captureService = async (n: number, wide = false) => {
        for (let i = 0; i < n; i++) {
          const lines = wide
            ? Array.from({ length: 40 }, (_, k) => ({
                menuItemId: k % 2 ? dosa.id : coffee.id,
                quantity: 1 + (k % 3),
              }))
            : [{ menuItemId: dosa.id, quantity: 1 + (i % 2) }];
          const o = await outbox.capture({
            kind: 'order.create',
            payload: { orderType: 'takeaway', items: lines },
            ...by,
          });
          orderIds.push(o.orderId!);
          await outbox.capture({
            kind: 'order.kot',
            payload: { orderId: o.orderId! },
            ...by,
          });
          const local = await outbox.order(o.orderId!);
          const total = local!.order.pricing.total;
          const pay = await outbox.capture({
            kind: 'payment.record',
            payload: {
              orderId: o.orderId!,
              amount: total,
              method: 'cash',
              cashReceived: total,
            },
            ...by,
          });
          paymentIds.push(pay.paymentId!);
        }
        for (const r of await store.unfinished(businessId, 500)) {
          biggest = Math.max(biggest, r.canonical.length);
        }
      };

      const sync = createSyncTransport(device);

      // ── 1. With the lock: JS replayer and "worker" drain at once ──────
      await captureService(15);
      await captureService(1, true);
      expect(biggest).toBeGreaterThan(4096);
      const lock = leaseLock();
      const w1 = wire();
      const flying1 = new Set<string>();
      const mk = (owner: string) =>
        createReplayer({
          store,
          outbox,
          transport: counting(sync, w1, flying1),
          maxBatch: 7,
          lock: lock.as(owner),
        });
      const js = mk('js:page');
      const worker = mk('worker');
      // Each side keeps passing until nothing is left (a busy answer waits).
      const drainAll = async (r: ReturnType<typeof mk>) => {
        for (
          let i = 0;
          i < 200 && (await store.unfinished(businessId, 1)).length > 0;
          i++
        ) {
          await r.kick();
          await new Promise((res) => setTimeout(res, 5));
        }
      };
      await Promise.all([drainAll(js), drainAll(worker)]);
      js.dispose();
      worker.dispose();
      expect(await store.unfinished(businessId, 500)).toHaveLength(0);
      expect(w1.sent.size).toBe(48);
      // Never in flight from both; every command answered once (attempts = 1).
      expect(w1.overlaps).toBe(0);
      for (const id of w1.sent.keys()) {
        expect((await store.get(businessId, id))!.attempts).toBe(1);
      }
      const chain1 = await prisma.deviceSyncState.findFirstOrThrow({
        where: { deviceId },
      });
      expect(Number(chain1.lastSeq)).toBe(48);
      expect(chain1.chainBrokenAt).toBeNull();
      process.stdout.write(
        `nat12 e2e: locked drain, ${w1.sent.size} commands, ${lock.busy} busy answers, HTTP ${JSON.stringify([...w1.statuses])}, biggest command ${biggest} chars\n`,
      );

      // ── 2. Without the lock: the same bytes, twice, concurrently ──────
      await captureService(10);
      const w2 = wire();
      const flying2 = new Set<string>();
      const raw = (n: number) =>
        createReplayer({
          store,
          outbox,
          transport: counting(sync, w2, flying2),
          maxBatch: 5 + n,
        });
      const a = raw(0);
      const b = raw(0);
      // Both read the same unfinished rows and send them at the same moment.
      await Promise.all([a.kick(), b.kick()]);
      await Promise.all([a.drain(), b.drain()]);
      // Whatever is left (a 429 from the per-device bucket backs a sender off).
      for (
        let i = 0;
        i < 60 && (await store.unfinished(businessId, 1)).length > 0;
        i++
      ) {
        await new Promise((res) => setTimeout(res, 300));
        a.resume();
        await a.drain();
      }
      a.dispose();
      b.dispose();
      expect(await store.unfinished(businessId, 500)).toHaveLength(0);
      const resent = [...w2.sent.values()].filter((n) => n > 1).length;
      expect(w2.overlaps).toBeGreaterThan(0); // the race really happened

      // ── The server: nothing lost, nothing twice ───────────────────────
      const rows = await prisma.syncCommand.findMany({
        where: { restaurantId: businessId },
      });
      expect(rows).toHaveLength(78);
      expect(new Set(rows.map((r) => r.commandId)).size).toBe(78);
      expect(rows.filter((r) => r.outcome === 'rejected')).toEqual([]);
      const orders = await prisma.order.findMany({
        where: { restaurantId: businessId },
        select: { id: true, items: true, auditTrail: true },
      });
      expect(orders.map((o) => o.id).sort()).toEqual([...orderIds].sort());
      for (const o of orders) {
        expect((o.items as Json[]).every((i) => !!i.kotPrintedAt)).toBe(true);
        const kots = ((o.auditTrail as Json[]) ?? []).filter((e) =>
          String(e.action).startsWith('order.kot_'),
        );
        expect(kots).toHaveLength(1);
      }
      const wide = orders.find((o) => (o.items as Json[]).length === 40);
      expect(wide).toBeDefined();
      const payments = await prisma.payment.findMany({
        where: { restaurantId: businessId },
        select: { id: true },
      });
      expect(payments.map((p) => p.id).sort()).toEqual([...paymentIds].sort());
      process.stdout.write(
        `nat12 e2e: unlocked race, ${w2.overlaps} commands in flight twice at once, ${resent} sent more than once, server rows ${rows.length}, orders ${orders.length}, payments ${payments.length}\n`,
      );
      shared.db?.close();
    }, 300_000);
  },
);
