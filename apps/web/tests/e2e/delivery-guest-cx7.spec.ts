import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { setFeature } from './catalog-fixtures';
import { routeFood, storeOwner, type StoreSeed } from './store-fixtures';
import { proPlan } from './team-fixtures';
import { saveStorefront } from './guest-customization-fixtures';
import { db, forgetGuest, signInGuest, type GuestAccount } from './guest-hub-fixtures';
import { expectNoA11yViolations, grantFeatures } from './support';

/**
 * CX7 (consumer-pages-plan v2 §4.8–§4.12, §6, §17): the delivery guest web
 * and the rider link, end to end against the real API (`pos_test`), with a
 * fake geolocation:
 *
 *   address pin ("Use my location", out of area → pickup, back in area)
 *   → quote (free-above hint, ETA) → pay on delivery (verified phone)
 *   → staff accept → assign → rider link: Picked up, live location on,
 *   On the way → the guest's map shows the rider's dot → Delivered sent
 *   from the offline queue → the rider's point is gone, the tracker says
 *   Delivered.
 *
 * Plus: no exact guest pin in the tracker payload; the COD verified-phone
 * message for a signed-out guest; axe in light and dark at 390 and 1280;
 * the rider page and tracker in hi and mr. Screenshots: CX7_SHOTS_DIR.
 *
 *   E2E_GUEST_ORIGIN   the guest host (PUBLIC_GUEST_ORIGIN; rider links are `/r/<token>` there)
 */

const GUEST = process.env.E2E_GUEST_ORIGIN ?? '';
const SINGLE = process.env.E2E_SINGLE_ORIGIN ?? '';
const SHOTS = process.env.CX7_SHOTS_DIR ?? '';

test.describe.configure({ mode: 'serial' });
test.skip(!GUEST, 'needs E2E_GUEST_ORIGIN');

// Bengaluru, Koramangala. The outlet; home is ~0.9 km away (band 1), far is ~26 km.
const OUTLET = { latitude: 12.9352, longitude: 77.6245 };
const HOME = { latitude: 12.941123, longitude: 77.630456 };
const FAR = { latitude: 13.1, longitude: 77.8 };

let seed: StoreSeed;
let driverId: string;
let account: GuestAccount | null = null;
let trackingToken = '';
let orderId = '';
let riderUrl = '';
let guestContext: BrowserContext;
let guest: Page;

const biz = () => `/api/v1/business/${seed.host.business.id}`;
const pause = (ms = 2100) => new Promise((r) => setTimeout(r, ms));

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}

async function noSideways(page: Page): Promise<void> {
  const w = page.viewportSize()?.width ?? 0;
  const scrollW = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollW, `no sideways scroll at ${w}px`).toBeLessThanOrEqual(w + 1);
}

async function phoneContext(
  browser: Browser,
  opts: { scheme?: 'light' | 'dark'; at?: { latitude: number; longitude: number }; locale?: string } = {},
): Promise<BrowserContext> {
  return browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    colorScheme: opts.scheme ?? 'light',
    locale: opts.locale ?? 'en-IN',
    reducedMotion: 'reduce',
    geolocation: opts.at ?? HOME,
    permissions: ['geolocation'],
  });
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  seed = await storeOwner(`dlv-cx7-${Date.now()}`, 'Apla Adda');
  const host = seed.host;
  await proPlan(host);
  await grantFeatures(host.business.id, ['delivery']);
  await setFeature(host, 'delivery', true).catch(() => undefined);
  // The outlet pin (bands are measured from it; the tracker shows it).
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
    bands: [
      { maxKm: 3, fee: '30', minOrder: '0', extraMinutes: 15 },
      { maxKm: 6, fee: '60', minOrder: '200', extraMinutes: 25 },
    ],
  });
  // Free delivery from ₹600 (the hint), pay on delivery up to ₹2,000 with a verified phone (defaults).
  await host.call('PUT', `${biz()}/online-ordering/settings`, {
    enabled: true,
    acceptsTakeaway: true,
    acceptsDelivery: true,
    minOrderAmount: 0,
    acceptedPaymentMethods: ['cash', 'online'],
    estimatedPrepTime: 20,
    authEnabled: false,
    delivery: { freeAbove: 600, liveLocation: true },
  });
  // The guest pages speak en, hi and mr.
  await saveStorefront(seed, { languages: { offered: ['en', 'hi', 'mr'], default: 'en' } });
  const d = await host.call<{ driver: { id: string } }>('POST', `${biz()}/delivery/drivers`, {
    name: 'Ravi Kumar',
    phone: '9876500011',
    vehicleType: 'scooter',
  });
  driverId = d.driver.id;
});

