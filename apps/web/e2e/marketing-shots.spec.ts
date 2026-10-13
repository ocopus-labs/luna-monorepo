import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { apiSession, type Owner } from '../tests/e2e/catalog-fixtures';
import { openDrawer, seedClosedSession } from '../tests/e2e/finance-fixtures';
import { BUYER_GSTIN } from '../tests/e2e/gst-fixtures';
import { enableLoyalty } from '../tests/e2e/loyalty-fixtures';
import { mobile } from '../tests/e2e/customers-fixtures';
import { accept, enableQrOrdering, orderTotal } from '../tests/e2e/orders-fixtures';
import { passConsent, grantFeatures, settle, signIn } from '../tests/e2e/support';
import { floorAreas } from '../tests/e2e/tables-fixtures';
import { teamMember, teamOwner, istAt, istMonday, plusDays, seedShift, type TeamMemberFixture } from '../tests/e2e/team-fixtures';
import { addExpense, istKey, seedCategories } from '../tests/e2e/expense-fixtures';

/**
 * Marketing re-shoot (docs/frontend/design/marketing-brief.md §8.1–8.2): one
 * clean demo outlet, "Masala Junction" in Bengaluru, seeded through the real
 * API (plus the same test-only back-dating writes the e2e fixtures use), then
 * every frame the marketing site reads, at DPR 2, as `<name>.png`.
 *
 * Run by hand, against your own API and a fresh build of the web app, on the
 * TEST database (pos_test, never the dev DB). The app reads the live brand
 * (`BRAND` from @ocopus/brand), so leave PUBLIC_APP_NAME unset:
 *
 *   MARKETING_SHOTS=1 E2E_BASE_URL=http://localhost:5241 E2E_API_URL=http://localhost:3071 \
 *     E2E_DATABASE_URL=… pnpm --filter web exec playwright test --project marketing-shots
 *
 * The seed stays in the database (seed.json in the output dir names its
 * business and users); delete it once the shots are encoded.
 *
 * Output: MARKETING_SHOTS_OUT (default D:/ocopus/tmp-inv/mkt-shots-raw). Then
 * `node scripts/encode-shots.mjs <out>` from apps/marketing. SHOTS=a,b limits
 * the capture to those names (the seed always runs).
 */

