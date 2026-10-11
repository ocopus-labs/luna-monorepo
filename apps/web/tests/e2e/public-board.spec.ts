import { expect, test, type Browser, type Page } from '@playwright/test';
import { businessOnPro } from './billing-fixtures';
import { enableKitchen } from './orders-fixtures';
import {
  boardHost,
  boardNumber,
  completeAndRecall,
  markReady,
  setBoard,
  takeaway,
  type BoardHost,
} from './public-board-fixtures';
import { expectNoA11yViolations, passConsent, signIn } from './support';

/**
 * The public order board, `/display/:slug` (public-display-tracking-brief
 * §9 phase A "Done when"): no cookies and no session lookup, off by default
 * and indistinguishable from an unknown slug, live updates in under 2 s, a
 * 10 s poll without the socket, the server-held ready window, a silent first
 * load, and maintenance without navigating. Numbers only, never a name.
 */

test.describe.configure({ mode: 'serial' });

let b: BoardHost;
const board = () => `/display/${b.host.business.slug}`;

async function anonymous(browser: Browser, opts: { block?: RegExp } = {}): Promise<Page> {
  const context = await browser.newContext({
    reducedMotion: 'reduce',
    viewport: { width: 1920, height: 1080 },
  });
  const page = await context.newPage();
  if (opts.block) await page.route(opts.block, (r) => r.abort());
  return page;
}

const ready = (page: Page) => page.getByRole('region', { name: 'Ready' });
const preparing = (page: Page) => page.getByRole('region', { name: 'Preparing' });

test.beforeAll(async () => {
  test.setTimeout(300_000);
  b = await boardHost('board-e2e', 'QA Chai Counter');
});

test('off by default: "Board not found", the same as an unknown slug (BE-PUB-01, D1)', async ({
  browser,
}) => {
  const page = await anonymous(browser);
  await page.goto(board());
  await expect(page.getByRole('heading', { name: 'Board not found' })).toBeVisible();
  await page.goto('/display/no-such-business-here');
  await expect(page.getByRole('heading', { name: 'Board not found' })).toBeVisible();
  await page.context().close();
});

test('renders for an anonymous screen with no session lookup, no cookies and private headers', async ({
  browser,
}) => {
  await setBoard(b.host, { publicBoard: true, readyWindowMinutes: 5 });
  const first = await takeaway(b);
  const page = await anonymous(browser);
  const urls: string[] = [];
  const cookies: string[] = [];
  page.on('request', (r) => {
    urls.push(r.url());
    const c = r.headers()['cookie'];
    if (c && r.url().includes('/api/')) cookies.push(c);
  });
  const res = await page.goto(board());
  expect(res?.headers()['x-robots-tag']).toBe('noindex');
  expect(res?.headers()['referrer-policy']).toBe('no-referrer');
  expect(res?.headers()['cache-control']).toContain('no-store');
  await expect(preparing(page).getByText(boardNumber(first), { exact: true })).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
  await page.waitForTimeout(1_500);
  expect(urls.some((u) => u.includes('/api/auth/get-session'))).toBe(false);
  expect(cookies).toEqual([]);
  // Dark by default on a TV (D9).
  expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(true);
  await expectNoA11yViolations(page);
  await page.context().close();
});

test('a new order arrives in under 2 s, and the first load is silent (D8)', async ({ browser }) => {
  const already = await takeaway(b);
  await markReady(b, already);
  const page = await anonymous(browser);
  await page.goto(board());
  await expect(ready(page).getByText(boardNumber(already), { exact: true })).toBeVisible();
  // Numbers already ready on load get no takeover.
  await page.waitForTimeout(1_000);
  await expect(page.locator('[data-board-callout]')).toHaveCount(0);

  await page.waitForTimeout(1_000); // the room joins
  const fresh = await takeaway(b);
  await expect(preparing(page).getByText(boardNumber(fresh), { exact: true })).toBeVisible({
    timeout: 2_000,
  });
  await markReady(b, fresh);
  await expect(page.locator('[data-board-callout]')).toContainText(boardNumber(fresh), {
    timeout: 2_000,
  });
  await page.context().close();
});

test('without the socket it polls every 10 s', async ({ browser }) => {
  const page = await anonymous(browser, { block: /socket\.io/ });
  await page.goto(board());
  await expect(page.getByText('Updating every 10 s')).toBeVisible({ timeout: 15_000 });
  const late = await takeaway(b);
  await expect(preparing(page).getByText(boardNumber(late), { exact: true })).toBeVisible({
    timeout: 12_000,
  });
  await page.context().close();
});

