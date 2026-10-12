import { expect, test } from '@playwright/test';
import { posOwner } from '../e2e/pos-fixtures';
import type { Owner } from '../e2e/catalog-fixtures';
import { signedInContext, waitForController, waitForShellCache } from './pwa-support';

// pwa-brief §4.4, §4.7, PWA-04/-06: a staff navigation that fails at the
// network layer gets the data-free offline page; a server error is shown as
// the server sent it; guest pages never get our offline page.

let host: Owner;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  host = await posOwner('pwa-offline', 'QA Offline Cafe');
});

test('offline: the offline page, then back to the page once online', async ({ browser }) => {
  const context = await signedInContext(browser, host.email);
  const page = await context.newPage();
  await page.goto(`${host.business.base}/dashboard`);
  await waitForController(page);
  await waitForShellCache(page);

  await context.setOffline(true);
  await page.goto(`${host.business.base}/orders`).catch(() => {});
  await expect(page.getByRole('heading', { name: "You're offline" })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  // Data-free: no business name, no order data.
  await expect(page.locator('body')).not.toContainText(host.business.name);

  await context.setOffline(false);
  // The page reloads itself on `online`.
  await page.waitForURL(`**${host.business.base}/orders`);
  await expect(page.getByRole('heading', { name: "You're offline" })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await context.close();
});

test('an HTTP error is not replaced by the offline page', async ({ browser }) => {
  const context = await signedInContext(browser, host.email);
  const page = await context.newPage();
  await page.goto(`${host.business.base}/dashboard`);
  await waitForController(page);

  const notFound = await page.goto('/this/page/does/not-exist-anywhere');
  expect(notFound?.status()).toBe(404);
  await expect(page.getByText("You're offline")).toHaveCount(0);

  // A 500 from the server reaches the page as it is. Without navigation
  // preload the worker fetches the page itself, so the route sits behind it.
  await page.evaluate(async () =>
    (await navigator.serviceWorker.ready).navigationPreload.disable(),
  );
  await context.route('**/__pwa-probe-500', (route) =>
    route.fulfill({ status: 500, contentType: 'text/html', body: '<h1>Server error probe</h1>' }),
  );
  const failed = await page.goto('/__pwa-probe-500');
  expect(failed?.status()).toBe(500);
  expect(failed?.fromServiceWorker()).toBe(true);
  await expect(page.getByRole('heading', { name: 'Server error probe' })).toBeVisible();
  await expect(page.getByText("You're offline")).toHaveCount(0);
  await context.close();
});

test('a guest page in the same scope never gets the staff offline page', async ({ browser }) => {
  const context = await signedInContext(browser, host.email);
  const page = await context.newPage();
  await page.goto(`${host.business.base}/dashboard`);
  await waitForController(page);
  await waitForShellCache(page);

  await context.setOffline(true);
  const error = await page.goto(`/order-online/${host.business.slug}`).then(
    () => null,
    (e: Error) => e,
  );
  expect(error?.message ?? '').toMatch(/ERR_INTERNET_DISCONNECTED|ERR_FAILED|net::/);
  await expect(page.getByText("You're offline")).toHaveCount(0);
  await context.setOffline(false);
  await context.close();
});
