import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { owner, type Owner } from './catalog-fixtures';
import { registerForGst } from './gst-fixtures';
import { seedPosMenu } from './pos-fixtures';
import { PASSWORD, expectNoA11yViolations, passConsent, settle } from './support';

// OFF-05a (offline-write-brief §7.4a) against the real local API on
// pos_test, in the app build (SPA, E2E_SPA_URL, VITE_E2E_PIN_BRIDGE=1, as
// offline-04.spec.ts) plus the web build for the public tracker
// (E2E_BASE_URL). A GST-registered business sells a takeaway offline, paid in
// cash; when the connection returns the cloud issues the tax invoice at sync:
// compact number, invoice date = the sync, time of supply = the cash capture,
// and the device's tracking token on the order. The capture is then moved to
// yesterday (a test-only write) so the receipt and the tracker show "Date of
// supply" beside the invoice date. Screenshots of the tracker's tax invoice
// and the receipt at tablet and desktop widths, light and dark; axe on each.

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 30_000 });

const SPA_URL = process.env.E2E_SPA_URL ?? 'http://localhost:5206';
const API = process.env.E2E_API_URL ?? 'http://localhost:3105';
const WEB = process.env.E2E_BASE_URL ?? 'http://localhost:5207';
const PIN = '583916';
const OUT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/off-05a/', import.meta.url),
);

let host: Owner;

async function internet(context: BrowserContext, up: boolean) {
  if (up) await context.unroute(`${API}/**`);
  else await context.route(`${API}/**`, (route) => route.abort('internetdisconnected'));
}

async function enterPin(page: Page, pin: string) {
  const pad = page.getByRole('group', { name: 'PIN keypad' });
  for (const d of pin) await pad.getByRole('button', { name: d, exact: true }).click();
}

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

const ticket = (page: Page) => page.getByRole('complementary', { name: 'Order' });
const pending = async (page: Page) =>
  Number((await page.locator('[data-sync-indicator]').getAttribute('data-sync-pending')) ?? 0);
const tile = (page: Page, name: string) =>
  page.locator('[data-tile-button]').filter({ hasText: name }).filter({ visible: true }).first();

