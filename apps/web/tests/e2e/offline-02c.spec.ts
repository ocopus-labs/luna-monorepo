import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { member, owner, type Owner } from './catalog-fixtures';
import { seedPosMenu } from './pos-fixtures';
import { expectNoA11yViolations, passConsent, settle, signIn } from './support';

// OFF-02c against the real local API on pos_test:
// - Settings › Offline: an owner saves and reloads it; a manager reads it
//   without a form (web build, E2E_BASE_URL).
// - The app build (SPA, E2E_SPA_URL): pair as a shared till, sign in, set a
//   device PIN; the offline grant is fetched and verified; reboot with no
//   network → the lock screen → PIN unlock → the till opens with
//   `canWriteOffline` true; the clock set back → false; five wrong PINs →
//   locked for 15 minutes.
//
// The SPA must be built with VITE_E2E_PIN_BRIDGE=1 (a test double of the
// native PIN bridge for a plain browser; the real Argon2id lives in the
// Windows and Android apps, covered by cargo test and the JVM tests) and
// PUBLIC_API_BASE=<E2E_API_URL>; the API's NATIVE_APP_ORIGINS and
// FRONTEND_URL must include the SPA origin. Run the two describes against
// their own server: `--grep @web` and `--grep @spa`.

test.describe.configure({ mode: 'serial' });

const SPA_URL = process.env.E2E_SPA_URL ?? 'http://localhost:5198';
const API = process.env.E2E_API_URL ?? 'http://localhost:3000';
const PIN = '482915';

let host: Owner;

test.describe('Settings › Offline @web', () => {
  let manager: { email: string; name: string };

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    host = await owner('off02c-set', 'QA Offline Cafe');
    manager = await member(host, 'off02c-mgr', 'manager');
  });

  test('an owner saves and reloads the offline settings', async ({ page }) => {
    await signIn(page, host.email);
    await passConsent(page);
    await page.goto(`${host.business.base}/settings/offline`);
    await expect(page.getByRole('heading', { name: 'Offline', level: 1 })).toBeVisible();
    await expect(page.getByText('Allow offline selling')).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: /^Works offline for up to/ }).click();
    await page.getByRole('option', { name: '2 days' }).click();
    await page.getByLabel('Per device, per outage').first().fill('30000');
    await page.getByLabel('Largest UPI payment').fill('5000');
    await page.getByTestId('settings-save').click();
    await expect(page.getByTestId('settings-save')).toBeDisabled({ timeout: 10_000 });
    await expect
      .poll(() =>
        host.call<{ windowHours: number; cashPerPeriod: number; upiPerTxn: number }>(
          'GET',
          `/api/v1/business/${host.business.id}/offline/settings`,
        ),
      )
      .toMatchObject({ windowHours: 48, cashPerPeriod: 30000, upiPerTxn: 5000 });
    await page.reload();
    await expect(page.getByRole('button', { name: /^Works offline for up to/ })).toContainText(
      '2 days',
      {
        timeout: 15_000,
      },
    );
    await expect(page.getByLabel('Largest UPI payment')).toHaveValue(/5,?000/);
    await settle(page);
    await page.screenshot({
      path: test.info().outputPath('settings-offline-owner.png'),
      fullPage: true,
    });
    await expectNoA11yViolations(page);
  });

  test('a manager reads them, without a form', async ({ page }) => {
    await signIn(page, manager.email);
    await passConsent(page);
    await page.goto(`${host.business.base}/settings/offline`);
    await expect(page.getByText('Works offline for up to')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('2 days', { exact: true })).toBeVisible();
    await expect(page.getByTestId('read-only-note').first()).toContainText(
      'Only owners can change this.',
    );
    await expect(page.getByRole('switch')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
    await settle(page);
    await page.screenshot({
      path: test.info().outputPath('settings-offline-manager.png'),
      fullPage: true,
    });
  });
});

async function offline(context: BrowserContext) {
  await context.route(`${API}/**`, (route) => route.abort('internetdisconnected'));
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'onLine', { get: () => false, configurable: true });
  });
}

async function enterPin(page: Page, pin: string) {
  const pad = page.getByRole('group', { name: 'PIN keypad' });
  for (const d of pin) await pad.getByRole('button', { name: d, exact: true }).click();
}

