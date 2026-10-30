import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { member, owner, type Owner } from './catalog-fixtures';
import { payCash } from './orders-fixtures';
import { seedPosMenu, seedTables, type PosMenuSeed } from './pos-fixtures';
import { PASSWORD, expectNoA11yViolations, passConsent, settle } from './support';

// OFF-04b "offline everywhere" against the real local API on pos_test, in the
// app build mode the other offline specs use: the SPA (E2E_SPA_URL) built with
// VITE_E2E_PIN_BRIDGE=1 (test doubles of the native PIN bridge and store) and
// PUBLIC_API_BASE=<E2E_API_URL>. The native shells send `x-ocopus-client`
// (`android/<version>`); the browser SPA here sends it as an extra header,
// since the API grants a personal device offline selling only from an app.
//
// 1. The owner's own tablet (signed in, never paired): set a PIN, open Owner
//    home online once. The device saves the till's families and (OFF-04b)
//    today's figures, and gets a personal grant.
// 2. Cold start with the internet down (Wi-Fi up): one calm banner, no
//    error stacks; Owner home and the dashboard draw from saved figures. A
//    dine-in order on a table and a takeaway paid in cash are taken on the
//    till; they show up at once in the tiles, the orders list and the floor.
// 3. Reconnect: both sync; the server's figures replace the device's
//    estimate with no double counting.
// 4. A STAFF member's own device: read-only offline, no money anywhere.
//
// Screenshots of the offline Owner home, dashboard, POS and orders at 820 and
// 1440 px, light and dark.
//
// Environment: the SPA origin goes in the API's NATIVE_APP_ORIGINS only, not
// FRONTEND_URL (a FRONTEND_URL origin gets web CORS, which doesn't expose the
// session token and device id a personal sign-in needs). Serve build-spa with
// a static server that sends whole files with Content-Length and
// `application/wasm` for .wasm; a streaming one keeps `networkidle` waits in
// the older offline specs from ever settling.

test.describe.configure({ mode: 'serial' });

const SPA_URL = process.env.E2E_SPA_URL ?? 'http://localhost:5217';
const API = process.env.E2E_API_URL ?? 'http://localhost:3117';
const PIN = '482915';
const APP_HEADER = { 'x-ocopus-client': 'android/0.0.0-e2e' };
const OUT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/off-04b/', import.meta.url),
);

let host: Owner;
let menu: PosMenuSeed;

async function internet(context: BrowserContext, up: boolean) {
  if (up) await context.unroute(`${API}/**`);
  else await context.route(`${API}/**`, (route) => route.abort('internetdisconnected'));
}

async function signInHere(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect.poll(() => new URL(page.url()).pathname, { timeout: 30_000 }).not.toBe('/login');
}

async function enterPin(page: Page, pin: string) {
  const pad = page.getByRole('group', { name: 'PIN keypad' });
  for (const d of pin) await pad.getByRole('button', { name: d, exact: true }).click();
}

/** Open a screen; if the app opened locked (a restart), unlock with the PIN. */
async function open(page: Page, path: string, pin: string | null = PIN) {
  await page.goto(path);
  const lock = page.locator('[data-device-lock]');
  const locked = await lock
    .waitFor({ state: 'visible', timeout: 8_000 })
    .then(() => true)
    .catch(() => false);
  if (pin && locked) {
    await enterPin(page, pin);
    await expect(lock).toHaveCount(0, { timeout: 15_000 });
  }
}

async function setPin(page: Page) {
  await page.goto('/device/offline-pin');
  await page.locator('#pin input[type="password"]').first().fill(PIN);
  await page.getByLabel('Type it again').fill(PIN);
  await page.getByRole('button', { name: 'Save PIN' }).click();
  await expect(page.getByText(/PIN set/).first()).toBeVisible({ timeout: 15_000 });
}

const ticket = (page: Page) => page.getByRole('complementary', { name: 'Order' });
const pending = async (page: Page) =>
  Number((await page.locator('[data-sync-indicator]').getAttribute('data-sync-pending')) ?? 0);
