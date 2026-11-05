import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  expect,
  request as apiRequest,
  test,
  type Browser,
  type BrowserContext,
  type Page,
  type Route,
} from '@playwright/test';
import { setFeature } from './catalog-fixtures';
import { routeFood, storeOwner, type StoreSeed } from './store-fixtures';
import { proPlan } from './team-fixtures';
import { db, forgetGuest, signInGuest, type GuestAccount } from './guest-hub-fixtures';
import { expectNoA11yViolations, grantFeatures } from './support';

/**
 * MAP-5 (maps-plan §5): the delivery tracker on Mapbox GL. Preparing (no
 * rider) → on the way (the rider's dot, the route line from Directions, the
 * ETA line "Arriving in about N minutes · rider X away") → arriving (no dot)
 * → delivered (no dot, no route, no more Directions requests). The route is
 * asked for once and reused after a reload; Mapbox only ever gets
 * coordinates (checked: no guest or rider name or phone in any URL); the
 * rider's point is never sent before the trip or after delivery.
 *
 * Needs a guest host whose web server has `PUBLIC_MAPBOX_TOKEN`
 * (`E2E_MAPBOX=1`); without one only the Leaflet fallback test runs.
 * Mapbox is mocked unless `MAP5_REAL=1` (real tiles and Directions for the
 * PR's screenshots, `MAP5_SHOTS_DIR`).
 *
 *   E2E_GUEST_ORIGIN  the guest host
 */

const GUEST = process.env.E2E_GUEST_ORIGIN ?? '';
const REAL = process.env.MAP5_REAL === '1';
const SHOTS = process.env.MAP5_SHOTS_DIR ?? '';
const MAPBOX = process.env.E2E_MAPBOX === '1';

test.describe.configure({ mode: 'serial' });
test.skip(!GUEST, 'needs E2E_GUEST_ORIGIN');

// Bengaluru, Koramangala: the outlet, the guest's home ~0.9 km away, and the rider on the way (~490 m out).
const OUTLET = { latitude: 12.9352, longitude: 77.6245 };
const HOME = { latitude: 12.941123, longitude: 77.630456 };
const RIDER = { lat: 12.938104, lng: 77.627219 };
const GUEST_NAME = 'Asha Rao';
const RIDER_NAME = 'Ravi Kumar';
const RIDER_PHONE = '9876500031';

let seed: StoreSeed;
let account: GuestAccount | null = null;
let driverId = '';
let token = '';
let orderId = '';
let deliveryId = '';
let riderToken = '';
const mapboxUrls: string[] = [];

const biz = () => `/api/v1/business/${seed.host.business.id}`;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const directions = () => mapboxUrls.filter((u) => u.includes('/directions/v5/'));

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}

// ── Mapbox, mocked ──
const STYLE = {
  version: 8,
  sources: {},
  layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#e7e5e4' } }],
};
const ROUTE = {
  code: 'Ok',
  routes: [
    {
      distance: 640,
      duration: 240,
      geometry: {
        type: 'LineString',
        coordinates: [
          [77.627, 12.938],
          [77.6285, 12.9395],
          [77.63, 12.941],
        ],
      },
    },
  ],
};

async function mapbox(route: Route): Promise<void> {
  const url = new URL(route.request().url());
  mapboxUrls.push(url.href);
  if (REAL) return route.continue();
  const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  if (url.pathname.startsWith('/directions/v5/')) return json(ROUTE);
  if (url.pathname.startsWith('/styles/v1/')) return json(STYLE);
  return route.fulfill({ status: 204, body: '' });
}

async function trackerPage(
  browser: Browser,
  opts: { width?: number; scheme?: 'light' | 'dark' } = {},
): Promise<{ ctx: BrowserContext; page: Page }> {
  const width = opts.width ?? 390;
  const ctx = await browser.newContext({
    viewport: { width, height: width === 390 ? 844 : 860 },
    isMobile: width < 800,
    hasTouch: width < 800,
    colorScheme: opts.scheme ?? 'light',
    locale: 'en-IN',
    reducedMotion: 'reduce',
  });
  await ctx.route(/^https:\/\/(api|events)\.mapbox\.com\//, mapbox);
  const page = await ctx.newPage();
  await routeFood(page);
  await page.goto(`${GUEST}/track/${token}`);
  return { ctx, page };
}

async function mapReady(page: Page): Promise<void> {
  if (!MAPBOX) return;
  await expect(page.getByTestId('tracker-map').locator('[data-map]')).toHaveAttribute('data-phase', 'ready', {
    timeout: 30_000,
  });
  // Real tiles take a moment after the style; mocked ones are a flat background.
  await pause(REAL ? 3_500 : 400);
}

/** Every state, light and dark, at 390 (first), 800 and 1280. */
async function shootAll(browser: Browser, state: string, check: (page: Page) => Promise<void>): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    for (const width of [390, 800, 1280]) {
      const { ctx, page } = await trackerPage(browser, { width, scheme });
      await check(page);
      await mapReady(page);
      await shot(page, `${MAPBOX ? '' : 'fallback-'}${state}-${scheme}-${width}`);
      if (width === 390) await expectNoA11yViolations(page);
      await ctx.close();
      // The guest tracker read is throttled per address: space the pages out.
      await pause(1_500);
    }
  }
}