test('a ready order leaves after the window and never comes back (BE-PUB-03)', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  // 1 minute: the API's minimum (Settings offers 2+).
  await setBoard(b.host, { readyWindowMinutes: 1 });
  const order = await takeaway(b);
  await markReady(b, order);
  const page = await anonymous(browser);
  const queues: string[] = [];
  page.on('response', async (r) => {
    if (r.url().endsWith('/queue')) queues.push(await r.text());
  });
  await page.goto(board());
  const n = boardNumber(order);
  await expect(ready(page).getByText(n, { exact: true })).toBeVisible();
  await expect(ready(page).getByText(n, { exact: true })).toHaveCount(0, { timeout: 75_000 });
  // Three more refetches (an `online` event refetches at once): still gone.
  const before = queues.length;
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(700);
  }
  expect(queues.length).toBeGreaterThanOrEqual(before + 3);
  await expect(ready(page).getByText(n, { exact: true })).toHaveCount(0);
  for (const body of queues.slice(before)) expect(body).not.toContain(`"id":"${order.id}"`);
  // Back into Ready (collected, then recalled) starts the window over.
  await completeAndRecall(b, order);
  await expect(ready(page).getByText(n, { exact: true })).toBeVisible({ timeout: 5_000 });
  await setBoard(b.host, { readyWindowMinutes: 5 });
  await page.context().close();
});

test('maintenance pauses the board in place and it recovers without a reload (D16)', async ({
  browser,
}) => {
  const page = await anonymous(browser);
  await page.clock.install();
  await page.goto(board());
  await expect(page.getByRole('heading', { name: 'Ready' })).toBeVisible();
  await page.evaluate(() => ((window as unknown as { __boardMark: number }).__boardMark = 1));

  let on = true;
  await page.route(/\/api\/v1\/display\/.+\/queue/, (r) =>
    on
      ? r.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ statusCode: 503, message: ['Maintenance'], code: 'MAINTENANCE' }),
        })
      : r.fallback(),
  );
  await page.route(/\/api\/v1\/maintenance$/, (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ on, message: null, until: null }),
    }),
  );
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByText('Order updates are paused for a few minutes')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Ready' })).toHaveCount(0);

  on = false;
  await page.clock.runFor(75_000);
  await expect(page.getByRole('heading', { name: 'Ready' })).toBeVisible({ timeout: 10_000 });
  expect(
    await page.evaluate(() => (window as unknown as { __boardMark?: number }).__boardMark),
  ).toBe(1);
  await page.context().close();
});

test('a phone gets the stacked board in the system theme, Ready first', async ({ browser }) => {
  const context = await browser.newContext({
    reducedMotion: 'reduce',
    viewport: { width: 375, height: 812 },
    colorScheme: 'light',
  });
  const page = await context.newPage();
  // JavaScript off: the server's first paint is already the phone layout.
  const noJs = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width: 375, height: 812 },
  });
  const ssr = await noJs.newPage();
  await ssr.goto(board());
  const [ssrReady, ssrPrep] = await Promise.all([
    ready(ssr).boundingBox(),
    preparing(ssr).boundingBox(),
  ]);
  expect(ssrReady!.y).toBeLessThan(ssrPrep!.y);
  await noJs.close();

  await page.goto(board());
  await expect(page.locator('[data-board-orientation="stacked"]')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(
    false,
  );
  const [readyTop, prepTop] = await Promise.all([
    ready(page).boundingBox(),
    preparing(page).boundingBox(),
  ]);
  expect(readyTop!.y).toBeLessThan(prepTop!.y);
  await expectNoA11yViolations(page);
  await context.close();
});

test('the staff hall board still works with the public board off', async ({ browser }) => {
  test.setTimeout(240_000);
  await setBoard(b.host, { publicBoard: false });
  try {
    await businessOnPro(b.host.business.id);
    await enableKitchen(b.host);
  } catch {
    test.skip(true, 'The KDS needs the Pro plan (E2E_DATABASE_URL).');
  }
  const order = await takeaway(b);
  const context = await browser.newContext({
    reducedMotion: 'reduce',
    viewport: { width: 1920, height: 1080 },
  });
  const page = await context.newPage();
  await signIn(page, b.host.email);
  await passConsent(page);
  await page.goto(`${b.host.business.base}/kitchen-display/status`);
  await expect(preparing(page).getByText(boardNumber(order), { exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole('region', { name: 'Picked up' })).toBeVisible();
  // The anonymous board stays closed.
  const anon = await anonymous(browser);
  await anon.goto(board());
  await expect(anon.getByRole('heading', { name: 'Board not found' })).toBeVisible();

  // Settings › Order board turns it on and shows the address.
  await page.goto(`${b.host.business.base}/settings/order-board`);
  await page.getByRole('switch', { name: 'Show the order board on a public screen' }).click();
  await page.getByRole('button', { name: /^Save/ }).click();
  await expect(page.getByTestId('board-url')).toHaveValue(
    new RegExp(`/display/${b.host.business.slug}$`),
  );
  await expectNoA11yViolations(page);
  await anon.reload();
  await expect(anon.getByRole('heading', { name: 'Ready' })).toBeVisible();
  await anon.context().close();
  await context.close();
});