async function captured(page: Page, before: number): Promise<number> {
  await expect.poll(() => pending(page), { timeout: 15_000 }).toBeGreaterThan(before);
  return pending(page);
}
const tile = (page: Page, name: string) =>
  page.locator('[data-tile-button]').filter({ hasText: name }).filter({ visible: true }).first();

/** The "Order" / "Orders" figure label. */
const ORDERS = /^\s*Orders?\s*$/;

/** A figure strip's value by its label ("Orders", "Net sales"). */
function figure(page: Page, scope: string, label: RegExp) {
  return page
    .locator(scope)
    .locator('dl[data-slot="kpi"]')
    .filter({ has: page.locator('dt').getByText(label) })
    .locator('dd > span')
    .first();
}

/** No red error stacks: no "can't reach the server", no "couldn't load". */
async function expectCalm(page: Page) {
  await expect(page.locator('[data-offline-banner]')).toHaveCount(1);
  await expect(page.getByText(/Can.t reach the server|Couldn.t load/)).toHaveCount(0);
  await expect(page.locator('[role="alert"]').filter({ hasText: /load|reach/i })).toHaveCount(0);
}

async function shoot(page: Page, name: string) {
  mkdirSync(OUT, { recursive: true });
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    // The theme follows the system at first paint; switch it in place here.
    await page.evaluate(
      (dark) => document.documentElement.classList.toggle('dark', dark),
      theme === 'dark',
    );
    for (const [w, h] of [
      [820, 1180],
      [1440, 900],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await settle(page);
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${OUT}${name}-${w}-${theme}.png` });
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await page.setViewportSize({ width: 1280, height: 800 });
}

test.describe('OFF-04b: offline everywhere @spa', () => {
  test.beforeAll(async () => {
    test.setTimeout(180_000);
    host = await owner('off04b-own', 'QA Offline Owner');
    menu = await seedPosMenu(host);
    await seedTables(host);
    // One sale the server already has: the saved figures aren't all zero.
    const r = await host.call<{ order: { id: string; pricing: { total: number } } }>(
      'POST',
      `/api/v1/business/${host.business.id}/orders`,
      {
        orderType: 'takeaway',
        items: [{ menuItemId: menu.chai, name: 'Masala chai', quantity: 1, basePrice: 40 }],
        idempotencyKey: `off04b-${crypto.randomUUID()}`,
      },
    );
    await payCash(host, r.order.id, Number(r.order.pricing.total));
  });

  test('owner’s own tablet: owner home once, offline cold start, sell, sync without double counting', async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    const context = await browser.newContext({
      baseURL: SPA_URL,
      viewport: { width: 1280, height: 800 },
      reducedMotion: 'reduce',
    });
    await context.addInitScript(() => {
      (window as unknown as { __prints: number }).__prints = 0;
      window.print = () => {
        (window as unknown as { __prints: number }).__prints += 1;
      };
    });
    const base = host.business.base;
    try {
      let page = await context.newPage();
      // ── 1. Signed in on the owner's own device; Owner home online once ──
      await signInHere(page, host.email);
      await passConsent(page);
      await context.setExtraHTTPHeaders(APP_HEADER);
      await setPin(page);
      const grant = page.waitForResponse(
        (r) => r.url().includes('/offline-grant') && r.request().method() === 'POST',
      );
      const today = page.waitForResponse((r) => r.url().includes('/owner-home/today') && r.ok());
      await page.goto(`${base}/owner`);
      const granted = await grant;
      expect(granted.status(), 'personal grant for the owner').toBe(200);
      expect(JSON.parse(granted.request().postData() ?? '{}')).toEqual({
        businessId: host.business.id,
      });
      await today;
      await expect(figure(page, '[data-owner-today]', ORDERS)).toHaveText('1', {
        timeout: 20_000,
      });
      expect(page.url()).toContain('/owner');
      // The background save finishes here (leaving would cut it short).
      await expect
        .poll(
          () =>
            page.evaluate(
              () =>
                Object.entries(localStorage).find(([k]) => k.includes('offline-readiness'))?.[1] ??
                '',
            ),
          { timeout: 60_000 },
        )
        .toContain('"ready":true');
      await page.goto('/dashboard/device');
      const ready = page.locator('[data-offline-readiness]');
      await expect(ready).toHaveAttribute('data-offline-readiness', 'ready', { timeout: 45_000 });
      await expect(ready).toContainText('Ready for offline · saved');

      // ── 2. Cold start, internet down, Wi-Fi up ───────────────────────────
      await page.close();
      await internet(context, false);
      page = await context.newPage();
      await open(page, `${base}/owner`);
      const banner = page.locator('[data-offline-banner]').first();
      await expect(banner).toBeVisible({ timeout: 20_000 });
      await expect(banner).toContainText('Offline · showing what this device saved');
      await expect(banner).toHaveAttribute('data-offline-writable', 'true', { timeout: 20_000 });
      await expect(figure(page, '[data-owner-today]', ORDERS)).toHaveText('1', {
        timeout: 20_000,
      });
      await expectCalm(page);
      await expectNoA11yViolations(page);
      await shoot(page, 'owner-home-offline');

      await open(page, `${base}/dashboard`);
      await expect(page.locator('[data-home] [data-figure-strip]').first()).toBeVisible({
        timeout: 20_000,
      });
      await expect(figure(page, '[data-home]', ORDERS)).toHaveText('1');
      await expectCalm(page);
      await shoot(page, 'dashboard-offline');

      // The till: a dine-in on table T2 (KOT at the till), a takeaway in cash.
      await open(page, `${base}/pos`);
      await expect(tile(page, 'Paneer tikka')).toBeVisible({ timeout: 20_000 });
      await expect(page.locator('[data-sync-indicator]')).toHaveAttribute(
        'data-sync-indicator',
        /^offline/,
        { timeout: 20_000 },
      );
      await tile(page, 'Paneer tikka').click();
      await expect(ticket(page).locator('[data-quote-total]')).toBeVisible();
      await ticket(page)
        .getByRole('button', { name: /^Send to kitchen/ })
        .click();
      await page
        .getByRole('region', { name: 'Tables' })
        .getByRole('button', { name: /^Table T2/ })
        .click();
      await ticket(page)
        .getByRole('button', { name: /^Send to kitchen/ })
        .click();
      const count = await captured(page, 0);
      await expect(ticket(page).getByText('Tap an item or scan to start')).toBeVisible();

      await ticket(page)
        .getByRole('button', { name: /^Order type/ })
        .click();
      await page.getByRole('menuitem', { name: 'Takeaway' }).click();
      await tile(page, 'Masala chai').click();
      await expect(ticket(page).locator('[data-quote-total]')).toBeVisible();
      await ticket(page)
        .getByRole('button', { name: /^Charge/ })
        .click();
      const cash = page.locator('[data-offline-cash]');
      await expect(cash).toBeVisible();
      await cash.getByRole('button', { name: /^Record .* cash$/ }).click();
      await captured(page, count);
      await expect(cash).toHaveCount(0);
      await expectNoA11yViolations(page);
      await shoot(page, 'pos-offline');

      // The tiles, the orders list and the floor move at once.
      await open(page, `${base}/owner`);
      await expect(figure(page, '[data-owner-today]', ORDERS)).toHaveText('3', {
        timeout: 20_000,
      });
      await expect(page.locator('[data-owner-not-sent]')).toContainText('Includes 2 orders');
      await expectCalm(page);

      await open(page, `${base}/dashboard`);
      await expect(figure(page, '[data-home]', ORDERS)).toHaveText('3', { timeout: 20_000 });
      await expect(page.locator('[data-home-not-sent]')).toContainText('Includes 2 orders');
      await expect(page.locator('[data-recent-not-sent]')).toHaveCount(2);
      await shoot(page, 'dashboard-offline-after-sale');

      await open(page, `${base}/orders`);
      const local = page.locator('[data-local-orders]');
      await expect(local).toBeVisible({ timeout: 20_000 });
      await expect(local.locator('li')).toHaveCount(2);
      await expect(local).toContainText('Waiting to send');
      await expectCalm(page);
      await expectNoA11yViolations(page);
      await shoot(page, 'orders-offline');

      await open(page, `${base}/tables/layout`);
      const t2 = page
        .locator('[data-table-id]')
        .filter({ has: page.locator('text=T2') })
        .first();
      const t2Label = page.locator('[data-table-id][aria-label*="T2"]').first();
      await expect(t2Label.or(t2)).toBeVisible({ timeout: 20_000 });
      await expect(t2Label).toHaveAttribute('aria-label', /seated|occupied|taken|in use/i);

      // ── 3. Reconnect: sync, then the server's figures, counted once ──────
      await internet(context, true);
      await open(page, `${base}/pos`);
      const indicator = page.locator('[data-sync-indicator]');
      await expect(indicator).toHaveAttribute('data-sync-pending', '0', { timeout: 90_000 });
      const orders = await host.call<{ orders?: { id: string }[]; data?: { id: string }[] }>(
        'GET',
        `/api/v1/business/${host.business.id}/orders?limit=50`,
      );
      expect((orders.orders ?? orders.data ?? []).length).toBe(3);

      await open(page, `${base}/owner`);
      await expect(page.locator('[data-offline-banner]')).toHaveCount(0, { timeout: 30_000 });
      await expect(figure(page, '[data-owner-today]', ORDERS)).toHaveText('3', {
        timeout: 30_000,
      });
      await expect(page.locator('[data-owner-not-sent]')).toHaveCount(0);
      await open(page, `${base}/dashboard`);
      await expect(figure(page, '[data-home]', ORDERS)).toHaveText('3', { timeout: 30_000 });
      await expect(page.locator('[data-home-not-sent]')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('a STAFF member’s own device: read only offline, no money anywhere', async ({ browser }) => {
    test.setTimeout(300_000);
    const staff = await member(host, 'off04b-staff', 'staff');
    const context = await browser.newContext({
      baseURL: SPA_URL,
      viewport: { width: 1280, height: 800 },
      reducedMotion: 'reduce',
      extraHTTPHeaders: APP_HEADER,
    });
    const base = host.business.base;
    const grants: number[] = [];
    context.on('request', (r) => {
      if (r.url().includes('/offline-grant')) grants.push(1);
    });
    try {
      let page = await context.newPage();
      await signInHere(page, staff.email);
      await passConsent(page);
      await page.goto(`${base}/dashboard`);
      await expect(page.locator('[data-home]')).toBeVisible({ timeout: 20_000 });
      await page.goto(`${base}/pos`);
      await expect(tile(page, 'Paneer tikka')).toBeVisible({ timeout: 20_000 });
      // A STAFF device never asks for a grant.
      expect(grants).toHaveLength(0);

      await page.close();
      await internet(context, false);
      page = await context.newPage();
      await open(page, `${base}/dashboard`, null);
      const banner = page.locator('[data-offline-banner]').first();
      await expect(banner).toBeVisible({ timeout: 20_000 });
      await expect(banner).toHaveAttribute('data-offline-writable', 'false');
      await expect(banner).toContainText('wait for the connection');
      await expectCalm(page);
      // No money anywhere on the staff dashboard, saved or not.
      await expect(page.locator('main')).not.toContainText('₹');
      await expect(
        page.locator('[data-offline-not-saved], [data-state-notice]').first(),
      ).toBeVisible();

      await open(page, `${base}/pos`, null);
      await expect(tile(page, 'Paneer tikka')).toBeVisible({ timeout: 20_000 });
      await tile(page, 'Masala chai')
        .click()
        .catch(() => undefined);
      for (const name of [/^Charge/, /^Send to kitchen/]) {
        const action = page.getByRole('button', { name });
        if (await action.count()) await expect(action.first()).toBeDisabled();
      }
      await open(page, `${base}/orders`, null);
      await expect(page.locator('main')).not.toContainText('₹');
      await expectCalm(page);
    } finally {
      await context.close();
    }
  });
});