async function rider(path: 'status' | 'location', data: Record<string, unknown>): Promise<void> {
  const api = await apiRequest.newContext();
  const res = await api.post(`${GUEST}/api/v1/public/rider/${riderToken}/${path}`, {
    headers: { origin: GUEST, 'content-type': 'application/json' },
    data,
  });
  expect(res.status(), await res.text()).toBeLessThan(300);
  await api.dispose();
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  seed = await storeOwner(`map5-${Date.now()}`, 'Apla Adda');
  const host = seed.host;
  await proPlan(host);
  await grantFeatures(host.business.id, ['delivery']);
  await setFeature(host, 'delivery', true).catch(() => undefined);
  await host.call('PATCH', biz(), {
    address: {
      country: 'IN',
      street: '1 80 Feet Road, Koramangala',
      city: 'Bengaluru',
      state: 'KA',
      postalCode: '560034',
      lat: OUTLET.latitude,
      lng: OUTLET.longitude,
    },
  });
  await host.call('PUT', `${biz()}/delivery/bands`, {
    bands: [{ maxKm: 3, fee: '30', minOrder: '0', extraMinutes: 15 }],
  });
  await host.call('PUT', `${biz()}/online-ordering/settings`, {
    enabled: true,
    acceptsTakeaway: true,
    acceptsDelivery: true,
    minOrderAmount: 0,
    acceptedPaymentMethods: ['cash', 'online'],
    estimatedPrepTime: 20,
    authEnabled: false,
    delivery: { liveLocation: true },
  });
  const d = await host.call<{ driver: { id: string } }>('POST', `${biz()}/delivery/drivers`, {
    name: RIDER_NAME,
    phone: RIDER_PHONE,
    vehicleType: 'scooter',
  });
  driverId = d.driver.id;

  // A signed-in, phone-verified guest's cash-on-delivery order.
  const ctx = await browser.newContext({ locale: 'en-IN' });
  const page = await ctx.newPage();
  const signedIn = await signInGuest(page, GUEST, GUEST_NAME);
  account = signedIn;
  const send = () =>
    page.request.post(`${GUEST}/api/v1/order-online/${seed.slug}/checkout`, {
      headers: { origin: GUEST, 'content-type': 'application/json', 'x-device-id': `map5-${randomUUID()}` },
      data: {
        idempotencyKey: randomUUID(),
        customerName: GUEST_NAME,
        customerPhone: signedIn.phone.slice(-10),
        orderType: 'delivery',
        paymentMethod: 'cash',
        items: [{ menuItemId: seed.items.dosa, name: 'Masala dosa', quantity: 2, basePrice: 180 }],
        deliveryLocation: { lat: HOME.latitude, lng: HOME.longitude },
        deliveryAddress: 'Flat 4B, Lake View Apartments, Bengaluru 560034',
      },
    });
  let res = await send();
  if (res.status() === 429) {
    await pause((Number(res.headers()['retry-after'] ?? '6') + 1) * 1000);
    res = await send();
  }
  const body = (await res.json()) as { order?: { id: string }; trackingToken?: string };
  expect(res.status(), JSON.stringify(body)).toBeLessThan(300);
  orderId = body.order!.id;
  token = body.trackingToken!;
  await ctx.close();
  const row = await db((c) => c.query<{ id: string }>('select id from deliveries where order_id = $1', [orderId]));
  deliveryId = row.rows[0]!.id;

  // Staff accept and assign the rider.
  await host.call('PATCH', `${biz()}/orders/${orderId}/status`, { status: 'active' });
  await host.call('POST', `${biz()}/delivery/assign`, { orderId, driverId });
  const link = await host.call<{ url: string }>('POST', `${biz()}/delivery/${deliveryId}/rider-link`, {});
  riderToken = link.url.split('/r/')[1]!;
});