test.describe('the app: grant, PIN, offline unlock @spa', () => {
  test.beforeAll(async () => {
    test.setTimeout(120_000);
    host = await owner('off02c-app', 'QA Offline Till');
    await seedPosMenu(host);
  });

  test('pair, set a PIN, reboot offline, unlock, clock back, lockout', async ({ browser }) => {
    test.setTimeout(300_000);
    const context = await browser.newContext({ baseURL: SPA_URL });
    try {
      let page = await context.newPage();
      // Pair as a shared counter, then the owner signs in on it.
      const code = await host.call<{ code: string }>(
        'POST',
        `/api/v1/business/${host.business.id}/devices/pair`,
        { mode: 'counter', name: 'Counter 1' },
      );
      await page.goto('/pair');
      await page.getByLabel('Pairing code').fill(code.code);
      await page.getByRole('button', { name: 'Pair' }).click();
      await page.getByRole('button', { name: 'Continue to sign in' }).click();
      await page.waitForURL((url) => url.pathname === '/login');
      await signIn(page, host.email);
      await passConsent(page);

      // Set the device PIN: the server records that it exists, and the grant
      // is fetched and verified with the published keys.
      const grant = page.waitForResponse(
        (r) => r.url().includes('/offline-grant') && r.request().method() === 'POST' && r.ok(),
      );
      const keys = page.waitForResponse((r) => r.url().endsWith('/devices/grant-keys') && r.ok());
      await page.goto('/device/offline-pin');
      await expect(page.getByRole('heading', { name: 'Your PIN', level: 1 })).toBeVisible();
      await page.locator('#pin input[type="password"]').first().fill('123456');
      await page.getByLabel('Type it again').fill('123456');
      await page.getByRole('button', { name: 'Save PIN' }).click();
      await expect(page.getByText('too easy to guess').first()).toBeVisible();
      await page.locator('#pin input[type="password"]').first().fill(PIN);
      await page.getByLabel('Type it again').fill(PIN);
      await page.getByRole('button', { name: 'Save PIN' }).click();
      await Promise.all([grant, keys]);
      await expect(page.locator('[data-offline-access="ready"]')).toBeVisible({ timeout: 15_000 });
      await page.screenshot({ path: test.info().outputPath('device-pin.png'), fullPage: true });
      const users = await host.call<{ devices: { id: string; name: string }[] }>(
        'GET',
        `/api/v1/business/${host.business.id}/devices`,
      );
      expect(users.devices.some((d) => d.name === 'Counter 1')).toBe(true);
      // The grant is in the device store, never in web storage.
      expect(
        await page.evaluate(() =>
          Object.keys(localStorage).some((k) => /grant/i.test(k) && !k.includes('e2e-pin-bridge')),
        ),
      ).toBe(false);

      // Open the till online once, so the shell and menu are saved.
      await page.goto(`${host.business.base}/pos`);
      await page.waitForLoadState('networkidle');
      await settle(page);

      // Reboot with no network: a new app process (tab), the API unreachable.
      await page.close();
      await offline(context);
      page = await context.newPage();
      await page.goto(`${host.business.base}/pos`);
      const lock = page.locator('[data-device-lock]');
      await expect(lock).toBeVisible({ timeout: 20_000 });
      await page.screenshot({ path: test.info().outputPath('lock-offline.png') });
      await expectNoA11yViolations(page);
      await enterPin(page, PIN);
      await page.waitForLoadState('load');
      const banner = page.locator('[data-offline-banner]').first();
      await expect(banner).toBeVisible({ timeout: 20_000 });
      await expect(banner).toHaveAttribute('data-offline-writable', 'true', { timeout: 15_000 });
      await expect(banner).toContainText('can sell offline until');
      await page.screenshot({ path: test.info().outputPath('pos-offline-writable.png') });

      // The clock set back two hours: writes blocked.
      await page.close();
      await context.addInitScript(() => {
        const real = Date.now.bind(Date);
        Date.now = () => real() - 2 * 3_600_000;
      });
      page = await context.newPage();
      await page.goto(`${host.business.base}/pos`);
      await expect(page.locator('[data-device-lock]')).toBeVisible({ timeout: 20_000 });
      await enterPin(page, PIN);
      const back = page.locator('[data-offline-banner]').first();
      await expect(back).toHaveAttribute('data-offline-reason', 'clock-back', { timeout: 20_000 });
      await expect(back).toHaveAttribute('data-offline-writable', 'false');
      await expect(back).toContainText('The device clock changed');
      await page.screenshot({ path: test.info().outputPath('pos-clock-back.png') });

      // Five wrong PINs: that PIN locks for 15 minutes.
      await page.close();
      page = await context.newPage();
      await page.goto(`${host.business.base}/pos`);
      await expect(page.locator('[data-device-lock]')).toBeVisible({ timeout: 20_000 });
      for (let i = 0; i < 4; i++) {
        await enterPin(page, '000000');
        await expect(page.getByText(/Wrong PIN/).first()).toBeVisible();
      }
      await enterPin(page, '000000');
      await expect(page.getByText('This PIN is locked').first()).toBeVisible({ timeout: 10_000 });
      await expect(page.getByRole('group', { name: 'PIN keypad' })).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath('lock-locked-out.png') });
    } finally {
      await context.close();
    }
  });
});
