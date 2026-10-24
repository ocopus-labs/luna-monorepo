import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';
import pg from 'pg';
import { owner, setFeature, type Owner } from './catalog-fixtures';
import { seedPosMenu, type PosMenuSeed } from './pos-fixtures';
import { upgradeToPro } from './orders-fixtures';
import { BASE_URL, grantFeatures, passConsent, settle, signIn } from './support';

// Client read layer part C, against the real local API on pos_test:
// - READ-05: our cloud's preset photos are served from the service worker's
//   cache on a second load and with no network; the menu prefetch fills it;
//   sign-out empties it (web build, service worker on).
// - READ-08: the app build (SPA) opens with the API unreachable to the POS
//   menu and the KDS board, read only, with the offline banner and no write
//   action enabled; another user on the device sees nothing.
//
// Run with E2E_SPA_URL (the build-spa artefact served with an index.html
// fallback, built with PUBLIC_API_BASE=<E2E_API_URL> and the same
// PUBLIC_CLOUDINARY_CLOUD_NAME as the web server). The service worker's own
// fetches only reach `context.route` with
// PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS=1.

test.describe.configure({ mode: 'serial' });

const CLOUD = process.env.E2E_CLOUDINARY_CLOUD ?? 'luna-e2e';
const SPA_URL = process.env.E2E_SPA_URL ?? 'http://localhost:5198';
const API = process.env.E2E_API_URL ?? 'http://localhost:3000';
const ORIGINAL = (id: string) =>
  `https://res.cloudinary.com/${CLOUD}/image/upload/v1712345678/catalog-images/${id}.png`;
const LOGO = `https://res.cloudinary.com/${CLOUD}/image/upload/v1712345678/business-logos/rlc-logo.png`;

// A 1×1 PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

let host: Owner;
let menu: PosMenuSeed;

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Fake Cloudinary: every image answers a CORS PNG; hits are counted per URL. */
async function fakeCloudinary(context: BrowserContext): Promise<Map<string, number>> {
  const hits = new Map<string, number>();
  await context.route('https://res.cloudinary.com/**', async (route: Route) => {
    const url = route.request().url();
    hits.set(url, (hits.get(url) ?? 0) + 1);
    await route.fulfill({
      status: 200,
      body: PNG,
      headers: {
        'content-type': 'image/png',
        'access-control-allow-origin': '*',
        'timing-allow-origin': '*',
        'cache-control': 'private, no-transform, immutable, max-age=2592000',
        date: new Date().toUTCString(),
        vary: 'Accept,User-Agent,Save-Data',
      },
    });
  });
  return hits;
}

const tile = (page: Page, name: string) =>
  page.locator('[data-tile-button]').filter({ hasText: name }).filter({ visible: true }).first();

async function imageCacheUrls(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    // eslint-disable-next-line no-restricted-globals -- the test inspects the worker's cache
    if (!(await caches.has('ocopus-img-v1'))) return [];
    // eslint-disable-next-line no-restricted-globals -- see above
    const cache = await caches.open('ocopus-img-v1');
    return (await cache.keys()).map((r) => r.url);
  });
}

