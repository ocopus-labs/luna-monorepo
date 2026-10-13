import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  chromium,
  devices,
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { businessOnPro } from '../e2e/billing-fixtures';
import { apiSession, member, setFeature, type Call, type Owner } from '../e2e/catalog-fixtures';
import { enableQrOrdering } from '../e2e/orders-fixtures';
import { posOwner, seedPosMenu } from '../e2e/pos-fixtures';
import { expectNoA11yViolations, grantFeatures, inviteToken } from '../e2e/support';
import { BASE_URL, signedInContext, waitForController } from '../pwa/pwa-support';

/**
 * Design-review screenshots of Account › Notifications › "Alerts on this
 * device" (pwa-brief §6.8, PUSH-08; docs/frontend/design/screens/push):
 * every state of the row, the per-business blocks with quiet hours, other
 * devices, the STAFF footnote and the account-menu link, at 375/768/1440,
 * light and dark, each checked with axe. Needs a production build (the
 * service worker) and Google Chrome (push needs a persistent profile):
 *
 *   E2E_BASE_URL=http://localhost:5188 E2E_API_URL=http://localhost:3044 \
 *     pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts \
 *     tests/screens/push.shots.ts
 */

const DIR = fileURLToPath(new URL('../../../../docs/frontend/design/screens/push/', import.meta.url));
const CHROME = process.env.E2E_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SIZES = [
  [375, 812],
  [768, 1024],
  [1440, 900],
] as const;
const THEMES = ['light', 'dark'] as const;

let host: Owner;
let manager: { email: string; call: Call };
let staff: { email: string };
let second: Owner['business'];

interface View {
  width: number;
  height: number;
  theme: 'light' | 'dark';
}

function options(v: View) {
  return {
    viewport: { width: v.width, height: v.height },
    deviceScaleFactor: 2,
    colorScheme: v.theme,
    reducedMotion: 'reduce' as const,
    serviceWorkers: 'allow' as const,
    ...(v.width < 768 && { isMobile: true, hasTouch: true }),
  };
}

/** A signed-in persistent Chrome profile (push needs one). */
async function pushContext(browser: Browser, email: string, v: View): Promise<BrowserContext> {
  const signed = await signedInContext(browser, email);
  const { cookies } = await signed.storageState();
  await signed.close();
  const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'push-shots-')), {
    executablePath: CHROME,
    headless: true,
    baseURL: BASE_URL,
    ...options(v),
  });
  await context.addCookies(cookies);
  await context.grantPermissions(['notifications'], { origin: BASE_URL });
  return context;
}

async function openDevice(page: Page): Promise<void> {
  await page.goto('/dashboard/notifications');
  await waitForController(page);
  await page.reload();
  await page.waitForLoadState('networkidle').catch(() => {});
}

