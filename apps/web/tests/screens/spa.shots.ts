import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page, type Request } from '@playwright/test';
import { owner } from '../e2e/catalog-fixtures';
import { seedPosMenu } from '../e2e/pos-fixtures';
import { API_URL, PASSWORD, settle } from '../e2e/support';

/**
 * The `KIT_TARGET=spa` build in a browser (TAURI-02): sign in, open the
 * business, sell on the till, see the order, open settings, all with the
 * device-bound bearer session (TAURI-03) instead of the cookie. Screenshots
 * go to docs/frontend/design/screens/spa/.
 *
 * Serve the SPA build on another origin than the API, with an index.html
 * fallback, and allow that origin as a native app origin on the API:
 *
 *   PUBLIC_API_BASE=http://localhost:3002 pnpm --filter web build:spa
 *   (API) NATIVE_APP_ORIGINS=http://localhost:5174, FRONTEND_URL=<web origin>
 *   E2E_SPA_URL=http://localhost:5174 E2E_BASE_URL=<web origin> E2E_API_URL=http://localhost:3002 \
 *     pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts spa.shots.ts
 *
 * `E2E_BASE_URL` (a cookie web origin) is only used by the fixtures that
 * create the owner and menu through the API.
 */

const SPA = (process.env.E2E_SPA_URL ?? 'http://localhost:5174').replace(/\/$/, '');
const OUT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/spa/', import.meta.url),
);

/** Every API request the SPA makes, to check how it authenticates. */
function watchApi(page: Page) {
  const seen: Request[] = [];
  page.on('request', (r) => {
    if (r.url().startsWith(API_URL)) seen.push(r);
  });
  return seen;
}

async function shot(page: Page, name: string) {
  await settle(page);
  await page.screenshot({ path: `${OUT}${name}.png`, fullPage: false });
}

test('the SPA signs in with a device-bound bearer session and runs the staff app', async ({
  page,
}) => {
  test.setTimeout(300_000);
  mkdirSync(OUT, { recursive: true });
  const host = await owner('spa-bearer', 'QA SPA Cafe');
  await seedPosMenu(host);
  page.on('dialog', (d) => void d.dismiss());
  await page.addInitScript(() => {
    window.print = () => {};
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  const api = watchApi(page);

  // Signed out: the SPA's start page goes to sign-in.
  await page.goto(`${SPA}/`);
  await page.waitForURL((url) => url.pathname === '/login');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await shot(page, '01-sign-in');

  await page.getByLabel('Email').fill(host.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));

  // The token and device id are kept; no API cookie exists on this origin.
  const stored = await page.evaluate(() => ({
    token: localStorage.getItem('device:native-session-token'),
    device: localStorage.getItem('device:native-device-id'),
  }));
  expect(stored.token).toBeTruthy();
  expect(stored.device).toBeTruthy();
  const apiCookies = await page.context().cookies(API_URL);
  expect(apiCookies.filter((c) => c.name.includes('session'))).toEqual([]);

  // Account dashboard → the business.
  await page.goto(`${SPA}/dashboard`);
  await expect(page.getByText('QA SPA Cafe').first()).toBeVisible();
  await shot(page, '02-businesses');
  await page.goto(`${SPA}${host.business.base}/dashboard`);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await shot(page, '03-business-home');

  // POS: sell a chai for exact cash.
  await page.goto(`${SPA}${host.business.base}/pos`);
  await expect(page.getByRole('searchbox', { name: 'Search the menu' })).toBeVisible();
  await shot(page, '04-pos');
  const ticket = page.getByRole('complementary', { name: 'Order' });
  await page
    .locator('[data-tile-button]')
    .filter({ hasText: 'Masala chai' })
    .filter({ visible: true })
    .first()
    .click();
  await expect(ticket.locator('[data-quote-total]')).toBeVisible();
  const orderType = ticket.getByRole('button', { name: /^Order type/ });
  if (await orderType.isVisible()) {
    await orderType.click();
    await page.getByRole('menuitem', { name: 'Takeaway' }).click();
  }
  await ticket.getByRole('button', { name: /^Charge/ }).click();
  const payment = page.getByRole('region', { name: 'Take payment' });
  await payment.getByRole('button', { name: 'Exact' }).click();
  await payment.getByRole('button', { name: /^Record .* cash/ }).click();
  await expect(page.getByRole('region', { name: 'Paid' })).toBeVisible();
  await shot(page, '05-pos-paid');

  // Orders: the sale is there.
  await page.goto(`${SPA}${host.business.base}/orders/history`);
  await expect(page.getByText(/Masala chai|₹4\d/).first()).toBeVisible();
  await shot(page, '06-orders');

  // Settings.
  await page.goto(`${SPA}${host.business.base}/settings`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await shot(page, '07-settings');

  // Every API call was signed by the device; none relied on a cookie.
  // (The request headers the page set; sockets authenticate in the handshake.)
  const rest = api.filter((r) => r.method() !== 'OPTIONS' && !r.url().includes('/socket.io'));
  expect(rest.length).toBeGreaterThan(5);
  for (const r of rest) {
    const h = r.headers();
    expect(h['x-ocopus-device-sig'], r.url()).toBeTruthy();
    expect(h.cookie, r.url()).toBeUndefined();
  }
  const authed = rest.filter((r) => r.headers().authorization?.startsWith('Bearer '));
  expect(authed.length).toBeGreaterThan(5);

  // Sign out drops the token; the next page is sign-in.
  await page.evaluate(() => localStorage.removeItem('device:native-session-token'));
  await page.goto(`${SPA}${host.business.base}/pos`);
  await page.waitForURL((url) => url.pathname === '/login');
});
