import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { apiSession, member, type Call } from '../e2e/catalog-fixtures';
import { enableQrOrdering, qrOrder } from '../e2e/orders-fixtures';
import { posOwner, seedPosMenu, seedTables, type PosMenuSeed } from '../e2e/pos-fixtures';
import { seatTable } from '../e2e/store-fixtures';
import type { Owner } from '../e2e/catalog-fixtures';
import { BASE_URL, signedInContext, waitForController } from './pwa-support';

// PUSH-06..08 (pwa-brief §6.6–§6.8): real Web Push in Chromium, end to end
// against the local API. The browser subscribes through the real push
// service (FCM for Chromium), the API's VAPID sender delivers a real E1, the
// service worker shows it, and its click handler navigates the open page.
// Quiet hours suppress delivery; STAFF can't turn on the daily summary (E7).
//
// Chrome refuses push subscriptions in off-the-record profiles, which is
// what every Playwright `browser.newContext()` is, so each test runs in a
// persistent profile of Google Chrome (Chromium builds use a push host,
// `*.google.com`, that isn't on the API's allow-list). Set E2E_CHROME to
// Chrome's path if it isn't the Windows default.
const CHROME = process.env.E2E_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

/** A signed-in, persistent (push-capable) Chrome profile. */
async function pushContext(browser: Browser, email: string): Promise<BrowserContext> {
  const signed = await signedInContext(browser, email);
  const { cookies } = await signed.storageState();
  await signed.close();
  const context = await chromium.launchPersistentContext(
    mkdtempSync(join(tmpdir(), 'push-web-')),
    {
      executablePath: CHROME,
      headless: true,
      baseURL: BASE_URL,
      serviceWorkers: 'allow',
      reducedMotion: 'reduce',
      viewport: { width: 1280, height: 900 },
    },
  );
  await context.addCookies(cookies);
  return context;
}

let host: Owner;
let menu: PosMenuSeed;
let table: { id: string; name: string };

let manager: { email: string; call: Call };
let staff: { email: string; call: Call };

test.beforeAll(async () => {
  test.setTimeout(600_000);
  host = await posOwner('push-web', 'QA Push Cafe');
  menu = await seedPosMenu(host);
  [table] = (await seedTables(host)) as [{ id: string; name: string }];
  await enableQrOrdering(host);
  const m = await member(host, 'push-mgr', 'manager');
  manager = { email: m.email, call: await apiSession(m.email) };
  const s = await member(host, 'push-staff', 'staff');
  staff = { email: s.email, call: await apiSession(s.email) };
});

async function openDevicePage(context: BrowserContext): Promise<Page> {
  await context.grantPermissions(['notifications'], { origin: BASE_URL });
  const page = await context.newPage();
  await page.goto('/dashboard/notifications');
  await waitForController(page);
  await page.reload();
  await expect(page.getByTestId('device-push-row')).toBeVisible();
  return page;
}

async function turnOn(page: Page): Promise<void> {
  const row = page.getByTestId('device-push-row');
  await expect(row).toHaveAttribute('data-state', 'default', { timeout: 30_000 });
  await row.getByRole('button', { name: 'Turn on' }).click();
  await expect(row).toHaveAttribute('data-state', 'subscribed', { timeout: 60_000 });
  await expect(row.getByText(/^On · /)).toBeVisible();
}

/** Notifications the worker is showing now. */
async function shown(page: Page): Promise<{ title: string; body: string; data: { url?: string } }[]> {
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    return (await registration.getNotifications()).map((n) => ({
      title: n.title,
      body: n.body,
      data: n.data as { url?: string },
    }));
  });
}

async function clearShown(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    for (const n of await registration.getNotifications()) n.close();
  });
}

async function placeQr(): Promise<{ id: string; dailyNumber: number | null }> {
  await seatTable({ host, slug: host.business.slug, items: {}, tables: [] }, table.id);
  return qrOrder(host, 'T1', 'Push Guest', '9876500011', [
    { menuItemId: menu.chai, name: 'Masala chai', quantity: 1, basePrice: 40 },
  ]);
}

test('a manager turns alerts on, a real QR order arrives as a push, and the click opens it', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const context = await pushContext(browser, manager.email);
  const page = await openDevicePage(context);
  await turnOn(page);

  // The business was turned on with role defaults ("New QR orders" on).
  const block = page.locator(`[data-push-business="${host.business.id}"]`);
  await expect(block.locator('[data-push-event="qr_waiting"]').getByRole('switch')).toBeChecked();

  await clearShown(page);
  const order = await placeQr();

  await expect
    .poll(async () => (await shown(page)).map((n) => n.title), {
      timeout: 90_000,
      intervals: [1000],
    })
    .toContainEqual(expect.stringMatching(/^QR order/));
  const [note] = (await shown(page)).filter((n) => n.title.startsWith('QR order'));
  // The money rule (native-apps-brief §6.4): no amount, no customer.
  expect(`${note!.title} ${note!.body}`).not.toMatch(/₹|Rs\.?\s?\d|Push Guest|98765/);
  expect(note!.data.url).toContain(`/orders/pending-approval?focus=${order.id}`);

  // Click it: the worker's notificationclick handler with the real
  // notification. The page goto()s the order (the SPA keeps its state).
  const [worker] = context.serviceWorkers();
  expect(worker).toBeTruthy();
  await worker!.evaluate(async () => {
    // Service-worker globals, typed here (the test tsconfig has the DOM lib only).
    const sw = self as unknown as {
      registration: { getNotifications(): Promise<{ title: string }[]> };
      dispatchEvent(event: Event): boolean;
      NotificationEvent: new (type: string, init: { notification: unknown }) => Event;
    };
    const [n] = (await sw.registration.getNotifications()).filter((x) =>
      x.title.startsWith('QR order'),
    );
    sw.dispatchEvent(new sw.NotificationEvent('notificationclick', { notification: n! }));
  });
  await page.waitForURL(
    (url) =>
      url.pathname.endsWith('/orders/pending-approval') && url.searchParams.get('focus') === order.id,
    { timeout: 15_000 },
  );
  // Settle the order so no 3-minute escalation (E2) follows into later tests.
  await host.call('POST', `/api/v1/business/${host.business.id}/orders/${order.id}/reject`, {
    reason: 'Push test',
  }).catch(() => undefined);
  await context.close();
});

