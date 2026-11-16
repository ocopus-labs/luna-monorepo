// OFF-04 acceptance: the §12.5 four-hour outage drill (offline-write-brief),
// scripted, against a REAL running API on the throwaway test database
// (pos_test), never the dev DB. Opt-in: skipped unless DRILL_E2E_API is set.
//
//   DRILL_E2E_API=http://localhost:3103 DRILL_E2E_ORIGIN=http://localhost:5204 \
//   DRILL_E2E_DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/offline-drill.e2e-spec.ts
//
// The API needs FRONTEND_URL and NATIVE_APP_ORIGINS to include the origin
// and MAIL_DELIVERY=off. Every device runs the same client-core code the
// apps run: the outbox on the shared named statements (SQLite), WebCrypto
// P-256 device keys, the replayer and the sync transport over real HTTP with
// the device-bound bearer session and device request signatures.
//
// The script (§12.5, OFF-04 scope: cash is the only offline tender built):
// 1. Online: 10 orders taken on the web till.
// 2. The internet goes: two shared counters (A, B) run the service offline:
//    150 orders, 2–3 rounds each, a KOT for every create/round with kitchen
//    lines, 40 voids (10 after the KOT, each with a VOID slip), 20 discounts
//    (5 above 20 % under a manager's own caps), cash on most orders, then
//    completion; device A adds a round to an order saved before the outage.
// 3. During the outage, online (a phone on 4G): three price changes (one up,
//    one down, one item deleted), two items 86'd, a table out of service,
//    the pre-outage order merged into another.
// 4. Each till is killed and restarted twice mid-service; device B's clock
//    is set back two hours (writes blocked: nothing captured meanwhile).
// 5. The internet returns: both tills drain at once.
//
// Pass criteria: 0 lost (every captured command synced or in review; the
// server's order count = captured orders + the online ones), 0 duplicates
// (one sync_commands row per command; one order per create; every line once;
// payments per order = captured payments), every kitchen order KOT-stamped,
// every void after KOT a VOID slip, every price/menu change answered as
// designed, every flag in the manager review, the drain under 2 minutes with
// no 429.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import type { DatabaseSync } from 'node:sqlite';
import { createStaffClient } from '../../../packages/client-core/src/http/clients';
import { createBearerTransport } from '../../../packages/client-core/src/native/bearer-transport';
import {
  memoryDeviceIdStore,
  memoryDeviceKeyStore,
  memorySessionTokenStore,
  type DeviceKey,
} from '../../../packages/client-core/src/native/stores';
import {
  createOutbox,
  OutboxCaptureError,
  type CaptureInput,
  type Outbox,
} from '../../../packages/client-core/src/outbox/outbox';
import { createReplayer } from '../../../packages/client-core/src/outbox/replayer';
import {
  createOutboxStore,
  type OutboxStore,
} from '../../../packages/client-core/src/outbox/store';
import { createSyncTransport } from '../../../packages/client-core/src/outbox/transport';
import { nodeBridge } from '../../../packages/client-core/test/node-bridge';
import {
  decodeOfflineGrant,
  offlineApprovalOf,
  type ReducerContext,
} from '@ocopus/domain/browser';
import { cardNumbersIn } from './helpers/card-numbers';

const API = process.env.DRILL_E2E_API;
const ORIGIN = process.env.DRILL_E2E_ORIGIN ?? 'http://localhost:5204';
const DB_URL = process.env.DRILL_E2E_DATABASE_URL ?? '';
const PASSWORD = 'qa-e2e-pass-2026';
const run = API && /\/pos_test(\?|$)/.test(DB_URL) ? describe : describe.skip;
const trace = (s: string) => process.stdout.write(`drill: ${s}\n`);

type Json = Record<string, any>;

function prng(seed: number) {
  let t = seed >>> 0;
  const next = () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]!,
  };
}