test.afterAll(async () => {
  await guestContext?.close().catch(() => undefined);
  if (account) await forgetGuest(account);
});

test('a signed-out guest: the chip, out of area → pickup, and pay on delivery asks for a verified phone', async ({
  browser,
}) => {
  const ctx = await phoneContext(browser);
  const page = await ctx.newPage();
  await routeFood(page);
  await page.goto(`${GUEST}/${seed.slug}/order`);
  await page.getByRole('radio', { name: 'Delivery' }).click();
  const chip = page.getByTestId('deliver-to');
  await expect(chip).toContainText('Add your address');
  await page.getByRole('button', { name: /Add Masala dosa/ }).first().click();
  await shot(page, 'chip-empty-390');

  await chip.click();
  const sheet = page.getByRole('dialog', { name: 'Where should we deliver?' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId('delivery-check')).toContainText('Move the map');

  // Far away: we don't deliver there, Pickup is offered and "Deliver here" waits.
  await ctx.setGeolocation(FAR);
  await sheet.getByRole('button', { name: 'Use my location' }).click();
  await expect(sheet.getByTestId('delivery-check')).toContainText('We don’t deliver to this spot yet', { timeout: 15_000 });
  await expect(sheet.getByTestId('delivery-check')).toContainText(/Pickup is [\d.]+ km away/);
  await expect(sheet.getByRole('button', { name: 'Switch to pickup' })).toBeVisible();
  await expect(sheet.getByTestId('deliver-here')).toBeDisabled();
  await shot(page, 'sheet-out-of-area-390');
  await expectNoA11yViolations(page);

  // Back home: served, with the fee and the arrival window.
  await pause();
  await ctx.setGeolocation(HOME);
  await sheet.getByRole('button', { name: 'Use my location' }).click();
  const line = sheet.getByTestId('delivery-check');
  await expect(line).toContainText('We deliver here', { timeout: 15_000 });
  await expect(line).toContainText('₹30.00 delivery');
  await expect(line).toContainText(/Arrives \d/);
  await sheet.getByLabel('House or flat, street').fill('Flat 4B, Lake View Apartments');
  await sheet.getByLabel('Landmark').fill('Opp. the park gate');
  await sheet.getByLabel('City').fill('Bengaluru');
  await sheet.getByLabel('Pincode').fill('560034');
  await sheet.getByLabel('State').fill('Karnataka');
  await shot(page, 'sheet-served-390');
  await sheet.getByTestId('deliver-here').click();
  await expect(sheet).toBeHidden();
  await expect(chip).toContainText('Flat 4B, Lake View Apartments');
  await expect(chip).toContainText(/Arrives \d/);
  await shot(page, 'chip-set-390');

  // Checkout: the spot, the ETA, the free-delivery hint, and COD behind a verified phone.
  await page.goto(`${GUEST}/${seed.slug}/checkout`);
  const delivery = page.getByTestId('checkout-delivery');
  await expect(delivery).toContainText('Flat 4B, Lake View Apartments');
  await expect(delivery.getByTestId('delivery-check')).toContainText(/Arrives \d/, { timeout: 15_000 });
  await expect(page.getByTestId('free-delivery-hint').first()).toContainText('Add ₹420.00 more for free delivery');
  const cod = page.getByRole('radio', { name: /Pay on delivery/ });
  await expect(cod).toBeDisabled();
  await expect(page.getByTestId('cod-verify')).toContainText('sign in and verify your phone');
  await shot(page, 'checkout-cod-signed-out-390');
  await expectNoA11yViolations(page);
  await ctx.close();
});

test('the delivery journey: pin → quote → pay on delivery → staff → rider link → live dot → delivered offline-safe', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  guestContext = await phoneContext(browser);
  guest = await guestContext.newPage();
  await routeFood(guest);
  account = await signInGuest(guest, GUEST, 'Asha Rao');

  await guest.goto(`${GUEST}/${seed.slug}/order`);
  await guest.getByRole('radio', { name: 'Delivery' }).click();
  await guest.getByRole('button', { name: /Add Masala dosa/ }).first().click();
  await guest.getByRole('button', { name: /Add Paneer tikka/ }).first().click();
  await guest.getByTestId('deliver-to').click();
  const sheet = guest.getByRole('dialog', { name: 'Where should we deliver?' });
  await sheet.getByRole('button', { name: 'Use my location' }).click();
  await expect(sheet.getByTestId('delivery-check')).toContainText('We deliver here', { timeout: 15_000 });
  await sheet.getByLabel('House or flat, street').fill('Flat 4B, Lake View Apartments');
  await sheet.getByLabel('City').fill('Bengaluru');
  await sheet.getByLabel('Pincode').fill('560034');
  await sheet.getByLabel('State').fill('Karnataka');
  await sheet.getByTestId('deliver-here').click();
  await expect(sheet).toBeHidden();

  // Checkout: verified phone → pay on delivery is open.
  await guest.goto(`${GUEST}/${seed.slug}/checkout`);
  // Signed in: the name is prefilled from the account.
  await expect(guest.getByRole('textbox', { name: /^Name/ })).toHaveValue('Asha Rao');
  await guest.getByLabel('Mobile number').fill(account.phone.slice(-10));
  const cod = guest.getByRole('radio', { name: /Pay on delivery/ });
  await expect(cod).toBeEnabled({ timeout: 15_000 });
  await cod.click();
  await expect(guest.getByTestId('free-delivery-hint').first()).toContainText('Add ₹130.00 more for free delivery');
  await shot(guest, 'checkout-cod-390');
  await expectNoA11yViolations(guest);
  const place = guest.getByRole('button', { name: /Place order/ }).last();
  await expect(place).toBeEnabled({ timeout: 15_000 });
  await place.click();
  await expect(guest).toHaveURL(/\/track\/[^/?]+/, { timeout: 30_000 });
  trackingToken = new URL(guest.url()).pathname.split('/')[2]!;

  // The tracker payload never carries the exact pin (only the ~110 m area).
  const tracked = await guest.request.get(`${GUEST}/api/v1/public/order/track/${trackingToken}`);
  const payload = await tracked.text();
  expect(payload).toContain('"deliveryArea":{"lat":12.941,"lng":77.63}');
  expect(payload).not.toContain('12.941123');
  expect(payload).not.toContain('77.630456');
  expect(payload).toContain(`"outlet":{"lat":${OUTLET.latitude},"lng":${OUTLET.longitude}}`);
  orderId = (JSON.parse(payload) as { order: { id: string } }).order.id;

  // The pin the rider gets is the exact one.
  const row = await db((c) =>
    c.query<{ latitude: number; longitude: number; id: string }>('select id, latitude, longitude from deliveries where order_id = $1', [orderId]),
  );
  expect(row.rows[0]).toMatchObject({ latitude: HOME.latitude, longitude: HOME.longitude });
  const deliveryId = row.rows[0]!.id;

  // Staff: accept, assign Ravi, share the rider link.
  await seed.host.call('PATCH', `${biz()}/orders/${orderId}/status`, { status: 'active' });
  await seed.host.call('POST', `${biz()}/delivery/assign`, { orderId, driverId });
  const link = await seed.host.call<{ url: string }>('POST', `${biz()}/delivery/${deliveryId}/rider-link`, {});
  expect(link.url).toMatch(new RegExp(`^${GUEST.replace(/[.]/g, '\\.')}/r/[A-Za-z0-9_-]{22}$`));
  riderUrl = link.url;

  // The rider, near the outlet, opens the link.
  const riderCtx = await phoneContext(browser, { at: OUTLET });
  const rider = await riderCtx.newPage();
  await rider.goto(riderUrl);
  await expect(rider.getByRole('heading', { level: 1 })).toContainText('Pick up at Apla Adda');
  await expect(rider.getByTestId('rider-collect')).toContainText(/Collect ₹\d/);
  await expect(rider.getByTestId('rider-dropoff')).toContainText('Flat 4B, Lake View Apartments');
  await expect(rider.getByTestId('rider-navigate')).toHaveAttribute(
    'href',
    `https://www.google.com/maps/dir/?api=1&destination=${HOME.latitude},${HOME.longitude}&travelmode=driving`,
  );
  await shot(rider, 'rider-assigned-390');
  await expectNoA11yViolations(rider);

  await rider.getByTestId('rider-next').click(); // Picked up
  await expect(rider.getByRole('heading', { level: 1 })).toContainText('Head to the customer');
  await rider.getByTestId('rider-share').getByRole('switch').click();
  await expect(rider.getByTestId('rider-share')).toContainText(/On\./);
  await riderCtx.setGeolocation({ latitude: 12.9381, longitude: 77.6272 });
  await pause(11_000); // one point per 10 s per link
  await rider.getByTestId('rider-next').click(); // On the way
  await expect(rider.getByRole('heading', { level: 1 })).toContainText('On the way to the customer');
  await expect
    .poll(
      async () =>
        (
          await db((c) =>
            c.query<{ rider_lat: number | null; status: string }>('select rider_lat, status from deliveries where id = $1', [deliveryId]),
          )
        ).rows[0],
      { timeout: 40_000, intervals: [2_000] },
    )
    .toMatchObject({ status: 'in_transit', rider_lat: expect.any(Number) });
  await shot(rider, 'rider-on-the-way-390');

  // The guest's map shows the rider's dot and the five delivery steps.
  await guest.reload();
  await expect(guest.getByTestId('rider-live')).toBeVisible({ timeout: 15_000 });
  await expect(guest.getByRole('heading', { name: 'On the way to you' })).toBeVisible();
  await expect(guest.getByTestId('tracker-rider')).toContainText('Ravi Kumar');
  await expect(guest.getByRole('list', { name: /progress/i }).getByRole('listitem')).toHaveCount(5);
  await expect(guest.locator('[aria-label="Your rider is here"]')).toBeVisible();
  await shot(guest, 'tracker-rider-dot-390');
  await expectNoA11yViolations(guest);

  // CX8 privacy: the guest payload carries the rider's point rounded to
  // ~100 m (3 decimals), never the ~1 m fix the rider sent.
  const trackUrl = `${GUEST}/api/v1/public/order/track/${trackingToken}`;
  const far = (await (await guest.request.get(trackUrl)).json()) as {
    order: { riderLocation: { lat: number; lng: number } | null; riderArriving: boolean };
  };
  expect(far.order.riderLocation).toMatchObject({ lat: 12.938, lng: 77.627 });
  expect(far.order.riderArriving).toBe(false);

  // CX8 privacy: within ~150 m of the drop pin the point stops and the
  // tracker says "arriving" instead (the dot would show the guest's door).
  await db((c) =>
    c.query(
      `update deliveries set rider_lat = latitude + 0.0006, rider_lng = longitude, rider_located_at = now()
        where id = $1`,
      [deliveryId],
    ),
  );
  const near = (await (await guest.request.get(trackUrl)).json()) as typeof far;
  expect(near.order.riderLocation).toBeNull();
  expect(near.order.riderArriving).toBe(true);
  await guest.reload();
  await expect(guest.getByTestId('rider-arriving')).toContainText('Your rider is arriving');
  await expect(guest.getByTestId('rider-live')).toBeHidden();
  await expect(guest.locator('[aria-label="Your rider is here"]')).toBeHidden();
  await shot(guest, 'tracker-rider-arriving-390');
  await expectNoA11yViolations(guest);

  // Delivered with no network: kept, "Not sent yet", then sent when back online.
  await riderCtx.setOffline(true);
  await rider.getByTestId('rider-next').click();
  await rider.getByRole('button', { name: 'Yes, delivered' }).click();
  await expect(rider.getByTestId('rider-unsent')).toContainText('Not sent yet — retrying', { timeout: 15_000 });
  // Shown at once while it waits: the delivery reads as done on the rider's screen.
  await expect(rider.getByRole('heading', { level: 1 })).toContainText('Delivered. Thank you!');
  await shot(rider, 'rider-unsent-390');
  const inTransit = await db((c) => c.query<{ status: string }>('select status from deliveries where id = $1', [deliveryId]));
  expect(inTransit.rows[0]!.status).toBe('in_transit');
  await riderCtx.setOffline(false);
  await expect(rider.getByTestId('rider-ended')).toBeVisible({ timeout: 40_000 });
  await expect(rider.getByTestId('rider-unsent')).toBeHidden();
  await expect(rider.getByTestId('rider-dropoff')).toBeHidden();

  // Delivered: the rider's point is gone, the link has its grace period only.
  const row2 = await db((c) =>
    c.query<{ status: string; rider_lat: number | null; rider_lng: number | null; rider_located_at: Date | null; ended_at: Date | null }>(
      'select status, rider_lat, rider_lng, rider_located_at, ended_at from deliveries where id = $1',
      [deliveryId],
    ),
  );
  expect(row2.rows[0]).toMatchObject({ status: 'delivered', rider_lat: null, rider_lng: null, rider_located_at: null });
  expect(row2.rows[0]!.ended_at).not.toBeNull();
  await shot(rider, 'rider-delivered-390');

  await guest.reload();
  await expect(guest.getByRole('heading', { name: 'Delivered' })).toBeVisible({ timeout: 15_000 });
  await expect(guest.getByTestId('rider-live')).toBeHidden();
  const after = await (await guest.request.get(`${GUEST}/api/v1/public/order/track/${trackingToken}`)).json();
  expect(after.order.riderLocation).toBeNull();
  await shot(guest, 'tracker-delivered-390');
  await riderCtx.close();
});