test('quiet hours on this device suppress delivery', async ({ browser }) => {
  test.setTimeout(240_000);
  const context = await pushContext(browser, manager.email);
  const page = await openDevicePage(context);
  const row = page.getByTestId('device-push-row');
  await expect(row).toHaveAttribute('data-state', /default|subscribed/, { timeout: 30_000 });
  if ((await row.getAttribute('data-state')) === 'default') await turnOn(page);

  // A window around "now" in the business timezone (IST).
  const ist = new Date(Date.now() + 5.5 * 3600_000);
  const hh = (d: Date) => `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  const from = hh(new Date(ist.getTime() - 30 * 60_000));
  const to = hh(new Date(ist.getTime() + 60 * 60_000));

  const block = page.locator(`[data-push-business="${host.business.id}"]`);
  const quiet = block.locator('[data-push-quiet]');
  await quiet.getByRole('switch', { name: 'Quiet hours' }).click();
  await expect(quiet.getByLabel('From')).toBeVisible();
  await quiet.getByLabel('From').fill(from);
  await quiet.getByLabel('From').blur();
  await quiet.getByLabel('To').fill(to);
  await quiet.getByLabel('To').blur();
  await expect(quiet.getByText(`No alerts on this device from ${from} to ${to}.`)).toBeVisible();

  // Saved on the server for this device and business.
  const [mine] = await manager.call<{ id: string; businessIds: string[] }[]>('GET', '/api/v1/push/subscriptions');
  const prefs = await manager.call<{ quietStart: string; quietEnd: string }>(
    'GET',
    `/api/v1/business/${host.business.id}/push/subscriptions/${mine!.id}`,
  );
  expect(prefs).toMatchObject({ quietStart: from, quietEnd: to });

  await clearShown(page);
  const order = await placeQr();
  // The control: the same device gets the test push (no business, no quiet hours).
  await page.waitForTimeout(25_000);
  expect((await shown(page)).filter((n) => n.title.startsWith('QR order'))).toEqual([]);
  await page.getByRole('button', { name: 'Send test' }).click();
  await expect
    .poll(async () => (await shown(page)).map((n) => n.title), { timeout: 60_000, intervals: [1000] })
    .toContainEqual(expect.stringMatching(/^Test alert/));

  await host.call('POST', `/api/v1/business/${host.business.id}/orders/${order.id}/reject`, {
    reason: 'Push test',
  }).catch(() => undefined);
  // Quiet hours off again (and off on the server).
  await quiet.getByRole('switch', { name: 'Quiet hours' }).click();
  await expect(quiet.getByLabel('From')).toHaveCount(0);
  await context.close();
});

test("STAFF can't turn on the daily summary (E7)", async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await pushContext(browser, staff.email);
  const page = await openDevicePage(context);
  await turnOn(page);
  const block = page.locator(`[data-push-business="${host.business.id}"]`);
  await expect(block.locator('[data-push-event="qr_waiting"]')).toBeVisible();
  // Not offered at all: no summary, no stock count variance.
  await expect(block.locator('[data-push-event="daily_summary"]')).toHaveCount(0);
  await expect(block.locator('[data-push-event="count_variance"]')).toHaveCount(0);
  await expect(block.getByText(/only while you’re clocked in/)).toBeVisible();

  // And the API refuses it outright.
  const [mine] = await staff.call<{ id: string }[]>('GET', '/api/v1/push/subscriptions');
  const res = await page.request.put(
    `/api/v1/business/${host.business.id}/push/subscriptions/${mine!.id}`,
    { data: { enabled: true, events: { daily_summary: true } } },
  );
  expect(res.status()).toBe(400);
  expect(JSON.stringify(await res.json())).toContain('PUSH_EVENT_NOT_ALLOWED');

  // Turning off removes the subscription here and on the server.
  await page.getByRole('button', { name: 'Turn off' }).click();
  await expect(page.getByTestId('device-push-row')).toHaveAttribute('data-state', 'default');
  expect(await staff.call<unknown[]>('GET', '/api/v1/push/subscriptions')).toEqual([]);
  await context.close();
});

test('sign-out deletes this browser’s subscription (step 2b)', async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await pushContext(browser, manager.email);
  const page = await openDevicePage(context);
  const row = page.getByTestId('device-push-row');
  await expect(row).toHaveAttribute('data-state', /default|subscribed/, { timeout: 30_000 });
  if ((await row.getAttribute('data-state')) === 'default') await turnOn(page);
  const before = await manager.call<{ id: string }[]>('GET', '/api/v1/push/subscriptions');
  expect(before.length).toBeGreaterThan(0);

  await page.getByRole('button', { name: /account menu/ }).first().click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await page.waitForURL(/\/login/);
  const after = await manager.call<{ id: string }[]>('GET', '/api/v1/push/subscriptions');
  expect(after.length).toBe(before.length - 1);
  expect(
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      return (await registration.pushManager.getSubscription()) === null;
    }),
  ).toBe(true);
  await context.close();
});