async function authPost(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(`${API}/api/auth${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: ORIGIN,
        ...headers,
      },
      body: JSON.stringify(body),
    });
    if (r.status === 429 && attempt < 6) {
      await new Promise((res) => setTimeout(res, 15_000));
      continue;
    }
    return r;
  }
}

interface Device {
  name: string;
  deviceId: string;
  key: DeviceKey;
  client: ReturnType<typeof createStaffClient>;
  grantId: string;
  deviceCode: string | null;
  shared: { db: DatabaseSync | null };
  store: OutboxStore;
  outbox: Outbox;
  restarts: number;
  kots: number;
  voidSlips: number;
  captured: {
    id: string;
    kind: string;
    orderId: string | null;
    paymentId?: string;
  }[];
  refused: number;
}

run('§12.5 outage drill (pos_test, real API)', () => {
  let prisma: PrismaClient;
  beforeAll(() => {
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: DB_URL }),
    });
  });
  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('two tills through a 4-hour outage: 0 lost, 0 duplicates, every flag reviewed', async () => {
    const [{ db }] = await prisma.$queryRawUnsafe<{ db: string }[]>(
      'select current_database() as db',
    );
    expect(db).toBe('pos_test');
    const r = prng(20261015);

    // ── Owner, business, menu, tables ────────────────────────────────
    const email = `qa.e2e+off04-drill-${Date.now()}@example.test`;
    expect(
      (
        await authPost('/sign-up/email', {
          name: 'QA Drill',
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
      if (!otp) await new Promise((res) => setTimeout(res, 250));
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
      const res = await fetch(`${API}${path}`, {
        method,
        headers: {
          origin: ORIGIN,
          cookie,
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      if (!res.ok)
        throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
      return (await res.json()) as T;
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
      name: 'QA Outage Drill',
      type: 'restaurant',
      address: { country: 'IN', city: 'Bengaluru', state: 'KA' },
      contact: { phone: '+919800000000' },
      settings: { timezone: 'Asia/Kolkata', currency: 'INR' },
    });
    const businessId: string = (created.business ?? created).id;
    const base = `/api/v1/business/${businessId}`;
    // OFF-05a: GST-registered, so every settled order takes a tax invoice
    // number at sync (compact series, D9) and offline sales carry their
    // time of supply.
    await owner('PUT', `${base}/tax/settings`, {
      enabled: true,
      regime: 'gst_india',
      registrationNumber: '29AAPFU0939F1ZR',
      legalName: 'QA Outage Drill LLP',
      regionCode: '29',
      regionName: 'Karnataka',
      defaultTaxRate: 5,
      invoicePrefix: 'DR',
      financialYearStart: 4,
      gstConfig: { placeOfSupply: '29', compositionScheme: false },
    });
    const idOf = (x: Json, k: string) => (x[k] ?? x.data ?? x).id as string;
    const mains = idOf(
      await owner('POST', `${base}/menu/categories`, {
        name: 'Mains',
        requiresKitchen: true,
      }),
      'category',
    );
    const drinks = idOf(
      await owner('POST', `${base}/menu/categories`, {
        name: 'Drinks',
        requiresKitchen: false,
      }),
      'category',
    );
    const menuSeed: [string, number, string][] = [
      ['Masala dosa', 120, mains],
      ['Idli vada', 90, mains],
      ['Paneer tikka', 260, mains],
      ['Veg biryani', 220, mains],
      ['Gobi manchurian', 180, mains],
      ['Butter naan', 50, mains],
      ['Filter coffee', 50, drinks],
      ['Sweet lassi', 80, drinks],
      ['Water bottle', 20, drinks],
    ];
    for (const [name, price, categoryId] of menuSeed) {
      await owner('POST', `${base}/menu/items`, { name, price, categoryId });
    }
    const tables: { id: string; number: string }[] = [];
    for (let i = 1; i <= 10; i++) {
      const t = await owner('POST', `${base}/tables`, {
        tableNumber: `T${i}`,
        displayName: `Table ${i}`,
        capacity: 4,
        position: { x: i * 10, y: 10 },
      });
      tables.push({ id: idOf(t, 'table'), number: `T${i}` });
    }

    // ── 1. Online: 10 orders on the web till ─────────────────────────
    const menu0 = await owner<Json>('GET', `${base}/menu`);
    const items0 = menu0.items as Json[];
    const byName = (n: string) => items0.find((i) => i.name === n)!;
    const onlineOrders: string[] = [];
    for (let i = 0; i < 10; i++) {
      const it = byName(i % 2 ? 'Idli vada' : 'Masala dosa');
      const res = await owner<Json>('POST', `${base}/orders`, {
        orderType: i < 4 ? 'dine_in' : 'takeaway',
        ...(i < 4
          ? { tableId: tables[i]!.id, tableNumber: tables[i]!.number }
          : {}),
        items: [
          {
            menuItemId: it.id,
            name: it.name,
            quantity: 1,
            basePrice: it.price,
          },
        ],
      });
      onlineOrders.push((res.order ?? res).id);
    }
    const preOutage = await owner<Json>(
      'GET',
      `${base}/orders/${onlineOrders[0]}`,
    );
    trace(`online: ${onlineOrders.length} orders`);

    // ── Pair two shared counters, owner signs in on each, PIN, grant ─
    const pair = async (name: string): Promise<Device> => {
      const tokens = memorySessionTokenStore();
      const keys = memoryDeviceKeyStore();
      const deviceIds = memoryDeviceIdStore();
      const transport = createBearerTransport({
        tokens,
        keys,
        deviceIds,
        platform: 'windows',
        deviceName: name,
      });
      const withOrigin: typeof fetch = (input, init) => {
        const req = new Request(input as RequestInfo, init);
        const headers = new Headers(req.headers);
        headers.set('origin', ORIGIN);
        return fetch(new Request(req, { headers }));
      };
      const deviceFetch = transport.wrap(withOrigin);
      const client = createStaffClient({
        baseUrl: API!,
        fetch: (q) => deviceFetch(q),
      });
      const { code } = await owner<{ code: string }>(
        'POST',
        `${base}/devices/pair`,
        { mode: 'counter', name },
      );
      const proof = await transport.pairingProof(code);
      const reg = await client.api.POST('/api/v1/devices/register', {
        body: { ...proof!, platform: 'windows', name },
      });
      expect(reg.response.status).toBeLessThan(300);
      const deviceId: string =
        (reg.data as Json).device?.id ?? (reg.data as Json).id;
      await transport.adoptPairedDevice(deviceId);
      const s = await deviceFetch(
        new Request(`${API}/api/auth/sign-in/email`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email, password: PASSWORD }),
        }),
      );
      expect(s.ok).toBe(true);
      await client.api.PUT('/api/v1/devices/{deviceId}/pin-users/me', {
        params: { path: { deviceId } },
      });
      const g = await client.api.POST(
        '/api/v1/devices/{deviceId}/offline-grant',
        {
          params: { path: { deviceId } },
          body: {},
        },
      );
      expect(g.response.status).toBeLessThan(300);
      const token = (g.data as Json).grant as string;
      const claims = decodeOfflineGrant(token)!.claims;
      const key = (await keys.load())!;
      const dev = {
        name,
        deviceId,
        key,
        client,
        grantId: (g.data as Json).grantId as string,
        deviceCode: claims.deviceCode,
        shared: { db: null },
        restarts: 0,
        kots: 0,
        voidSlips: 0,
        captured: [],
        refused: 0,
      } as unknown as Device;
      return dev;
    };
    const A = await pair('Counter A');
    const B = await pair('Counter B');
    expect(A.deviceCode).toBeTruthy();
    expect(B.deviceCode).toBeTruthy();
    expect(A.deviceCode).not.toBe(B.deviceCode);
    const me = await prisma.user.findFirstOrThrow({
      where: { email },
      select: { id: true },
    });

    // OFF-07: a STAFF cashier with a device PIN on both tills (test-only
    // rows on pos_test: the user, the membership and the PIN registrations
    // the PIN screen would make), so 5 of the 20 discounts are a cashier's,
    // above their 20 %, approved by the owner's device PIN.
    const cashier = await prisma.user.create({
      data: {
        email: `qa.e2e+off07-drill-staff-${Date.now()}@example.test`,
        emailVerified: true,
        name: 'Drill Cashier',
      },
      select: { id: true },
    });
    await prisma.businessUser.create({
      data: {
        businessId,
        userId: cashier.id,
        role: 'staff',
        status: 'active',
      },
    });
    for (const d of [A, B]) {
      await prisma.devicePinUser.create({
        data: {
          deviceId: d.deviceId,
          userId: cashier.id,
          businessId,
        },
      });
      const g = await d.client.api.POST(
        '/api/v1/devices/{deviceId}/offline-grant',
        { params: { path: { deviceId: d.deviceId } }, body: {} },
      );
      expect(g.response.status).toBeLessThan(300);
      d.grantId = (g.data as Json).grantId as string;
      const staffIn = decodeOfflineGrant((g.data as Json).grant as string)!
        .claims.staff;
      expect(staffIn.map((s) => s.uid).sort()).toEqual(
        [me.id, cashier.id].sort(),
      );
    }

    // The menu and pricing kit each till caches before the outage.
    const menuRes = await A.client.api.GET(
      '/api/v1/business/{businessId}/menu',
      {
        params: { path: { businessId } },
      },
    );
    const menu = menuRes.data as Json;
    const kitRes = await A.client.api.GET(
      '/api/v1/business/{businessId}/sync/pricing',
      {
        params: { path: { businessId } },
      },
    );
    expect(kitRes.response.status).toBe(200);
    const kit = kitRes.data as Json;
    const ctx: ReducerContext = {
      menu: {
        revision: Number(menu.revision ?? 0),
        items: menu.items,
        categories: menu.categories,
        modifierGroups: menu.modifierGroups,
      },
      tax: kit.tax,
      taxDefaults: {
        regimeDefaultRate: kit.regimeDefaultRate,
        flatRate: kit.flatRate,
      },
      ...(typeof kit.serviceChargeRate === 'number'
        ? { serviceChargeRate: kit.serviceChargeRate }
        : {}),
    };
    const items = menu.items as Json[];
    const kitchenIds = items
      .filter((i) => i.categoryId === mains)
      .map((i) => i.id as string);
    const drinkIds = items
      .filter((i) => i.categoryId === drinks)
      .map((i) => i.id as string);
    const item = (n: string) => items.find((i) => i.name === n)!.id as string;

    const boot = (d: Device) => {
      d.store = createOutboxStore(nodeBridge(':memory:', d.shared), d.deviceId);
      d.outbox = createOutbox({
        store: d.store,
        businessId,
        deviceId: d.deviceId,
        deviceKey: d.key,
        context: () => ctx,
        refs: () => ({ deviceCode: d.deviceCode, day: '2026-10-15' }),
      });
    };
    boot(A);
    boot(B);
    const restart = (d: Device) => {
      d.restarts += 1;
      boot(d); // a new app process over the same database file
    };

    // The pre-outage order the till saved (a round is added to it offline).
    await A.outbox.applyServerOrder(preOutage.order ?? preOutage);

    const cap = async (
      d: Device,
      input: Omit<CaptureInput, 'actorUserId' | 'grantId'>,
      actorUserId: string = me.id,
    ) => {
      try {
        const res = await d.outbox.capture({
          ...input,
          actorUserId,
          grantId: d.grantId,
        } as CaptureInput);
        d.captured.push({
          id: res.commandId,
          kind: input.kind,
          orderId: res.orderId,
          ...(res.paymentId && { paymentId: res.paymentId }),
        });
        return res;
      } catch (e) {
        if (e instanceof OutboxCaptureError) {
          d.refused += 1;
          return null;
        }
        throw e;
      }
    };
    const kot = async (d: Device, orderId: string) => {
      const view = await d.outbox.order(orderId);
      const lines = view!.order.items.filter(
        (i) =>
          i.status !== 'cancelled' &&
          i.readyToServe !== true &&
          !i.kotPrintedAt,
      );
      if (!lines.length) return;
      await cap(d, {
        kind: 'order.kot',
        payload: {
          orderId,
          printedAt: new Date().toISOString(),
          lineIds: lines.map((l) => l.id),
        },
      });
      d.kots += 1;
    };
    const lines = () => {
      const n = r.int(1, 3);
      return Array.from({ length: n }, (_, k) => ({
        menuItemId:
          k === 0 ? r.pick(kitchenIds) : r.pick([...kitchenIds, ...drinkIds]),
        quantity: r.int(1, 2),
      }));
    };

    // OFF-06: the drawer is open with a ₹2,000 float when the internet goes.
    const FLOAT = 2000;
    await owner('POST', `${base}/cash-drawer/open`, { openingAmount: FLOAT });

    // ── 2–4. The outage ──────────────────────────────────────────────
    // OFF-06 payments: 60 % cash, 25 % card on the terminal, 15 % UPI on the
    // QR (by paid order; one in twenty of the cash ones split cash + card on
    // the terminal, one command per part). Half-way the
    // manager closes the drawer online (a phone on 4G), counting the cash
    // actually in it (float + the offline cash taken so far), and opens a new
    // one: the tills' earlier cash must land in the closed session as late
    // cash with a zero variance, the later cash in the new one.
    let paidOrders = 0;
    let cashBeforeClose = 0;
    let cashAfterClose = 0;
    let drawerClosed = false;
    const tenders = { cash: 0, card: 0, upi: 0, split: 0 };
    let voidsAfterKot = 0;
    let voidsBefore = 0;
    let discounts = 0;
    let bigDiscounts = 0;
    const approvedOrders: string[] = [];
    const ordersBy: { device: Device; orderId: string; tableId?: string }[] =
      [];
    const online = {
      priceUp: false,
      priceDown: false,
      deleted: false,
      eightySixed: false,
      oos: false,
      merged: false,
    };
    let clockBackRefusals = 0;

    for (let i = 0; i < 150; i++) {
      const d = i % 2 === 0 ? A : B;
      const n = Math.floor(i / 2);
      // Online changes from a phone on 4G, between captures.
      if (i === 20 && !online.priceUp) {
        await owner('PATCH', `${base}/menu/items/${item('Paneer tikka')}`, {
          price: 280,
        });
        online.priceUp = true;
      }
      if (i === 40 && !online.priceDown) {
        await owner('PATCH', `${base}/menu/items/${item('Veg biryani')}`, {
          price: 200,
        });
        online.priceDown = true;
      }
      if (i === 60 && !online.deleted) {
        await owner('DELETE', `${base}/menu/items/${item('Gobi manchurian')}`);
        online.deleted = true;
      }
      if (i === 70 && !online.eightySixed) {
        await owner(
          'POST',
          `${base}/menu/items/${item('Butter naan')}/toggle-availability`,
        );
        await owner(
          'POST',
          `${base}/menu/items/${item('Sweet lassi')}/toggle-availability`,
        );
        online.eightySixed = true;
      }
      if (i === 80 && !online.oos) {
        await owner('PATCH', `${base}/tables/${tables[9]!.id}/status`, {
          status: 'out_of_service',
        });
        online.oos = true;
      }
      if (i === 90 && !online.merged) {
        await owner('POST', `${base}/orders/${onlineOrders[1]}/merge`, {
          sourceOrderId: onlineOrders[0],
        });
        online.merged = true;
        // Device A, unaware, adds a round to the merged-away order.
        await cap(A, {
          kind: 'order.addItems',
          payload: {
            orderId: onlineOrders[0]!,
            items: [{ menuItemId: item('Filter coffee'), quantity: 2 }],
          },
        });
      }
      if (i === 100 && !drawerClosed) {
        await owner('POST', `${base}/cash-drawer/close`, {
          actualAmount: Math.round((FLOAT + cashBeforeClose) * 100) / 100,
          notes: 'Offline outage: counted the till',
        });
        await owner('POST', `${base}/cash-drawer/open`, { openingAmount: 0 });
        drawerClosed = true;
      }
      // Kill and restart each till twice.
      if (n === 25 || n === 55) restart(d);
      // Device B's clock goes back two hours for a stretch: the gate refuses.
      if (d === B && n >= 60 && n < 63) {
        // `canWriteOffline` is false on a clock set back (client-core
        // offline-gate tests): the till captures nothing meanwhile.
        clockBackRefusals += 1;
        continue;
      }

      const dineIn = i % 3 !== 0;
      const table = dineIn
        ? online.oos && i % 10 === 9
          ? tables[9]!
          : tables[i % 9]!
        : null;
      const create = await cap(d, {
        kind: 'order.create',
        payload: {
          orderType: dineIn ? 'dine_in' : 'takeaway',
          ...(table ? { tableId: table.id, tableNumber: table.number } : {}),
          items: [
            ...lines(),
            // Items the cloud changes during the outage keep being sold.
            ...(i >= 20 && i % 5 === 0
              ? [{ menuItemId: item('Paneer tikka'), quantity: 1 }]
              : []),
            ...(i >= 40 && i % 7 === 0
              ? [{ menuItemId: item('Veg biryani'), quantity: 1 }]
              : []),
            ...(i >= 60 && i % 11 === 0
              ? [{ menuItemId: item('Gobi manchurian'), quantity: 1 }]
              : []),
            ...(i >= 70 && i % 13 === 0
              ? [{ menuItemId: item('Butter naan'), quantity: 2 }]
              : []),
          ],
        },
      });
      if (!create?.orderId) continue;
      const orderId = create.orderId;
      ordersBy.push({
        device: d,
        orderId,
        ...(table && { tableId: table.id }),
      });
      await kot(d, orderId);
      // 2–3 rounds in all: 1–2 more after the create.
      const rounds = r.int(1, 2);
      for (let k = 0; k < rounds; k++) {
        const round = await cap(d, {
          kind: 'order.addItems',
          payload: { orderId, items: lines() },
        });
        // A void before the kitchen saw it (30 of them).
        if (round && voidsBefore < 30 && k === 0 && i % 5 === 1) {
          await cap(d, {
            kind: 'order.voidItem',
            payload: {
              orderId,
              itemId: round.lineIds[0]!,
              reason: 'customer_changed_mind',
            },
          });
          voidsBefore += 1;
        }
        await kot(d, orderId);
      }
      // A void after the KOT (10 of them), with its VOID slip.
      if (voidsAfterKot < 10 && i % 15 === 7) {
        const view = await d.outbox.order(orderId);
        const line = view!.order.items.find(
          (l) => l.status !== 'cancelled' && l.kotPrintedAt,
        );
        if (line) {
          const res = await cap(d, {
            kind: 'order.voidItem',
            payload: {
              orderId,
              itemId: line.id,
              reason: 'wrong_item',
              note: 'Sent by mistake',
            },
          });
          if (res) {
            voidsAfterKot += 1;
            d.voidSlips += 1;
          }
        }
      }
      // 20 discounts: 15 within the staff 20 %, 5 at 25 % given by the
      // cashier (STAFF) and approved with the owner's device PIN (OFF-07).
      if (discounts < 20 && i % 7 === 3) {
        const big = bigDiscounts < 5 && i % 2 === 1;
        const res = await cap(
          d,
          {
            kind: 'order.discount',
            payload: {
              orderId,
              type: 'percentage',
              value: big ? 25 : 10,
              reason: 'Regular guest',
            },
            ...(big && {
              approval: offlineApprovalOf(me.id, Date.now()),
            }),
          },
          big ? cashier.id : me.id,
        );
        discounts += 1;
        if (big) {
          bigDiscounts += 1;
          if (res?.orderId) approvedOrders.push(res.orderId);
        }
      }
      // Cash on 4 in 5 orders, then the order is completed (the table frees).
      if (i % 5 !== 4) {
        const view = await d.outbox.order(orderId);
        const due = view!.order.balanceDue;
        if (due > 0) {
          const slot = paidOrders % 20;
          paidOrders += 1;
          const cash = async (amount: number, settles: boolean) => {
            const res = await cap(d, {
              kind: 'payment.record',
              payload: {
                orderId,
                amount,
                method: 'cash',
                cashReceived: Math.ceil(amount / 100) * 100,
                ...(settles && { settles: true }),
              },
            });
            if (res) {
              if (drawerClosed) cashAfterClose += amount;
              else cashBeforeClose += amount;
            }
          };
          if (slot === 5) {
            // A split: half in cash, the rest on the terminal.
            const half = Math.round((due / 2) * 100) / 100;
            await cash(half, false);
            await cap(d, {
              kind: 'payment.record',
              payload: {
                orderId,
                amount: Math.round((due - half) * 100) / 100,
                method: 'card',
                cardLast4: String(1000 + i).slice(-4),
                approvalCode: `AP${i}X`,
                settles: true,
              },
            });
            tenders.split += 1;
          } else if (slot < 12) {
            await cash(due, true);
            tenders.cash += 1;
          } else if (slot < 17) {
            await cap(d, {
              kind: 'payment.record',
              payload: {
                orderId,
                amount: due,
                method: 'card',
                cardLast4: String(4000 + i).slice(-4),
                approvalCode: `OK${i}A`,
                settles: true,
              },
            });
            tenders.card += 1;
          } else {
            await cap(d, {
              kind: 'payment.record',
              payload: {
                orderId,
                amount: due,
                method: 'upi',
                ...(i % 2 === 0 && { upiReference: String(400000000000 + i) }),
                settles: true,
              },
            });
            tenders.upi += 1;
          }
          await cap(d, {
            kind: 'order.status',
            payload: { orderId, status: 'completed' },
          });
        }
      }
    }
    trace(
      `tenders: cash ${tenders.cash}, card ${tenders.card}, upi ${tenders.upi}, split ${tenders.split}; offline cash before the close ${cashBeforeClose.toFixed(2)}, after ${cashAfterClose.toFixed(2)}`,
    );
    trace(
      `outage: A ${A.captured.length} cmds (${A.restarts} restarts), B ${B.captured.length} cmds (${B.restarts} restarts); voids ${voidsBefore}+${voidsAfterKot}, discounts ${discounts} (${bigDiscounts} big), refused ${A.refused + B.refused}, clock-back skips ${clockBackRefusals}`,
    );
    expect(ordersBy.length).toBeGreaterThanOrEqual(140);
    expect(voidsAfterKot).toBe(10);
    expect(voidsBefore).toBeGreaterThanOrEqual(25);
    expect(discounts).toBe(20);

    // Killed once more right before the network returns.
    restart(A);
    restart(B);

    // ── 5. The internet returns: both tills drain at once ─────────────
    const statuses: number[] = [];
    const recorded = (d: Device) => {
      const t = createSyncTransport(d.client);
      return {
        async send(biz: string, body: string) {
          const res = await t.send(biz, body);
          statuses.push(res.status);
          return res;
        },
      };
    };
    const started = Date.now();
    const drain = async (d: Device) => {
      const rep = createReplayer({
        store: d.store,
        outbox: d.outbox,
        transport: recorded(d),
      });
      for (let pass = 0; pass < 20; pass++) {
        await rep.drain();
        const left = await d.store.unfinished(businessId, 1000);
        if (left.filter((x) => x.status === 'pending').length === 0) break;
      }
      rep.dispose();
    };
    await Promise.all([drain(A), drain(B)]);
    const drainMs = Date.now() - started;
    const total = A.captured.length + B.captured.length;
    trace(
      `drain: ${total} commands in ${(drainMs / 1000).toFixed(1)} s, ${statuses.length} batches`,
    );
    expect(statuses.filter((s) => s === 429)).toEqual([]);
    expect(drainMs).toBeLessThan(120_000);

    // ── 0 lost ─────────────────────────────────────────────────────────
    const all = [...A.captured, ...B.captured];
    const rows = await prisma.syncCommand.findMany({
      where: { businessId },
      select: {
        commandId: true,
        outcome: true,
        code: true,
        kind: true,
        orderId: true,
      },
    });
    const byId = new Map(rows.map((x) => [x.commandId, x]));
    const deviceState = async (d: Device) =>
      new Map(
        await Promise.all(
          d.captured.map(
            async (c) =>
              [c.id, (await d.store.get(businessId, c.id))!.status] as const,
          ),
        ),
      );
    const states = new Map([
      ...(await deviceState(A)),
      ...(await deviceState(B)),
    ]);
    const notDone = [...states.entries()].filter(
      ([, s]) => s !== 'synced' && s !== 'needs_review' && s !== 'failed',
    );
    expect(notDone).toEqual([]);
    for (const c of all) expect(byId.has(c.id)).toBe(true); // the server saw every one
    const rejected = rows.filter((x) => x.outcome === 'rejected');
    trace(
      `rejected: ${rejected.length} ${JSON.stringify(rejected.map((x) => `${x.kind}:${x.code}`).slice(0, 10))}`,
    );
    // In review on the device = rejected on the server, and nothing else.
    const mismatched = all.filter(
      (c) =>
        (states.get(c.id) !== 'synced') !==
        (byId.get(c.id)?.outcome === 'rejected'),
    );
    if (mismatched.length) {
      trace(
        `mismatch: ${JSON.stringify(
          mismatched.map((c) => ({
            kind: c.kind,
            device: states.get(c.id),
            server: byId.get(c.id),
          })),
        )}`,
      );
    }
    expect(mismatched).toEqual([]);

    // ── 0 duplicates ───────────────────────────────────────────────────
    expect(rows.length).toBe(all.length);
    expect(new Set(rows.map((x) => x.commandId)).size).toBe(rows.length);
    const orders = await prisma.order.findMany({
      where: { businessId },
    });
    const createdIds = all
      .filter((c) => c.kind === 'order.create')
      .map((c) => c.orderId!);
    const createdApplied = createdIds.filter((id) =>
      orders.some((o) => o.id === id),
    );
    expect(orders.length).toBe(onlineOrders.length + createdApplied.length);
    expect(createdApplied.length).toBe(
      createdIds.length -
        rejected.filter((x) => x.kind === 'order.create').length,
    );
    // A merged-away order keeps its lines (ids unchanged) beside the target's copy.
    const lineIds = orders
      .filter((o) => !o.mergedIntoOrderId)
      .flatMap((o) => ((o.items as Json[]) ?? []).map((l) => l.id as string));
    expect(new Set(lineIds).size).toBe(lineIds.length);
    const payments = await prisma.payment.findMany({
      where: { businessId },
    });
    const capturedPayments = all.filter((c) => c.kind === 'payment.record');
    const appliedPayments = capturedPayments.filter(
      (c) => byId.get(c.id)?.outcome !== 'rejected',
    );
    expect(
      payments.filter((p) => appliedPayments.some((c) => c.paymentId === p.id))
        .length,
    ).toBe(appliedPayments.length);
    expect(new Set(payments.map((p) => p.id)).size).toBe(payments.length);

    // ── Kitchen: every kitchen line KOT-stamped; VOID slips ────────────
    const offlineOrders = orders.filter((o) => createdIds.includes(o.id));
    for (const o of offlineOrders) {
      for (const l of (o.items as Json[]) ?? []) {
        // Ready-to-serve lines skip the kitchen; a line voided before its KOT never had one.
        if (
          l.readyToServe === true ||
          (l.status === 'cancelled' && !l.kotPrintedAt)
        )
          continue;
        expect([l.id, l.name, l.status, !!l.kotPrintedAt]).toEqual([
          l.id,
          l.name,
          l.status,
          true,
        ]);
      }
    }
    expect(A.voidSlips + B.voidSlips).toBe(voidsAfterKot);

    // ── Price and menu changes answered as designed ────────────────────
    const flagged = (f: string) =>
      orders.filter((o) => (o.offlineFlags ?? []).includes(f));
    trace(
      `flags: ${JSON.stringify(
        Object.fromEntries(
          [
            'priced_from_offline_menu',
            'repriced',
            'item_deleted',
            'sold_while_unavailable',
            'table_unseatable',
            'redirected_to_merged_order',
            'overpaid_offline',
            'chain_broken',
            'clock_suspect',
            'late_cash',
          ].map((f) => [f, flagged(f).length]),
        ),
      )}`,
    );
    expect(flagged('priced_from_offline_menu').length).toBeGreaterThan(0); // honoured from R
    expect(flagged('item_deleted').length).toBeGreaterThan(0);
    expect(flagged('sold_while_unavailable').length).toBeGreaterThan(0);
    expect(flagged('table_unseatable').length).toBeGreaterThan(0);
    expect(flagged('redirected_to_merged_order').length).toBeGreaterThan(0);
    expect(flagged('chain_broken')).toEqual([]); // kills and restarts never broke a chain
    // No guest-facing total changed on a paid order honoured from R.
    for (const o of flagged('priced_from_offline_menu')) {
      if (!(o.offlineFlags ?? []).includes('repriced')) {
        expect((o.offlineFlags ?? []).includes('overpaid_offline')).toBe(false);
      }
    }

    // ── OFF-07: the 5 approved discounts carry the approver ────────────
    expect(approvedOrders).toHaveLength(5);
    const approved = await prisma.order.findMany({
      where: { id: { in: approvedOrders }, businessId },
      select: { discountsApplied: true, offlineFlags: true },
    });
    expect(approved).toHaveLength(5);
    for (const o of approved) {
      const ds = o.discountsApplied as unknown as {
        value: number;
        approvedBy?: string;
      }[];
      expect(ds.find((x) => x.value === 25)?.approvedBy).toBe(me.id);
      expect(o.offlineFlags).not.toContain('offline_approval_refused');
      expect(o.offlineFlags).not.toContain('discount_over_offline_cap');
    }
    trace(
      `approvals: ${approved.length} discounts approved offline by device PIN`,
    );

    // ── Every flag in the manager review ───────────────────────────────
    const review = await owner<Json>('GET', `${base}/sync/reviews?status=open`);
    const reviewIds = new Set(
      (review.items as Json[]).map((x) => x.orderId as string),
    );
    const withFlags = orders.filter((o) => (o.offlineFlags ?? []).length > 0);
    expect(withFlags.length).toBeGreaterThan(0);
    for (const o of withFlags)
      expect([o.id, reviewIds.has(o.id)]).toEqual([o.id, true]);
    expect(review.open).toBe(withFlags.length);
    const chains = await prisma.deviceSyncState.findMany({
      where: { businessId },
    });
    expect(chains.every((c) => c.chainBrokenAt === null)).toBe(true);

    // ── OFF-06: tenders, verification and the drawer's variances ──────
    const offlinePayments = payments.filter((p) => p.clientCapturedAt);
    const byMethod = (m: string) =>
      offlinePayments.filter((p) => p.method === m);
    expect(byMethod('card').length).toBe(tenders.card + tenders.split);
    expect(byMethod('upi').length).toBe(tenders.upi);
    expect(byMethod('card').every((p) => p.verification === 'manual')).toBe(
      true,
    );
    expect(byMethod('upi').every((p) => p.verification === 'unverified')).toBe(
      true,
    );
    expect(byMethod('cash').every((p) => p.verification === null)).toBe(true);
    for (const p of byMethod('card')) {
      const rc = p.receipt as Json;
      expect(rc.cardLast4).toMatch(/^\d{4}$/);
      // F-16: a real card number, never a UUID's all-digit last group.
      expect(cardNumbersIn(JSON.stringify(rc))).toEqual([]);
    }
    // The mix by paid order: 60 % cash (a split counts as cash), 25 % card
    // on the terminal, 15 % UPI on the QR.
    const paidCount = tenders.cash + tenders.card + tenders.upi + tenders.split;
    expect(
      Math.abs((tenders.cash + tenders.split) / paidCount - 0.6),
    ).toBeLessThan(0.05);
    expect(Math.abs(tenders.card / paidCount - 0.25)).toBeLessThan(0.05);
    expect(Math.abs(tenders.upi / paidCount - 0.15)).toBeLessThan(0.05);
    // The drawer: the closed session took the earlier offline cash as late
    // cash and its variance is zero (the count included that cash); the new
    // session holds exactly the cash taken after it opened.
    const sessions = await prisma.cashDrawerSession.findMany({
      where: { businessId },
      orderBy: { openedAt: 'asc' },
    });
    expect(sessions).toHaveLength(2);
    const sum = (entries: unknown, late?: boolean) =>
      Math.round(
        ((entries as Json[]) ?? [])
          .filter((e) => (late === undefined ? true : !!e.late === late))
          .reduce((s, e) => s + Number(e.amount), 0) * 100,
      ) / 100;
    const [closed, open] = sessions;
    expect(closed!.status).toBe('closed');
    expect(sum(closed!.cashIn, true)).toBeCloseTo(cashBeforeClose, 2);
    expect(Number(closed!.expectedAmount)).toBeCloseTo(
      FLOAT + cashBeforeClose,
      2,
    );
    expect(Number(closed!.difference)).toBeCloseTo(0, 2);
    expect(sum(open!.cashIn)).toBeCloseTo(cashAfterClose, 2);
    // Every offline cash payment is in exactly one drawer.
    const inDrawers = [
      ...((closed!.cashIn as Json[]) ?? []),
      ...((open!.cashIn as Json[]) ?? []),
    ].map((e) => e.paymentId as string);
    expect(new Set(inDrawers).size).toBe(inDrawers.length);
    expect(byMethod('cash').every((p) => inDrawers.includes(p.id))).toBe(true);
    // UPI to verify: one confirmed, one not received (a receivable again).
    const upiList = await owner<Json>('GET', `${base}/payments/upi-to-verify`);
    expect(upiList.openCount).toBe(tenders.upi);
    const [first, second] = upiList.items as Json[];
    await owner(
      'POST',
      `${base}/payments/upi-to-verify/${first!.paymentId}/confirm`,
    );
    const disputed = await owner<Json>(
      'POST',
      `${base}/payments/upi-to-verify/${second!.paymentId}/dispute`,
      { note: 'Not on the statement' },
    );
    expect(disputed.paymentStatus).toBe('partial');
    expect(disputed.balanceDue).toBeGreaterThan(0);
    const afterDispute = await prisma.order.findFirstOrThrow({
      where: { id: second!.orderId as string, businessId },
    });
    expect(afterDispute.offlineFlags).toContain('upi_disputed');
    expect(afterDispute.invoiceNumber).toBeTruthy();
    trace(
      `drawer: closed session late cash ${sum(closed!.cashIn, true).toFixed(2)}, expected ${Number(closed!.expectedAmount).toFixed(2)}, difference ${Number(closed!.difference).toFixed(2)}; new session ${sum(open!.cashIn).toFixed(2)}`,
    );

    // ── OFF-05a: invoiced at sync, supplied at capture ─────────────────
    const settled = orders.filter((o) => o.invoicedAt !== null);
    expect(settled.length).toBeGreaterThan(0);
    const numbers = settled
      .filter((o) => o.invoiceNumber !== null)
      .map((o) => o.invoiceNumber);
    expect(numbers.length).toBeGreaterThan(100);
    for (const n of numbers) expect(n).toMatch(/^DR\d{4}\/\d{6}$/);
    expect(new Set(numbers).size).toBe(numbers.length);
    let suppliedEarlier = 0;
    for (const o of settled) {
      const captured = payments
        .filter(
          (p) =>
            p.orderId === o.id &&
            p.clientCapturedAt &&
            p.status === 'completed',
        )
        .map((p) => p.clientCapturedAt!.getTime());
      const first = captured.length ? Math.min(...captured) : null;
      const expected =
        first !== null && first < o.invoicedAt!.getTime() ? first : null;
      expect([o.id, o.suppliedAt?.getTime() ?? null]).toEqual([o.id, expected]);
      if (expected !== null) suppliedEarlier += 1;
    }
    expect(suppliedEarlier).toBeGreaterThan(100);
    const offlineCreated = orders.filter((o) => o.offlineDeviceId);
    expect(offlineCreated.every((o) => !!o.trackingToken)).toBe(true);
    expect(new Set(offlineCreated.map((o) => o.trackingToken)).size).toBe(
      offlineCreated.length,
    );
    // The GST summary for today buckets them by time of supply (all today).
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
    }).format(new Date());
    const gst = await owner<Json>(
      'GET',
      `${base}/tax/gst-summary?from=${today}&to=${today}`,
    );
    expect(gst.summary.orderCount).toBe(settled.length);
    trace(
      `PASS: ${createdApplied.length} offline orders, ${rows.length} commands, 0 lost, 0 duplicates, ${withFlags.length} orders in review`,
    );
    A.shared.db?.close();
    B.shared.db?.close();
  }, 900_000);
});
