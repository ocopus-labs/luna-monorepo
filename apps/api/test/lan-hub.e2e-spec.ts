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
//
// LAN-02 (the second block, the §12.5 drill slice): two tills and a KDS in
// Node (the client-core outbox and replayer, hub-first transport over the
// hub's pinned TLS, signed LAN requests) and the REAL Rust hub as its own
// process, its cloud behind a TCP proxy that cuts the internet. Online
// orders; cut; the hub takes over after 40 s; orders, rounds, the same void
// from both tills, a transfer, a merge, KDS bumps and a cash payment, all
// held by the hub, with outlet call labels; the hub is killed mid-outage;
// a till runs on its own; the internet comes back (the tills drain directly);
// the hub restarts on its store and drains what it held. 0 lost, 0
// duplicates, the ledger and the kitchen states as captured.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import {
  X509Certificate,
  createECDH,
  createPrivateKey,
  createPublicKey,
  sign as nodeSign,
} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { createServer, connect as netConnect, type Socket } from 'node:net';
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
import {
  createHubFirstTransport,
  createSyncTransport,
} from '../../../packages/client-core/src/outbox/transport';
import { createReplayer } from '../../../packages/client-core/src/outbox/replayer';
import { nodeBridge } from '../../../packages/client-core/test/node-bridge';
import {
  DEVICE_HEADERS,
  deviceSigningPayload,
  verifySyncReceipt,
  type OfflineGrantPublicKey,
} from '@ocopus/domain';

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

// ── LAN-02: the drill slice ───────────────────────────────────────────────

/** Seeds for the LAN-02 devices (the hub's must match `it_real::HUB_SEED`). */
const L2_TILL_A = 41;
const L2_TILL_B = 42;
const L2_KDS = 43;
const L2_HUB_PORT = Number(process.env.LAN_E2E_HUB_PORT ?? 47811);

/** The internet between the hub (and the tills) and the cloud, cuttable. */
function cuttableProxy(target: URL): Promise<{
  origin: string;
  cut(): void;
  restore(): void;
  close(): Promise<void>;
}> {
  let cut = false;
  const open = new Set<Socket>();
  const server = createServer((inbound) => {
    if (cut) {
      inbound.destroy();
      return;
    }
    const out = netConnect(Number(target.port), target.hostname);
    open.add(inbound);
    open.add(out);
    const drop = () => {
      inbound.destroy();
      out.destroy();
      open.delete(inbound);
      open.delete(out);
    };
    inbound.on('error', drop).on('close', drop);
    out.on('error', drop).on('close', drop);
    inbound.pipe(out).pipe(inbound);
  });
  return new Promise((ok) =>
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port;
      ok({
        origin: `http://127.0.0.1:${port}`,
        cut() {
          cut = true;
          for (const sock of open) sock.destroy();
          open.clear();
        },
        restore() {
          cut = false;
        },
        close: () =>
          new Promise<void>((done) => {
            for (const sock of open) sock.destroy();
            server.close(() => done());
          }),
      });
    }),
  );
}

/** A signed LAN request to the hub over TLS, pinned to its registered key. */
function hubRequest(
  hubSpki: Buffer,
  key: DeviceKey,
  deviceId: string,
  method: string,
  path: string,
  body?: string,
  query = '',
  port = L2_HUB_PORT,
): Promise<{ status: number; body: string }> {
  return (async () => {
    const ts = String(Date.now());
    const sig = await key.sign(
      deviceSigningPayload({ deviceId, timestamp: ts, method, path }),
    );
    return new Promise<{ status: number; body: string }>((ok, fail) => {
      const req = httpsRequest(
        {
          host: '127.0.0.1',
          port,
          method,
          path: query ? `${path}?${query}` : path,
          rejectUnauthorized: false,
          minVersion: 'TLSv1.3',
          agent: false,
          headers: {
            [DEVICE_HEADERS.id]: deviceId,
            [DEVICE_HEADERS.timestamp]: ts,
            [DEVICE_HEADERS.signature]: sig,
            ...(body !== undefined && { 'content-type': 'application/json' }),
          },
          timeout: 20_000,
        },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (c: string) => (text += c));
          res.on('end', () => ok({ status: res.statusCode ?? 0, body: text }));
        },
      );
      req.on('socket', (sock) => {
        sock.once('secureConnect', () => {
          // The pin: the certificate must carry the hub's registered key.
          const cert = (
            sock as unknown as { getPeerX509Certificate(): X509Certificate }
          ).getPeerX509Certificate();
          const spki = cert.publicKey.export({ type: 'spki', format: 'der' });
          if (!Buffer.from(spki).equals(hubSpki)) {
            req.destroy(new Error('HUB_UNTRUSTED'));
          }
        });
      });
      req.on('error', fail);
      req.on('timeout', () => req.destroy(new Error('timeout')));
      if (body !== undefined) req.write(body);
      req.end();
    });
  })();
}

/** The desktop crate's unit-test binary (built once; the hub runs from it). */
function hubTestBinary(crate: string, env: NodeJS.ProcessEnv): string {
  const out = execFileSync(
    'cargo',
    ['test', '--lib', '--no-run', '--message-format=json'],
    { cwd: crate, env, timeout: 20 * 60_000, maxBuffer: 256 * 1024 * 1024 },
  ).toString('utf8');
  for (const line of out.split('\n').reverse()) {
    if (!line.includes('"executable"')) continue;
    const msg = JSON.parse(line) as {
      executable?: string | null;
      target?: { name?: string };
      profile?: { test?: boolean };
    };
    if (
      msg.executable &&
      msg.profile?.test &&
      msg.target?.name === 'luna_desktop_lib'
    ) {
      return msg.executable;
    }
  }
  throw new Error('No desktop test binary');
}

