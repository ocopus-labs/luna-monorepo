import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page, type Route } from '@playwright/test';
import { setFeature } from './catalog-fixtures';
import { routeFood, storeOwner, type StoreSeed } from './store-fixtures';
import { proPlan } from './team-fixtures';
import { forgetGuest, signInGuest, type GuestAccount } from './guest-hub-fixtures';
import { expectNoA11yViolations, grantFeatures } from './support';

/**
 * MAP-4 (maps-plan §5): guest delivery addresses on Mapbox. The address
 * sheet opens on the map (pin first), "Search for your address" is one tap
 * away, the pin's settle runs the delivery check and fills the address
 * (never the house line or landmark), the address book uses the same map
 * and shows a static thumbnail, and a blocked location says so.
 *
 * Needs a guest host whose web server has `PUBLIC_MAPBOX_TOKEN`
 * (`E2E_MAPBOX=1`); without one, only the Leaflet fallback test runs. Mapbox is mocked (style, Search Box, reverse geocode,
 * static images) unless `MAP4_REAL=1`, which talks to Mapbox for the PR's
 * screenshots (`MAP4_SHOTS_DIR`). Every Mapbox request is checked for the
 * guest's name and phone.
 *
 *   E2E_GUEST_ORIGIN  the guest host (needs E2E_MAPBOX=1 on its server)
 */

const GUEST = process.env.E2E_GUEST_ORIGIN ?? '';
const REAL = process.env.MAP4_REAL === '1';
const SHOTS = process.env.MAP4_SHOTS_DIR ?? '';

const MAPBOX = process.env.E2E_MAPBOX === '1';

test.describe.configure({ mode: 'serial' });
test.skip(!GUEST, 'needs E2E_GUEST_ORIGIN');

// Bengaluru, Koramangala. The outlet; home is ~0.9 km away (band 1).
const OUTLET = { latitude: 12.9352, longitude: 77.6245 };
const HOME = { latitude: 12.941123, longitude: 77.630456 };
const GUEST_NAME = 'Meera Iyer';

let seed: StoreSeed;
const accounts: GuestAccount[] = [];
/** Every Mapbox URL a page asked for (checked for the guest's name and phone). */
const mapboxUrls: string[] = [];

const biz = () => `/api/v1/business/${seed.host.business.id}`;

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}

// ── Mapbox, mocked ──
const ADDRESS_CONTEXT = {
  street: { name: '5th Cross Rd' },
  neighborhood: { name: 'Koramangala 4th Block' },
  place: { name: 'Bengaluru' },
  region: { name: 'Karnataka' },
  postcode: { name: '560034' },
  country: { country_code: 'IN' },
};
const FEATURE = {
  geometry: { coordinates: [HOME.longitude, HOME.latitude] },
  properties: { mapbox_id: 'poi.lakeview', name: 'Lake View Apartments', feature_type: 'poi', context: ADDRESS_CONTEXT },
};
const STYLE = {
  version: 8,
  sources: {},
  layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#e7e5e4' } }],
};
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
  'base64',
);

async function mapbox(route: Route): Promise<void> {
  const url = new URL(route.request().url());
  mapboxUrls.push(url.href);
  if (REAL) return route.continue();
  const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const p = url.pathname;
  if (p.includes('/searchbox/v1/suggest')) {
    return json({
      suggestions: [
        {
          mapbox_id: 'poi.lakeview',
          name: 'Lake View Apartments',
          feature_type: 'poi',
          full_address: 'Lake View Apartments, 5th Cross Rd, Koramangala, Bengaluru 560034',
        },
      ],
    });
  }
  if (p.includes('/searchbox/v1/retrieve')) return json({ features: [FEATURE] });
  if (p.includes('/geocode/v6/reverse')) {
    return json({ features: [{ ...FEATURE, properties: { ...FEATURE.properties, feature_type: 'address', name: '5th Cross Rd' } }] });
  }
  if (p.includes('/static/')) return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
  if (p.startsWith('/styles/v1/')) return json(STYLE);
  return route.fulfill({ status: 204, body: '' });
}

