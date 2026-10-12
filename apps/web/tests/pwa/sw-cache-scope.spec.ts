import { expect, test } from '@playwright/test';
import { posOwner, seedPosMenu } from '../e2e/pos-fixtures';
import type { Owner } from '../e2e/catalog-fixtures';
import { signedInContext, waitForController, waitForShellCache } from './pwa-support';

// pwa-brief §4.4, §7, PWA-04/-10: after a staff session browses the app,
// Cache Storage holds only our versioned shell, and every cached URL is a
// hashed build file, an icon, the favicon or the offline page: never HTML of
// a page, page data or an API response. The archived frontend's Workbox
// caches are deleted on activate.

let host: Owner;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  host = await posOwner('pwa-cache', 'QA PWA Cafe');
  await seedPosMenu(host);
});

const NOT_OURS = /^\/(api|socket\.io|webhook)(\/|$)/;

test('only the shell is cached, and the old Workbox caches are gone', async ({ browser }) => {
  const context = await signedInContext(browser, host.email);
  const page = await context.newPage();

  // A browser that ran the archived app: its caches exist before our worker.
  await page.goto('/login');
  await page.evaluate(async () => {
    const api = await caches.open('api-cache');
    await api.put('/api/v1/business/x/orders', new Response('{"secret":true}'));
    await caches.open('workbox-precache-v2-http://localhost/');
    await caches.open('sveltekit-data-cache');
  });

  await page.goto(`${host.business.base}/dashboard`);
  await waitForController(page);
  const shell = await waitForShellCache(page);
  expect(shell).toMatch(/^ocopus-shell-.+/);

  // Client-side navigation through the sidebar, so page data (__data.json)
  // and API calls really flow while the worker is in control.
  const data: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('__data.json')) data.push(r.url());
  });
  const nav = page.getByRole('navigation', { name: 'Main' });
  for (const name of ['Orders', 'Menu', 'Customers', 'POS']) {
    await nav.getByRole('link', { name, exact: true }).click();
    await page.waitForLoadState('networkidle').catch(() => {});
  }
  expect(data.length).toBeGreaterThan(0);

  const audit = await page.evaluate(async () => {
    const keys = await caches.keys();
    const entries: { url: string; type: string }[] = [];
    for (const key of keys) {
      const cache = await caches.open(key);
      for (const req of await cache.keys()) {
        const res = await cache.match(req);
        entries.push({
          url: new URL(req.url).pathname,
          type: res?.headers.get('content-type') ?? '',
        });
      }
    }
    return { keys, entries };
  });

  expect(audit.keys).toEqual([shell]);
  expect(audit.entries.length).toBeGreaterThan(10);
  for (const { url, type } of audit.entries) {
    expect(url, url).toMatch(
      /^\/(_app\/immutable\/|icons\/[^/]+\.png$|favicon\.svg$|offline\.html$)/,
    );
    expect(url).not.toContain('/api');
    expect(url).not.toContain('__data.json');
    if (url !== '/offline.html') expect(type, url).not.toContain('text/html');
  }
  await context.close();
});

test('API, auth and page-data requests never pass through the worker', async ({ browser }) => {
  const context = await signedInContext(browser, host.email);
  const page = await context.newPage();
  await page.goto(`${host.business.base}/dashboard`);
  await waitForController(page);
  await waitForShellCache(page);

  const handled: string[] = [];
  page.on('response', (response) => {
    if (response.fromServiceWorker()) handled.push(new URL(response.url()).pathname);
  });
  // What the worker fetches itself (Chromium reports its requests here).
  const fetchedByWorker: string[] = [];
  context.on('request', (request) => {
    if (request.serviceWorker()) fetchedByWorker.push(new URL(request.url()).pathname);
  });
  const nav = page.getByRole('navigation', { name: 'Main' });
  await nav.getByRole('link', { name: 'Orders', exact: true }).click();
  await page.waitForURL(`**${host.business.base}/orders`);
  await page.waitForLoadState('networkidle').catch(() => {});
  await nav.getByRole('link', { name: 'Menu', exact: true }).click();
  await page.waitForURL(`**${host.business.base}/menu**`);
  await page.waitForLoadState('networkidle').catch(() => {});

  expect(handled.some((p) => p.startsWith('/_app/immutable/'))).toBe(true);
  for (const p of [...handled, ...fetchedByWorker]) {
    expect(p, p).not.toMatch(NOT_OURS);
    expect(p, p).not.toContain('__data.json');
  }
  await context.close();
});

test('a navigation to the API (an OAuth callback, a download) is sent once', async ({
  browser,
}) => {
  const context = await signedInContext(browser, host.email);
  const page = await context.newPage();
  await page.goto(`${host.business.base}/dashboard`);
  await waitForController(page);

  // The page's navigation is answered by the worker; what reaches the
  // network is one request, the navigation preload. Without it, Chrome would
  // send the navigation a second time and a single-use OAuth state would fail.
  const network: string[] = [];
  context.on('request', (request) => {
    if (new URL(request.url()).pathname !== '/api/auth/get-session' || !request.serviceWorker())
      return;
    network.push(request.headers()['service-worker-navigation-preload'] ? 'preload' : 'fetch');
  });
  const response = await page.goto('/api/auth/get-session');
  expect(response?.status()).toBe(200);
  expect(response?.fromServiceWorker()).toBe(true);
  await page.waitForTimeout(500);
  expect(network).toEqual(['preload']);
  await context.close();
});
