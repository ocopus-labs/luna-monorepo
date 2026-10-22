import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { expectNoA11yViolations } from './support';
import { routeFood, storeOwner, type StoreSeed } from './store-fixtures';
import { saveStorefront } from './guest-customization-fixtures';
import { completeOrder, db, forgetGuest, signInGuest, testPhone, type GuestAccount } from './guest-hub-fixtures';
import { orderStatus } from './orders-fixtures';

/**
 * CX10 (consumer-pages-plan v2 §10): guest notifications, against the real
 * API (`pos_test`, `MAIL_DELIVERY=off`, throwaway VAPID keys) on the
 * guest-host build.
 *
 * - The tracker's "Get updates on this order": nothing asks until the tap;
 *   then a real Web Push subscription (Chrome's push service, the test's own
 *   headless browser: never a real person), sealed at rest; staff accept the
 *   order and the update arrives in the order's language (Hindi here);
 *   "Turn off" deletes the row.
 * - `/account/notifications`: switches save and persist; axe in light and
 *   dark; 390 and 1280 px; en, hi and mr. Screenshots: CX10_SHOTS_DIR.
 * - The guest notice shows the notifications section (notice 1.3).
 * - CX9 follow-ups: an edit can clear a dish thumb (and "liked %" follows);
 *   review writes are counted per order link + device, so two guests on one
 *   Wi-Fi don't throttle each other.
 *
 *   E2E_GUEST_ORIGIN  the guest host (PUBLIC_GUEST_ORIGIN)
 *   E2E_CHROME        Google Chrome (Chromium's push host isn't allow-listed)
 */

const GUEST = process.env.E2E_GUEST_ORIGIN ?? '';
const SHOTS = process.env.CX10_SHOTS_DIR ?? '';
const CHROME = process.env.E2E_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

test.describe.configure({ mode: 'serial' });
test.skip(!GUEST, 'needs E2E_GUEST_ORIGIN');

let seed: StoreSeed;
let account: GuestAccount | null = null;
const biz = () => `/api/v1/business/${seed.host.business.id}`;

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

/** Guest reads are throttled per device and route; a short gap between pages. */
const pause = (ms = 2100) => new Promise((r) => setTimeout(r, ms));

/** An online takeaway order through the real checkout, in a guest language. */
async function placeOrder(
  request: APIRequestContext,
  opts: { locale?: string; device?: string } = {},
): Promise<{ orderId: string; trackingToken: string }> {
  const send = () =>
    request.post(`${GUEST}/api/v1/order-online/${seed.slug}/checkout`, {
      headers: { origin: GUEST, 'content-type': 'application/json', 'x-device-id': opts.device ?? `e2e-${randomUUID()}` },
      data: {
        customerName: 'Meera Joshi',
        customerPhone: testPhone(),
        orderType: 'takeaway',
        paymentMethod: 'cash',
        idempotencyKey: randomUUID(),
        ...(opts.locale && { locale: opts.locale }),
        items: [
          { menuItemId: seed.items.chai, name: 'Masala chai', basePrice: 60, quantity: 1 },
          { menuItemId: seed.items.cake, name: 'Chocolate fudge cake', basePrice: 210, quantity: 1 },
        ],
      },
    });
  let res = await send();
  if (res.status() === 429) {
    await pause(12_000);
    res = await send();
  }
  const body = (await res.json()) as { order?: { id: string }; trackingToken?: string };
  expect(res.status(), JSON.stringify(body)).toBeLessThan(300);
  return { orderId: String(body.order?.id ?? ''), trackingToken: String(body.trackingToken ?? '') };
}

/** A persistent Google Chrome profile (push needs one), as a phone. */
async function pushPhone(): Promise<BrowserContext> {
  const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'cx10-push-')), {
    executablePath: CHROME,
    headless: true,
    serviceWorkers: 'allow',
    reducedMotion: 'reduce',
    viewport: { width: 390, height: 844 },
    isMobile: false,
    locale: 'hi-IN',
  });
  await context.grantPermissions(['notifications'], { origin: GUEST });
  return context;
}

async function phone(browser: Browser, opts: { scheme?: 'light' | 'dark'; width?: number; locale?: string; signedIn?: boolean } = {}): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: opts.width ?? 390, height: 900 },
    colorScheme: opts.scheme ?? 'light',
    locale: opts.locale ?? 'en-IN',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await routeFood(page);
  return page;
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  seed = await storeOwner(`cx10-${Date.now().toString(36)}`, 'Apla Adda');
  // Guests may order in Hindi and Marathi: their updates follow the order's language.
  await saveStorefront(seed, { languages: { offered: ['en', 'hi', 'mr'], default: 'en' } });
});

