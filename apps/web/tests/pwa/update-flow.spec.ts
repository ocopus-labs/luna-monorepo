import { expect, test, type Page } from '@playwright/test';
import type { Owner } from '../e2e/catalog-fixtures';
import { posOwner, seedPosMenu } from '../e2e/pos-fixtures';
import { signedInContext, toasts, waitForController, waitForShellCache } from './pwa-support';
import { SWAP_URL, serve, stop, versionsBuilt } from './swap-server';

// pwa-brief §5.2, D-A8, PWA-09: a new version waits until the user taps
// Reload; on the till it waits for the sale ("Reload when done"); the tap
// reloads this tab once; another tab is told it was updated elsewhere; the
// previous version's cache (N-1) stays for tabs still on it.

test.skip(
  !versionsBuilt(),
  'Run `node tests/pwa/build-versions.mjs` first (two versioned builds).',
);
test.describe.configure({ mode: 'serial' });

let host: Owner;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  host = await posOwner('pwa-update', 'QA Update Cafe');
  await seedPosMenu(host);
});
test.afterAll(async () => stop());

const till = () => `${SWAP_URL}${host.business.base}/pos`;

async function onV1(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await waitForController(page);
  await waitForShellCache(page);
  await page.evaluate(() => ((window as unknown as { __v1: boolean }).__v1 = true));
}

const stillV1 = (page: Page) =>
  page.evaluate(() => (window as unknown as { __v1?: boolean }).__v1 === true);

async function deployV2(page: Page): Promise<void> {
  await serve('pwa-v2');
  await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
  await page.waitForFunction(
    async () => !!(await navigator.serviceWorker.getRegistration())?.waiting,
    null,
    { timeout: 60_000 },
  );
}

test('idle: a toast with Reload; the tap reloads once onto the new version, N-1 kept', async ({
  browser,
}) => {
  await serve('pwa-v1');
  const context = await signedInContext(browser, host.email);
  const page = await context.newPage();
  await onV1(page, till());

  await deployV2(page);
  const toast = toasts(page);
  await expect(toast.getByText('New version available')).toBeVisible();
  await expect(toast.getByText('Reload to update. Takes a second.')).toBeVisible();
  // Nothing happens on its own.
  await page.waitForTimeout(1_500);
  expect(await stillV1(page)).toBe(true);

  let loads = 0;
  page.on('load', () => (loads += 1));
  await toast.getByRole('button', { name: 'Reload' }).click();
  await page.waitForFunction(() => !(window as unknown as { __v1?: boolean }).__v1);
  await page.waitForLoadState('load');
  await page.waitForTimeout(1_500);
  expect(loads).toBe(1);

  const after = await page.evaluate(async () => ({
    keys: await caches.keys(),
    waiting: !!(await navigator.serviceWorker.getRegistration())?.waiting,
  }));
  expect(after.waiting).toBe(false);
  expect(after.keys).toEqual(['ocopus-shell-pwa-v1', 'ocopus-shell-pwa-v2']);
  await expect(toast.getByText('New version available')).toHaveCount(0);
  await context.close();
});

test('mid-sale on the till: Reload when done, applied once the ticket clears', async ({
  browser,
}) => {
  await serve('pwa-v1');
  const context = await signedInContext(browser, host.email);
  const page = await context.newPage();
  await onV1(page, till());

  await expect(page.getByRole('searchbox', { name: 'Search the menu' })).toBeVisible();
  await page
    .locator('[data-tile-button]')
    .filter({ hasText: 'Masala chai' })
    .filter({ visible: true })
    .first()
    .click();
  const order = page.getByRole('complementary', { name: 'Order' });
  await expect(order.getByRole('list', { name: 'Items on the order' })).toBeVisible();
  await deployV2(page);
  const toast = toasts(page);
  await expect(toast.getByText("We'll reload when this order is done.")).toBeVisible();
  await toast.getByRole('button', { name: 'Reload when done' }).click();
  await page.waitForTimeout(1_500);
  // The tap is the consent, but the sale comes first.
  expect(await stillV1(page)).toBe(true);
  await expect(toast.getByText('New version available')).toHaveCount(0);

  // The sale is done (here: cleared), so the switch happens without asking.
  await order.getByRole('button', { name: 'Order options' }).click();
  await page.getByRole('menuitem', { name: /Clear order/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Clear' }).click();
  await page.waitForFunction(() => !(window as unknown as { __v1?: boolean }).__v1, null, {
    timeout: 20_000,
  });
  await context.close();
});

test('two tabs: the one that taps reloads; the other says it was updated elsewhere', async ({
  browser,
}) => {
  await serve('pwa-v1');
  const context = await signedInContext(browser, host.email);
  const first = await context.newPage();
  await onV1(first, `${SWAP_URL}${host.business.base}/dashboard`);
  const second = await context.newPage();
  await onV1(second, `${SWAP_URL}${host.business.base}/orders`);

  await deployV2(first);
  await expect(toasts(first).getByText('New version available')).toBeVisible();
  await toasts(first).getByRole('button', { name: 'Reload' }).click();
  await first.waitForFunction(() => !(window as unknown as { __v1?: boolean }).__v1);

  // The other tab keeps running v1 (its chunks come from the N-1 cache)...
  expect(await stillV1(second)).toBe(true);
  await expect(toasts(second).getByText('Updated in another tab')).toBeVisible();
  await second.getByRole('link', { name: /^History/ }).click();
  await expect(second.getByRole('heading', { level: 1 })).toBeVisible();
  // ...until the user reloads it.
  await toasts(second).getByRole('button', { name: 'Reload' }).click();
  await second.waitForFunction(() => !(window as unknown as { __v1?: boolean }).__v1);
  await context.close();
});