const OUT = process.env.MARKETING_SHOTS_OUT ?? 'D:/ocopus/tmp-inv/mkt-shots-raw';
const ONLY = process.env.SHOTS?.split(',').filter(Boolean);
const FOOD_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'assets', 'food');
const FOOD_HOST = 'https://food.qa.example';
const IST_MS = 330 * 60_000;
const key = () => `mkt-${crypto.randomUUID()}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The well-formed fake GSTIN of the demo outlet (Karnataka, valid checksum). */
const GSTIN = '29ABCDE1234F1ZW';

test.skip(!process.env.MARKETING_SHOTS, 'Marketing shots run by hand: MARKETING_SHOTS=1 --project marketing-shots');

// ── Database (test-only back-dating, as the e2e fixtures do) ───────────────

async function db<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Move an order, its kitchen target and its payments to `at` (UTC in tz-less columns). */
async function retime(orderId: string, at: Date, targetMinutes = 15): Promise<void> {
  const target = new Date(at.getTime() + targetMinutes * 60_000);
  await db(async (c) => {
    await c.query(
      `update orders set created_at = $2::timestamp,
         invoiced_at = case when invoiced_at is null then null else $2::timestamp end,
         estimated_completion_time = case when estimated_completion_time is null then null else $3::timestamp end,
         updated_at = $2::timestamp where id = $1`,
      [orderId, at.toISOString(), target.toISOString()],
    );
    await c.query('update payments set created_at = $2, processed_at = $2 where order_id = $1', [
      orderId,
      at.toISOString(),
    ]);
  });
}

/** How long a table has been seated: its session's start, `minutes` ago. */
async function seatedFor(tableId: string, minutes: number): Promise<void> {
  await db((c) =>
    c.query(
      `update tables set current_session = jsonb_set(current_session, '{startedAt}', to_jsonb($2::text))
        where id = $1 and current_session is not null`,
      [tableId, new Date(Date.now() - minutes * 60_000).toISOString()],
    ),
  );
}

const istDay = (days = 0) => new Date(Date.now() + IST_MS + days * 86_400_000).toISOString().slice(0, 10);
const istInstant = (days: number, hhmm: string) => new Date(`${istDay(days)}T${hhmm}:00+05:30`);
const istMinutesNow = () => {
  const d = new Date(Date.now() + IST_MS);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
};
const hhmm = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

// ── Seed ────────────────────────────────────────────────────────────────────

type Line = { menuItemId: string; name: string; quantity: number; basePrice: number; modifiers?: unknown };
interface Dish {
  id: string;
  name: string;
  price: number;
}
type Menu = Record<
  | 'dosa'
  | 'ghee'
  | 'idli'
  | 'paneer'
  | 'naan'
  | 'thali'
  | 'dal'
  | 'filter'
  | 'chai'
  | 'soda'
  | 'lassi'
  | 'cold',
  Dish
>;

interface Seed {
  host: Owner;
  manager: TeamMemberFixture;
  staff: TeamMemberFixture;
  menu: Menu;
  tables: Record<string, string>;
  countId: string;
  customerId: string;
}

const biz = (host: Owner) => `/api/v1/business/${host.business.id}`;
const line = (d: Dish, quantity = 1, note?: string): Line => ({
  menuItemId: d.id,
  name: d.name,
  quantity,
  basePrice: d.price,
  ...(note ? { modifiers: { specialInstructions: note } } : {}),
});

async function order(
  host: Owner,
  body: { orderType: 'dine_in' | 'takeaway'; tableId?: string; items: Line[]; customerId?: string },
  as: Owner['call'] = host.call,
): Promise<{ id: string; orderNumber: string; items: { id: string }[] }> {
  const r = await as<{ order: { id: string; orderNumber: string; items: { id: string }[] } }>(
    'POST',
    `${biz(host)}/orders`,
    { ...body, idempotencyKey: key() },
  );
  return r.order;
}

const METHODS = ['upi', 'cash', 'upi', 'card', 'upi', 'cash', 'upi'] as const;

/** A paid, completed order at `at` (dine-in or takeaway). */
async function paidSale(
  host: Owner,
  items: Line[],
  at: Date | null,
  i: number,
  extra: { customerId?: string; tableId?: string; as?: Owner['call'] } = {},
): Promise<{ orderId: string; total: number }> {
  const method = METHODS[i % METHODS.length]!;
  const o = await order(
    host,
    {
      orderType: extra.tableId ? 'dine_in' : 'takeaway',
      items,
      ...(extra.tableId ? { tableId: extra.tableId } : {}),
      ...(extra.customerId ? { customerId: extra.customerId } : {}),
    },
    extra.as,
  );
  const total = await orderTotal(host, o.id);
  await (extra.as ?? host.call)('POST', `${biz(host)}/payments`, {
    orderId: o.id,
    amount: total,
    method,
    ...(method === 'cash' ? { cashReceived: total } : {}),
    ...(method !== 'cash' ? { transactionReference: `${method.toUpperCase()}${Math.floor(1e8 + Math.random() * 9e8)}` } : {}),
    idempotencyKey: key(),
  });
  await host.call('PATCH', `${biz(host)}/orders/${o.id}/status`, { status: 'completed' }).catch(() => undefined);
  if (at) await retime(o.id, at);
  return { orderId: o.id, total };
}

async function seedMenu(host: Owner): Promise<Menu> {
  const base = `${biz(host)}/menu`;
  const id = (r: Record<string, unknown>, k: string) => ((r[k] as { id: string } | undefined)?.id ?? (r.id as string));
  const cat = async (name: string, requiresKitchen: boolean) =>
    id(await host.call<Record<string, unknown>>('POST', `${base}/categories`, { name, requiresKitchen }), 'category');
  const southIndian = await cat('South Indian', true);
  const northIndian = await cat('North Indian', true);
  const meals = await cat('Meals', true);
  const beverages = await cat('Beverages', false);
  const img = (n: string) => `${FOOD_HOST}/${n}.jpg`;
  const dish = async (
    name: string,
    price: number,
    categoryId: string,
    extra: Record<string, unknown> = {},
  ): Promise<Dish> => {
    const r = await host.call<Record<string, unknown>>('POST', `${base}/items`, {
      name,
      price,
      categoryId,
      isVegetarian: true,
      taxCode: '996331',
      customTaxRate: 5,
      ...extra,
    });
    return { id: id(r, 'item'), name, price };
  };
  return {
    dosa: await dish('Masala dosa', 120, southIndian, {
      description: 'Crisp rice crêpe, potato masala, sambar and coconut chutney.',
      image: img('dosa'),
    }),
    ghee: await dish('Ghee roast dosa', 150, southIndian, {
      description: 'Paper-thin dosa roasted in ghee, with chutneys.',
    }),
    idli: await dish('Idli vada', 90, southIndian, { description: 'Two idlis, one medu vada, sambar.' }),
    paneer: await dish('Paneer tikka', 260, northIndian, {
      description: 'Charred cottage cheese, mint chutney, pickled onions.',
      image: img('paneer'),
    }),
    naan: await dish('Butter naan', 50, northIndian),
    dal: await dish('Dal makhani', 220, northIndian, { description: 'Black lentils slow-cooked overnight, butter, cream.' }),
    thali: await dish('Veg thali', 220, meals, {
      description: 'Rice, two curries, dal, roti, curd, pickle and a sweet.',
    }),
    filter: await dish('Filter coffee', 60, beverages, { image: img('coffee'), description: 'Madras-style, with chicory.' }),
    chai: await dish('Masala chai', 40, beverages, { image: img('chai') }),
    soda: await dish('Lime soda', 70, beverages, { description: 'Sweet, salted or mixed.' }),
    lassi: await dish('Sweet lassi', 80, beverages),
    cold: await dish('Cold coffee', 110, beverages),
  };
}

/** Twelve tables in one room, with walls, the bar and the kitchen pass. */
async function seedFloor(host: Owner): Promise<Record<string, string>> {
  await host.call('POST', `${biz(host)}/floor-areas`, { name: 'Main hall', width: 1400, height: 900 }).catch(() => undefined);
  const area = (await floorAreas(host)).find((a) => a.name === 'Main hall') ?? (await floorAreas(host))[0]!;
  const rows: [string, number, string, number, number, number?][] = [
    ['T1', 4, 'booth', 60, 90],
    ['T2', 4, 'booth', 60, 300],
    ['T3', 6, 'booth', 60, 510],
    ['T4', 2, 'round', 380, 110],
    ['T5', 4, 'round', 540, 100],
    ['T6', 4, 'square', 720, 100],
    ['T7', 6, 'rectangle', 380, 350],
    ['T8', 8, 'rectangle', 640, 340, 90],
    ['T9', 4, 'square', 400, 600],
    ['T10', 2, 'square', 580, 620],
    ['T11', 8, 'oval', 740, 620],
    ['T12', 2, 'high_top', 1060, 200],
  ];
  const out: Record<string, string> = {};
  for (const [n, capacity, shape, x, y, rotation] of rows) {
    const r = await host.call<Record<string, unknown>>('POST', `${biz(host)}/tables`, {
      tableNumber: n,
      displayName: n,
      capacity,
      shape,
      areaId: area.id,
      position: { x, y },
      ...(rotation ? { rotation } : {}),
    });
    out[n] = ((r.table as { id: string } | undefined)?.id ?? r.id) as string;
  }
  const fresh = (await floorAreas(host)).find((a) => a.id === area.id)!;
  const live = await host.call<{
    areas: {
      id: string;
      tables: {
        id: string;
        position: { x: number; y: number };
        dimensions: { width: number; height: number };
        rotation: number;
        shape: string;
      }[];
    }[];
  }>('GET', `${biz(host)}/floor-areas`);
  await host.call('PUT', `${biz(host)}/floor-areas/${area.id}/layout`, {
    expectedVersion: fresh.layoutVersion,
    tables: live.areas
      .find((a) => a.id === area.id)!
      .tables.map((t) => ({
        id: t.id,
        x: t.position.x,
        y: t.position.y,
        width: t.dimensions.width,
        height: t.dimensions.height,
        rotation: t.rotation ?? 0,
        shape: t.shape,
      })),
    fixtures: [
      { kind: 'zone', x: 20, y: 30, width: 280, height: 760, rotation: 0, label: 'BOOTHS' },
      { kind: 'wall', x: 0, y: 0, width: 1400, height: 10, rotation: 0 },
      { kind: 'wall', x: 0, y: 0, width: 10, height: 900, rotation: 0 },
      { kind: 'wall', x: 1390, y: 0, width: 10, height: 900, rotation: 0 },
      { kind: 'wall', x: 0, y: 890, width: 620, height: 10, rotation: 0 },
      { kind: 'wall', x: 760, y: 890, width: 640, height: 10, rotation: 0 },
      { kind: 'door', x: 620, y: 810, width: 90, height: 80, rotation: 0 },
      { kind: 'entrance', x: 620, y: 880, width: 140, height: 20, rotation: 0, label: 'Entrance' },
      { kind: 'window', x: 380, y: 2, width: 200, height: 6, rotation: 0 },
      { kind: 'window', x: 700, y: 2, width: 200, height: 6, rotation: 0 },
      { kind: 'bar_counter', x: 1200, y: 60, width: 60, height: 420, rotation: 0, label: 'Bar' },
      { kind: 'kitchen_pass', x: 1080, y: 600, width: 260, height: 44, rotation: 0 },
      { kind: 'cashier', x: 1120, y: 720, width: 140, height: 56, rotation: 0 },
      { kind: 'pillar', x: 600, y: 500, width: 36, height: 36, rotation: 0 },
      { kind: 'plant', x: 330, y: 820, width: 44, height: 44, rotation: 0 },
      { kind: 'plant', x: 1300, y: 820, width: 44, height: 44, rotation: 0 },
      { kind: 'restroom', x: 880, y: 780, width: 160, height: 100, rotation: 0, label: 'Restrooms' },
    ],
  });
  return out;
}

/** Orders per hour, lunch and dinner (index = hour). */
const SHAPE: Record<number, number> = { 8: 1, 9: 2, 10: 2, 11: 3, 12: 5, 13: 6, 14: 3, 15: 2, 16: 2, 17: 2, 18: 3, 19: 6, 20: 7, 21: 4, 22: 2 };

async function seed(): Promise<Seed> {
  const host = await teamOwner(`mkt-own-${Date.now()}`, 'Masala Junction', 'Ananya Rao', { realEmail: true });
  await grantFeatures(host.business.id, [
    'pos',
    'orders',
    'menu',
    'customers',
    'tables',
    'kds',
    'reservations',
    'qr-ordering',
    'inventory',
    'expenses',
    'team',
    'analytics',
    'loyalty',
    'scheduling',
    'coupons',
    'ai-assistant',
  ]);
  // The owner's own session, after the rename (names are read live).
  host.call = await apiSession(host.email);
  const tag = host.business.slug.slice(-6);
  const manager = await teamMember(host, `mkt-mgr-${tag}`, 'manager', 'Arjun Menon', host.call, { realEmail: true });
  const staff = await teamMember(host, `mkt-stf-${tag}`, 'staff', 'Priya Nair', host.call, { realEmail: true });

  // GST first: tax is fixed on each order when it is made.
  await host.call('PATCH', `${biz(host)}/settings`, { serviceCharge: 0 }).catch(() => undefined);
  await host.call('PUT', `${biz(host)}/tax/settings`, {
    enabled: true,
    regime: 'gst_india',
    registrationNumber: GSTIN,
    legalName: 'Masala Junction Foods LLP',
    regionCode: '29',
    regionName: 'Karnataka',
    defaultTaxRate: 5,
    invoicePrefix: 'MJ',
    financialYearStart: 4,
    gstConfig: { placeOfSupply: '29', compositionScheme: false },
  });
  await host.call('PUT', `${biz(host)}/qr/settings`, {
    enabled: true,
    vpa: 'masalajunction@okaxis',
    merchantName: 'Masala Junction',
  });
  await enableLoyalty(host);
  await enableQrOrdering(host);

  const menu = await seedMenu(host);
  const tables = await seedFloor(host);
  await host.call('POST', `${biz(host)}/qr/tables/all`).catch(() => undefined);
  const m = menu;
  const pool: Line[][] = [
    [line(m.dosa, 2), line(m.filter, 2)],
    [line(m.thali), line(m.lassi)],
    [line(m.paneer), line(m.naan, 3), line(m.dal)],
    [line(m.idli), line(m.filter)],
    [line(m.ghee), line(m.chai, 2)],
    [line(m.thali, 2), line(m.soda, 2)],
    [line(m.paneer), line(m.naan, 2), line(m.cold)],
    [line(m.dosa), line(m.idli), line(m.filter, 3)],
    [line(m.dal), line(m.naan, 2), line(m.lassi)],
    [line(m.chai, 4)],
  ];
  const pick = (i: number) => pool[(i * 7 + 3) % pool.length]!;

  // Customers, with loyalty: visits over the last three weeks.
  const guests: { id: string; name: string }[] = [];
  for (const [name, last4, email, tags] of [
    ['Kavya Iyer', '3210', 'kavya.iyer@example.in', ['Regular', 'Office lunch']],
    ['Rahul Sharma', '4417', null, ['Regular']],
    ['Sneha Reddy', '9082', 'sneha.reddy@example.in', []],
    ['Vikram Shetty', '1200', null, []],
    ['Divya Pillai', '5521', null, ['Weekend brunch']],
  ] as const) {
    const r = await host.call<{ customer: { id: string } }>('POST', `${biz(host)}/customers`, {
      name,
      phone: mobile(last4),
      ...(email ? { email } : {}),
      ...(tags.length ? { tags } : {}),
      ...(name === 'Kavya Iyer' ? { notes: 'Prefers booth T2. Filter coffee, less sugar.' } : {}),
    });
    guests.push({ id: r.customer.id, name });
  }
  let n = 0;
  for (const [gi, visits] of [
    [0, 7],
    [1, 4],
    [2, 3],
    [3, 2],
    [4, 2],
  ] as const) {
    for (let v = 0; v < visits; v++) {
      const days = -(1 + ((v * 3 + gi) % 19));
      await paidSale(host, pick(n), istInstant(days, hhmm(12 * 60 + ((v * 37 + gi * 11) % 180))), n++, {
        customerId: guests[gi]!.id,
      });
    }
  }
  const b2b = await host.call<{ customer: { id: string } }>('POST', `${biz(host)}/customers`, {
    name: 'Brightline Software Pvt Ltd',
    phone: mobile('7734'),
    taxId: BUYER_GSTIN,
  });
  await paidSale(host, [line(m.thali, 18), line(m.lassi, 18)], istInstant(-4, '13:10'), n++, { customerId: b2b.customer.id });
  // One bill sent back this month: a credit note on the GST view.
  {
    const sent = await paidSale(host, [line(m.paneer), line(m.naan, 2)], istInstant(-3, '20:40'), n++);
    const pays = await host.call<{ payments: { id: string }[] }>('GET', `${biz(host)}/payments/order/${sent.orderId}`);
    const pay = pays.payments[0];
    if (pay)
      await host.call('POST', `${biz(host)}/payments/${pay.id}/refund`, {
        amount: Math.round(sent.total * 100) / 100,
        refundMethod: 'cash',
        reason: 'Paneer tikka sent back cold',
        idempotencyKey: key(),
      });
  }

  // The trading history: the last two weeks lightly, the same weekday last week in full.
  for (let d = 1; d <= 13; d++) {
    const count = d === 7 ? 0 : 4 + ((d * 5) % 4);
    for (let k = 0; k < count; k++) {
      await paidSale(host, pick(n), istInstant(-d, hhmm(9 * 60 + Math.floor((k * 13 * 60) / count) + ((k * 17) % 50))), n++);
    }
  }
  for (const [hourText, count] of Object.entries(SHAPE)) {
    for (let k = 0; k < count; k++) {
      await paidSale(host, pick(n), istInstant(-7, hhmm(Number(hourText) * 60 + Math.floor(((k + 0.5) * 60) / count))), n++);
    }
  }

  // Yesterday's drawer, closed ₹20 short; today's opened by Priya with the float.
  await seedClosedSession(host, {
    openedBy: staff.userId,
    closedBy: manager.userId,
    openedAt: istAt(1, '08:50'),
    closedAt: istAt(1, '23:05'),
    opening: 2000,
    expected: 9460,
    actual: 9440,
    notes: 'Short ₹20: change given from the till for a ₹2,000 note',
  });
  await openDrawer(staff.call, host, 2000);

  // Today, up to five minutes ago (before 11:00 IST the service is the small hours).
  const now = istMinutesNow();
  const today: number[] = [];
  for (const [hourText, count] of Object.entries(SHAPE)) {
    for (let k = 0; k < count; k++) {
      const at = Number(hourText) * 60 + Math.floor(((k + 0.5) * 60) / count);
      if (at <= now - 5) today.push(at);
    }
  }
  if (today.length < 8) {
    for (let k = 0; k < 10 && now > 30; k++) today.push(Math.floor(10 + ((now - 20) * k) / 10));
  }
  for (const at of today.sort((a, b) => a - b)) {
    await paidSale(host, pick(n), new Date(Date.now() - (now - at) * 60_000), n++, { as: staff.call });
  }

  // On the floor: seated tables with orders in the kitchen, one past its target.
  const tb = tables;
  const late = await order(host, {
    orderType: 'dine_in',
    tableId: tb.T2!,
    items: [line(m.paneer), line(m.naan, 3), line(m.dal), line(m.lassi, 2)],
  });
  await retime(late.id, new Date(Date.now() - 24 * 60_000));
  const t8 = await order(host, {
    orderType: 'dine_in',
    tableId: tb.T8!,
    items: [line(m.thali, 3), line(m.dosa, 2), line(m.chai, 5, 'Less sugar')],
  });
  await retime(t8.id, new Date(Date.now() - 11 * 60_000));
  await host.call('PATCH', `${biz(host)}/orders/${t8.id}/items/${t8.items[0]!.id}/status`, { status: 'preparing' }).catch(() => undefined);
  const t5 = await order(host, {
    orderType: 'dine_in',
    tableId: tb.T5!,
    items: [line(m.ghee), line(m.idli, 2), line(m.filter, 2)],
  });
  await retime(t5.id, new Date(Date.now() - 6 * 60_000));
  const parcel = await order(host, {
    orderType: 'takeaway',
    items: [line(m.dosa, 2, 'Pack chutney separately'), line(m.cold)],
  });
  await retime(parcel.id, new Date(Date.now() - 3 * 60_000));
  await host.call('POST', `${biz(host)}/tables/${tb.T7}/session/start`, { customerCount: 5 }).catch(() => undefined);
  // The QR storefront only takes orders from a seated table.
  await host.call('POST', `${biz(host)}/tables/${tb.T4}/session/start`, { customerCount: 2 }).catch(() => undefined);
  const soon = new Date(Date.now() + IST_MS + 45 * 60_000);
  if (soon.toISOString().slice(0, 10) === istDay()) {
    const r = await host
      .call<Record<string, unknown>>('POST', `${biz(host)}/reservations`, {
        customerName: 'Rohan Kulkarni',
        customerPhone: mobile('6650'),
        partySize: 4,
        reservationDate: istDay(),
        reservationTime: `${soon.toISOString().slice(11, 13)}:${String(Math.floor(soon.getUTCMinutes() / 15) * 15).padStart(2, '0')}`,
        tableId: tb.T9,
      })
      .catch((e) => (console.warn('reservation:', String(e)), null));
    const rid = ((r?.reservation as { id: string } | undefined)?.id ?? r?.id) as string | undefined;
    if (rid) await host.call('POST', `${biz(host)}/reservations/${rid}/confirm`).catch(() => undefined);
  }

  for (const [t, minutes] of [
    ['T2', 31],
    ['T8', 17],
    ['T5', 9],
    ['T7', 4],
    ['T4', 2],
  ] as const) {
    await seatedFor(tb[t]!, minutes);
  }
  // Setup is done (the dashboard's checklist goes away when it is).
  await host.call('PATCH', `${biz(host)}/onboarding`, { complete: true });

  // Stock, and a full count Priya entered and sent for review.
  const inv = `${biz(host)}/inventory`;
  const stock: Record<string, string> = {};
  for (const [k, body] of [
    ['batter', { name: 'Dosa batter', category: 'raw_materials', displayUnit: 'kg', unitCost: 60, parLevel: 10, openingStock: { qty: 18, unit: 'kg' } }],
    ['paneer', { name: 'Paneer', category: 'dairy', displayUnit: 'kg', unitCost: 380, parLevel: 3, openingStock: { qty: 6.5, unit: 'kg' } }],
    ['milk', { name: 'Milk', category: 'dairy', displayUnit: 'l', unitCost: 56, parLevel: 10, openingStock: { qty: 24, unit: 'l' } }],
    ['ghee', { name: 'Ghee', category: 'dairy', displayUnit: 'kg', unitCost: 620, parLevel: 2, openingStock: { qty: 4, unit: 'kg' } }],
    ['coffee', { name: 'Coffee powder (chicory blend)', category: 'beverages', displayUnit: 'kg', unitCost: 540, parLevel: 1, openingStock: { qty: 3, unit: 'kg' } }],
    ['tea', { name: 'Tea leaves (CTC)', category: 'beverages', displayUnit: 'kg', unitCost: 420, parLevel: 1, openingStock: { qty: 2.5, unit: 'kg' } }],
    ['potato', { name: 'Potato', category: 'vegetables', displayUnit: 'kg', unitCost: 32, parLevel: 10, openingStock: { qty: 22, unit: 'kg' } }],
    ['atta', { name: 'Atta', category: 'raw_materials', displayUnit: 'kg', unitCost: 45, parLevel: 10, openingStock: { qty: 25, unit: 'kg' } }],
    ['rice', { name: 'Sona masoori rice', category: 'raw_materials', displayUnit: 'kg', unitCost: 62, parLevel: 15, openingStock: { qty: 40, unit: 'kg' } }],
    ['cups', { name: 'Takeaway containers', category: 'packaging', kind: 'supply', displayUnit: 'piece', unitCost: 6, parLevel: 200, openingStock: { qty: 420, unit: 'piece' } }],
  ] as const) {
    stock[k] = (await host.call<{ item: { id: string } }>('POST', inv, body)).item.id;
  }
  const { count } = await host.call<{ count: { id: string } }>('POST', `${inv}/counts`, {
    type: 'full',
    idempotencyKey: key(),
  });
  await staff.call('PATCH', `${inv}/counts/${count.id}/lines`, {
    lines: [
      { inventoryItemId: stock.batter, entry: [{ unit: 'kg', qty: 17.2 }] },
      { inventoryItemId: stock.paneer, entry: [{ unit: 'kg', qty: 5.1 }] },
      { inventoryItemId: stock.milk, entry: [{ unit: 'l', qty: 23.5 }] },
      { inventoryItemId: stock.ghee, entry: [{ unit: 'kg', qty: 3.4 }] },
      { inventoryItemId: stock.coffee, entry: [{ unit: 'kg', qty: 3 }] },
      { inventoryItemId: stock.tea, entry: [{ unit: 'kg', qty: 2.4 }] },
      { inventoryItemId: stock.potato, entry: [{ unit: 'kg', qty: 21 }] },
      { inventoryItemId: stock.atta, entry: [{ unit: 'kg', qty: 25 }] },
      { inventoryItemId: stock.rice, entry: [{ unit: 'kg', qty: 38.5 }] },
      { inventoryItemId: stock.cups, entry: [{ unit: 'piece', qty: 405 }] },
    ],
  });
  await staff.call('POST', `${inv}/counts/${count.id}/submit`);

  return { host, manager, staff, menu, tables, countId: count.id, customerId: guests[0]!.id };
}

// ── Capture ─────────────────────────────────────────────────────────────────

async function food(context: BrowserContext): Promise<void> {
  await context.route(`${FOOD_HOST}/**`, (route) => {
    const name = new URL(route.request().url()).pathname.replace(/^\//, '');
    try {
      return route.fulfill({ body: readFileSync(join(FOOD_DIR, name)), contentType: 'image/jpeg' });
    } catch {
      return route.fulfill({ status: 404 });
    }
  });
}

async function staffContext(browser: Browser, email: string): Promise<Page> {
  const context = await browser.newContext({
    deviceScaleFactor: 2,
    reducedMotion: 'reduce',
    timezoneId: 'Asia/Kolkata',
    locale: 'en-IN',
    viewport: { width: 1280, height: 800 },
  });
  await food(context);
  // A shared dev database may carry a platform announcement; no marketing
  // frame shows one.
  await context.route('**/api/v1/announcements/active', (route) => route.fulfill({ json: { announcements: [] } }));
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  for (let attempt = 0; ; attempt++) {
    try {
      await signIn(page, email);
      break;
    } catch (error) {
      if (attempt >= 6) throw error;
      await page.waitForTimeout(20_000);
    }
  }
  await passConsent(page);
  return page;
}