/** Load an image the way the app does (CORS) and say whether it rendered. */
async function imageLoads(page: Page, url: string): Promise<boolean> {
  return page.evaluate(
    (src) =>
      new Promise<boolean>((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img.naturalWidth > 0);
        img.onerror = () => resolve(false);
        img.src = src;
      }),
    url,
  );
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  host = await owner('read-layer-c', 'QA Read Layer C Cafe');
  menu = await seedPosMenu(host);
  // The KDS is a Pro feature; turning it on through the API (after the plan)
  // also moves the business's capability version.
  await upgradeToPro(host);
  await grantFeatures(host.business.id, ['pos', 'orders', 'menu']);
  await setFeature(host, 'kds', true);
  // Photos on our (test) cloud for three items and the logo.
  await db(async (c) => {
    const { rows } = await c.query<{ id: string; categories: { items: Record<string, unknown>[] } }>(
      'select id, categories from menu_items where business_id = $1 order by created_at asc limit 1',
      [host.business.id],
    );
    const row = rows[0]!;
    const photos: Record<string, string> = {
      [menu.paneer]: ORIGINAL('rlc-paneer'),
      [menu.dosa]: ORIGINAL('rlc-dosa'),
      [menu.chai]: ORIGINAL('rlc-chai'),
    };
    row.categories.items = row.categories.items.map((i) =>
      photos[i.id as string] ? { ...i, image: photos[i.id as string] } : i,
    );
    // A legacy JSON-only write (relational catalog, CAT-6): the catalog rows
    // no longer reflect the head (rows_revision cleared), so every read takes
    // this compat copy, as during a rolling deploy, until the next catalog
    // write heals the rows from it. The revision (and its price book) stays.
    await c.query('update menu_items set categories = $2, rows_revision = null where id = $1', [
      row.id,
      row.categories,
    ]);
    await c.query('update businesses set logo = $2 where id = $1', [host.business.id, LOGO]);
  });
  // An open kitchen order for the board.
  await host.call('POST', `/api/v1/business/${host.business.id}/orders`, {
    orderType: 'takeaway',
    items: [{ menuItemId: menu.paneer, name: 'Paneer tikka', quantity: 1, basePrice: 260 }],
    idempotencyKey: `rlc-${crypto.randomUUID()}`,
  });
});

test('READ-05: photos come from the service worker cache on a second load and offline; sign-out empties it', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const context = await browser.newContext({ baseURL: BASE_URL, serviceWorkers: 'allow' });
  const hits = await fakeCloudinary(context);
  try {
    const page = await context.newPage();
    await signIn(page, host.email);
    await passConsent(page);
    await page.goto(`${host.business.base}/pos`);
    await page.waitForLoadState('networkidle');
    // The worker installs and claims this page on the first visit.
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
      }
    });
    await page.reload();
    await page.waitForLoadState('networkidle');
    await settle(page);
    await expect(tile(page, 'Paneer tikka')).toBeVisible();

    // The worker kept the photos the till showed, plus the prefetched menu.
    await expect.poll(async () => (await imageCacheUrls(page)).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(3);
    const cached = await imageCacheUrls(page);
    for (const id of ['rlc-paneer', 'rlc-dosa', 'rlc-chai']) {
      expect(cached.some((u) => u.includes(`/catalog-images/${id}.png`)), id).toBe(true);
    }
    // Only preset variants of our folders: never an original or an avatar.
    for (const u of cached) {
      expect(u).toMatch(new RegExp(`^https://res\\.cloudinary\\.com/${CLOUD}/image/upload/[^/]+(/[^/]+)?/v\\d+/(catalog-images|business-logos|floor-plans)/`));
    }

    // Second load: no request for a cached photo reaches the network.
    const before = new Map(hits);
    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(tile(page, 'Paneer tikka')).toBeVisible();
    for (const u of cached) expect(hits.get(u) ?? 0, u).toBe(before.get(u) ?? 0);

    // Offline: the cached photos still render; an uncached one doesn't.
    await context.setOffline(true);
    for (const u of cached) expect(await imageLoads(page, u), u).toBe(true);
    await context.unroute('https://res.cloudinary.com/**');
    const missing = cached[0]!.replace(/rlc-[a-z]+\.png$/, 'rlc-never.png');
    expect(await imageLoads(page, missing)).toBe(false);
    await context.setOffline(false);

    // Sign-out (the real account menu) empties the image cache before leaving.
    await page.getByRole('button', { name: /account menu$/ }).first().click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await page.waitForURL((url) => url.pathname.startsWith('/login'));
    expect(await imageCacheUrls(page)).toEqual([]);
  } finally {
    await context.close();
  }
});

