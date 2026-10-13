import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { seatOrder } from '../e2e/pos-fixtures';
import { qrSimpleStore, type QrSimpleSeed } from '../e2e/qr-simple-fixtures';
import { routeFood, tableAt } from '../e2e/store-fixtures';
import { API_URL, BASE_URL, PASSWORD, settle } from '../e2e/support';
import { setFeature } from '../e2e/catalog-fixtures';

/**
 * Device modes (NAT-04) on the SPA build in a browser (the same artefact the
 * Android app embeds), with the device-bound bearer session:
 *
 * - a shared waiter phone: the device-side pairing screen, the mode step,
 *   sign-in on a paired device, then the Captain flow (floor → table → menu
 *   → send, a round on an open table, accepting a QR order);
 * - a personal phone: the first-run mode picker and Owner home;
 * - Counter POS and Kitchen display landings at 768.
 *
 * Phone screens at 360 / 393 / 412, tablet ones at 768, light and dark, into
 * docs/frontend/design/screens/nat-04/. Serve the SPA on its own origin and
 * allow it as a native app origin on the API (see spa.shots.ts):
 *
 *   PUBLIC_API_BASE=http://localhost:3040 pnpm --filter web build:spa
 *   E2E_SPA_URL=http://localhost:5191 E2E_BASE_URL=http://localhost:5190 E2E_API_URL=http://localhost:3040 \
 *     pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts nat04-modes.shots.ts
 */

const SPA = (process.env.E2E_SPA_URL ?? 'http://localhost:5174').replace(/\/$/, '');
const OUT = fileURLToPath(new URL('../../../../docs/frontend/design/screens/nat-04/', import.meta.url));
const PHONES = (process.env.WIDTHS?.split(',').map(Number) ?? [360, 393, 412]).filter((w) => w < 700);
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];

let seed: QrSimpleSeed;

async function shots(page: Page, name: string, widths: readonly number[] = PHONES) {
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme });
    // The theme class is set at boot (app.html); follow the scheme in place.
    await page.evaluate((t) => document.documentElement.classList.toggle('dark', t === 'dark'), theme);
    for (const width of widths) {
      await page.setViewportSize({ width, height: width < 700 ? 800 : 1024 });
      await settle(page);
      await page.screenshot({ path: `${OUT}${name}-${width}-${theme}.png` });
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await page.setViewportSize({ width: widths[0] ?? 393, height: 800 });
}

/** Full-screen surfaces that read the theme at boot (till, KDS): reload per theme. */
async function reloadShots(page: Page, name: string, ready: () => Promise<void>, width = 768) {
  await page.setViewportSize({ width, height: 1024 });
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme });
    await page.reload();
    await ready();
    await settle(page);
    await page.screenshot({ path: `${OUT}${name}-${width}-${theme}.png` });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

/** Dismiss any open toasts (they would cover a drawer in the next shot). */
async function clearToasts(page: Page) {
  const dismiss = page.getByRole('region', { name: 'Notifications' }).getByRole('button', { name: 'Dismiss' });
  for (const button of await dismiss.all()) await button.click().catch(() => undefined);
  await expect(dismiss).toHaveCount(0, { timeout: 10_000 });
}

async function phone(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport: { width: 393, height: 800 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await routeFood(page);
  page.on('dialog', (d) => void d.dismiss());
  await page.addInitScript(() => {
    window.print = () => {};
  });
  return { context, page };
}

async function signInHere(page: Page, email: string) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });
}