/** The app's own icon-only rail, at any width: only the main surface matters. */
async function collapseRail(page: Page): Promise<void> {
  await page.addStyleTag({
    content: `
      aside[data-rail] { width: 4.5rem !important; padding-inline: 0.5rem !important; }
      aside[data-rail] [data-rail-text] { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border-width: 0; }
      aside[data-rail] [data-rail-hide] { display: none !important; }
      aside[data-rail] [data-rail-item] { justify-content: center; padding-inline: 0; }`,
  });
  await page.waitForTimeout(200);
}

async function open(
  page: Page,
  path: string,
  size: { width: number; height: number },
  theme: 'light' | 'dark' = 'light',
): Promise<void> {
  await page.setViewportSize(size);
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(path);
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  await settle(page);
}

async function shot(page: Page, name: string): Promise<void> {
  // No toasts in a marketing frame.
  await page
    .locator('[data-sonner-toast], [data-toast], [role="status"][data-state="open"]')
    .evaluateAll((els) => els.forEach((e) => ((e as HTMLElement).style.display = 'none')))
    .catch(() => undefined);
  await page.mouse.move(0, 0).catch(() => undefined);
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
  console.log(`shot ${name}`);
}

const want = (name: string) => !ONLY || ONLY.includes(name);

/**
 * The content pages' extra frames (marketing-brief §3.1): kitchen stations
 * with a ready-to-serve category, the takeaway store, the weekly rota,
 * expenses, the assistant, the QR approvals queue and the reports page.
 * Seeded here rather than in seed() so a reused seed gets them too; every
 * call tolerates "already there".
 */