async function shot(page: Page, name: string, v: View): Promise<void> {
  await page.waitForTimeout(400);
  await expectNoA11yViolations(page);
  // A full-page capture paints sticky and fixed layers mid-page: for the
  // picture only, the email form's sticky Save bar sits in flow and toasts
  // are hidden.
  await page.addStyleTag({ content: 'form > div.sticky { position: static !important; }' });
  // Fixed layers (the phone bottom nav, toasts) would be painted mid-page.
  await page.evaluate(() => {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      if (getComputedStyle(el).position === 'fixed') el.style.visibility = 'hidden';
    }
  });
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${DIR}${name}-${v.width}-${v.theme}.png`, fullPage: true });
}

/** Keep "Other devices" to the two seeded ones (earlier shots registered more browsers). */
async function pruneOtherBrowsers(page: Page): Promise<void> {
  const current = await page.evaluate(() => {
    const raw = localStorage.getItem('device:web-push-state');
    return raw ? ((JSON.parse(raw) as { v?: { subscriptionId?: string }; subscriptionId?: string })) : null;
  });
  const keep = JSON.stringify(current ?? '');
  const list = await manager.call<{ id: string; deviceLabel: string }[]>('GET', '/api/v1/push/subscriptions');
  for (const d of list) {
    if (d.deviceLabel === 'Windows · Chrome' && !keep.includes(d.id)) {
      await manager.call('DELETE', `/api/v1/push/subscriptions/${d.id}`);
    }
  }
}

async function eachView(run: (v: View) => Promise<void>): Promise<void> {
  for (const [width, height] of SIZES) {
    for (const theme of THEMES) await run({ width, height, theme });
  }
}

const row = (page: Page) => page.getByTestId('device-push-row');

async function turnOn(page: Page): Promise<void> {
  await expect(row(page)).toHaveAttribute('data-state', 'default', { timeout: 30_000 });
  await row(page).getByRole('button', { name: 'Turn on' }).click();
  await expect(row(page)).toHaveAttribute('data-state', 'subscribed', { timeout: 60_000 });
}

test.beforeAll(async () => {
  test.setTimeout(600_000);
  mkdirSync(DIR, { recursive: true });
  host = await posOwner('push-shots', 'Udupi Corner');
  await seedPosMenu(host);
  await enableQrOrdering(host);
  await grantFeatures(host.business.id, ['inventory']);
  const m = await member(host, 'push-shots-mgr', 'manager');
  manager = { email: m.email, call: await apiSession(m.email) };
  staff = await member(host, 'push-shots-staff', 'staff');
  // A second business for the manager: per-business blocks, current first.
  const other = await posOwner('push-shots-2', 'Spice Route');
  await enableQrOrdering(other);
  await businessOnPro(other.business.id);
  await setFeature(other, 'team', true);
  const invite = await other.call<{ invitation: { id: string } }>(
    'POST',
    `/api/v1/business/${other.business.id}/team/invite`,
    { email: m.email, role: 'manager' },
  );
  await manager.call('POST', `/api/v1/invitations/${await inviteToken(invite.invitation.id)}/accept`);
  second = other.business;
  // Other devices: a phone and a laptop that registered earlier.
  for (const [label, platform, browserName, endpoint] of [
    ['Pixel 8 · Chrome', 'android', 'chrome', 'pixel'],
    ['Windows · Edge', 'windows', 'edge', 'laptop'],
  ] as const) {
    await manager.call('PUT', '/api/v1/push/subscriptions', {
      channel: 'webpush',
      endpoint: `https://fcm.googleapis.com/fcm/send/qa-shots-${endpoint}-${Date.now()}`,
      keys: { p256dh: 'B'.repeat(87), auth: 'qa-shots-auth-123' },
      deviceLabel: label,
      platform,
      browser: browserName,
      standalone: platform === 'android',
    });
  }
});