test('axe, light and dark, 390 and 1280: tracker and rider page; hi and mr', async ({ browser }) => {
  test.setTimeout(180_000);
  for (const scheme of ['light', 'dark'] as const) {
    for (const width of [390, 1280]) {
      const ctx = await browser.newContext({
        viewport: { width, height: width === 390 ? 844 : 860 },
        colorScheme: scheme,
        locale: 'en-IN',
        reducedMotion: 'reduce',
      });
      const page = await ctx.newPage();
      await routeFood(page);
      await page.goto(`${GUEST}/track/${trackingToken}`);
      await expect(page.getByRole('heading', { name: 'Delivered' })).toBeVisible();
      await noSideways(page);
      await expectNoA11yViolations(page);
      await shot(page, `tracker-${scheme}-${width}`);
      await pause(800);
      await page.goto(riderUrl);
      await expect(page.getByTestId('rider-ended')).toBeVisible();
      await noSideways(page);
      await expectNoA11yViolations(page);
      await shot(page, `rider-ended-${scheme}-${width}`);
      await ctx.close();
      await pause(1200);
    }
  }
  for (const lang of ['hi', 'mr'] as const) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: lang, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    await routeFood(page);
    await page.goto(`${riderUrl}?lang=${lang}`);
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expect(page.getByTestId('rider-ended')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toContainText(lang === 'hi' ? 'धन्यवाद' : 'धन्यवाद');
    await expectNoA11yViolations(page);
    await shot(page, `rider-${lang}-390`);
    await page.goto(`${GUEST}/track/${trackingToken}?lang=${lang}`);
    await expect(page.getByRole('heading', { name: lang === 'hi' ? 'डिलीवर हो गया' : 'डिलिव्हर झाले' })).toBeVisible();
    await expectNoA11yViolations(page);
    await shot(page, `tracker-${lang}-390`);
    await ctx.close();
    await pause(1200);
  }
});

