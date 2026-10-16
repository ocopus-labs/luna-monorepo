import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { owner, type Owner } from './catalog-fixtures';
import { registerForGst } from './gst-fixtures';
import { seedPosMenu } from './pos-fixtures';
import { PASSWORD, expectNoA11yViolations, passConsent, settle } from './support';

// OFF-06 (offline-write-brief §8) against the real local API on pos_test,
// in the app build (SPA with the e2e PIN bridge, as offline-04.spec.ts).
// With the drawer open, the internet goes: a bill is split across a card on
// the terminal and UPI on the QR, another is paid in cash; the manager sees
// this till's offline takings. Online, the drawer is closed (counting that
// cash) before the till syncs: the cash arrives as late cash and the closed
// session's variance comes out right. Payments › UPI to verify confirms the
// UPI. The close screen warns about a till with unsent sales. Screenshots
// at tablet and desktop widths, light and dark; axe on each screen.

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 30_000 });

const SPA_URL = process.env.E2E_SPA_URL ?? 'http://localhost:5206';
const API = process.env.E2E_API_URL ?? 'http://localhost:3105';
const PIN = '692735';
const OUT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/off-06/', import.meta.url),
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
      await page.screenshot({ path: `${OUT}${name}-${w}-${theme}.png` });
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await page.setViewportSize({ width: 1280, height: 800 });
}