test.afterAll(async () => {
  if (account) await forgetGuest(account);
  // No Mapbox request ever carried a name, a phone or the order.
  for (const u of mapboxUrls) {
    const secrets = [
      GUEST_NAME,
      RIDER_NAME,
      RIDER_PHONE,
      'Flat 4B',
      'Lake View Apartments',
      // The exact drop pin and the rider's exact fix: only rounded points may go.
      String(HOME.latitude),
      String(HOME.longitude),
      String(RIDER.lat),
      String(RIDER.lng),
      account?.phone ?? '@@',
      orderId || '@@',
      token || '@@',
      riderToken || '@@',
    ];
    for (const secret of secrets) {
      expect(decodeURIComponent(u), u).not.toContain(secret);
    }
  }
});

test('preparing: the area and the outlet, no rider, no route request', async ({ browser }) => {
  await shootAll(browser, 'preparing', async (page) => {
    await expect(page.getByTestId('tracker-map')).toBeVisible();
    await expect(page.getByTestId('rider-live')).toHaveCount(0);
  });
  expect(directions()).toEqual([]);
});

test('on the way: the dot, one route request, the ETA line, reused after a reload', async ({ browser }) => {
  test.setTimeout(240_000);
  await rider('status', { status: 'picked_up' });
  await rider('location', { lat: RIDER.lat, lng: RIDER.lng, accuracy: 12 });
  await rider('status', { status: 'in_transit' });

  const { ctx, page } = await trackerPage(browser);
  const chip = page.getByTestId('rider-live');
  if (MAPBOX) {
    await mapReady(page);
    await expect(chip).toContainText(/Arriving in about \d+ minutes? · rider [\d.,]+ k?m away/, { timeout: 15_000 });
    expect(directions()).toHaveLength(1);
    // Only the rider's rounded point and the rounded area, never the exact fix or pin.
    const d = new URL(directions()[0]!);
    expect(d.pathname).toMatch(/\/77\.627,12\.938;77\.63,12\.941$/);
    expect([...d.searchParams.keys()].sort()).toEqual(['access_token', 'alternatives', 'geometries', 'overview', 'steps']);
    await expect(page.getByTestId('tracker-map').getByText('Your rider is here')).toHaveCount(1);
    await expect(page.getByTestId('tracker-map').getByText('The rider’s route to you')).toHaveCount(1);
    // The live region says it (politely).
    await expect(page.getByTestId('tracker-live-region')).toHaveText(/Arriving in about|Your rider is/);
    await page.reload();
    await mapReady(page);
    await expect(chip).toContainText(/Arriving in about/);
    expect(directions()).toHaveLength(1);
  } else {
    await expect(chip).toContainText(/Your rider is [\d.,]+ k?m away/, { timeout: 15_000 });
  }
  await ctx.close();

  await shootAll(browser, 'on-the-way', async (p) => {
    await expect(p.getByTestId('rider-live')).toBeVisible({ timeout: 15_000 });
  });
});

test('arriving: no dot, no route, "Your rider is arriving"', async ({ browser }) => {
  test.setTimeout(180_000);
  await db((c) =>
    c.query(
      `update deliveries set rider_lat = latitude + 0.0006, rider_lng = longitude, rider_located_at = now() where id = $1`,
      [deliveryId],
    ),
  );
  const before = directions().length;
  await shootAll(browser, 'arriving', async (page) => {
    await expect(page.getByTestId('rider-arriving')).toContainText('Your rider is arriving');
    await expect(page.getByTestId('rider-live')).toHaveCount(0);
    await expect(page.getByTestId('tracker-map').getByText('Your rider is here')).toHaveCount(0);
  });
  expect(directions().length).toBe(before);
});

test('delivered: nothing live, no more requests', async ({ browser }) => {
  test.setTimeout(180_000);
  await db(async (c) => {
    await c.query(
      `update deliveries set status = 'delivered', delivered_at = now(), ended_at = now(),
         rider_lat = null, rider_lng = null, rider_located_at = null where id = $1`,
      [deliveryId],
    );
    await c.query(`update orders set status = 'completed', payment_status = 'paid' where id = $1`, [orderId]);
  });
  const before = directions().length;
  await shootAll(browser, 'delivered', async (page) => {
    await expect(page.getByRole('heading', { name: 'Delivered' })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('rider-live')).toHaveCount(0);
    await expect(page.getByTestId('rider-arriving')).toHaveCount(0);
  });
  expect(directions().length).toBe(before);
});

test('no token: Leaflet, and Mapbox never called', async () => {
  test.skip(MAPBOX, 'runs against a guest host without a Mapbox token');
  expect(mapboxUrls).toEqual([]);
});