test.afterAll(async () => {
  if (account) await forgetGuest(account).catch(() => undefined);
});

test('tracker: nothing asks before the tap; one tap turns updates on; staff accept → a push in the order’s language; turn off deletes it', async ({ request }) => {
  test.setTimeout(240_000);
  const order = await placeOrder(request, { locale: 'hi' });
  const context = await pushPhone();
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await routeFood(page);
    await page.goto(`${GUEST}/track/${order.trackingToken}`);
    const card = page.getByTestId('guest-push');
    await expect(card).toHaveAttribute('data-state', 'off');
    // No worker until the guest asks for updates (never a cold prompt).
    expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
    await shot(page, 'tracker-push-off-390-hi');

    await page.getByTestId('guest-push-on').click();
    // Headless Chrome's first push-service registration takes ~30 s.
    await expect(card).toHaveAttribute('data-state', 'on', { timeout: 120_000 });
    await shot(page, 'tracker-push-on-390-hi');

    // Sealed at rest: only the hash is readable; scoped to this order.
    const rows = await db((c) =>
      c.query<{ endpoint: string; p256dh: string; auth: string; order_id: string; restaurant_id: string; locale: string }>(
        'select endpoint, p256dh, auth, order_id, restaurant_id, locale from guest_push_subscriptions where order_id = $1',
        [order.orderId],
      ),
    );
    expect(rows.rows).toHaveLength(1);
    const row = rows.rows[0]!;
    expect(row.restaurant_id).toBe(seed.host.business.id);
    for (const v of [row.endpoint, row.p256dh, row.auth]) expect(v.startsWith('https://')).toBe(false);
    expect(row.endpoint).toMatch(/^v\d+:/);

    // A reload refreshes it quietly (never a second prompt, never a second row).
    await page.reload();
    await expect(card).toHaveAttribute('data-state', 'on', { timeout: 30_000 });
    const again = await db((c) => c.query('select 1 from guest_push_subscriptions where order_id = $1', [order.orderId]));
    expect(again.rowCount).toBe(1);

    // Staff accept: the guest's browser gets the update, in Hindi.
    await orderStatus(seed.host, order.orderId, 'active');
    await expect
      .poll(
        async () =>
          page.evaluate(async () => {
            const reg = (await navigator.serviceWorker.getRegistrations())[0];
            return reg ? (await reg.getNotifications()).map((n) => ({ title: n.title, body: n.body, lang: n.lang })) : [];
          }),
        { timeout: 60_000, intervals: [1000] },
      )
      .toEqual([expect.objectContaining({ title: 'Apla Adda', lang: 'hi', body: expect.stringContaining('स्वीकार') })]);

    // Turn off: the row goes.
    await page.getByTestId('guest-push-off').click();
    await expect(card).toHaveAttribute('data-state', 'off');
    const left = await db((c) => c.query('select 1 from guest_push_subscriptions where order_id = $1', [order.orderId]));
    expect(left.rowCount).toBe(0);
  } finally {
    await context.close();
  }
});

test('tracker push prompt passes axe, light and dark, 390 and 1280', async ({ browser, request }) => {
  const order = await placeOrder(request);
  for (const scheme of ['light', 'dark'] as const) {
    for (const width of [390, 1280]) {
      const page = await phone(browser, { scheme, width });
      await page.goto(`${GUEST}/track/${order.trackingToken}`);
      await expect(page.getByTestId('guest-push')).toBeVisible();
      await expectNoA11yViolations(page);
      if (scheme === 'light' || width === 390) await shot(page, `tracker-push-${scheme}-${width}`);
      await page.context().close();
      await pause();
    }
  }
});

