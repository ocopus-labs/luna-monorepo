import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { member, owner, type Owner } from './catalog-fixtures';
import { seedPosMenu } from './pos-fixtures';
import { PASSWORD, expectNoA11yViolations, passConsent, settle } from './support';

// OFF-07 (offline-write-brief §9) against the real local API on pos_test, in
// the app build (SPA with the e2e PIN bridge, as offline-06.spec.ts).
// A shared till: the owner sets their device PIN (kept after sign-out), then
// a STAFF member signs in and sets theirs. The internet goes; the cashier
// unlocks with their PIN and gives a 30 % discount: over their 20 % cap, so
// the owner approves on the cashier's screen with their own device PIN
// (never the server's till PIN). A 60 % discount is over what anyone may
// approve offline: "Needs a manager online". The connection comes back: the
// order has the discount with `approvedBy` = the owner, and the order page's
// activity says who approved it, with their PIN on the till.
// Screenshots at tablet and desktop widths, light and dark; axe on each.

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 30_000 });

const SPA_URL = process.env.E2E_SPA_URL ?? 'http://localhost:5207';
const API = process.env.E2E_API_URL ?? 'http://localhost:3107';
const OWNER_PIN = '692735';
const STAFF_PIN = '481736';
const OUT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/off-07/', import.meta.url),
);

let host: Owner;
let staff: { email: string; name: string };

async function internet(context: BrowserContext, up: boolean) {
  if (up) await context.unroute(`${API}/**`);
  else await context.route(`${API}/**`, (route) => route.abort('internetdisconnected'));
}