/** A guest orders a chai from the table QR on the web storefront (pay at the end). */
async function placeQrOrder(browser: Browser, name: string, phoneNumber: string) {
  const context = await browser.newContext({
    baseURL: BASE_URL,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  const guest = await context.newPage();
  await routeFood(guest);
  await guest.goto(`/order/${seed.slug}/${tableAt(seed).tableNumber}`);
  await guest.waitForLoadState('networkidle');
  await guest.getByRole('button', { name: 'Add Masala chai' }).first().click();
  await guest.getByRole('button', { name: /View cart/ }).click();
  await guest.getByRole('dialog', { name: 'Your order' }).getByRole('button', { name: /Continue/ }).click();
  await guest.getByLabel('Name').fill(name);
  await guest.getByLabel('Mobile number').fill(phoneNumber);
  await guest.getByRole('button', { name: /Send order to the restaurant/ }).click();
  await expect(guest).toHaveURL(/\/order\/track\//);
  await context.close();
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  mkdirSync(OUT, { recursive: true });
  seed = await qrSimpleStore(`nat04-${Date.now()}`, 'Chai Point');
  const biz = `/api/v1/business/${seed.host.business.id}`;
  // A fuller floor: two rooms, eight tables, one with an open order.
  const extra: { n: string; section: string; seats: number }[] = [
    { n: '15', section: 'Inside', seats: 2 },
    { n: '16', section: 'Inside', seats: 6 },
    { n: '21', section: 'Patio', seats: 4 },
    { n: '22', section: 'Patio', seats: 4 },
    { n: '23', section: 'Patio', seats: 2 },
    { n: '24', section: 'Patio', seats: 8 },
  ];
  for (const t of extra) {
    const r = await seed.host.call<{ table?: { id: string }; id?: string }>('POST', `${biz}/tables`, {
      tableNumber: t.n,
      displayName: `Table ${t.n}`,
      capacity: t.seats,
      position: { x: 0, y: 0, section: t.section },
    });
    seed.tables.push({ id: r.table?.id ?? (r.id as string), tableNumber: t.n });
  }
  // The kitchen display, for the Kitchen display mode.
  await setFeature(seed.host, 'kds', true);
  const t21 = seed.tables.find((t) => t.tableNumber === '21')!;
  await seatOrder(seed.host, t21.id, [
    { menuItemId: seed.items.dosa!, name: 'Masala dosa', quantity: 2, basePrice: 180 },
    { menuItemId: seed.items.latte!, name: 'Cafe latte', quantity: 1, basePrice: 160 },
  ]);
});

test('a shared waiter phone pairs, picks Captain, and takes, rounds and accepts table orders', async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const { context, page } = await phone(browser);
  const biz = `/api/v1/business/${seed.host.business.id}`;

  // Signed out on a fresh install: sign-in offers pairing.
  await page.goto(`${SPA}/`);
  await page.waitForURL((url) => url.pathname === '/login');
  await expect(page.getByRole('link', { name: 'Pair with a code' })).toBeVisible();
  await shots(page, '01-sign-in-unpaired');

  await page.getByRole('link', { name: 'Pair with a code' }).click();
  await expect(page.getByRole('heading', { name: 'Pair this device' })).toBeVisible();
  await shots(page, '02-pair-code');

  // A wrong code says so, in place.
  await page.getByLabel('Pairing code').fill('abcd');
  await page.getByRole('button', { name: 'Pair' }).click();
  await expect(page.getByText('A code has 8 letters and numbers')).toBeVisible();
  await page.getByLabel('Pairing code').fill('ABCDEFGH');
  await page.getByRole('button', { name: 'Pair' }).click();
  await expect(page.getByText(/wrong, expired or already used/)).toBeVisible();
  await shots(page, '03-pair-error', [393]);

  // The manager's code from Settings › Devices (made for a counter: the
  // waiter changes it to Captain on the device).
  const code = await seed.host.call<{ code: string }>('POST', `${biz}/devices/pair`, {
    mode: 'counter',
    name: 'Waiter phone 1',
  });
  await page.getByLabel('Pairing code').fill(code.code.toLowerCase().replace('-', ''));
  await expect(page.getByLabel('Pairing code')).toHaveValue(code.code);
  await page.getByRole('button', { name: 'Pair' }).click();
  await expect(page.getByRole('heading', { name: 'What is this device for?' })).toBeVisible();
  await expect(page.getByRole('radio', { name: /Counter POS/ })).toBeChecked();
  await page.getByRole('radio', { name: /Captain/ }).click();
  await shots(page, '04-pair-mode');

  await page.getByRole('button', { name: 'Continue to sign in' }).click();
  await page.waitForURL((url) => url.pathname === '/login');
  await expect(page.getByTestId('shared-device')).toContainText('Captain');
  await shots(page, '05-sign-in-paired');

  // The device row has the waiter's choice.
  const devices = await seed.host.call<{ devices: { name: string; mode: string; kind: string }[] }>(
    'GET',
    `${biz}/devices`,
  );
  expect(devices.devices.find((d) => d.name === 'Waiter phone 1')).toMatchObject({
    mode: 'captain',
    kind: 'shared',
  });

  // STAFF signs in on the paired phone: the app opens the floor.
  await signInHere(page, seed.staff.email);
  await page.waitForURL((url) => url.pathname.endsWith('/captain'));
  await expect(page.getByRole('heading', { name: 'Floor' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Table 21, Occupied/ })).toBeVisible();
  await shots(page, '06-captain-floor');

  // Floor → free table → menu → send to the kitchen → back on the floor.
  await page.getByRole('button', { name: /^Table 15, Free/ }).click();
  await page.waitForURL((url) => url.pathname.endsWith('/pos'));
  await expect(page.getByRole('searchbox', { name: 'Search the menu' })).toBeVisible();
  const tile = (name: string) =>
    page.locator('[data-tile-button]').filter({ hasText: name }).filter({ visible: true }).first();
  await tile('Masala chai').click();
  await tile('Paneer tikka').click();
  await expect(page.getByRole('button', { name: 'Send to kitchen' })).toBeEnabled();
  await shots(page, '07-captain-menu', [393]);
  await page.getByRole('button', { name: 'Send to kitchen' }).click();
  await page.waitForURL((url) => url.pathname.endsWith('/captain'));
  await expect(page.getByRole('button', { name: /^Table 15, Occupied/ })).toBeVisible({ timeout: 15_000 });
  await shots(page, '08-captain-sent', [393]);

  // It reached the kitchen and the orders list.
  const active = await seed.host.call<{ orders?: { tableNumber?: string; status: string }[] }>(
    'GET',
    `${biz}/orders/active`,
  );
  expect(JSON.stringify(active)).toContain('15');

  // A round on the open table.
  await clearToasts(page);
  await page.getByRole('button', { name: /^Table 15, Occupied/ }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('link', { name: 'Add a round' })).toBeVisible();
  await shots(page, '09-captain-table-sheet');
  await sheet.getByRole('link', { name: 'Add a round' }).click();
  await page.waitForURL((url) => url.pathname.endsWith('/pos'));
  await tile('Cafe latte').click();
  await expect(page.getByRole('button', { name: 'Send round' })).toBeEnabled({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Send round' }).click();
  await page.waitForURL((url) => url.pathname.endsWith('/captain'));

  // A guest orders from table 12's QR code; the waiter accepts it.
  await placeQrOrder(browser, 'Meera', '9876500071');
  await clearToasts(page);
  await page.getByRole('radio', { name: /QR orders/ }).click();
  const row = page.getByRole('listitem').filter({ hasText: 'Meera' });
  await expect(row).toBeVisible({ timeout: 20_000 });
  await shots(page, '10-captain-qr');
  await row.getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByText(/^Accepted /)).toBeVisible();
  await expect(row).toHaveCount(0);

  // Account › This device on a shared device.
  await page.goto(`${SPA}/dashboard/device`);
  await expect(page.getByRole('heading', { name: 'This device' })).toBeVisible();
  await shots(page, '11-this-device-shared');
  await context.close();
});

test('a personal phone picks Owner home on first start', async ({ browser }) => {
  test.setTimeout(300_000);
  const { context, page } = await phone(browser);
  await page.goto(`${SPA}/login`);
  await signInHere(page, seed.host.email);
  await page.waitForURL((url) => url.pathname === '/device');
  await expect(page.getByRole('radio', { name: /Owner home/ })).toBeChecked();
  await shots(page, '12-first-start-mode');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL((url) => url.pathname.endsWith('/owner'));
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Good');
  await shots(page, '13-owner-home');

  // STAFF never get Owner home on their own phone.
  await context.close();
  const staff = await phone(browser);
  await staff.page.goto(`${SPA}/login`);
  await signInHere(staff.page, seed.staff.email);
  await staff.page.waitForURL((url) => url.pathname === '/device');
  await expect(staff.page.getByRole('radio', { name: /Owner home/ })).toHaveCount(0);
  await expect(staff.page.getByRole('radio', { name: /Captain/ })).toBeChecked();
  await shots(staff.page, '14-first-start-staff', [393]);
  await staff.context.close();
});

test('Counter POS and Kitchen display open on their screens (768)', async ({ browser }) => {
  test.setTimeout(300_000);
  const context = await browser.newContext({ viewport: { width: 768, height: 1024 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await routeFood(page);
  await page.goto(`${SPA}/login`);
  await signInHere(page, seed.host.email);
  await page.waitForURL((url) => url.pathname === '/device');
  await page.getByRole('radio', { name: /Counter POS/ }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL((url) => url.pathname.endsWith('/pos'));
  const tilesReady = async () => {
    await expect(page.locator('[data-tile-button]').filter({ visible: true }).first()).toBeVisible({
      timeout: 20_000,
    });
  };
  await tilesReady();
  await reloadShots(page, '15-counter-landing', tilesReady);

  await page.goto(`${SPA}/dashboard/device`);
  await page.getByRole('radio', { name: /Kitchen display/ }).click();
  await expect(page.getByText(/Opens as Kitchen display/)).toBeVisible();
  await shots(page, '16-this-device-personal', [768, 393]);
  await page.goto(`${SPA}/start`);
  await page.waitForURL((url) => url.pathname.includes('/kitchen-display'));
  const kdsReady = async () => {
    await expect(page.getByRole('button', { name: /Start all/ }).first()).toBeVisible({ timeout: 20_000 });
  };
  await kdsReady();
  await reloadShots(page, '17-kitchen-landing', kdsReady);
  await context.close();
  expect(API_URL).toBeTruthy();
});