test('/account/notifications: switches save and persist; axe; 390/1280; light/dark; en/hi/mr', async ({ browser }) => {
  test.setTimeout(300_000);
  const page = await phone(browser);
  account = await signInGuest(page, GUEST, 'Asha Rao');
  await db((c) =>
    c.query('update end_customers set email = $2, email_verified = true where id = $1', [account!.id, `asha.${Date.now()}@example.test`]),
  );
  const state = await page.context().storageState();
  await page.context().close();

  for (const [locale, tag] of [
    ['en-IN', 'en'],
    ['hi-IN', 'hi'],
    ['mr-IN', 'mr'],
  ] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      for (const width of [390, 1280]) {
        const ctx = await browser.newContext({
          viewport: { width, height: 1000 },
          colorScheme: scheme,
          locale,
          reducedMotion: 'reduce',
          storageState: state,
        });
        const p = await ctx.newPage();
        await p.goto(`${GUEST}/account/notifications`);
        await expect(p.getByTestId('notify-kinds')).toBeVisible({ timeout: 20_000 });
        await expect(p.getByTestId('notify-browser')).toBeVisible();
        await expect(p.locator('html')).toHaveAttribute('lang', tag);
        await expectNoA11yViolations(p);
        await shot(p, `account-notifications-${tag}-${scheme}-${width}`);
        await ctx.close();
        await pause(1200);
      }
    }
  }

  // Flip "Order updates › Email" off: saved, and still off after a reload.
  const ctx = await browser.newContext({ viewport: { width: 390, height: 1000 }, locale: 'en-IN', storageState: state });
  const p = await ctx.newPage();
  await p.goto(`${GUEST}/account/notifications`);
  const sw = p.locator('[data-switch="orders.email"]');
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await sw.click();
  await expect(p.getByRole('status')).toHaveText('Saved');
  const prefs = await db((c) => c.query<{ notify_prefs: unknown }>('select notify_prefs from end_customers where id = $1', [account!.id]));
  expect(prefs.rows[0]?.notify_prefs).toEqual({ orders: { email: false } });
  await p.reload();
  await expect(p.locator('[data-switch="orders.email"]')).toHaveAttribute('aria-checked', 'false');
  // Review replies are never texted: no SMS switch there.
  await expect(p.locator('[data-switch="reviewReplies.sms"]')).toHaveCount(0);
  await shot(p, 'account-notifications-saved-390');
  await ctx.close();
});

test('the guest notice says how updates work (notice 1.3)', async ({ browser }) => {
  const page = await phone(browser);
  await page.goto(`${GUEST}/privacy/${seed.slug}`);
  await expect(page.locator('#notifications')).toContainText('Browser notifications come only after you turn them on');
  await page.context().close();
});

test('CX9 follow-up: an edit that un-taps a dish thumb deletes it and "liked %" follows', async ({ request }) => {
  const order = await placeOrder(request);
  await completeOrder(order.orderId);
  const device = `e2e-${randomUUID()}`;
  const post = (dishes: { menuItemId: string; thumbs: 'up' | 'down' | null }[]) =>
    request.post(`${GUEST}/api/v1/public/order/track/${order.trackingToken}/review`, {
      headers: { origin: GUEST, 'content-type': 'application/json', 'x-device-id': device },
      data: { rating: 5, visibility: 'private', dishes },
    });
  const first = await post([{ menuItemId: seed.items.cake!, thumbs: 'up' }]);
  expect(first.status(), await first.text()).toBe(200);
  const count = () =>
    db((c) =>
      c.query(`select 1 from menu_item_reviews where order_id = $1 and menu_item_id = $2 and kind = 'thumbs'`, [
        order.orderId,
        seed.items.cake,
      ]),
    ).then((r) => r.rowCount);
  expect(await count()).toBe(1);
  await pause(5200);
  const edit = await post([{ menuItemId: seed.items.cake!, thumbs: null }]);
  expect(edit.status(), await edit.text()).toBe(200);
  expect(((await edit.json()) as { dishes: number }).dishes).toBe(0);
  expect(await count()).toBe(0);
  // The public menu's "liked %" no longer counts it.
  const menu = await request.get(`${GUEST}/api/v1/order-online/${seed.slug}/menu`, { headers: { 'x-device-id': device } });
  const text = await menu.text();
  const items = (JSON.parse(text) as { categories?: { items: { id: string; likedPercent: number | null }[] }[] }).categories ?? [];
  const cake = items.flatMap((c) => c.items).find((i) => i.id === seed.items.cake);
  if (cake) expect(cake.likedPercent).toBeNull();
});

test('CX9 follow-up: review writes count per order link + device, not per Wi-Fi', async ({ request }) => {
  const a = await placeOrder(request);
  await pause(4000);
  const b = await placeOrder(request);
  await completeOrder(a.orderId);
  await completeOrder(b.orderId);
  const write = (token: string, device: string) =>
    request.post(`${GUEST}/api/v1/public/order/track/${token}/review`, {
      headers: { origin: GUEST, 'content-type': 'application/json', 'x-device-id': device },
      data: { rating: 4, visibility: 'private' },
    });
  // Two guests on the same address, back to back: both go through.
  const deviceA = `e2e-${randomUUID()}`;
  const [ra, rb] = [await write(a.trackingToken, deviceA), await write(b.trackingToken, `e2e-${randomUUID()}`)];
  expect(ra.status()).toBe(200);
  expect(rb.status()).toBe(200);
  // The same guest again within 5 s: their own budget is spent.
  const again = await write(a.trackingToken, deviceA);
  expect(again.status()).toBe(429);
});