run('LAN-02: hub authority and failover drill (pos_test)', () => {
  let prisma: PrismaClient;
  let dir: string;
  let proxy: Awaited<ReturnType<typeof cuttableProxy>> | null = null;
  let hubProc: ChildProcess | null = null;
  /** Replayers keep an hourly stuck-retry timer: disposed after the run. */
  const disposers: Array<() => void> = [];

  beforeAll(() => {
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: DB_URL }),
    });
    dir = mkdtempSync(join(tmpdir(), 'lan02-e2e-'));
  });
  afterAll(async () => {
    for (const d of disposers) d();
    hubProc?.kill();
    await proxy?.close();
    await prisma?.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  });

  it(
    'the kitchen keeps receiving with the internet down: 0 lost, 0 duplicates',
    async () => {
      const [{ db }] = await prisma.$queryRawUnsafe<{ db: string }[]>(
        'select current_database() as db',
      );
      expect(db).toBe('pos_test');

      // ── Owner, restaurant, menu, tables ─────────────────────────────────
      const email = `qa.e2e+lan02-${Date.now()}@example.test`;
      expect(
        (
          await authPost('/sign-up/email', {
            name: 'QA Lan02',
            email,
            password: PASSWORD,
          })
        ).ok,
      ).toBe(true);
      await authPost('/email-otp/send-verification-otp', {
        email,
        type: 'email-verification',
      });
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
        const once = () =>
          fetch(`${API}${path}`, {
            method,
            headers: {
              origin: ORIGIN,
              cookie,
              ...(body !== undefined && { 'content-type': 'application/json' }),
            },
            ...(body !== undefined && { body: JSON.stringify(body) }),
          });
        let r = await once();
        // The per-address limits (one test machine plays a whole outlet).
        for (let i = 0; i < 6 && r.status === 429; i++) {
          const wait = /in (\d+)s/.exec(await r.text())?.[1];
          await new Promise((res) =>
            setTimeout(res, Math.min(65, Number(wait ?? 3) + 1) * 1000),
          );
          r = await once();
        }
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
        name: 'QA LAN-02 Drill',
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
        ['Filter coffee', 40],
        ['Idli', 60],
      ] as const) {
        await owner('POST', `${base}/menu/items`, {
          name,
          price,
          categoryId: cat,
        });
      }
      const tableIds: string[] = [];
      for (const n of ['T1', 'T2', 'T3']) {
        const t = await owner('POST', `${base}/tables`, {
          tableNumber: n,
          displayName: n,
          capacity: 4,
          position: { x: 10 * tableIds.length, y: 10 },
        });
        tableIds.push(idOf(t, 'table'));
      }
      const me = await prisma.user.findFirstOrThrow({
        where: { email },
        select: { id: true },
      });

      // ── The internet the hub and the tills share, cuttable ──────────────
      proxy = await cuttableProxy(new URL(API!));
      let internetDown = false;

      // ── Devices: the hub PC, two tills, a kitchen screen ────────────────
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
        // The tills reach the cloud through the same cuttable internet.
        const client = createStaffClient({
          baseUrl: API!,
          fetch: (r) => {
            if (internetDown)
              return Promise.reject(new TypeError('fetch failed'));
            return wrapped(r);
          },
        });
        const { code } = await owner<{ code: string }>(
          'POST',
          `${base}/devices/pair`,
          {
            mode,
            name,
          },
        );
        const proof = await transport.pairingProof(code);
        // Registration is throttled per address (2/s): pace it.
        let reg = await client.api.POST('/api/v1/devices/register', {
          body: { ...proof!, platform: 'windows', name },
        });
        for (let i = 0; i < 6 && reg.response.status === 429; i++) {
          await new Promise((r) => setTimeout(r, 2_000));
          reg = await client.api.POST('/api/v1/devices/register', {
            body: { ...proof!, platform: 'windows', name },
          });
        }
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
        return { deviceId, client, tokens, key: seedKey(seed) };
      };
      const hub = await pairDevice(HUB_SEED, 'Hub PC', 'counter');
      const tillA = await pairDevice(L2_TILL_A, 'Counter A', 'counter');
      const tillB = await pairDevice(L2_TILL_B, 'Counter B', 'counter');
      const kds = await pairDevice(L2_KDS, 'Kitchen', 'kitchen');
      expect(
        (await owner<Json>('POST', `${base}/devices/${hub.deviceId}/hub`))
          .isHub,
      ).toBe(true);
      const hubSpki = Buffer.from(seedKey(HUB_SEED).publicKey, 'base64');
      const grantKeys = (
        (await (await fetch(`${API}/api/v1/devices/grant-keys`)).json()) as {
          keys: OfflineGrantPublicKey[];
        }
      ).keys;

      // Menu as the tills saved it.
      const menuRes = await tillA.client.api.GET(
        '/api/v1/business/{businessId}/menu',
        {
          params: { path: { businessId } },
        },
      );
      const menu = menuRes.data as Json;
      const items = (menu.items ?? []) as Json[];
      const item = (name: string) =>
        items.find((i) => i.name === name)!.id as string;
      const ctx = () => ({
        menu: {
          revision: Number(menu.revision ?? 0),
          items: items as never,
          categories: menu.categories,
          modifierGroups: menu.modifierGroups,
        },
        tax: { mode: 'flat' as const },
        taxDefaults: { regimeDefaultRate: 0, flatRate: 0 },
      });

      // ── The hub, as its own process ─────────────────────────────────────
      const crate = resolve(__dirname, '../../desktop/src-tauri');
      const placeholder = join(crate, 'target', 'placeholder-dist');
      mkdirSync(placeholder, { recursive: true });
      if (!existsSync(join(placeholder, 'index.html'))) {
        writeFileSync(
          join(placeholder, 'index.html'),
          '<!doctype html><title>test</title>',
        );
      }
      const cargoEnv = {
        ...process.env,
        TAURI_CONFIG: JSON.stringify({
          build: { frontendDist: placeholder.replaceAll('\\', '/') },
        }),
      };
      const exe = hubTestBinary(crate, cargoEnv);
      const statusFile = join(dir, 'hub-status.json');
      const storeDir = join(dir, 'hub-store');
      const hubToken = (await hub.tokens.get()) ?? '';
      const startHub = () => {
        hubProc = spawn(
          exe,
          [
            'hub::it_real::lan02_hub_process',
            '--ignored',
            '--exact',
            '--nocapture',
          ],
          {
            cwd: crate,
            stdio: 'ignore',
            env: {
              ...process.env,
              LAN_E2E_API: proxy!.origin,
              LAN_E2E_BUSINESS: businessId,
              LAN_E2E_HUB_ID: hub.deviceId,
              LAN_E2E_HUB_TOKEN: hubToken,
              LAN_E2E_STORE_DIR: storeDir,
              LAN_E2E_STATUS_FILE: statusFile,
              LAN_E2E_PORT: String(L2_HUB_PORT),
              LAN_E2E_STOP_FILE: join(dir, 'stop'),
            },
          },
        );
      };
      const hubStatus = (): Json | null => {
        try {
          return JSON.parse(readFileSync(statusFile, 'utf8')) as Json;
        } catch {
          return null;
        }
      };
      const until = async (
        what: string,
        ok: () => boolean | Promise<boolean>,
        ms: number,
      ) => {
        const end = Date.now() + ms;
        while (Date.now() < end) {
          if (await ok()) return;
          await new Promise((r) => setTimeout(r, 250));
        }
        throw new Error(`timed out waiting for ${what}`);
      };
      let hubUp = false;
      startHub();
      await until(
        'the hub to start',
        () => hubStatus()?.cloudDownSince === null,
        120_000,
      );
      hubUp = true;
      const authority = () =>
        hubUp ? (hubStatus()?.authority as string | undefined) : undefined;
      const hubAuthority = () =>
        authority() === 'hub' || authority() === 'draining';

      // ── Tills: the client-core outbox + replayer, hub first ─────────────
      const day = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
      }).format(Date.now());
      const makeTill = async (
        dev: Awaited<ReturnType<typeof pairDevice>>,
        code: string,
      ) => {
        const pin = await dev.client.api.PUT(
          '/api/v1/devices/{deviceId}/pin-users/me',
          {
            params: { path: { deviceId: dev.deviceId } },
          },
        );
        expect(pin.response.status).toBeLessThan(300);
        const g = await dev.client.api.POST(
          '/api/v1/devices/{deviceId}/offline-grant',
          {
            params: { path: { deviceId: dev.deviceId } },
            body: {},
          },
        );
        expect(g.response.status).toBeLessThan(300);
        const grantId = (g.data as Json).grantId as string;
        const shared: { db: DatabaseSync | null } = { db: null };
        const store = createOutboxStore(
          nodeBridge(':memory:', shared),
          dev.deviceId,
        );
        const lan = (method: string, path: string, body?: string, query = '') =>
          hubRequest(hubSpki, dev.key, dev.deviceId, method, path, body, query);
        const outbox = createOutbox({
          store,
          businessId,
          deviceId: dev.deviceId,
          deviceKey: dev.key,
          context: ctx,
          refs: () => ({ deviceCode: code, day }),
          hubCallLabel: async (d) => {
            if (!hubAuthority()) return null;
            const r = await lan(
              'POST',
              '/hub/v1/labels',
              JSON.stringify({ day: d }),
            );
            return r.status === 200
              ? ((JSON.parse(r.body) as Json).callLabel as string)
              : null;
          },
        });
        const transport = createHubFirstTransport(
          {
            sender: () =>
              hubUp
                ? (body: string) => lan('POST', '/hub/v1/commands', body)
                : null,
          },
          createSyncTransport(dev.client),
          (bid, answer, ids) =>
            verifySyncReceipt(answer, grantKeys, {
              businessId: bid,
              via: hub.deviceId,
              commandIds: ids,
            }),
        );
        const replayer = createReplayer({
          store,
          outbox,
          transport,
          holdHeld: () => hubUp && hubAuthority(),
        });
        disposers.push(() => replayer.dispose());
        /** Fold the hub's replica into this device's projection (what hubReplica does). */
        const adoptFromHub = async () => {
          const r = await lan('GET', '/hub/v1/state');
          expect(r.status).toBe(200);
          for (const row of (JSON.parse(r.body) as Json).rows as Json[]) {
            if (row.entity === 'order' && row.data)
              await outbox.applyServerOrder(row.data);
          }
        };
        const drain = async () => {
          replayer.setOnline(!internetDown || (hubUp && hubAuthority()));
          await replayer.drain();
        };
        return {
          dev,
          grantId,
          store,
          outbox,
          replayer,
          drain,
          adoptFromHub,
          lan,
        };
      };
      const a = await makeTill(tillA, 'A');
      const b = await makeTill(tillB, 'B');
      const k = await makeTill(kds, 'K');
      const all = [a, b, k];
      const sell = (t: typeof a, input: Record<string, unknown>) =>
        t.outbox.capture({
          ...input,
          actorUserId: me.id,
          grantId: t.grantId,
        } as never);

      // ── 1. Online: an order relayed through the hub ─────────────────────
      const online = await sell(a, {
        kind: 'order.create',
        payload: {
          orderType: 'takeaway',
          items: [{ menuItemId: item('Idli'), quantity: 1 }],
        },
      });
      await a.drain();
      expect((await a.store.unfinished(businessId, 10)).length).toBe(0);

      // ── 2. Cut the internet: the hub takes over after 40 s ──────────────
      const cutAt = Date.now();
      proxy.cut();
      internetDown = true;
      await until(
        'the hub to take over',
        () => hubStatus()?.authority === 'hub',
        90_000,
      );
      const tookOver = Date.now() - cutAt;
      expect(tookOver).toBeGreaterThanOrEqual(40_000 - 1_000);

      // ── 3. Service under the hub ────────────────────────────────────────
      const x = await sell(a, {
        kind: 'order.create',
        payload: {
          orderType: 'dine_in',
          tableId: tableIds[0],
          tableNumber: 'T1',
          items: [
            { menuItemId: item('Masala dosa'), quantity: 2 },
            { menuItemId: item('Filter coffee'), quantity: 1 },
          ],
        },
      });
      const y = await sell(b, {
        kind: 'order.create',
        payload: {
          orderType: 'dine_in',
          tableId: tableIds[1],
          tableNumber: 'T2',
          items: [{ menuItemId: item('Idli'), quantity: 2 }],
        },
      });
      await a.drain();
      await b.drain();
      for (const t of all) await t.adoptFromHub();
      // Till B adds a round to till A's order; both tills void the same line.
      await sell(b, {
        kind: 'order.addItems',
        payload: {
          orderId: x.orderId!,
          items: [{ menuItemId: item('Filter coffee'), quantity: 2 }],
        },
      });
      await b.drain();
      const voidLine = x.lineIds[1]!;
      await sell(a, {
        kind: 'order.voidItem',
        payload: {
          orderId: x.orderId!,
          itemId: voidLine,
          reason: 'customer_changed_mind',
        },
      });
      await sell(b, {
        kind: 'order.voidItem',
        payload: {
          orderId: x.orderId!,
          itemId: voidLine,
          reason: 'customer_changed_mind',
        },
      });
      await a.drain();
      await b.drain();
      // The kitchen bumps the dosa through the hub.
      await k.adoptFromHub();
      await sell(k, {
        kind: 'kds.itemStatus',
        payload: {
          orderId: x.orderId!,
          itemIds: [x.lineIds[0]!],
          status: 'preparing',
        },
      });
      await sell(k, {
        kind: 'kds.itemStatus',
        payload: {
          orderId: x.orderId!,
          itemIds: [x.lineIds[0]!],
          status: 'ready',
        },
      });
      await k.drain();
      // Till B moves its order to T3; till A (a manager) merges it into X; cash on X.
      await sell(b, {
        kind: 'order.transfer',
        payload: {
          orderId: y.orderId!,
          targetTableId: tableIds[2],
          targetTableNumber: 'T3',
          hub: hub.deviceId,
        },
      });
      await b.drain();
      await a.adoptFromHub();
      await sell(a, {
        kind: 'order.merge',
        payload: {
          orderId: x.orderId!,
          sourceOrderId: y.orderId!,
          hub: hub.deviceId,
        },
      });
      await sell(a, {
        kind: 'payment.record',
        payload: {
          orderId: x.orderId!,
          amount: 100,
          method: 'cash',
          cashReceived: 100,
        },
      });
      await a.drain();

      // Everything was held, nothing reached the cloud yet.
      const held = async (t: typeof a) =>
        (await t.store.unfinished(businessId, 100)).filter(
          (r) => r.lastCode === 'HUB_HELD',
        );
      expect((await held(a)).length).toBe(4);
      expect((await held(b)).length).toBe(4);
      expect((await held(k)).length).toBe(2);
      await until(
        'the hub to count what it holds',
        () => hubStatus()?.queued === 10,
        5_000,
      );
      // Outlet call labels from the hub.
      const callLabel = (r: { canonical: string }) =>
        ((JSON.parse(r.canonical) as Json).payload.offline as Json).callLabel;
      const creates = [
        ...(await a.store.unfinished(businessId, 100)),
        ...(await b.store.unfinished(businessId, 100)),
      ]
        .filter((r) => r.kind === 'order.create')
        .map(callLabel)
        .sort();
      expect(creates).toEqual(['H1', 'H2']);

      // The kitchen sees every order from the hub: X with both tills' lines,
      // the void once, the bump, the merge; Y cancelled into X.
      const state = JSON.parse(
        (await k.lan('GET', '/hub/v1/state')).body,
      ) as Json;
      const rows = (state.rows as Json[]).filter((r) => r.entity === 'order');
      const hubX = rows.find((r) => r.entityId === x.orderId)!.data as Json;
      const hubY = rows.find((r) => r.entityId === y.orderId)!.data as Json;
      expect((hubX.items as Json[]).map((i) => i.status)).toEqual([
        'ready',
        'cancelled',
        'pending',
        'pending',
      ]);
      expect(hubY.status).toBe('cancelled');
      expect(hubY.mergedIntoOrderId).toBe(x.orderId);

      // ── 4. The hub dies mid-outage; till A runs on its own ──────────────
      hubProc!.kill();
      hubUp = false;
      await new Promise((r) => setTimeout(r, 500));
      const z = await sell(a, {
        kind: 'order.create',
        payload: {
          orderType: 'takeaway',
          items: [{ menuItemId: item('Idli'), quantity: 1 }],
        },
      });
      const zLabel = callLabel(
        (await a.store.unfinished(businessId, 100)).at(-1)!,
      );
      expect(zLabel).toMatch(/^A\d+$/);
      await a.drain();
      expect(
        await prisma.syncCommand.count({ where: { restaurantId: businessId } }),
      ).toBe(1); // only the online order

      // ── 5. The internet is back: the tills drain directly ───────────────
      proxy.restore();
      internetDown = false;
      for (let round = 0; round < 10; round++) {
        for (const t of all) await t.drain();
        const left = (
          await Promise.all(all.map((t) => t.store.unfinished(businessId, 100)))
        ).flat();
        if (left.length === 0) break;
        await new Promise((r) => setTimeout(r, 1_000));
      }
      for (const t of all)
        expect(await t.store.unfinished(businessId, 100)).toEqual([]);
      for (const t of all) expect(await t.outbox.review()).toEqual([]);

      // ── 6. The hub comes back on its store and drains what it held ──────
      startHub();
      await until(
        'the hub to drain and hand back',
        () => hubStatus()?.authority === 'cloud' && hubStatus()?.queued === 0,
        120_000,
      );
      hubUp = true;

      // ── 0 lost, 0 duplicates, the ledger and the kitchen ────────────────
      const captured = 1 + 4 + 4 + 2 + 1; // online, A, B, KDS, autonomy
      const synced = await prisma.syncCommand.findMany({
        where: { restaurantId: businessId },
        select: { commandId: true, outcome: true },
      });
      expect(synced.length).toBe(captured);
      expect(new Set(synced.map((s) => s.commandId)).size).toBe(captured);
      expect(synced.filter((s) => s.outcome === 'rejected')).toEqual([]);
      const orders = await prisma.order.findMany({
        where: { restaurantId: businessId },
        select: {
          id: true,
          status: true,
          tableId: true,
          items: true,
          mergedIntoOrderId: true,
          callLabel: true,
        },
      });
      expect(orders.map((o) => o.id).sort()).toEqual(
        [online.orderId, x.orderId, y.orderId, z.orderId].sort(),
      );
      const sx = orders.find((o) => o.id === x.orderId)!;
      const sy = orders.find((o) => o.id === y.orderId)!;
      expect(sx.callLabel).toBe('H1');
      expect(sy).toMatchObject({
        status: 'cancelled',
        mergedIntoOrderId: x.orderId,
      });
      const lines = sx.items as unknown as Json[];
      expect(lines.map((l) => [l.id, l.status])).toEqual([
        [x.lineIds[0], 'ready'],
        [voidLine, 'cancelled'],
        [expect.any(String), expect.any(String)],
        [y.lineIds[0], expect.any(String)],
      ]);
      // Y moved to T3 before it was merged (the audit trail says so).
      const ytrail = await prisma.order.findFirstOrThrow({
        where: { id: y.orderId! },
        select: { auditTrail: true },
      });
      expect(
        (ytrail.auditTrail as unknown as Json[]).some(
          (e) => e.action === 'order.transferred',
        ),
      ).toBe(true);
      expect(
        await prisma.payment.count({
          where: { restaurantId: businessId, orderId: x.orderId! },
        }),
      ).toBe(1);
      writeFileSync(join(dir, 'stop'), '');
      await until(
        'the hub to stop',
        () => hubProc!.exitCode !== null,
        15_000,
      ).catch(() => hubProc!.kill());
      hubProc = null;
      // For the report.
      console.log(
        JSON.stringify({
          tookOverMs: tookOver,
          captured,
          orders: orders.length,
        }),
      );
    },
    25 * 60_000,
  );
});