test.describe('OFF-06: offline tenders @spa', () => {
  test.beforeAll(async () => {
    test.setTimeout(180_000);
    host = await owner('off06-app', 'QA Offline Tenders');
    await registerForGst(host, 0);
    await seedPosMenu(host);
  });

  test('card + UPI split and cash offline, late cash into a closed drawer, UPI verified', async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    const biz = `/api/v1/business/${host.business.id}`;
    await host.call('POST', `${biz}/cash-drawer/open`, { openingAmount: 1000 });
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
      const code = await host.call<{ code: string }>('POST', `${biz}/devices/pair`, {
        mode: 'counter',
        name: 'Counter 1',
      });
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

      // ── Offline ─────────────────────────────────────────────────────
      await page.close();
      await internet(context, false);
      page = await context.newPage();
      await page.goto(`${host.business.base}/pos`);
      await expect(page.locator('[data-device-lock]')).toBeVisible({ timeout: 20_000 });
      await enterPin(page, PIN);
      await expect(tile(page, 'Masala chai')).toBeVisible({ timeout: 20_000 });

      // A bill split across a card on the terminal and UPI on the QR.
      await tile(page, 'Masala chai').click();
      await tile(page, 'Masala chai').click();
      await expect(ticket(page).locator('[data-quote-total]')).toBeVisible();
      await ticket(page)
        .getByRole('button', { name: /^Charge/ })
        .click();
      const panel = page.locator('[data-offline-cash]');
      await expect(panel).toBeVisible();
      await expectNoA11yViolations(page);
      await shoot(page, 'tender-cash');
      await panel.locator('[data-offline-tender]').getByRole('radio', { name: 'Card' }).click();
      await panel.getByLabel('Charged on the terminal').fill('50');
      await panel.locator('[data-card-last4]').fill('4242');
      await panel.locator('[data-approval-code]').fill('ab12cd');
      await expectNoA11yViolations(page);
      await shoot(page, 'tender-card');
      await panel.getByRole('button', { name: /^Record .* card$/ }).click();
      await expect.poll(() => pending(page), { timeout: 15_000 }).toBeGreaterThan(1);
      // The rest by UPI: the panel stays open with what's left.
      await expect(panel).toBeVisible();
      await panel.locator('[data-offline-tender]').getByRole('radio', { name: 'UPI' }).click();
      await panel.locator('[data-upi-reference]').fill('412345678901');
      await shoot(page, 'tender-upi');
      await panel.getByRole('button', { name: /^Record .* UPI$/ }).click();
      await expect(panel).toHaveCount(0, { timeout: 15_000 });

      // Another bill in cash.
      await tile(page, 'Masala chai').click();
      await expect(ticket(page).locator('[data-quote-total]')).toBeVisible();
      await ticket(page)
        .getByRole('button', { name: /^Charge/ })
        .click();
      await page
        .locator('[data-offline-cash]')
        .getByRole('button', { name: /^Record .* cash$/ })
        .click();
      await expect(page.locator('[data-offline-cash]')).toHaveCount(0, { timeout: 15_000 });

      // The manager (the owner, unlocked offline) sees this till's takings.
      await page.locator('[data-sync-indicator]').click();
      const takings = page.locator('[data-offline-takings]');
      await expect(takings).toBeVisible();
      await expect(takings).toContainText('Card');
      await expect(takings).toContainText('UPI');
      await expectNoA11yViolations(page);
      await shoot(page, 'sync-sheet-takings');
      await page.keyboard.press('Escape');

      // Online, the manager closes the drawer counting the till's cash (₹1,000
      // float + ₹42), before the till syncs.
      await host.call('POST', `${biz}/cash-drawer/close`, {
        actualAmount: 1042,
        notes: 'Counted during the outage',
      });

      // ── The connection returns ──────────────────────────────────────
      await internet(context, true);
      await expect(page.locator('[data-sync-indicator]')).toHaveAttribute(
        'data-sync-pending',
        '0',
        {
          timeout: 60_000,
        },
      );
      const pays = await db(
        async (c) =>
          (
            await c.query(
              `select method, verification, amount::float as amount, receipt->>'cardLast4' as last4
               from payments where restaurant_id = $1 order by method`,
              [host.business.id],
            )
          ).rows as {
            method: string;
            verification: string | null;
            amount: number;
            last4: string | null;
          }[],
      );
      expect(pays.map((p) => [p.method, p.verification])).toEqual([
        ['card', 'manual'],
        ['cash', null],
        ['upi', 'unverified'],
      ]);
      expect(pays.find((p) => p.method === 'card')!.last4).toBe('4242');
      // The cash went to the closed session as late cash; the variance is zero.
      const session = await db(
        async (c) =>
          (
            await c.query(
              `select id, expected_amount::float as expected, difference::float as difference
               from cash_drawer_sessions where restaurant_id = $1 and status = 'closed'`,
              [host.business.id],
            )
          ).rows[0] as { id: string; expected: number; difference: number },
      );
      expect(session.expected).toBeCloseTo(1042, 2);
      expect(session.difference).toBeCloseTo(0, 2);

      // The closed session says the late cash arrived (history, manager).
      await page.goto(`${host.business.base}/cash-drawer?session=${session.id}`);
      const late = page.locator('[data-late-cash]');
      await expect(late).toBeVisible({ timeout: 20_000 });
      await expect(late).toContainText('arrived after close');
      await expectNoA11yViolations(page);
      await shoot(page, 'drawer-late-cash');
      await page.keyboard.press('Escape');

      // Payments › UPI to verify.
      await page.goto(`${host.business.base}/payments/upi`);
      const upi = page.locator('[data-upi-to-verify]');
      await expect(upi).toBeVisible({ timeout: 20_000 });
      await expect(upi.locator('[data-upi-item]')).toHaveCount(1);
      await expect(upi).toContainText('UTR 412345678901');
      await expectNoA11yViolations(page);
      await shoot(page, 'upi-to-verify');
      await upi.getByRole('button', { name: /^Confirm/ }).click();
      await expect(upi.locator('[data-upi-item]')).toHaveCount(0, { timeout: 15_000 });

      // The close screen warns about a till with unsent sales (test-only:
      // another till's last heartbeat reported 3 unsent commands).
      await host.call('POST', `${biz}/cash-drawer/open`, { openingAmount: 500 });
      await db((c) =>
        c.query(
          `update devices set outbox_pending = 3, outbox_pending_at = now() at time zone 'utc'
            where restaurant_id = $1`,
          [host.business.id],
        ),
      );
      await page.goto(`${host.business.base}/cash-drawer`);
      await page
        .getByRole('button', { name: /^Close drawer/ })
        .first()
        .click();
      const warn = page.locator('[data-drawer-devices]');
      await expect(warn).toBeVisible({ timeout: 15_000 });
      await expect(warn).toContainText('3 not sent yet');
      await expectNoA11yViolations(page);
      await shoot(page, 'drawer-close-devices');
    } finally {
      await context.close();
    }
  });
});