async function seedExtras(s: Seed): Promise<void> {
  const host = s.host;
  const soft = <T>(p: Promise<T>) => p.catch((e: unknown) => console.warn(`extras: ${e instanceof Error ? e.message : String(e)}`));
  await grantFeatures(host.business.id, ['scheduling', 'coupons', 'ai-assistant', 'expenses']);

  // Kitchen stations: the tandoor takes North Indian, the dosa counter South
  // Indian; Beverages is ready to serve (requiresKitchen: false in seedMenu).
  const cats = await soft(
    host.call<{ categories?: { id: string; name: string }[] } | { id: string; name: string }[]>('GET', `${biz(host)}/menu/categories`),
  );
  const list = Array.isArray(cats) ? cats : (cats?.categories ?? []);
  const catId = (name: string) => list.find((c) => c.name === name)?.id;
  const stations = await soft(host.call<{ stations?: { name: string }[] } | { name: string }[]>('GET', `${biz(host)}/kitchen-stations`));
  const have = new Set((Array.isArray(stations) ? stations : (stations?.stations ?? [])).map((x) => x.name));
  for (const [name, cat] of [
    ['Tandoor', 'North Indian'],
    ['Dosa counter', 'South Indian'],
  ] as const) {
    const id = catId(cat);
    if (!have.has(name) && id) await soft(host.call('POST', `${biz(host)}/kitchen-stations`, { name, categoryIds: [id] }));
  }

  // Takeaway ordering online: pickup only, pay at the counter.
  await soft(
    host.call('PUT', `${biz(host)}/online-ordering/settings`, {
      enabled: true,
      acceptsTakeaway: true,
      acceptsDelivery: false,
      acceptedPaymentMethods: ['cash', 'card'],
      estimatedPrepTime: 20,
      minOrderAmount: 0,
    }),
  );

  // This week's rota for Arjun and Priya.
  const monday = istMonday(0);
  for (let d = 0; d < 6; d++) {
    const date = plusDays(monday, d);
    await soft(seedShift(host, { businessUserId: s.manager.id, date, startTime: '11:00', endTime: '19:00', breakMinutes: 30 }));
    await soft(seedShift(host, { businessUserId: s.staff.id, date, startTime: d % 2 ? '16:00' : '12:00', endTime: d % 2 ? '23:00' : '20:00', breakMinutes: 30 }));
  }

  // A few of this month's expenses (once: a reused seed already has them).
  const already = await db(async (cl) => {
    const r = await cl.query<{ n: string }>('select count(*)::text as n from expenses where restaurant_id = $1', [host.business.id]);
    return Number(r.rows[0]?.n ?? 0);
  }).catch(() => 0);
  const c = already > 0 ? null : await soft(seedCategories(host));
  if (c) {
    const rows = [
      { title: 'Vegetables, KR Market', amount: 4860, categoryId: c.groceries, expenseDate: istKey(-1), paymentMethod: 'upi' as const, vendorName: 'Sri Lakshmi Vegetables' },
      { title: 'Gas cylinders (2)', amount: 3790, categoryId: c.supplies, expenseDate: istKey(-3), paymentMethod: 'cash' as const },
      { title: 'Electricity, September', amount: 11240, categoryId: c.utilities, expenseDate: istKey(-5), paymentMethod: 'upi' as const, vendorName: 'BESCOM' },
      { title: 'Tandoor repair', amount: 2500, categoryId: c.repairs, expenseDate: istKey(-6), paymentMethod: 'cash' as const },
    ];
    for (const r of rows) await soft(addExpense(host.call, host, r));
  }
}