async function enterPin(scope: Page | ReturnType<Page['locator']>, pin: string) {
  const pad = scope.getByRole('group', { name: 'PIN keypad' });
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

async function signInHere(page: Page, email: string) {
  if (new URL(page.url()).pathname !== '/login') await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect.poll(() => new URL(page.url()).pathname, { timeout: 30_000 }).not.toBe('/login');
  await passConsent(page);
}

async function setPin(page: Page, pin: string, keep: boolean) {
  await page.goto('/device/offline-pin');
  await page.locator('#pin input[type="password"]').first().fill(pin);
  await page.getByLabel('Type it again').fill(pin);
  if (keep) await page.getByLabel('Keep my PIN on this device after I sign out').check();
  const grant = page.waitForResponse(
    (r) => r.url().includes('/offline-grant') && r.request().method() === 'POST' && r.ok(),
  );
  await page.getByRole('button', { name: 'Save PIN' }).click();
  await grant;
}

async function signOut(page: Page) {
  await page.goto(`${host.business.base}/dashboard`);
  const menu = page.getByRole('button', { name: /account menu/ });
  await expect(async () => {
    await menu.first().click();
    await expect(page.getByRole('menuitem', { name: 'Sign out' })).toBeVisible({ timeout: 1000 });
  }).toPass();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  const confirm = page.getByRole('alertdialog').getByRole('button', { name: 'Sign out' });
  if (await confirm.isVisible({ timeout: 2000 }).catch(() => false)) await confirm.click();
  await page.waitForURL('**/login');
}

const ticket = (page: Page) => page.getByRole('complementary', { name: 'Order' });
const pending = async (page: Page) =>
  Number((await page.locator('[data-sync-indicator]').getAttribute('data-sync-pending')) ?? 0);
const tile = (page: Page, name: string) =>
  page.locator('[data-tile-button]').filter({ hasText: name }).filter({ visible: true }).first();

async function discount(page: Page, pct: string) {
  await page.keyboard.press('F9');
  const d = page.getByRole('dialog', { name: 'Discount' });
  await d.getByLabel('Percent off').fill(pct);
  await d.getByRole('button', { name: 'Apply' }).click();
  await expect(d).toHaveCount(0);
}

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

test.describe('OFF-07: manager approvals offline @spa', () => {
  test.beforeAll(async () => {
    test.setTimeout(180_000);
    host = await owner('off07-app', 'QA Offline Approvals');
    await seedPosMenu(host);
    staff = await member(host, 'off07-staff', 'staff');
  });

  test('a staff discount over 20 % approved with the owner’s device PIN syncs with approvedBy; over the limit is refused', async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    const biz = `/api/v1/business/${host.business.id}`;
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
      await expect(page).toHaveURL(/\/login/);

      // The owner sets a device PIN here and keeps it after signing out.
      await signInHere(page, host.email);
      await setPin(page, OWNER_PIN, true);
      await signOut(page);
      // A new app process for the next person (as after a sign-out on a till).
      await page.close();
      page = await context.newPage();
      await page.goto('/login');
      // The PIN test double has no token to clear on sign-out, so a new tab
      // still opens on the lock screen for the owner (the native shells drop
      // the session user with the token). The owner unlocks; the next
      // sign-in hands the device to the cashier (the owner's PIN is kept).
      const relock = page.locator('[data-device-lock]');
      if (await relock.isVisible({ timeout: 5000 }).catch(() => false)) {
        await enterPin(page, OWNER_PIN);
        await expect(relock).toHaveCount(0, { timeout: 15_000 });
        if (new URL(page.url()).pathname !== '/login') await page.goto('/login');
      }

      // The cashier signs in, sets theirs, and the till gets ready offline.
      await signInHere(page, staff.email);
      await setPin(page, STAFF_PIN, false);
      const pricing = page.waitForResponse((r) => r.url().endsWith('/sync/pricing') && r.ok());
      await page.goto(`${host.business.base}/pos`);
      await pricing;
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
      const lock = page.locator('[data-device-lock]');
      await expect(lock).toBeVisible({ timeout: 20_000 });
      const cashier = lock.getByRole('radio', { name: new RegExp(staff.name) });
      if (await cashier.count()) await cashier.click();
      await enterPin(page, STAFF_PIN);
      await expect(tile(page, 'Masala chai')).toBeVisible({ timeout: 20_000 });

      // Five chai (₹200): 30 % is over the cashier's 20 %.
      for (let i = 0; i < 5; i++) await tile(page, 'Masala chai').click();
      await discount(page, '30');
      const notice = page.locator('[data-offline-approval-notice]').filter({ visible: true });
      await expect(notice).toBeVisible();
      await expect(ticket(page).getByRole('button', { name: /^Charge/ })).toBeDisabled();
      await expectNoA11yViolations(page);
      await shoot(page, 'needs-approval');
      await notice.getByRole('button', { name: 'Ask a manager' }).click();

      const sheet = page.locator('[data-manager-approval]');
      await expect(sheet).toBeVisible();
      await expect(sheet).toContainText('30% discount');
      await expectNoA11yViolations(page);
      await shoot(page, 'approval-sheet');
      // A wrong PIN first: tries left, no approval.
      await enterPin(sheet, '000000');
      await expect(sheet.getByText(/Wrong PIN. 4 tries left/).last()).toBeVisible();
      await enterPin(sheet, OWNER_PIN);
      await expect(sheet).toHaveCount(0, { timeout: 10_000 });
      await expect(page.locator('[data-offline-approved]').filter({ visible: true })).toContainText(
        host.name,
      );
      await shoot(page, 'approved');
      // The cashier is still the one using the till (no takeover).
      await ticket(page)
        .getByRole('button', { name: /^Charge/ })
        .click();
      const panel = page.locator('[data-offline-cash]');
      await expect(panel).toBeVisible();
      await panel.getByRole('button', { name: /^Record .* cash$/ }).click();
      await expect(panel).toHaveCount(0, { timeout: 15_000 });

      // 60 % is over what anyone may approve offline (50 %).
      await tile(page, 'Masala chai').click();
      await discount(page, '60');
      await expect(
        page.locator('[data-offline-refused-notice]').filter({ visible: true }),
      ).toContainText('Needs a manager online');
      await expect(page.locator('[data-offline-approval-notice]')).toHaveCount(0);
      await expect(ticket(page).getByRole('button', { name: /^Charge/ })).toBeDisabled();
      await expectNoA11yViolations(page);
      await shoot(page, 'over-limit');

      // ── The connection returns ──────────────────────────────────────
      await internet(context, true);
      await expect(page.locator('[data-sync-indicator]')).toHaveAttribute(
        'data-sync-pending',
        '0',
        { timeout: 60_000 },
      );
      expect(await pending(page)).toBe(0);
      const row = await db(
        async (c) =>
          (
            await c.query(
              `select o.id, o.discounts_applied as discounts, o.offline_flags as flags, u.id as owner_id
                 from orders o join users u on u.email = $2
                where o.restaurant_id = $1`,
              [host.business.id, host.email],
            )
          ).rows[0] as {
            id: string;
            discounts: { value: number; approvedBy?: string }[];
            flags: string[];
            owner_id: string;
          },
      );
      expect(row.discounts.at(-1)).toMatchObject({ value: 30, approvedBy: row.owner_id });
      expect(row.flags).not.toContain('discount_over_offline_cap');
      expect(row.flags).not.toContain('offline_approval_refused');
      const audit = await db(
        async (c) =>
          (
            await c.query(
              `select details from audit_logs
                where restaurant_id = $1 and action = 'sync.command_applied'
                  and details->>'kind' = 'order.create'`,
              [host.business.id],
            )
          ).rows[0] as { details: Record<string, unknown> },
      );
      expect(audit.details).toMatchObject({
        approval: 'offline_device_pin',
        approvedBy: row.owner_id,
      });

      // The order page names the approver (never a raw id).
      await page.close();
      page = await context.newPage();
      await page.goto(`${host.business.base}/orders/${row.id}`);
      // A new app process starts locked: the cashier unlocks with their PIN.
      await expect(page.locator('[data-device-lock]')).toBeVisible({ timeout: 20_000 });
      await enterPin(page, STAFF_PIN);
      await expect(page.locator('[data-device-lock]')).toHaveCount(0, { timeout: 20_000 });
      const activity = page.getByRole('list', { name: 'Order activity' });
      await expect(activity).toContainText(
        `Discount approved by ${host.name} with their PIN on the till (offline)`,
        { timeout: 20_000 },
      );
      await expect(activity).not.toContainText(row.owner_id);
      await expectNoA11yViolations(page);
      await shoot(page, 'order-activity');
    } finally {
      await context.close();
    }
  });
});