// ── NAT-13: an Android KDS through a hub outage ─────────────────────────
//
// The KDS is the Android plugin's Kotlin (`@ocopus/capacitor-hub`: the trust
// list from the API, the pinned TLS, signed LAN requests, the
// find-connect-follow loop and its link state) running as a JVM process
// (`HubKdsDrillProcess`, Gradle `testDebugUnitTest` in apps/mobile/android;
// needs `pnpm --filter mobile mobile:sync` once and a JDK 21: NAT13_JAVA_HOME
// or Android Studio's JBR). This test plays its WebView: the client-core
// outbox and replayer, hub first through the plugin's `send`, reading the
// replica through its `read`. The till is Node over the hub's pinned TLS,
// the hub the REAL Rust hub process, the cloud a REAL API on pos_test behind
// a cuttable proxy. Run only this block with `-t NAT-13`.
//
// Online order (the KDS hears it through the hub's relay); the internet cut;
// the hub takes over; an order under the hub reaches the KDS from the hub;
// the KDS bumps it twice through the hub (held); the hub dies: the KDS's
// link goes to `searching` ("Kitchen link lost — KOTs print at the till")
// and stops holding; the internet back: the till and the KDS drain directly;
// the hub restarts, drains what it held (replayed) and hands back; the KDS
// reconnects and hears the next order. 0 lost, 0 duplicates.
const N13_TILL = 61;
const N13_KDS = 62;
const N13_HUB_PORT = Number(process.env.NAT13_E2E_HUB_PORT ?? 47812);