test('alerts on this device: every state', async ({ browser }) => {
  test.setTimeout(3_600_000);

  // Not asked yet: "Turn on".
  await eachView(async (v) => {
    const context = await pushContext(browser, manager.email, v);
    // Permission not granted yet: the row offers Turn on.
    await context.clearPermissions();
    const page = await context.newPage();
    await openDevice(page);
    await expect(row(page)).toHaveAttribute('data-state', 'default', { timeout: 30_000 });
    await shot(page, 'off', v);
    await context.close();
  });

  // On: both businesses, the first expanded with quiet hours, other devices open.
  await eachView(async (v) => {
    const context = await pushContext(browser, manager.email, v);
    const page = await context.newPage();
    await openDevice(page);
    await turnOn(page);
    const block = page.locator(`[data-push-business="${host.business.id}"]`);
    const sw = block.getByRole('switch', { name: /Alerts from Udupi Corner/ });
    await expect(sw).toBeEnabled();
    if (!(await sw.isChecked())) await sw.click();
    await expect(block.locator('[data-push-event="qr_waiting"]')).toBeVisible();
    const quiet = block.locator('[data-push-quiet]');
    await quiet.getByRole('switch', { name: 'Quiet hours' }).click();
    await expect(quiet.getByLabel('From')).toHaveValue('22:00');
    await expect(page.locator(`[data-push-business="${second.id}"]`)).toBeVisible();
    await pruneOtherBrowsers(page);
    await page.reload();
    await expect(row(page)).toHaveAttribute('data-state', 'subscribed', { timeout: 30_000 });
    await expect(page.getByTestId('device-push-others')).toContainText('(2)');
    await page.getByTestId('device-push-others').locator('summary').click();
    await shot(page, 'on', v);
    await context.close();
  });

  // STAFF: floor events only, with the clock-in footnote.
  await eachView(async (v) => {
    const context = await pushContext(browser, staff.email, v);
    const page = await context.newPage();
    await openDevice(page);
    await turnOn(page);
    await expect(page.getByText(/only while you’re clocked in/)).toBeVisible();
    await shot(page, 'staff', v);
    await context.close();
  });

  // Blocked in the browser.
  await eachView(async (v) => {
    const context = await browser.newContext({ baseURL: BASE_URL, ...options(v) });
    await context.addCookies((await (await signedInContext(browser, manager.email)).storageState()).cookies);
    await context.addInitScript(() => {
      Object.defineProperty(Notification, 'permission', { get: () => 'denied' });
    });
    const page = await context.newPage();
    await openDevice(page);
    await expect(row(page)).toHaveAttribute('data-state', 'denied', { timeout: 30_000 });
    await shot(page, 'blocked', v);
    await context.close();
  });

  // A browser without the Push API.
  await eachView(async (v) => {
    const context = await browser.newContext({ baseURL: BASE_URL, ...options(v) });
    await context.addCookies((await (await signedInContext(browser, manager.email)).storageState()).cookies);
    await context.addInitScript(() => {
      delete (window as unknown as { PushManager?: unknown }).PushManager;
    });
    const page = await context.newPage();
    await openDevice(page);
    await expect(row(page)).toHaveAttribute('data-state', 'unsupported', { timeout: 30_000 });
    await shot(page, 'unsupported', v);
    await context.close();
  });

  // iPhone/iPad Safari, not installed.
  await eachView(async (v) => {
    const context = await browser.newContext({
      baseURL: BASE_URL,
      ...options(v),
      userAgent: v.width < 768 ? devices['iPhone 15'].userAgent : devices['iPad Pro 11'].userAgent,
    });
    await context.addCookies((await (await signedInContext(browser, manager.email)).storageState()).cookies);
    const page = await context.newPage();
    await openDevice(page);
    await expect(row(page)).toHaveAttribute('data-state', 'ios-install', { timeout: 30_000 });
    await shot(page, 'ios-install', v);
    await context.close();
  });

  // The server refused the registration.
  await eachView(async (v) => {
    const context = await pushContext(browser, manager.email, v);
    const page = await context.newPage();
    await page.route('**/api/v1/push/subscriptions', (route) =>
      route.request().method() === 'PUT'
        ? route.fulfill({ status: 500, json: { statusCode: 500, message: ['Server error'] } })
        : route.continue(),
    );
    await openDevice(page);
    await expect(row(page)).toHaveAttribute('data-state', 'default', { timeout: 30_000 });
    await row(page).getByRole('button', { name: 'Turn on' }).click();
    await expect(row(page)).toHaveAttribute('data-state', 'error', { timeout: 60_000 });
    await shot(page, 'error', v);
    await context.close();
  });
});

test('account menu: Notifications on this device', async ({ browser }) => {
  test.setTimeout(600_000);
  for (const theme of THEMES) {
    const v: View = { width: 1440, height: 900, theme };
    const context = await signedInContext(browser, manager.email, options(v));
    const page = await context.newPage();
    await page.goto(`/${host.business.type}/${host.business.slug}/dashboard`);
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.getByRole('button', { name: /account menu/ }).last().click();
    const item = page.getByRole('menuitem', { name: 'Notifications on this device' });
    await item.waitFor();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${DIR}menu-link-${v.width}-${theme}.png` });
    await item.click();
    await page.waitForURL(/\/dashboard\/notifications#device$/);
    await context.close();
  }
});
