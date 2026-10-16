// LAN-01 end to end: a till command → the REAL Rust hub → the REAL API, and
// the resulting KDS event relayed back over the LAN by the hub. Runs against
// a running API on the throwaway test database (pos_test), never the dev DB.
// Opt-in: skipped unless LAN_E2E_API is set.
//
//   LAN_E2E_API=http://localhost:3917 LAN_E2E_ORIGIN=http://localhost:5917 \
//   LAN_E2E_DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/lan-hub.e2e-spec.ts
//
// Needs a Rust toolchain (it runs the desktop crate's ignored
// `hub::it_real::real_api_end_to_end` test; on Windows put Strawberry Perl
// first on PATH for the SQLCipher build) and an API with MAIL_DELIVERY=off
// and FRONTEND_URL / NATIVE_APP_ORIGINS including LAN_E2E_ORIGIN.
//
// 1. An owner signs up, creates a restaurant and a menu; a hub PC and a till
//    are paired with deterministic P-256 keys (the Rust test signs with the
//    same ones), the owner makes the PC the hub and signs in on both.
// 2. The till reads `devices/keys` (the hub flag, shared devices only) and
//    captures an `order.create` into the client-core outbox, signed with its
//    key, under its offline grant.
// 3. The Rust hub starts against the real API (trust from devices/keys, its
//    own /orders socket), a KDS follows it over the pinned WebSocket, the till
//    hands it the batch, the hub relays it with `via`, and the order's
//    `order:created` comes back to the KDS through the hub.
// 4. The till then sends the same batch directly: `replayed`, one order.
import { execFileSync } from 'node:child_process';
import {
  createECDH,
  createPrivateKey,
  createPublicKey,
  sign as nodeSign,
} from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import type { DatabaseSync } from 'node:sqlite';
import { createStaffClient } from '../../../packages/client-core/src/http/clients';
import { createBearerTransport } from '../../../packages/client-core/src/native/bearer-transport';
import {
  memoryDeviceIdStore,
  memorySessionTokenStore,
  type DeviceKey,
  type DeviceKeyStore,
} from '../../../packages/client-core/src/native/stores';
import { createOutbox } from '../../../packages/client-core/src/outbox/outbox';
import { createOutboxStore } from '../../../packages/client-core/src/outbox/store';
import { createSyncTransport } from '../../../packages/client-core/src/outbox/transport';
import { nodeBridge } from '../../../packages/client-core/test/node-bridge';
import { verifySyncReceipt, type OfflineGrantPublicKey } from '@ocopus/domain';

const API = process.env.LAN_E2E_API;
const ORIGIN = process.env.LAN_E2E_ORIGIN ?? 'http://localhost:5917';
const DB_URL = process.env.LAN_E2E_DATABASE_URL ?? '';
const PASSWORD = 'qa-e2e-pass-2026';
const run = API && /\/pos_test(\?|$)/.test(DB_URL) ? describe : describe.skip;
/** The Rust test's `TestSigner` seeds (`it_real.rs`). */
const HUB_SEED = 21;
const TILL_SEED = 22;

type Json = Record<string, any>;

/** The same P-256 key as the Rust `TestSigner::new(_, seed)`: d = [0x11, seed × 31]. */
function seedKey(seed: number): DeviceKey {
  const d = Buffer.alloc(32, seed);
  d[0] = 0x11;
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(d);
  const pub = ecdh.getPublicKey();
  const priv = createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      d: d.toString('base64url'),
      x: pub.subarray(1, 33).toString('base64url'),
      y: pub.subarray(33).toString('base64url'),
    },
    format: 'jwk',
  });
  const publicKey = createPublicKey(priv)
    .export({ type: 'spki', format: 'der' })
    .toString('base64');
  return {
    algorithm: 'p256',
    publicKey,
    sign: async (payload) =>
      nodeSign('sha256', Buffer.from(payload, 'utf8'), {
        key: priv,
        dsaEncoding: 'ieee-p1363',
      }).toString('base64url'),
  };
}

const fixedKeys = (key: DeviceKey): DeviceKeyStore => ({
  load: async () => key,
  create: async () => key,
  clear: async () => undefined,
});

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

