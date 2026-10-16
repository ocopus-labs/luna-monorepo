import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { owner, type Owner } from './catalog-fixtures';
import { seedPosMenu, seedTables } from './pos-fixtures';
import { PASSWORD, expectNoA11yViolations, passConsent, settle } from './support';

// OFF-04 against the real local API on pos_test, in the app build (SPA,
// E2E_SPA_URL) built with VITE_E2E_PIN_BRIDGE=1 (test doubles of the native
// PIN bridge and the native SQL store; the real ones are the Windows and
// Android apps, covered by cargo test, the JVM tests and the Tauri WebDriver
// run) and PUBLIC_API_BASE=<E2E_API_URL>. The API's FRONTEND_URL and
// NATIVE_APP_ORIGINS include the SPA origin.
//
// 1. "Make this device ready": pair as a shared till, sign in, set a PIN,
//    open the Owner home only (never the till). This device saves the menu,
//    tables and open orders in the background: Account › This device says
//    "Ready for offline".
// 2. Cold start with the internet down (the Wi-Fi up: navigator says
//    online, every API request fails): PIN unlock → the till shows the
//    saved menu and sells: a dine-in order on a table (KOT printed at the
//    till), a takeaway paid in cash, a later round, a void, a discount, cash
//    and completion. A restart in the middle loses nothing.
// 3. The connection comes back: everything sends; the server has each order
//    once with the device's references; the manager review lists what the
//    sync flagged and acknowledges it.
// Screenshots of the offline till, the sync sheet and the review screen at
// tablet and desktop widths, light and dark; axe on each.

test.describe.configure({ mode: 'serial' });

const SPA_URL = process.env.E2E_SPA_URL ?? 'http://localhost:5204';
const API = process.env.E2E_API_URL ?? 'http://localhost:3103';
const PIN = '482915';
const OUT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/off-04/', import.meta.url),
);

let host: Owner;

/** The internet goes (or comes back); the Wi-Fi stays up unless `wifi` is false. */
async function internet(context: BrowserContext, up: boolean) {
  if (up) await context.unroute(`${API}/**`);
  else await context.route(`${API}/**`, (route) => route.abort('internetdisconnected'));
}

/** Sign in on the device (client-side navigations: poll the URL, never wait for a load). */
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

const ticket = (page: Page) => page.getByRole('complementary', { name: 'Order' });
/** Commands waiting in this device's outbox (the indicator's own count). */
const pending = async (page: Page) =>
  Number((await page.locator('[data-sync-indicator]').getAttribute('data-sync-pending')) ?? 0);
/** One more action captured: the outbox count went up. */
async function captured(page: Page, before: number): Promise<number> {
  await expect.poll(() => pending(page), { timeout: 15_000 }).toBeGreaterThan(before);
  return pending(page);
}
const tile = (page: Page, name: string) =>
  page.locator('[data-tile-button]').filter({ hasText: name }).filter({ visible: true }).first();

async function shoot(page: Page, name: string) {
  mkdirSync(OUT, { recursive: true });
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    for (const [w, h] of [
      [820, 1180],
      [1440, 900],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await settle(page);
      await page.screenshot({ path: `${OUT}${name}-${w}-${theme}.png` });
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 1280, height: 800 });
  await settle(page);
}