run('NAT-13: an Android KDS through a hub outage (pos_test)', () => {
  let prisma: PrismaClient;
  let dir: string;
  let proxy: Awaited<ReturnType<typeof cuttableProxy>> | null = null;
  let hubProc: ChildProcess | null = null;
  let kdsProc: ChildProcess | null = null;
  let kdsPort = 0;
  const disposers: Array<() => void> = [];

  beforeAll(() => {
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: DB_URL }),
    });
    dir = mkdtempSync(join(tmpdir(), 'nat13-e2e-'));
  });
  afterAll(async () => {
    for (const d of disposers) d();
    if (kdsPort) {
      await fetch(`http://127.0.0.1:${kdsPort}/stop`, { method: 'POST' }).catch(
        () => undefined,
      );
    }
    await new Promise((r) => setTimeout(r, 2_000));
    kdsProc?.kill();
    hubProc?.kill();
    await proxy?.close();
    await prisma?.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  });

  it(
    'the Android KDS keeps receiving through the hub, shows the link lost, 0 lost / 0 duplicates',
    async () => {
      const [{ db }] = await prisma.$queryRawUnsafe<{ db: string }[]>(
        'select current_database() as db',
      );
      expect(db).toBe('pos_test');

      // ── Owner, restaurant, menu ─────────────────────────────────────────
      const email = `qa.e2e+nat13-${Date.now()}@example.test`;
      expect(
        (
          await authPost('/sign-up/email', {
            name: 'QA Nat13',
            email,
            password: PASSWORD,
          })
        ).ok,
      ).toBe(true);
      await authPost('/email-otp/send-verification-otp', {
        email,
        type: 'email-verification',
      });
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
        const once = () =>
          fetch(`${API}${path}`, {
            method,
            headers: {
              origin: ORIGIN,
              cookie,
              ...(body !== undefined && { 'content-type': 'application/json' }),
            },
            ...(body !== undefined && { body: JSON.stringify(body) }),
          });
        let r = await once();
        for (let i = 0; i < 6 && r.status === 429; i++) {
          const wait = /in (\d+)s/.exec(await r.text())?.[1];
          await new Promise((res) =>
            setTimeout(res, Math.min(65, Number(wait ?? 3) + 1) * 1000),
          );
          r = await once();
        }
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
        name: 'QA NAT-13 Kitchen',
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
        ['Idli', 60],
      ] as const) {
        await owner('POST', `${base}/menu/items`, {
          name,
          price,
          categoryId: cat,
        });
      }
      const me = await prisma.user.findFirstOrThrow({
        where: { email },
        select: { id: true },
      });

      // ── The internet, cuttable ──────────────────────────────────────────
      proxy = await cuttableProxy(new URL(API!));
      let internetDown = false;
      const withOrigin: typeof fetch = (input, init) => {
        const req = new Request(input as RequestInfo, init);
        const headers = new Headers(req.headers);
        headers.set('origin', ORIGIN);
        return fetch(new Request(req, { headers }));
      };
      const pairDevice = async (
        seed: number,
        name: string,
        mode: string,
        platform: 'windows' | 'android',
      ) => {
        const tokens = memorySessionTokenStore();
        const transport = createBearerTransport({
          tokens,
          keys: fixedKeys(seedKey(seed)),
          deviceIds: memoryDeviceIdStore(),
          platform,
          deviceName: name,
        });
        const wrapped = transport.wrap(withOrigin);
        const client = createStaffClient({
          baseUrl: API!,
          fetch: (r) => {
            if (internetDown)
              return Promise.reject(new TypeError('fetch failed'));
            return wrapped(r);
          },
        });
        const { code } = await owner<{ code: string }>(
          'POST',
          `${base}/devices/pair`,
          { mode, name },
        );
        const proof = await transport.pairingProof(code);
        let reg = await client.api.POST('/api/v1/devices/register', {
          body: { ...proof!, platform, name },
        });
        for (let i = 0; i < 6 && reg.response.status === 429; i++) {
          await new Promise((r) => setTimeout(r, 2_000));
          reg = await client.api.POST('/api/v1/devices/register', {
            body: { ...proof!, platform, name },
          });
        }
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
        return { deviceId, client, tokens, key: seedKey(seed) };
      };
      const hub = await pairDevice(HUB_SEED, 'Hub PC', 'counter', 'windows');
      const till = await pairDevice(N13_TILL, 'Counter', 'counter', 'windows');
      const kds = await pairDevice(
        N13_KDS,
        'Kitchen tablet',
        'kitchen',
        'android',
      );
      expect(
        (await owner<Json>('POST', `${base}/devices/${hub.deviceId}/hub`))
          .isHub,
      ).toBe(true);
      const hubSpki = Buffer.from(seedKey(HUB_SEED).publicKey, 'base64');
      const grantKeys = (
        (await (await fetch(`${API}/api/v1/devices/grant-keys`)).json()) as {
          keys: OfflineGrantPublicKey[];
        }
      ).keys;
      const menuRes = await till.client.api.GET(
        '/api/v1/business/{businessId}/menu',
        { params: { path: { businessId } } },
      );
      const menu = menuRes.data as Json;
      const items = (menu.items ?? []) as Json[];
      const item = (name: string) =>
        items.find((i) => i.name === name)!.id as string;
      const ctx = () => ({
        menu: {
          revision: Number(menu.revision ?? 0),
          items: items as never,
          categories: menu.categories,
          modifierGroups: menu.modifierGroups,
        },
        tax: { mode: 'flat' as const },
        taxDefaults: { regimeDefaultRate: 0, flatRate: 0 },
      });

      // ── The hub, as its own process ─────────────────────────────────────
      const crate = resolve(__dirname, '../../desktop/src-tauri');
      const placeholder = join(crate, 'target', 'placeholder-dist');
      mkdirSync(placeholder, { recursive: true });
      if (!existsSync(join(placeholder, 'index.html'))) {
        writeFileSync(
          join(placeholder, 'index.html'),
          '<!doctype html><title>test</title>',
        );
      }
      const exe = hubTestBinary(crate, {
        ...process.env,
        TAURI_CONFIG: JSON.stringify({
          build: { frontendDist: placeholder.replaceAll('\\', '/') },
        }),
      });
      const statusFile = join(dir, 'hub-status.json');
      const storeDir = join(dir, 'hub-store');
      const hubToken = (await hub.tokens.get()) ?? '';
      const startHub = () => {
        rmSync(statusFile, { force: true });
        hubProc = spawn(
          exe,
          [
            'hub::it_real::lan02_hub_process',
            '--ignored',
            '--exact',
            '--nocapture',
          ],
          {
            cwd: crate,
            stdio: 'ignore',
            env: {
              ...process.env,
              LAN_E2E_API: proxy!.origin,
              LAN_E2E_BUSINESS: businessId,
              LAN_E2E_HUB_ID: hub.deviceId,
              LAN_E2E_HUB_TOKEN: hubToken,
              LAN_E2E_STORE_DIR: storeDir,
              LAN_E2E_STATUS_FILE: statusFile,
              LAN_E2E_PORT: String(N13_HUB_PORT),
              LAN_E2E_STOP_FILE: join(dir, 'stop'),
            },
          },
        );
      };
      const hubStatus = (): Json | null => {
        try {
          return JSON.parse(readFileSync(statusFile, 'utf8')) as Json;
        } catch {
          return null;
        }
      };
      const until = async (
        what: string,
        ok: () => boolean | Promise<boolean>,
        ms: number,
      ) => {
        const end = Date.now() + ms;
        while (Date.now() < end) {
          if (await ok()) return;
          await new Promise((r) => setTimeout(r, 250));
        }
        throw new Error(`timed out waiting for ${what}`);
      };
      let hubUp = false;
      startHub();
      await until(
        'the hub to start',
        () => hubStatus()?.cloudDownSince === null,
        120_000,
      );
      hubUp = true;
      const hubAuthority = () =>
        hubUp &&
        (hubStatus()?.authority === 'hub' ||
          hubStatus()?.authority === 'draining');

      // ── The Android KDS: the plugin's Kotlin in a JVM ───────────────────
      const controlFile = join(dir, 'kds-control.json');
      const drillFile = join(dir, 'kds-drill.json');
      writeFileSync(
        drillFile,
        JSON.stringify({
          apiBase: proxy.origin,
          token: (await kds.tokens.get()) ?? '',
          businessId,
          deviceId: kds.deviceId,
          seed: N13_KDS,
          hubAddress: `127.0.0.1:${N13_HUB_PORT}`,
          controlFile,
          maxMs: 25 * 60_000,
        }),
      );
      const android = resolve(__dirname, '../../mobile/android');
      const javaHome =
        process.env.NAT13_JAVA_HOME ??
        'C:\\Program Files\\Android\\Android Studio\\jbr';
      kdsProc = spawn(
        'cmd.exe',
        [
          '/d',
          '/c',
          join(android, 'gradlew.bat'),
          ':ocopus-capacitor-hub:testDebugUnitTest',
          '--tests',
          'com.ocopuslabs.capacitor.hub.HubKdsDrillProcess',
          '--no-daemon',
          '--console=plain',
        ],
        {
          cwd: android,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            ...process.env,
            JAVA_HOME: javaHome,
            NAT13_DRILL_FILE: drillFile,
          },
        },
      );
      let gradleOut = '';
      kdsProc.stdout?.on('data', (c: Buffer) => (gradleOut += c.toString()));
      kdsProc.stderr?.on('data', (c: Buffer) => (gradleOut += c.toString()));
      let gradleExit: number | null = null;
      kdsProc.on('exit', (code) => (gradleExit = code ?? -1));
      await until(
        'the Android KDS process to start',
        () => {
          if (gradleExit !== null && !existsSync(controlFile)) {
            throw new Error(`Gradle exited (${gradleExit})`);
          }
          return existsSync(controlFile);
        },
        10 * 60_000,
      ).catch((e: Error) => {
        throw new Error(`${e.message}\n${gradleOut.slice(-4000)}`);
      });
      kdsPort = (JSON.parse(readFileSync(controlFile, 'utf8')) as Json)
        .port as number;
      const ctl = async (path: string, body?: string): Promise<Json> => {
        const r = await fetch(`http://127.0.0.1:${kdsPort}${path}`, {
          method: body === undefined ? 'GET' : 'POST',
          ...(body !== undefined && { body }),
        });
        return { httpStatus: r.status, ...((await r.json()) as Json) };
      };
      const kdsStatus = () => ctl('/status');
      const kdsEvents = async (): Promise<Json[]> =>
        (
          (await (
            await fetch(`http://127.0.0.1:${kdsPort}/events?from=0`)
          ).json()) as string[]
        ).map((t) => JSON.parse(t) as Json);
      await until(
        'the KDS to connect to the hub (pinned TLS, signed)',
        async () => (await kdsStatus()).state === 'connected',
        60_000,
      );

      // ── The till (Node) and the KDS's page (Node, over the plugin) ──────
      const day = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
      }).format(Date.now());
      const makeOutbox = async (
        dev: Awaited<ReturnType<typeof pairDevice>>,
        code: string,
        sender: () =>
          ((body: string) => Promise<{ status: number; body: string }>) | null,
        holdHeld: () => boolean | Promise<boolean>,
        hubCallLabel?: (d: string) => Promise<string | null>,
      ) => {
        expect(
          (
            await dev.client.api.PUT(
              '/api/v1/devices/{deviceId}/pin-users/me',
              {
                params: { path: { deviceId: dev.deviceId } },
              },
            )
          ).response.status,
        ).toBeLessThan(300);
        const g = await dev.client.api.POST(
          '/api/v1/devices/{deviceId}/offline-grant',
          { params: { path: { deviceId: dev.deviceId } }, body: {} },
        );
        expect(g.response.status).toBeLessThan(300);
        const grantId = (g.data as Json).grantId as string;
        const shared: { db: DatabaseSync | null } = { db: null };
        const store = createOutboxStore(
          nodeBridge(':memory:', shared),
          dev.deviceId,
        );
        const outbox = createOutbox({
          store,
          businessId,
          deviceId: dev.deviceId,
          deviceKey: dev.key,
          context: ctx,
          refs: () => ({ deviceCode: code, day }),
          ...(hubCallLabel && { hubCallLabel }),
        });
        const transport = createHubFirstTransport(
          { sender },
          createSyncTransport(dev.client),
          (bid, answer, ids) =>
            verifySyncReceipt(answer, grantKeys, {
              businessId: bid,
              via: hub.deviceId,
              commandIds: ids,
            }),
        );
        let holding = false;
        const replayer = createReplayer({
          store,
          outbox,
          transport,
          holdHeld: () => holding,
        });
        disposers.push(() => replayer.dispose());
        const drain = async () => {
          holding = await holdHeld();
          replayer.setOnline(!internetDown || holding);
          await replayer.drain();
        };
        const sell = (input: Record<string, unknown>) =>
          outbox.capture({ ...input, actorUserId: me.id, grantId } as never);
        return { store, outbox, drain, sell };
      };
      const lan = (method: string, path: string, body?: string) =>
        hubRequest(
          hubSpki,
          till.key,
          till.deviceId,
          method,
          path,
          body,
          '',
          N13_HUB_PORT,
        );
      const t = await makeOutbox(
        till,
        'A',
        () =>
          hubUp
            ? (body: string) => lan('POST', '/hub/v1/commands', body)
            : null,
        () => hubAuthority(),
        async (d) => {
          if (!hubAuthority()) return null;
          const r = await lan(
            'POST',
            '/hub/v1/labels',
            JSON.stringify({ day: d }),
          );
          return r.status === 200
            ? ((JSON.parse(r.body) as Json).callLabel as string)
            : null;
        },
      );
      // The KDS page: the plugin's `send` (null when its link isn't
      // connected, as `hubLink.sender`), its link state for `holdHeld`.
      let kdsConnected = true;
      const k = await makeOutbox(
        kds,
        'K',
        () =>
          kdsConnected
            ? async (body: string) => {
                const r = await ctl('/send', body);
                if (r.httpStatus !== 200) throw new Error(String(r.code));
                return { status: r.status as number, body: r.body as string };
              }
            : null,
        async () => (await kdsStatus()).holdsHeld === true,
      );
      const refreshKds = async () => {
        kdsConnected = (await kdsStatus()).state === 'connected';
      };
      const orderEvents = async (orderId: string) =>
        (await kdsEvents()).filter((e) => {
          if (e.type !== 'cloud' && e.type !== 'hub') return false;
          if (!String(e.event).startsWith('order:')) return false;
          const data = e.data as Json | undefined;
          return (data?.id ?? data?.order?.id) === orderId;
        });

      // ── 1. Online: the KDS hears the order through the hub's relay ──────
      const online = await t.sell({
        kind: 'order.create',
        payload: {
          orderType: 'takeaway',
          items: [{ menuItemId: item('Idli'), quantity: 1 }],
        },
      });
      await t.drain();
      expect((await t.store.unfinished(businessId, 10)).length).toBe(0);
      await until(
        'the KDS to hear the online order (cloud relay)',
        async () =>
          (await orderEvents(online.orderId!)).some((e) => e.type === 'cloud'),
        30_000,
      );

      // ── 2. The internet goes: the hub takes over, the KDS follows ───────
      const cutAt = Date.now();
      proxy.cut();
      internetDown = true;
      await until(
        'the hub to take over',
        () => hubStatus()?.authority === 'hub',
        90_000,
      );
      await until(
        'the KDS to learn the hub is in charge',
        async () => (await kdsStatus()).holdsHeld === true,
        10_000,
      );
      const tookOver = Date.now() - cutAt;

      // ── 3. An order under the hub reaches the KDS from the hub ──────────
      const x = await t.sell({
        kind: 'order.create',
        payload: {
          orderType: 'takeaway',
          items: [
            { menuItemId: item('Masala dosa'), quantity: 2 },
            { menuItemId: item('Idli'), quantity: 1 },
          ],
        },
      });
      await t.drain();
      await until(
        'the KDS to hear the hub’s order',
        async () =>
          (await orderEvents(x.orderId!)).some(
            (e) => e.type === 'hub' && e.event === 'order:created',
          ),
        15_000,
      );
      // The KDS page reads the replica through the plugin (hubReplica).
      const replica = await ctl('/read');
      expect(replica.status).toBe(200);
      for (const row of (JSON.parse(replica.body as string) as Json)
        .rows as Json[]) {
        if (row.entity === 'order' && row.data)
          await k.outbox.applyServerOrder(row.data);
      }

      // ── 4. KDS bumps through the hub (held) ─────────────────────────────
      for (const status of ['preparing', 'ready']) {
        await k.sell({
          kind: 'kds.itemStatus',
          payload: { orderId: x.orderId!, itemIds: [x.lineIds[0]!], status },
        });
      }
      await refreshKds();
      await k.drain();
      const heldOn = async (o: typeof k) =>
        (await o.store.unfinished(businessId, 100)).filter(
          (r) => r.lastCode === 'HUB_HELD',
        ).length;
      expect(await heldOn(k)).toBe(2);
      expect(await heldOn(t)).toBe(1);
      await until(
        'the hub to hold all three',
        () => hubStatus()?.queued === 3,
        5_000,
      );
      await until(
        'the KDS to hear its bumps from the hub',
        async () =>
          (await orderEvents(x.orderId!)).filter(
            (e) => e.type === 'hub' && e.event === 'order:updated',
          ).length >= 2,
        15_000,
      );
      const hubX = (
        (JSON.parse((await ctl('/read')).body as string) as Json).rows as Json[]
      ).find((r) => r.entityId === x.orderId)!.data as Json;
      expect((hubX.items as Json[]).map((i) => i.status)).toEqual([
        'ready',
        'pending',
      ]);
      // Nothing reached the cloud yet but the online order.
      expect(
        await prisma.syncCommand.count({ where: { restaurantId: businessId } }),
      ).toBe(1);

      // ── 5. The hub dies: the KDS shows the link lost ────────────────────
      const killedAt = Date.now();
      hubProc!.kill();
      hubUp = false;
      await until(
        'the KDS link to drop to searching ("Kitchen link lost")',
        async () => (await kdsStatus()).state === 'searching',
        60_000,
      );
      const lostAfter = Date.now() - killedAt;
      expect((await kdsStatus()).holdsHeld).toBe(false);
      await refreshKds();
      expect(kdsConnected).toBe(false);
      // The plugin's send has no link: the page fails over to the direct path.
      expect((await ctl('/send', '{"commands":[]}')).httpStatus).toBe(503);

      // ── 6. The internet is back: the till and the KDS drain directly ────
      proxy.restore();
      internetDown = false;
      for (let round = 0; round < 10; round++) {
        await t.drain();
        await k.drain();
        const left = [
          ...(await t.store.unfinished(businessId, 100)),
          ...(await k.store.unfinished(businessId, 100)),
        ];
        if (left.length === 0) break;
        await new Promise((r) => setTimeout(r, 1_000));
      }
      expect(await t.store.unfinished(businessId, 100)).toEqual([]);
      expect(await k.store.unfinished(businessId, 100)).toEqual([]);
      expect(await k.outbox.review()).toEqual([]);

      // ── 7. The hub returns on its store, drains, hands back; the KDS too ─
      startHub();
      await until(
        'the hub to drain and hand back',
        () => hubStatus()?.authority === 'cloud' && hubStatus()?.queued === 0,
        120_000,
      );
      hubUp = true;
      await until(
        'the KDS to reconnect',
        async () => (await kdsStatus()).state === 'connected',
        90_000,
      );
      await refreshKds();
      const after = await t.sell({
        kind: 'order.create',
        payload: {
          orderType: 'takeaway',
          items: [{ menuItemId: item('Idli'), quantity: 2 }],
        },
      });
      await t.drain();
      await until(
        'the KDS to hear the next order through the hub again',
        async () => (await orderEvents(after.orderId!)).length > 0,
        30_000,
      );

      // ── 0 lost, 0 duplicates ────────────────────────────────────────────
      const captured = 1 + 1 + 2 + 1; // online, X, two bumps, after
      const synced = await prisma.syncCommand.findMany({
        where: { restaurantId: businessId },
        select: { commandId: true, outcome: true, viaDeviceId: true },
      });
      expect(synced.length).toBe(captured);
      expect(new Set(synced.map((s) => s.commandId)).size).toBe(captured);
      expect(synced.filter((s) => s.outcome === 'rejected')).toEqual([]);
      const orders = await prisma.order.findMany({
        where: { restaurantId: businessId },
        select: { id: true, items: true, callLabel: true },
      });
      expect(orders.map((o) => o.id).sort()).toEqual(
        [online.orderId, x.orderId, after.orderId].sort(),
      );
      const sx = orders.find((o) => o.id === x.orderId)!;
      expect(sx.callLabel).toBe('H1');
      expect(
        (sx.items as unknown as Json[]).map((l) => [l.id, l.status]),
      ).toEqual([
        [x.lineIds[0], 'ready'],
        [x.lineIds[1], expect.any(String)],
      ]);
      const timeline = (await kdsStatus()).statuses as string[];
      const compact = timeline.filter((s, i) => s !== timeline[i - 1]);
      expect(compact.join(' ')).toContain('connected searching');
      expect(compact.at(-1)).toBe('connected');

      writeFileSync(join(dir, 'stop'), '');
      await until(
        'the hub to stop',
        () => hubProc!.exitCode !== null,
        15_000,
      ).catch(() => hubProc!.kill());
      hubProc = null;
      console.log(
        JSON.stringify({
          tookOverMs: tookOver,
          kdsLinkLostAfterMs: lostAfter,
          captured,
          syncCommands: synced.length,
          relayedVia: synced.filter((s) => s.viaDeviceId).length,
          kdsEvents: (await kdsEvents()).length,
          kdsTimeline: compact,
        }),
      );
    },
    30 * 60_000,
  );
});
