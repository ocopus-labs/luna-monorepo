import { expect, test, type Page } from '@playwright/test';
import { setFeature } from './catalog-fixtures';
import {
  closeLongAgo,
  joinWaitlist,
  moveTo,
  onlineTakeaway,
  waitlistAction,
  trackerStore,
  type TrackedSeed,
  type TrackerStore,
  type WaitlistSeed,
} from './public-trackers-fixtures';
import { sessions, tablesOwner } from './tables-fixtures';
import { API_URL, callOf, expectNoA11yViolations, settle } from './support';
import type { Owner } from './catalog-fixtures';

/**
 * Phase B of public-display-tracking-brief (§5, §9 "Done when"): the order
 * tracker's call number, ready moment, retention and polling stop; the
 * waitlist tracker opened from the staff "Copy tracking link", with no guest
 * name or notes, its states, its feature gate and its headers.
 */

test.describe.configure({ mode: 'serial' });
const s = sessions();
let store: TrackerStore;
let order: TrackedSeed;
let host: Owner;
let spot: WaitlistSeed;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  store = await trackerStore(`trackers-${Date.now()}`, 'Chai Point');
  order = await onlineTakeaway(store);
  host = await tablesOwner(`trackers-wl-${Date.now()}`, 'Chai Point');
  spot = await joinWaitlist(host, 'Ravi Kumar', 4);
});
test.afterAll(() => s.close());

/** Every tracker poll the page makes, after the first paint. */
function countPolls(page: Page, pattern: RegExp): () => number {
  let n = 0;
  page.on('request', (r) => {
    if (pattern.test(r.url())) n += 1;
  });
  return () => n;
}

test('the order tracker shows the board/receipt number and the ready-by time', async ({ page }) => {
  await moveTo(store.host, order, 'preparing');
  await page.goto(`/order/track/${order.trackingToken}`);
  const call = callOf(order);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Preparing your order');
  await expect(page.locator('section[aria-labelledby="status-title"]')).toContainText(
    new RegExp(`Order\\s*${call}`),
  );
  await expect(page.getByText(`Ref ${order.orderNumber}`)).toBeVisible();
  await expect(page.getByText(/^Updated \d{1,2}:\d{2} [ap]m$/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Alert me' })).toBeVisible();
  // No guest name or phone anywhere on the page.
  await expect(page.getByText('Asha')).toHaveCount(0);
  await expectNoA11yViolations(page);
});

test('ready on a takeaway: the 96 px number matching the board, title, live region and vibration', async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as unknown as { buzzes: unknown[] }).buzzes = [];
    Object.defineProperty(navigator, 'vibrate', {
      configurable: true,
      value: (p: unknown) => {
        (window as unknown as { buzzes: unknown[] }).buzzes.push(p);
        return true;
      },
    });
  });
  await page.goto(`/order/track/${order.trackingToken}`);
  await settle(page);
  await moveTo(store.host, order, 'ready');
  // The page polls every 10 s; the online event refetches now.
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const moment = page.locator('[data-ready-moment]');
  await expect(moment).toBeVisible({ timeout: 15_000 });
  const disc = moment.locator('.ready-disc');
  await expect(disc).toHaveText(`Order ${callOf(order)}`);
  expect(await disc.evaluate((el) => getComputedStyle(el).fontSize)).toBe('96px');
  await expect(page).toHaveTitle(`Ready · Order ${callOf(order)}`);
  await expect(page.getByText('Your order is ready. Collect at the counter.')).toBeAttached();
  expect(await page.evaluate(() => (window as unknown as { buzzes: unknown[] }).buzzes)).toEqual([
    [200, 100, 200],
  ]);
  await expectNoA11yViolations(page);
});