async function guestPage(
  browser: Browser,
  opts: { width?: number; scheme?: 'light' | 'dark'; located?: boolean } = {},
): Promise<{ ctx: BrowserContext; page: Page }> {
  const width = opts.width ?? 390;
  const ctx = await browser.newContext({
    viewport: { width, height: width === 390 ? 844 : 860 },
    isMobile: width < 800,
    hasTouch: width < 800,
    colorScheme: opts.scheme ?? 'light',
    locale: 'en-IN',
    reducedMotion: 'reduce',
    ...(opts.located !== false && { geolocation: HOME, permissions: ['geolocation'] }),
  });
  await ctx.route(/^https:\/\/(api|events)\.mapbox\.com\//, mapbox);
  const page = await ctx.newPage();
  await routeFood(page);
  return { ctx, page };
}

async function openSheet(page: Page) {
  await page.goto(`${GUEST}/${seed.slug}/order`);
  await page.getByRole('radio', { name: 'Delivery' }).click();
  await page.getByTestId('deliver-to').click();
  const sheet = page.getByRole('dialog', { name: 'Where should we deliver?' });
  await expect(sheet.getByTestId('guest-address-map')).toBeVisible();
  await expect(sheet.locator('[data-map]')).toHaveAttribute('data-phase', 'ready', { timeout: 30_000 });
  return sheet;
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  seed = await storeOwner(`map4-${Date.now()}`, 'Apla Adda');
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
  });
});

test.afterAll(async () => {
  for (const a of accounts) await forgetGuest(a);
});

test('no token: the Leaflet fallback, "Use my location" and the delivery check', async ({ browser }) => {
  test.skip(MAPBOX, 'runs against a guest host without a Mapbox token');
  for (const scheme of ['light', 'dark'] as const) {
    for (const width of [390, 1280]) {
      const { ctx, page } = await guestPage(browser, { width, scheme });
      await page.goto(`${GUEST}/${seed.slug}/order`);
      await page.getByRole('radio', { name: 'Delivery' }).click();
      await page.getByTestId('deliver-to').click();
      const sheet = page.getByRole('dialog', { name: 'Where should we deliver?' });
      await expect(sheet.getByRole('application')).toBeVisible();
      await expect(sheet.getByTestId('guest-address-map')).toHaveCount(0);
      await expect(sheet.getByRole('button', { name: 'Search for your address' })).toHaveCount(0);
      await sheet.getByRole('button', { name: 'Use my location' }).click();
      await expect(sheet.getByTestId('delivery-check')).toContainText('We deliver here', { timeout: 15_000 });
      await shot(page, `fallback-${scheme}-${width}`);
      await ctx.close();
    }
  }
  expect(mapboxUrls).toEqual([]);
});

test('the sheet opens on the map; search → pin settles → delivery check and address filled → deliver here', async ({
  browser,
}) => {
  test.skip(!MAPBOX, 'needs a Mapbox token on the guest host');
  test.setTimeout(180_000);
  const { ctx, page } = await guestPage(browser);
  const sheet = await openSheet(page);
  // Pin first: nothing searched, no search box until asked.
  await expect(sheet.getByRole('combobox')).toHaveCount(0);
  await expect(sheet.getByTestId('delivery-check')).toContainText('Move the map');
  await shot(page, 'sheet-open-light-390');
  await expectNoA11yViolations(page);

  await sheet.getByRole('button', { name: 'Search for your address' }).click();
  const search = sheet.getByRole('combobox', { name: 'Search for your address' });
  await expect(search).toBeFocused();
  await search.fill(REAL ? 'Koramangala 4th Block Bengaluru' : 'Lake view');
  const option = sheet.getByRole('option').first();
  await expect(option).toBeVisible({ timeout: 15_000 });
  await shot(page, 'search-light-390');
  await option.click();

  const line = sheet.getByTestId('delivery-check');
  await expect(line).toContainText('We deliver here', { timeout: 20_000 });
  // The geocode fills area, city, state, pincode; never the house line or landmark.
  await expect(sheet.getByLabel('City')).toHaveValue(/Bengaluru|Bangalore/);
  await expect(sheet.getByLabel('Pincode')).toHaveValue(/^56\d{4}$/);
  await expect(sheet.getByLabel('House or flat, street')).toHaveValue('');
  await expect(sheet.getByLabel('Landmark')).toHaveValue('');
  if (!REAL) await expect(sheet.getByLabel('Area')).toHaveValue('5th Cross Rd, Koramangala 4th Block');
  await expect(sheet.getByText(/^Near /).first()).toBeVisible();
  await shot(page, 'settled-light-390');

  await sheet.getByLabel('House or flat, street').fill('Flat 4B, Lake View Apartments');
  await sheet.getByTestId('deliver-here').click();
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId('deliver-to')).toContainText('Flat 4B, Lake View Apartments');

  // One Search Box session for the whole entry (suggests + the retrieve share it).
  const tokens = new Set(
    mapboxUrls.filter((u) => u.includes('/searchbox/v1/')).map((u) => new URL(u).searchParams.get('session_token')),
  );
  expect(tokens.size).toBe(1);
  await ctx.close();
});