run(
  'LAN hub: till → Rust hub → real API, KDS event back via the hub (pos_test)',
  () => {
    let prisma: PrismaClient;
    let dir: string;

    beforeAll(() => {
      prisma = new PrismaClient({
        adapter: new PrismaPg({ connectionString: DB_URL }),
      });
      dir = mkdtempSync(join(tmpdir(), 'lan01-e2e-'));
    });
    afterAll(async () => {
      await prisma?.$disconnect();
      rmSync(dir, { recursive: true, force: true });
    });

    it(
      'relays the till’s command with via, applies it once, and relays the order to the KDS',
      async () => {
        const [{ db }] = await prisma.$queryRawUnsafe<{ db: string }[]>(
          'select current_database() as db',
        );
        expect(db).toBe('pos_test');

        // ── 1. Owner, restaurant, menu ──────────────────────────────────────
        const email = `qa.e2e+lan01-${Date.now()}@example.test`;
        expect(
          (
            await authPost('/sign-up/email', {
              name: 'QA Lan01',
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
          name: 'QA LAN Hub',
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

        // ── Pair the hub PC and the till, make the PC the hub, sign in on both ──
        const withOrigin: typeof fetch = (input, init) => {
          const req = new Request(input as RequestInfo, init);
          const headers = new Headers(req.headers);
          headers.set('origin', ORIGIN);
          return fetch(new Request(req, { headers }));
        };
        const pairDevice = async (seed: number, name: string, mode: string) => {
          const tokens = memorySessionTokenStore();
          const transport = createBearerTransport({
            tokens,
            keys: fixedKeys(seedKey(seed)),
            deviceIds: memoryDeviceIdStore(),
            platform: 'windows',
            deviceName: name,
          });
          const wrapped = transport.wrap(withOrigin);
          const client = createStaffClient({
            baseUrl: API!,
            fetch: (r) => wrapped(r),
          });
          const { code } = await owner<{ code: string }>(
            'POST',
            `${base}/devices/pair`,
            { mode, name },
          );
          const proof = await transport.pairingProof(code);
          const reg = await client.api.POST('/api/v1/devices/register', {
            body: { ...proof!, platform: 'windows', name },
          });
          expect(reg.response.status).toBeLessThan(300);
          const deviceId: string =
            (reg.data as Json).device?.id ?? (reg.data as Json).id;
          await transport.adoptPairedDevice(deviceId);
          const devSignIn = await wrapped(
            new Request(`${API}/api/auth/sign-in/email`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ email, password: PASSWORD }),
            }),
          );
          expect(devSignIn.ok).toBe(true);
          return { deviceId, client, tokens };
        };
        const hub = await pairDevice(HUB_SEED, 'Hub PC', 'kitchen');
        const till = await pairDevice(TILL_SEED, 'Counter 1', 'counter');

        const designated = await owner<Json>(
          'POST',
          `${base}/devices/${hub.deviceId}/hub`,
        );
        expect(designated.isHub).toBe(true);

        // The till's view of the outlet trust list.
        const keysRes = await till.client.api.GET(
          '/api/v1/business/{businessId}/devices/keys',
          {
            params: { path: { businessId } },
          },
        );
        const keys = keysRes.data as Json;
        expect(keys.hubDeviceId).toBe(hub.deviceId);
        expect(keys.devices.map((d: Json) => d.id).sort()).toEqual(
          [hub.deviceId, till.deviceId].sort(),
        );
        expect(
          keys.devices.find((d: Json) => d.id === hub.deviceId).publicKey,
        ).toBe(seedKey(HUB_SEED).publicKey);

        // ── 2. The till captures a sale into its outbox ──────────────────────
        const pin = await till.client.api.PUT(
          '/api/v1/devices/{deviceId}/pin-users/me',
          {
            params: { path: { deviceId: till.deviceId } },
          },
        );
        expect(pin.response.status).toBeLessThan(300);
        const grantRes = await till.client.api.POST(
          '/api/v1/devices/{deviceId}/offline-grant',
          {
            params: { path: { deviceId: till.deviceId } },
            body: {},
          },
        );
        expect(grantRes.response.status).toBeLessThan(300);
        const grantId = (grantRes.data as Json).grantId as string;
        const me = await prisma.user.findFirstOrThrow({
          where: { email },
          select: { id: true },
        });
        const menuRes = await till.client.api.GET(
          '/api/v1/business/{businessId}/menu',
          {
            params: { path: { businessId } },
          },
        );
        const menu = menuRes.data as Json;
        const items = (menu.items ?? []) as Json[];
        const dosa = items.find((i) => i.name === 'Masala dosa')!;
        const shared: { db: DatabaseSync | null } = { db: null };
        const store = createOutboxStore(
          nodeBridge(':memory:', shared),
          till.deviceId,
        );
        const outbox = createOutbox({
          store,
          businessId,
          deviceId: till.deviceId,
          deviceKey: seedKey(TILL_SEED),
          context: () => ({
            menu: {
              revision: Number(menu.revision ?? 0),
              items: items as never,
              categories: menu.categories,
              modifierGroups: menu.modifierGroups,
            },
            tax: { mode: 'flat' as const },
            taxDefaults: { regimeDefaultRate: 0, flatRate: 0 },
          }),
        });
        const order = await outbox.capture({
          kind: 'order.create',
          payload: {
            orderType: 'takeaway',
            items: [{ menuItemId: dosa.id, quantity: 1 }],
          },
          actorUserId: me.id,
          grantId,
        });
        const rows = await store.unfinished(businessId, 10);
        expect(rows).toHaveLength(1);
        // Exactly what the replayer sends: the stored canonical bytes, joined.
        const batch = `{"commands":[${rows.map((r) => r.canonical).join(',')}]}`;
        const batchFile = join(dir, 'batch.json');
        const resultFile = join(dir, 'result.json');
        writeFileSync(batchFile, batch);

        // ── 3. The real Rust hub relays it and the KDS gets the order ────────
        const crate = resolve(__dirname, '../../desktop/src-tauri');
        const placeholder = join(crate, 'target', 'placeholder-dist');
        execFileSync(
          'cargo',
          [
            'test',
            '--lib',
            'hub::it_real::real_api_end_to_end',
            '--',
            '--ignored',
            '--exact',
          ],
          {
            cwd: crate,
            stdio: 'inherit',
            timeout: 15 * 60_000,
            env: {
              ...process.env,
              TAURI_CONFIG: JSON.stringify({
                build: { frontendDist: placeholder.replaceAll('\\', '/') },
              }),
              LAN_E2E_API: API!,
              LAN_E2E_BUSINESS: businessId,
              LAN_E2E_HUB_ID: hub.deviceId,
              LAN_E2E_TILL_ID: till.deviceId,
              LAN_E2E_HUB_TOKEN: (await hub.tokens.get()) ?? '',
              LAN_E2E_BATCH_FILE: batchFile,
              LAN_E2E_RESULT_FILE: resultFile,
            },
          },
        );
        const result = JSON.parse(readFileSync(resultFile, 'utf8')) as Json;
        expect(result.status).toBe(200);
        expect(result.answer.results[0]).toMatchObject({ outcome: 'applied' });
        expect(result.relayedEvent).toBe('order:created');
        expect(result.relayedOrderId).toBe(order.orderId);
        expect(result.replicaOrders).toBeGreaterThanOrEqual(1);
        expect(result.relayedCount).toBe(1);
        // The cloud signed the relayed answer: the till can trust it.
        const grantKeys = (await (
          await fetch(`${API}/api/v1/devices/grant-keys`)
        ).json()) as { keys: OfflineGrantPublicKey[] };
        expect(
          await verifySyncReceipt(result.answer, grantKeys.keys, {
            businessId,
            via: hub.deviceId,
            commandIds: [rows[0].id],
          }),
        ).toBe(true);

        const row = await prisma.syncCommand.findFirstOrThrow({
          where: { restaurantId: businessId, commandId: rows[0].id },
        });
        expect(row.deviceId).toBe(till.deviceId);
        expect(row.viaDeviceId).toBe(hub.deviceId);
        const saved = await prisma.order.findFirstOrThrow({
          where: { id: order.orderId!, restaurantId: businessId },
          select: { offlineDeviceId: true },
        });
        expect(saved.offlineDeviceId).toBe(till.deviceId);

        // ── 4. Sent again directly by the till: applied once ─────────────────
        const direct = await createSyncTransport(till.client).send(
          businessId,
          batch,
        );
        expect(direct.status).toBe(200);
        expect((direct.body as Json).results[0]).toMatchObject({
          outcome: 'replayed',
        });
        expect(
          await prisma.order.count({ where: { restaurantId: businessId } }),
        ).toBe(1);
        expect(
          await prisma.syncCommand.count({
            where: { restaurantId: businessId },
          }),
        ).toBe(1);

        // ── 5. A cash payment racing directly and through the hub (Postgres) ──
        const local = await outbox.order(order.orderId!);
        await outbox.capture({
          kind: 'payment.record',
          payload: {
            orderId: order.orderId!,
            amount: local!.order.pricing.total,
            method: 'cash',
            cashReceived: 500,
          },
          actorUserId: me.id,
          grantId,
        });
        const payRows = (await store.unfinished(businessId, 10)).filter(
          (r) => r.kind === 'payment.record',
        );
        expect(payRows).toHaveLength(1);
        const payBatch = `{"commands":[${payRows[0].canonical}]}`;
        const viaBatch = `{"via":${JSON.stringify(hub.deviceId)},"commands":[${payRows[0].canonical}]}`;
        const [viaAnswer, directAnswer] = await Promise.all([
          createSyncTransport(hub.client).send(businessId, viaBatch),
          createSyncTransport(till.client).send(businessId, payBatch),
        ]);
        const outcomes = [viaAnswer, directAnswer]
          // No drawer is open in this business: the cash is flagged late.
          .map((r) =>
            ((r.body as Json).results[0].outcome as string).replace(
              'applied_with_flags',
              'applied',
            ),
          )
          .sort();
        expect(outcomes).toEqual(['applied', 'replayed']);
        expect(
          await prisma.payment.count({
            where: { orderId: order.orderId!, restaurantId: businessId },
          }),
        ).toBe(1);
        expect(
          await prisma.syncCommand.count({
            where: { restaurantId: businessId, commandId: payRows[0].id },
          }),
        ).toBe(1);

        // The hub's own report reached Settings › Devices.
        const list = await owner<Json>('GET', `${base}/devices`);
        const hubRow = list.devices.find((d: Json) => d.id === hub.deviceId);
        expect(hubRow.isHub).toBe(true);
        expect(hubRow.hubStatus).toMatchObject({ running: true });
      },
      20 * 60_000,
    );
  },
);