test('a completed order stops polling', async ({ page }) => {
  await moveTo(store.host, order, 'completed');
  const polls = countPolls(page, /\/api\/v1\/public\/order\/track\//);
  await page.goto(`/order/track/${order.trackingToken}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Collected');
  const before = polls();
  await page.waitForTimeout(12_000);
  expect(polls()).toBe(before);
});

test('an order closed 31 days ago shows "This order is closed" and no bill', async ({ page }) => {
  await closeLongAgo(order);
  const res = await fetch(`${API_URL}/api/v1/public/order/track/${order.trackingToken}`);
  expect(res.status).toBe(410);
  await page.goto(`/order/track/${order.trackingToken}`);
  await expect(page.getByRole('heading', { name: 'This order is closed' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Order again' })).toHaveAttribute(
    'href',
    `/order-online/${store.slug}`,
  );
  await expect(page.getByText('Total')).toHaveCount(0);
  await expect(page.getByText('Masala dosa')).toHaveCount(0);
  await expect(page).toHaveTitle(/Order closed/);
});

test('staff "Copy tracking link" opens a working waitlist tracker with no name or notes', async ({
  browser,
}) => {
  const staff = await s.page(browser, host.email);
  await staff.setViewportSize({ width: 1280, height: 800 });
  await staff.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (t: string) => (
          ((window as unknown as { copied: string }).copied = t),
          Promise.resolve()
        ),
      },
    });
  });
  await staff.goto(`${host.business.base}/tables/waitlist`);
  await settle(staff);
  await staff.getByRole('button', { name: 'More for Ravi Kumar' }).click();
  await staff.getByRole('menuitem', { name: 'Copy tracking link' }).click();
  const url = await staff.evaluate(() => (window as unknown as { copied?: string }).copied);
  expect(url).toMatch(new RegExp(`/waitlist/track/${spot.trackingToken}$`));

  // A guest: a fresh browser with no cookies.
  const guest = await browser.newContext();
  const page = await guest.newPage();
  const res = await page.goto(new URL(url!).pathname);
  expect(res?.headers()['referrer-policy']).toBe('no-referrer');
  expect(res?.headers()['x-robots-tag']).toBe('noindex');
  expect(res?.headers()['cache-control']).toContain('no-store');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('You’re next');
  // The business line (the guest notice's links also name it, for screen readers).
  await expect(page.getByRole('paragraph').filter({ hasText: /^Chai Point$/ })).toBeVisible();
  await expect(page.getByText(/Joined \d{1,2}:\d{2} [ap]m/)).toBeVisible();
  await expect(page.getByText('Ravi')).toHaveCount(0);
  await expect(page.getByText(/nuts/)).toHaveCount(0);
  await expectNoA11yViolations(page);

  // The API response itself carries neither.
  const json = JSON.stringify(
    await (await fetch(`${API_URL}/api/v1/waitlist/track/${spot.trackingToken}`)).json(),
  );
  expect(json).not.toContain('Ravi');
  expect(json).not.toContain('nuts');
  expect(json).not.toContain('customerName');
  await guest.close();
});

test('the waitlist tracker moves to "Your table is ready" and stops polling once seated', async ({
  browser,
}) => {
  const guest = await browser.newContext();
  const page = await guest.newPage();
  await page.goto(`/waitlist/track/${spot.trackingToken}`);
  await waitlistAction(host, spot, 'notify');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your table is ready', {
    timeout: 20_000,
  });
  await expect(page).toHaveTitle('Table ready · Chai Point');

  await waitlistAction(host, spot, 'seat');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'You’re seated. Enjoy your meal',
    { timeout: 20_000 },
  );
  const polls = countPolls(page, /\/api\/v1\/waitlist\/track\//);
  await page.waitForTimeout(17_000);
  expect(polls()).toBe(0);
  await guest.close();
});

test('the waitlist link 404s when the business turns the waitlist off', async ({ page }) => {
  const other = await joinWaitlist(host, 'Meera', 2);
  await setFeature(host, 'reservations', false);
  try {
    expect((await fetch(`${API_URL}/api/v1/waitlist/track/${other.trackingToken}`)).status).toBe(
      404,
    );
    await page.goto(`/waitlist/track/${other.trackingToken}`);
    await expect(
      page.getByRole('heading', { name: 'We couldn’t find this waitlist spot' }),
    ).toBeVisible();
  } finally {
    await setFeature(host, 'reservations', true);
  }
});