async function shoot(page: Page, name: string) {
  mkdirSync(OUT, { recursive: true });
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    // The theme is applied once at load (app.html): follow the media switch.
    await page.evaluate(
      (t) => document.documentElement.classList.toggle('dark', t === 'dark'),
      theme,
    );
    for (const [w, h] of [
      [820, 1180],
      [1440, 900],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await settle(page);
      await page.screenshot({ path: `${OUT}${name}-${w}-${theme}.png`, fullPage: true });
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await page.setViewportSize({ width: 1280, height: 800 });
}

test.describe('OFF-05a: the tax invoice is issued at sync @spa', () => {
  test.beforeAll(async () => {
    test.setTimeout(180_000);
    host = await owner('off05a-app', 'QA Invoice At Sync');
    await registerForGst(host, 0);
    await seedPosMenu(host);
  });

  test('sold offline, invoiced at sync, supplied at capture; tracker and receipt show both dates', async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    const context = await browser.newContext({
      baseURL: SPA_URL,
      viewport: { width: 1280, height: 800 },
      reducedMotion: 'reduce',
    });
    await context.addInitScript(() => {
      window.print = () => undefined;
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
      await page.getByLabel('Email').fill(host.email);
      await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await expect.poll(() => new URL(page.url()).pathname, { timeout: 30_000 }).not.toBe('/login');
      await passConsent(page);
      await page.goto('/device/offline-pin');
      await page.locator('#pin input[type="password"]').first().fill(PIN);
      await page.getByLabel('Type it again').fill(PIN);
      const grant = page.waitForResponse(
        (r) => r.url().includes('/offline-grant') && r.request().method() === 'POST' && r.ok(),
      );
      await page.getByRole('button', { name: 'Save PIN' }).click();
      await grant;
      const pricing = page.waitForResponse((r) => r.url().endsWith('/sync/pricing') && r.ok());
      const menu = page.waitForResponse(
        (r) => new URL(r.url()).pathname.endsWith(`/business/${host.business.id}/menu`) && r.ok(),
      );
      await page.goto(`${host.business.base}/dashboard`);
      await Promise.all([pricing, menu]);
      await page.goto('/dashboard/device');
      await expect(page.locator('[data-offline-readiness]')).toHaveAttribute(
        'data-offline-readiness',
        'ready',
        { timeout: 45_000 },
      );

      // Offline: a takeaway paid in cash.
      await page.close();
      await internet(context, false);
      page = await context.newPage();
      await page.goto(`${host.business.base}/pos`);
      await expect(page.locator('[data-device-lock]')).toBeVisible({ timeout: 20_000 });
      await enterPin(page, PIN);
      await expect(tile(page, 'Masala chai')).toBeVisible({ timeout: 20_000 });
      // No tables here: a new order is a takeaway.
      await tile(page, 'Masala chai').click();
      await expect(ticket(page).locator('[data-quote-total]')).toBeVisible();
      await ticket(page)
        .getByRole('button', { name: /^Charge/ })
        .click();
      const cash = page.locator('[data-offline-cash]');
      await cash.getByRole('button', { name: /^Record .* cash$/ }).click();
      await expect.poll(() => pending(page), { timeout: 15_000 }).toBeGreaterThan(0);

      // The connection returns: the cloud issues the tax invoice.
      const syncedAfter = Date.now();
      await internet(context, true);
      const indicator = page.locator('[data-sync-indicator]');
      await expect(indicator).toHaveAttribute('data-sync-pending', '0', { timeout: 60_000 });

      const row = await db(async (c) => {
        const r = await c.query(
          // The columns are UTC without a zone: read them as epoch ms.
          `select o.id, o.invoice_number, o.tracking_token,
                  (extract(epoch from o.invoiced_at) * 1000)::bigint as invoiced_at,
                  (extract(epoch from o.supplied_at) * 1000)::bigint as supplied_at,
                  (extract(epoch from p.client_captured_at) * 1000)::bigint as paid_at
             from orders o join payments p on p.order_id = o.id
            where o.restaurant_id = $1`,
          [host.business.id],
        );
        return r.rows[0] as Record<string, string | null>;
      });
      expect(row.invoice_number).toMatch(/^MJ\d{4}\/000001$/);
      expect(Number(row.invoiced_at)).toBeGreaterThanOrEqual(syncedAfter - 5_000);
      expect(Number(row.supplied_at)).toBe(Number(row.paid_at));
      expect(Number(row.supplied_at)).toBeLessThan(Number(row.invoiced_at));
      expect(row.tracking_token).toMatch(/^[0-9a-f-]{36}$/);

      // Test-only: the sale was taken yesterday (an outage across midnight).
      await db((c) =>
        c.query(
          `update orders set client_captured_at = client_captured_at - interval '1 day',
                  supplied_at = supplied_at - interval '1 day' where id = $1`,
          [row.id],
        ),
      );

      // The public tracker (web build): the tax invoice with both dates.
      const tracker = await context.newPage();
      await tracker.goto(`${WEB}/order/track/${row.tracking_token}`);
      const invoice = tracker.locator('[data-tax-invoice]');
      await expect(invoice).toBeVisible({ timeout: 20_000 });
      await expect(invoice).toContainText(String(row.invoice_number));
      await expect(invoice).toContainText('Date of supply');
      await expect(invoice).toContainText('29AAPFU0939F1ZR');
      // A till order's link: no online payment, report or cancel.
      await expect(
        tracker.getByRole('button', { name: /Pay|Cancel order|already paid/i }),
      ).toHaveCount(0);
      await expectNoA11yViolations(tracker);
      await shoot(tracker, 'tracker-invoice');

      // The receipt reprint (order page): invoice date and date of supply.
      await page.goto(`${host.business.base}/orders/${row.id}`);
      const dates = page.locator('[data-invoice-dates]').first();
      await expect(dates).toBeVisible({ timeout: 20_000 });
      await expect(dates).toContainText('Date of supply');
      await expectNoA11yViolations(page);
      // The printed receipt renders off screen; bring it into view to shoot it.
      await page
        .locator('[data-receipt]')
        .first()
        .evaluate((el) => {
          const box = el.parentElement as HTMLElement;
          Object.assign(box.style, {
            left: '24px',
            top: '24px',
            zIndex: '60',
            boxShadow: '0 0 0 1px currentColor',
          });
        });
      await shoot(page, 'order-receipt');

      // Before sync the link says the order appears once the restaurant is online.
      await tracker.goto(`${WEB}/order/track/${crypto.randomUUID()}`);
      await expect(tracker.getByText(/back online/)).toBeVisible();
    } finally {
      await context.close();
    }
  });
});