// POS helpers (pos.shots.ts).
const tile = (p: Page, name: string) =>
  p.locator('[data-tile-button]').filter({ hasText: name }).filter({ visible: true }).first();

async function freshTill(page: Page, base: string, size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(`${base}/pos`);
  await page.evaluate(() => {
    for (const k of Object.keys(localStorage)) if (k.includes('pos-')) localStorage.removeItem(k);
  });
  await page.goto(`${base}/pos`);
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  await settle(page);
  await tile(page, 'Masala dosa').waitFor();
}

async function dineInBill(page: Page, table: string): Promise<void> {
  await tile(page, 'Masala dosa').click();
  await tile(page, 'Paneer tikka').click();
  await tile(page, 'Butter naan').click();
  await tile(page, 'Butter naan').click();
  await tile(page, 'Filter coffee').click();
  await tile(page, 'Filter coffee').click();
  const ticket = page.getByRole('region', { name: /New order/ }).filter({ visible: true });
  await ticket.getByRole('button', { name: 'Choose a table' }).click();
  await page.getByRole('button', { name: new RegExp(`^(Table )?${table}\\W+Free`) }).click();
  await page.locator('[data-quote-total]').filter({ visible: true }).first().waitFor();
}

test('marketing shots', async ({ browser }) => {
  test.setTimeout(5_400_000);
  mkdirSync(OUT, { recursive: true });
  const seedFile = join(OUT, 'seed.json');
  let s: Seed;
  if (process.env.MARKETING_REUSE_SEED && existsSync(seedFile)) {
    // Re-shoot against the last seed (iteration only; time-relative states age).
    const saved = JSON.parse(readFileSync(seedFile, 'utf8')) as Omit<Seed, 'host' | 'manager' | 'staff'> & {
      host: Omit<Owner, 'call'>;
      manager: Omit<TeamMemberFixture, 'call'>;
      staff: Omit<TeamMemberFixture, 'call'>;
    };
    s = {
      ...saved,
      host: { ...saved.host, call: await apiSession(saved.host.email) },
      manager: { ...saved.manager, call: await apiSession(saved.manager.email) },
      staff: { ...saved.staff, call: await apiSession(saved.staff.email) },
    };
  } else {
    s = await seed();
    writeFileSync(seedFile, JSON.stringify(s, (k, v) => (k === 'call' ? undefined : v), 2));
  }
  const base = s.host.business.base;
  console.log(`seeded ${s.host.business.name} at ${base}`);

  const owner = await staffContext(browser, s.host.email);
  const desktop = { width: 1280, height: 800 };

  // KDS: 1920 × 1080, dark (its own default), one ticket late.
  if (want('kds-queue')) {
    await open(owner, `${base}/dashboard`, desktop);
    await owner.evaluate(() => {
      for (const k of Object.keys(localStorage)) if (k.includes('kds-')) localStorage.removeItem(k);
      // Sound muted on this screen (STORAGE_KEYS.kdsMuted, device scope): no "Sound is blocked" pill.
      localStorage.setItem('device:kds-muted', JSON.stringify({ v: true, at: Date.now() }));
    });
    await open(owner, `${base}/kitchen-display/orders`, { width: 1920, height: 1080 }, 'dark');
    // Any key or tap on the page unlocks audio (ORD-FR-58), which drops the
    // "Sound is blocked" pill; mute alone doesn't hide it.
    await owner.keyboard.press('Shift');
    await owner.mouse.click(960, 1040);
    await owner
      .getByRole('button', { name: /Sound is blocked/ })
      .waitFor({ state: 'hidden', timeout: 5_000 })
      .catch(() => console.warn('kds: sound pill still showing'));
    await owner.getByText(/late by \d+ min/i).first().waitFor({ timeout: 20_000 }).catch(() => console.warn('kds: no late label'));
    await shot(owner, 'kds-queue');
  }

  if (want('tables-floor')) {
    await open(owner, `${base}/dashboard`, desktop);
    await owner.evaluate(() => {
      for (const k of Object.keys(localStorage)) if (k.includes('tables-')) localStorage.removeItem(k);
    });
    await open(owner, `${base}/tables/layout`, { width: 1440, height: 900 });
    await owner.getByRole('button', { name: /^T2\b/ }).first().waitFor();
    await collapseRail(owner);
    await shot(owner, 'tables-floor');
  }

  if (want('qr-print')) {
    await open(owner, `${base}/tables/qr/print?layout=tent`, desktop);
    await owner.locator('img, svg').first().waitFor();
    await collapseRail(owner);
    await shot(owner, 'qr-print');
  }

  if (want('gst-month')) {
    await open(owner, `${base}/gst`, desktop);
    await owner.getByText(/payable/i).first().waitFor();
    await collapseRail(owner);
    await shot(owner, 'gst-month');
  }

  if (want('inventory-count')) {
    await open(owner, `${base}/inventory/counts/${s.countId}?step=review`, desktop);
    await owner.getByRole('heading', { name: /Outside tolerance|Review/ }).first().waitFor().catch(() => undefined);
    await collapseRail(owner);
    await shot(owner, 'inventory-count');
  }

  if (want('dashboard-owner')) {
    await open(owner, `${base}/dashboard`, desktop);
    await owner.locator('[data-home]').waitFor();
    await owner
      .locator('[data-comparison-bars], [data-first-day]')
      .first()
      .waitFor({ timeout: 15_000 })
      .catch(() => undefined);
    await owner.waitForTimeout(900);
    await shot(owner, 'dashboard-owner');
  }

  // POS: building a dine-in bill doesn't send anything; the payment shot charges a takeaway.
  if (want('pos-hero')) {
    await freshTill(owner, base, { width: 1440, height: 900 });
    await dineInBill(owner, 'T6');
    await shot(owner, 'pos-hero');
  }
  if (want('pos-dine-in')) {
    await freshTill(owner, base, desktop);
    await dineInBill(owner, 'T6');
    await shot(owner, 'pos-dine-in');
  }
  if (want('pos-phone')) {
    await freshTill(owner, base, { width: 390, height: 844 });
    await tile(owner, 'Masala dosa').click();
    await tile(owner, 'Filter coffee').click();
    await tile(owner, 'Filter coffee').click();
    await tile(owner, 'Idli vada').click();
    await owner.getByRole('button', { name: /view order|No items yet/i }).click();
    await owner.getByRole('dialog', { name: 'Order' }).waitFor();
    await owner.locator('[data-quote-total]').filter({ visible: true }).first().waitFor();
    await shot(owner, 'pos-phone');
  }
  if (want('pos-payment-upi')) {
    await freshTill(owner, base, desktop);
    await tile(owner, 'Veg thali').click();
    await tile(owner, 'Veg thali').click();
    await tile(owner, 'Sweet lassi').click();
    await tile(owner, 'Masala chai').click();
    const ticket = owner.getByRole('region', { name: /New order/ }).filter({ visible: true });
    await ticket.getByRole('button', { name: /^Order type/ }).click();
    await owner.getByRole('menuitem', { name: 'Takeaway' }).click();
    await owner.locator('[data-quote-total]').filter({ visible: true }).first().waitFor();
    await owner.getByRole('complementary', { name: 'Order' }).getByRole('button', { name: /^Charge/ }).click();
    const pay = owner.getByRole('region', { name: 'Take payment' }).filter({ visible: true });
    await pay.waitFor();
    await pay.getByRole('radio', { name: 'UPI' }).click();
    await owner.waitForTimeout(1200);
    await shot(owner, 'pos-payment-upi');
  }
  await owner.context().close();

  // Drawer close: Arjun counts ₹20 short of what the till expects.
  if (want('drawer-close')) {
    const mgr = await staffContext(browser, s.manager.email);
    await open(mgr, `${base}/cash-drawer`, desktop);
    await mgr.getByRole('button', { name: 'Close drawer' }).first().click();
    const d = mgr.getByRole('dialog');
    await d.waitFor();
    await mgr.waitForTimeout(300);
    const text = (await d.getByText(/^Expected ₹/).textContent()) ?? '';
    const expected = Number((/₹([\d,]+\.\d{2})/.exec(text)?.[1] ?? '0').replace(/,/g, ''));
    let rest = Math.round((expected - 20) * 100) / 100;
    const notes: [string, number][] = [
      ['₹500 notes', 500],
      ['₹200 notes', 200],
      ['₹100 notes', 100],
      ['₹50 notes', 50],
      ['₹20 notes', 20],
      ['₹10 notes', 10],
    ];
    for (const [label, value] of notes) {
      const box = d.getByRole('textbox', { name: `Number of ${label}` });
      if (!(await box.count())) continue;
      const k = Math.floor(rest / value);
      if (k > 0) {
        await box.fill(String(k));
        rest = Math.round((rest - k * value) * 100) / 100;
      }
    }
    if (rest > 0) await d.getByRole('textbox', { name: 'Number of ₹1 coins' }).fill(String(Math.round(rest)));
    await d.getByLabel(/Notes/).fill('Short ₹20: change for a ₹2,000 note at dinner');
    await d.getByRole('button', { name: 'Close drawer' }).click();
    await mgr.getByRole('dialog', { name: 'Close the drawer?' }).waitFor();
    await collapseRail(mgr);
    await shot(mgr, 'drawer-close');
    await mgr.context().close();
  }

  // Customer profile, as staff: the phone is masked.
  if (want('customer-profile')) {
    const stf = await staffContext(browser, s.staff.email);
    await open(stf, `${base}/customers?customer=${s.customerId}`, desktop);
    await stf.getByRole('dialog').or(stf.getByRole('heading', { name: 'Kavya Iyer' })).first().waitFor();
    await stf.waitForTimeout(800);
    await collapseRail(stf);
    await shot(stf, 'customer-profile');
    await stf.context().close();
  }

  // The guest QR storefront at a seated table, on a phone.
  if (want('store-menu') || want('store-cart') || want('store-status')) {
    const guest = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      colorScheme: 'light',
      reducedMotion: 'reduce',
      timezoneId: 'Asia/Kolkata',
      locale: 'en-IN',
    });
    await food(guest);
    const g = await guest.newPage();
    g.setDefaultTimeout(30_000);
    // The printed code carries the table's secret (`?t=`), as the tent card does.
    const qrToken = await db(async (c) => {
      const r = await c.query<{ qr_token: string | null }>('select qr_token from tables where id = $1', [s.tables.T4]);
      return r.rows[0]?.qr_token ?? null;
    });
    await g.goto(`/order/${s.host.business.slug}/T4${qrToken ? `?t=${encodeURIComponent(qrToken)}` : ''}`);
    await g.waitForLoadState('networkidle').catch(() => undefined);
    await g.getByRole('button', { name: 'Add Masala dosa' }).first().waitFor();
    if (want('store-menu')) await shot(g, 'store-menu');
    await g.getByRole('button', { name: 'Add Masala dosa' }).first().click();
    await g.getByRole('button', { name: 'Add Paneer tikka' }).first().click();
    await g.getByRole('button', { name: 'Add Filter coffee' }).first().click();
    await g.getByRole('button', { name: 'Add Filter coffee' }).first().click().catch(() => undefined);
    await g.waitForTimeout(600);
    await g.getByRole('button', { name: /View cart|^Cart, \d+ items/ }).first().click();
    const cart = g.getByRole('dialog', { name: 'Your order' });
    await cart.waitFor();
    await g.waitForTimeout(500);
    if (want('store-cart')) await shot(g, 'store-cart');
    if (want('store-status')) {
      await cart.getByRole('button', { name: /Continue/ }).click();
      await g.getByLabel('Name').fill('Meera Krishnan');
      await g.getByLabel('Mobile number').fill('98450 12345');
      await g.getByRole('button', { name: /Send order to the (kitchen|restaurant)/ }).click();
      // The simple QR flow (pay at the end) lands on "Sent to the restaurant";
      // the older one asked how to pay first.
      await g.getByText(/is with the restaurant|Sent to the restaurant/).first().waitFor();
      const payAtCounter = g.getByRole('button', { name: 'Pay at the counter' });
      if (await payAtCounter.isVisible().catch(() => false)) {
        await payAtCounter.click();
        await g.waitForURL(/\/order\/track\//);
      }
      // The floor accepts it, as a manager would from the approvals queue.
      const pending = await s.host.call<{ orders: { id: string; status: string }[] }>(
        'GET',
        `${biz(s.host)}/orders?status=pending_approval&limit=10`,
      );
      const placed = pending.orders.find((o) => o.status === 'pending_approval');
      if (placed) {
        await accept(s.host, placed.id);
        await sleep(1500);
        await g.reload();
        await g.waitForLoadState('networkidle').catch(() => undefined);
      }
      await g.waitForTimeout(1200);
      await shot(g, 'store-status');
    }
    await guest.close();
  }

  // ── Content-page frames (marketing-brief §3.1) ──────────────────────────
  await seedExtras(s).catch((e: unknown) => console.warn(`extras failed: ${String(e)}`));
  const extra = async (name: string, fn: () => Promise<void>) => {
    if (!want(name)) return;
    try {
      await fn();
    } catch (e) {
      console.warn(`shot ${name} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  {
    const o = await staffContext(browser, s.host.email);
    await extra('kitchen-stations', async () => {
      await open(o, `${base}/settings/kitchen-stations`, desktop);
      await o.getByText('Tandoor').first().waitFor({ timeout: 15_000 });
      await collapseRail(o);
      await shot(o, 'kitchen-stations');
    });
    await extra('team-schedule', async () => {
      await open(o, `${base}/team/schedule`, desktop);
      await o.getByText('Arjun Menon').first().waitFor({ timeout: 15_000 });
      await collapseRail(o);
      await shot(o, 'team-schedule');
    });
    await extra('expenses-month', async () => {
      await open(o, `${base}/expenses/month`, desktop);
      await o.getByRole('heading', { name: /Expenses/ }).first().waitFor({ timeout: 15_000 });
      await o.getByText(/Vegetables, KR Market|Electricity|Gas cylinders/).first().waitFor({ timeout: 10_000 }).catch(() => console.warn('expenses: rows not visible'));
      await collapseRail(o);
      await shot(o, 'expenses-month');
    });
    await extra('reports', async () => {
      await open(o, `${base}/dashboard/reports`, desktop);
      await o.getByRole('heading').first().waitFor();
      await o.waitForTimeout(1500);
      await collapseRail(o);
      await shot(o, 'reports');
    });
    await extra('assistant', async () => {
      await open(o, `${base}/assistant/new`, desktop);
      // Accept the first-use notice, as an owner does once, so the frame shows the assistant itself.
      const understand = o.getByRole('checkbox', { name: 'I understand' });
      if (await understand.isVisible().catch(() => false)) {
        await understand.check();
        await o.getByRole('button', { name: 'Start using the assistant' }).click();
        await o.waitForTimeout(800);
      }
      await o.getByRole('textbox').first().waitFor({ timeout: 15_000 });
      await collapseRail(o);
      await shot(o, 'assistant');
    });
    await o.context().close();
  }

  // The takeaway store, on a phone.
  await extra('online-store', async () => {
    const guest = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      colorScheme: 'light',
      reducedMotion: 'reduce',
      timezoneId: 'Asia/Kolkata',
      locale: 'en-IN',
    });
    await food(guest);
    const g = await guest.newPage();
    g.setDefaultTimeout(30_000);
    await g.goto(`/order-online/${s.host.business.slug}`);
    await g.waitForLoadState('networkidle').catch(() => undefined);
    await g.getByText('Masala dosa').first().waitFor();
    await g.waitForTimeout(800);
    await shot(g, 'online-store');
    await guest.close();
  });

});