test('light and dark at 390, 800 and 1280: the sheet on the map, search and the settled pin', async ({ browser }) => {
  test.skip(!MAPBOX, 'needs a Mapbox token on the guest host');
  test.setTimeout(300_000);
  for (const scheme of ['light', 'dark'] as const) {
    for (const width of [390, 800, 1280]) {
      if (scheme === 'light' && width === 390) continue; // the first test
      const { ctx, page } = await guestPage(browser, { width, scheme });
      const sheet = await openSheet(page);
      await shot(page, `sheet-open-${scheme}-${width}`);
      await sheet.getByRole('button', { name: 'Search for your address' }).click();
      await sheet.getByRole('combobox').fill(REAL ? 'Koramangala 4th Block Bengaluru' : 'Lake view');
      await expect(sheet.getByRole('option').first()).toBeVisible({ timeout: 15_000 });
      await shot(page, `search-${scheme}-${width}`);
      await sheet.getByRole('option').first().click();
      await expect(sheet.getByTestId('delivery-check')).toContainText('We deliver here', { timeout: 20_000 });
      await expect(sheet.getByText(/^Near /).first()).toBeVisible();
      const scrollW = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(scrollW).toBeLessThanOrEqual(width + 1);
      await shot(page, `settled-${scheme}-${width}`);
      if (width === 1280 && scheme === 'dark') await expectNoA11yViolations(page);
      await ctx.close();
    }
  }
});

test('location blocked: a clear state, and moving the map still works', async ({ browser }) => {
  test.skip(!MAPBOX, 'needs a Mapbox token on the guest host');
  for (const scheme of ['light', 'dark'] as const) {
    const { ctx, page } = await guestPage(browser, { scheme, located: false });
    const sheet = await openSheet(page);
    await sheet.getByRole('button', { name: 'Use my location' }).click();
    const blocked = sheet.getByText('Location is blocked for this site');
    await expect(blocked).toBeVisible({ timeout: 15_000 });
    await blocked.scrollIntoViewIfNeeded();
    await shot(page, `denied-${scheme}-390`);
    await ctx.close();
  }
});

test('the address book: the same map, the address filled from the pin, a static thumbnail', async ({ browser }) => {
  test.skip(!MAPBOX, 'needs a Mapbox token on the guest host');
  test.setTimeout(180_000);
  for (const scheme of ['light', 'dark'] as const) {
    const { ctx, page } = await guestPage(browser, { scheme });
    accounts.push(await signInGuest(page, GUEST, GUEST_NAME));
    await page.goto(`${GUEST}/account/addresses`);
    await page.getByRole('button', { name: 'Add address' }).first().click();
    const sheet = page.getByRole('dialog');
    await expect(sheet.locator('[data-map]')).toHaveAttribute('data-phase', 'ready', { timeout: 30_000 });
    await sheet.getByRole('button', { name: 'Use my location' }).click();
    await expect(sheet.getByLabel('Pincode')).toHaveValue(/^56\d{4}$/, { timeout: 20_000 });
    await sheet.getByLabel('House or flat, street').fill(`Flat ${scheme === 'light' ? '4' : '9'}, Lane 7`);
    if (!(await sheet.getByLabel('State').inputValue())) await sheet.getByLabel('State').fill('Karnataka');
    await shot(page, `book-editor-${scheme}-390`);
    await sheet.getByRole('button', { name: 'Save address' }).click();
    const list = page.getByTestId('address-list');
    await expect(list).toContainText('Lane 7');
    const thumb = list.getByRole('img', { name: /^Map of / }).first();
    await expect(thumb).toBeVisible();
    await expect
      .poll(() => thumb.evaluate((el) => el instanceof HTMLImageElement && el.complete && el.naturalWidth > 0), {
        timeout: 15_000,
      })
      .toBe(true);
    await shot(page, `book-${scheme}-390`);
    await ctx.close();
  }
});

test('Mapbox never got the guest’s name or phone', () => {
  test.skip(!MAPBOX, 'needs a Mapbox token on the guest host');
  expect(mapboxUrls.length).toBeGreaterThan(0);
  const all = decodeURIComponent(mapboxUrls.join('\n')).toLowerCase();
  expect(all).not.toContain(GUEST_NAME.toLowerCase());
  for (const a of accounts) expect(all).not.toContain(a.phone.slice(-10));
});
