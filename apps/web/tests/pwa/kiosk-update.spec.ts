import { expect, test, type Page } from '@playwright/test';
import { enableKitchen, restaurantOwner, upgradeToPro } from '../e2e/orders-fixtures';
import type { Owner } from '../e2e/catalog-fixtures';
import { signedInContext, toasts, waitForController, waitForShellCache } from './pwa-support';
import { SWAP_URL, serve, stop, versionsBuilt } from './swap-server';

// pwa-brief §4.6, §5.2, D-A9, PWA-08: the kitchen display keeps the screen
// awake and reloads itself once a day at 04:00 business time, and after a
// deploy at its next quiet minute, applying the waiting worker first. It
// never shows the update toast.

test.skip(
  !versionsBuilt(),
  'Run `node tests/pwa/build-versions.mjs` first (two versioned builds).',
);
test.describe.configure({ mode: 'serial' });

let host: Owner;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  host = await restaurantOwner('pwa-kiosk', 'QA Kiosk Kitchen');
  await upgradeToPro(host);
  await enableKitchen(host);
});
test.afterAll(async () => stop());

const kds = () => `${SWAP_URL}${host.business.base}/kitchen-display/orders`;

/** `HH:MM` today in Asia/Kolkata (the fixture business's zone), as a Date. */
function istToday(hh: number, mm: number): Date {
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 3_600_000);
  return new Date(
    Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), hh, mm) - 5.5 * 3_600_000,
  );
}

async function countWakeLocks(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __wakeLocks: number };
    w.__wakeLocks = 0;
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        request: async () => {
          w.__wakeLocks += 1;
          return { release: async () => {}, addEventListener() {} };
        },
      },
    });
  });
}

const marked = (page: Page) =>
  page.evaluate(() => (window as unknown as { __before?: boolean }).__before === true);

test('a deploy: the KDS applies the waiting worker at its next quiet minute, with no toast', async ({
  browser,
}) => {
  await serve('pwa-v1');
  const context = await signedInContext(browser, host.email);
  const page = await context.newPage();
  await countWakeLocks(page);
  await page.clock.install({ time: istToday(3, 59) });
  await page.goto(kds());
  await waitForController(page);
  await waitForShellCache(page);
  // The screen is kept on.
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __wakeLocks: number }).__wakeLocks))
    .toBeGreaterThan(0);
  await page.evaluate(() => ((window as unknown as { __before: boolean }).__before = true));

  await serve('pwa-v2');
  await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
  await page.waitForFunction(
    async () => !!(await navigator.serviceWorker.getRegistration())?.waiting,
    null,
    { timeout: 60_000 },
  );
  await page.waitForTimeout(1_000);
  await expect(toasts(page).getByText('New version available')).toHaveCount(0);
  expect(await marked(page)).toBe(true);

  let loads = 0;
  page.on('load', () => (loads += 1));
  // 03:59 → 04:00: the minute check runs and the switch happens.
  await page.clock.runFor(61_000);
  await page.waitForFunction(() => !(window as unknown as { __before?: boolean }).__before, null, {
    timeout: 20_000,
  });
  await page.waitForLoadState('load');
  await page.waitForTimeout(1_000);
  expect(loads).toBe(1);
  const after = await page.evaluate(async () => {
    const r = await navigator.serviceWorker.getRegistration();
    return { waiting: !!r?.waiting, keys: await caches.keys() };
  });
  expect(after.waiting).toBe(false);
  expect(after.keys).toContain('ocopus-shell-pwa-v2');
  await expect(toasts(page).getByText('New version available')).toHaveCount(0);
  await context.close();
});

test('no deploy: the KDS reloads once at 04:00 after 12 hours open', async ({ browser }) => {
  await serve('pwa-v1');
  const context = await signedInContext(browser, host.email);
  const page = await context.newPage();
  await page.clock.install({ time: istToday(15, 58) });
  await page.goto(kds());
  await expect(page.getByRole('button', { name: 'Display settings' })).toBeVisible();
  await page.evaluate(() => ((window as unknown as { __before: boolean }).__before = true));

  // 15:58 → 03:59 next day: open 12 h, but not 04:00 yet.
  await page.clock.fastForward('12:01:00');
  await page.waitForTimeout(500);
  expect(await marked(page)).toBe(true);

  // 04:00: one reload.
  await page.clock.fastForward('01:30');
  await page.waitForFunction(() => !(window as unknown as { __before?: boolean }).__before, null, {
    timeout: 20_000,
  });
  await context.close();
});