test('READ-08: the app opens with no network to the POS menu and the KDS board, read only', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const context = await browser.newContext({ baseURL: SPA_URL });
  await fakeCloudinary(context);
  try {
    const page = await context.newPage();
    await signIn(page, host.email);
    await passConsent(page);
    await page.goto(`${host.business.base}/pos`);
    await page.waitForLoadState('networkidle');
    await settle(page);
    await expect(tile(page, 'Paneer tikka')).toBeVisible({ timeout: 20_000 });
    await page.goto(`${host.business.base}/kitchen-display/orders`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('Paneer tikka').first()).toBeVisible({ timeout: 20_000 });
    // The shell and the session projection are saved (sealed, no token).
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const db = await new Promise<IDBDatabase>((resolve, reject) => {
              // eslint-disable-next-line no-restricted-globals -- the test inspects the store
              const req = indexedDB.open('ocopus-local');
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => reject(req.error);
            });
            const rows = await new Promise<{ ns: string; key: string; codec: string }[]>((resolve) => {
              const req = db.transaction('entries').objectStore('entries').getAll();
              req.onsuccess = () => resolve(req.result as { ns: string; key: string; codec: string }[]);
            });
            db.close();
            return rows
              .filter((r) => r.key === 'session' || r.key.includes('"shell"'))
              .map((r) => `${r.key}:${r.codec}`)
              .sort();
          }),
        { timeout: 15_000 },
      )
      .toEqual([
        `["biz","${host.business.id}","shell","capabilities"]:json+aesgcm`,
        `["biz","${host.business.id}","shell","context"]:json+aesgcm`,
        'session:json+aesgcm',
      ]);

    // The API becomes unreachable and the device reports itself offline.
    await context.route(`${API}/**`, (route) => route.abort('internetdisconnected'));
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'onLine', { get: () => false, configurable: true });
    });

    // Cold start of the till: saved menu, read only.
    await page.goto(`${host.business.base}/pos`);
    const banner = page.locator('[data-offline-banner]').first();
    await expect(banner).toBeVisible({ timeout: 15_000 });
    await expect(banner).toContainText('Offline · showing what this device saved');
    await expect(banner).toContainText('wait for the connection');
    await expect(tile(page, 'Paneer tikka')).toBeVisible({ timeout: 10_000 });
    await tile(page, 'Masala chai').click().catch(() => undefined);
    const order = page.getByRole('complementary', { name: 'Order' });
    await expect(order.getByText('Masala chai')).toHaveCount(0);
    for (const name of [/^Charge/, /^Send to kitchen/]) {
      const action = page.getByRole('button', { name });
      if (await action.count()) await expect(action.first()).toBeDisabled();
    }
    await page.screenshot({ path: test.info().outputPath('pos-offline.png') });

    // Cold start of the kitchen board: saved tickets, no actions.
    await page.goto(`${host.business.base}/kitchen-display/orders`);
    await expect(page.locator('[data-offline-banner]').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Paneer tikka').first()).toBeVisible({ timeout: 10_000 });
    for (const name of [/^Start/, /^Ready/, /^Bump/, /^Serve/, /^Recall/, /^Done/]) {
      await expect(page.getByRole('button', { name })).toHaveCount(0);
    }
    await page.screenshot({ path: test.info().outputPath('kds-offline.png') });

    // Another person on this device sees nothing: the saved identity isn't theirs.
    await page.evaluate(() => {
      for (const k of Object.keys(localStorage)) {
        if (k.endsWith('last-user')) {
          localStorage.setItem(k, JSON.stringify({ v: 'someone-else', at: Date.now() }));
        }
      }
    });
    await page.goto(`${host.business.base}/pos`);
    await expect(page.getByText("Can't reach the server")).toBeVisible({ timeout: 15_000 });
    await expect(tile(page, 'Paneer tikka')).toHaveCount(0);
  } finally {
    await context.close();
  }
});