test.describe('OFF-04: the offline till @spa', () => {
  test.beforeAll(async () => {
    test.setTimeout(180_000);
    host = await owner('off04-app', 'QA Offline Till');
    await seedPosMenu(host);
    await seedTables(host);
  });

  test('ready without opening the till, sell offline, sync, review', async ({ browser }) => {
    test.setTimeout(600_000);
    const context = await browser.newContext({
      baseURL: SPA_URL,
      viewport: { width: 1280, height: 800 },
      reducedMotion: 'reduce',
    });
    // Printing: a browser fallback is counted, never a dialog.
    await context.addInitScript(() => {
      (window as unknown as { __prints: number }).__prints = 0;
      window.print = () => {
        (window as unknown as { __prints: number }).__prints += 1;
      };
    });
    try {
      let page = await context.newPage();
      const code = await host.call<{ code: string }>(
        'POST',
        `/api/v1/business/${host.business.id}/devices/pair`,
        { mode: 'counter', name: 'Counter 1' },
      );
      await page.goto('/pair');
      await page.getByLabel('Pairing code').fill(code.code);
      await page.getByRole('button', { name: 'Pair' }).click();
      await page.getByRole('button', { name: 'Continue to sign in' }).click();
      await expect(page).toHaveURL(/\/login/);
      await signInHere(page, host.email);
      await passConsent(page);
      await page.goto('/device/offline-pin');
      await page.locator('#pin input[type="password"]').first().fill(PIN);
      await page.getByLabel('Type it again').fill(PIN);
      const grant = page.waitForResponse(
        (r) => r.url().includes('/offline-grant') && r.request().method() === 'POST' && r.ok(),
      );
      await page.getByRole('button', { name: 'Save PIN' }).click();
      await grant;

      // ── 1. Owner home only: the device saves what the offline till needs ──
      const pricing = page.waitForResponse((r) => r.url().endsWith('/sync/pricing') && r.ok());
      const menu = page.waitForResponse(
        (r) => new URL(r.url()).pathname.endsWith(`/business/${host.business.id}/menu`) && r.ok(),
      );
      await page.goto(`${host.business.base}/dashboard`);
      await Promise.all([pricing, menu]);

      expect(page.url()).not.toContain('/pos');
      await page.goto('/dashboard/device');
      const ready = page.locator('[data-offline-readiness]');
      await expect(ready).toHaveAttribute('data-offline-readiness', 'ready', { timeout: 30_000 });
      await expect(ready).toContainText('Ready for offline · saved');
      await settle(page);
      mkdirSync(OUT, { recursive: true });
      await page.screenshot({ path: `${OUT}device-ready-1280-light.png`, fullPage: true });

      // ── 2. Cold start, internet down, Wi-Fi up ───────────────────────────
      await page.close();
      await internet(context, false);
      page = await context.newPage();
      await page.goto(`${host.business.base}/pos`);
      await expect(page.locator('[data-device-lock]')).toBeVisible({ timeout: 20_000 });
      await enterPin(page, PIN);
      const banner = page.locator('[data-offline-banner]').first();
      await expect(banner).toHaveAttribute('data-offline-writable', 'true', { timeout: 20_000 });
      // The menu was never opened online on this device, and it's here.
      await expect(tile(page, 'Paneer tikka')).toBeVisible({ timeout: 20_000 });
      await expect(page.locator('[data-sync-indicator]')).toHaveAttribute(
        'data-sync-indicator',
        /^offline/,
        { timeout: 20_000 },
      );

      // A dine-in order on table T2: captured here, KOT printed at the till.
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
      // The order and its KOT are in the outbox; the ticket is clear; the KOT
      // went to the browser print (no device printer in a plain browser).
      let count = await captured(page, 0);
      expect(count).toBeGreaterThanOrEqual(2);
      await expect(ticket(page).getByText('Tap an item or scan to start')).toBeVisible();
      await expect
        .poll(() => page.evaluate(() => (window as unknown as { __prints: number }).__prints))
        .toBe(1);

      // A takeaway paid in cash.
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
      await expectNoA11yViolations(page);
      await shoot(page, 'offline-cash');
      await cash.getByRole('button', { name: /^Record .* cash$/ }).click();
      count = await captured(page, count);
      await expect(cash).toHaveCount(0);

      // The offline till, and its sync sheet.
      await expectNoA11yViolations(page);
      await shoot(page, 'offline-pos');
      await page.locator('[data-sync-indicator]').click();
      const sheet = page.locator('[data-sync-sheet]');
      await expect(sheet).toBeVisible();
      await expect(sheet).toContainText('waiting to send');
      await expectNoA11yViolations(page);
      await shoot(page, 'sync-sheet');
      await page.keyboard.press('Escape');

      // A restart in the middle of service: nothing is lost.
      await page.close();
      page = await context.newPage();
      await page.goto(`${host.business.base}/pos`);
      await expect(page.locator('[data-device-lock]')).toBeVisible({ timeout: 20_000 });
      await enterPin(page, PIN);
      await expect(tile(page, 'Paneer tikka')).toBeVisible({ timeout: 20_000 });
      await expect.poll(() => pending(page), { timeout: 20_000 }).toBe(count);

      // Open orders: the dine-in order, not sent yet. A round, a void, a
      // discount, cash, completion.
      await page.keyboard.press('F6');
      const open = page.locator('[data-offline-orders]');
      await expect(open).toBeVisible();
      const row = open.locator('li').filter({ hasText: 'T2' });
      await expect(row).toContainText('Not sent');
      await expectNoA11yViolations(page);
      await row.getByRole('button', { name: 'Open' }).click();
      const dialog = page.locator('[data-offline-order-dialog]');
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'Add items' }).click();
      await expect(ticket(page).getByRole('heading', { name: /· new round/ })).toBeVisible();
      await tile(page, 'Masala chai').click();
      await ticket(page)
        .getByRole('button', { name: /^Send round/ })
        .click();
      count = await captured(page, count);

      await page.keyboard.press('F6');
      await open
        .locator('li')
        .filter({ hasText: 'T2' })
        .getByRole('button', { name: 'Open' })
        .click();
      await expect(dialog.getByRole('listitem').filter({ hasText: 'Masala chai' })).toBeVisible();
      await dialog
        .getByRole('listitem')
        .filter({ hasText: 'Masala chai' })
        .getByRole('button', { name: 'Void' })
        .click();
      await dialog.getByRole('button', { name: 'Void it' }).click();
      count = await captured(page, count);
      await dialog.getByRole('button', { name: 'Discount' }).click();
      await dialog.getByLabel('Percent off').fill('10');
      await dialog.getByRole('button', { name: 'Apply' }).click();
      count = await captured(page, count);
      await expectNoA11yViolations(page);
      await shoot(page, 'offline-order');
      await dialog.getByRole('button', { name: /Take payment/ }).click();
      await page
        .locator('[data-offline-cash]')
        .getByRole('button', { name: /^Record .* cash$/ })
        .click();
      count = await captured(page, count);
      await page.keyboard.press('F6');
      await open
        .locator('li')
        .filter({ hasText: 'T2' })
        .getByRole('button', { name: 'Open' })
        .click();
      await dialog.getByRole('button', { name: 'Complete and free the table' }).click();
      count = await captured(page, count);
      await expect(dialog).toHaveCount(0);

      // ── 3. The connection comes back ─────────────────────────────────────
      await internet(context, true);
      const indicator = page.locator('[data-sync-indicator]');
      await expect(indicator).toHaveAttribute('data-sync-indicator', 'live', { timeout: 60_000 });
      await expect(indicator).toHaveAttribute('data-sync-pending', '0', { timeout: 60_000 });

      // The server: each order once, with the device's references.
      const orders = await host.call<{
        orders: { id: string; orderNumber: string; offlineRef?: string | null }[];
      }>('GET', `/api/v1/business/${host.business.id}/orders?limit=50`);
      const list = (orders.orders ?? (orders as unknown as { data: [] }).data ?? []) as {
        id: string;
      }[];
      expect(list).toHaveLength(2);
      const detail = await Promise.all(
        list.map((o) =>
          host.call<{ order?: Record<string, unknown> } & Record<string, unknown>>(
            'GET',
            `/api/v1/business/${host.business.id}/orders/${o.id}`,
          ),
        ),
      );
      const shaped = detail.map((d) => (d.order ?? d) as Record<string, unknown>);
      for (const o of shaped) {
        expect(o.offlineRef).toMatch(/^[A-Z]{1,2}-\d{4}$/);
        expect(o.paymentStatus).toBe('paid');
      }

      // The manager review: what the sync flagged (cash with no drawer open).
      const review = await host.call<{
        open: number;
        items: { orderId: string; openFlags: string[] }[];
      }>('GET', `/api/v1/business/${host.business.id}/sync/reviews`);
      expect(review.open).toBeGreaterThan(0);
      await page.goto(`${host.business.base}/orders/offline-review`);
      const screen = page.locator('[data-offline-review]');
      await expect(screen).toBeVisible({ timeout: 20_000 });
      await expect(screen.locator('[data-review-item]').first()).toBeVisible();
      await expectNoA11yViolations(page);
      await shoot(page, 'offline-review');
      const first = screen.locator('[data-review-item]').first();
      await first.getByRole('button', { name: 'Acknowledge' }).click();
      await expect(page.getByText(/acknowledged$/)).toBeVisible();
      await expect
        .poll(
          async () =>
            (
              await host.call<{ open: number }>(
                'GET',
                `/api/v1/business/${host.business.id}/sync/reviews`,
              )
            ).open,
        )
        .toBe(review.open - 1);
    } finally {
      await context.close();
    }
  });
});