test('the ordering page and address sheet at 1280, dark; the single-origin rider link route', async ({ browser }) => {
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    colorScheme: 'dark',
    locale: 'en-IN',
    reducedMotion: 'reduce',
    geolocation: HOME,
    permissions: ['geolocation'],
  });
  const page = await ctx.newPage();
  await routeFood(page);
  await page.goto(`${GUEST}/${seed.slug}/order`);
  await page.getByRole('radio', { name: 'Delivery' }).click();
  await page.getByTestId('deliver-to').click();
  const sheet = page.getByRole('dialog', { name: 'Where should we deliver?' });
  await sheet.getByRole('button', { name: 'Use my location' }).click();
  await expect(sheet.getByTestId('delivery-check')).toContainText('We deliver here', { timeout: 15_000 });
  await noSideways(page);
  await expectNoA11yViolations(page);
  await shot(page, 'sheet-dark-1280');
  await ctx.close();

  // On a single origin the rider page answers at /rider/<token> (`/r/` is a staff path there).
  if (SINGLE) {
    const token = riderUrl.split('/r/')[1]!;
    const p2 = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    await p2.goto(`${SINGLE}/rider/${token}`);
    await expect(p2.getByTestId('rider-ended')).toBeVisible();
    const res = await p2.request.get(`${SINGLE}/rider/${token}`);
    expect(res.headers()['referrer-policy']).toBe('no-referrer');
    expect(res.headers()['x-robots-tag']).toBe('noindex');
  }
});
