import { expect, test, type Browser, type Page } from '@playwright/test';
import { routeFood, tableAt } from './store-fixtures';
import { qrSimpleStore, type QrSimpleSeed } from './qr-simple-fixtures';

/**
 * PR D1, the guest domain and short QR links, in the browser against the
 * real API. Two hosts of one web server stand in for the two domains:
 *
 *   E2E_GUEST_ORIGIN   the guest host (PUBLIC_GUEST_ORIGIN, the API's GUEST_ORIGIN)
 *   E2E_APP_ORIGIN     the app host of the same server (PUBLIC_APP_ORIGIN)
 *   E2E_SINGLE_ORIGIN  a second server with the guest env unset (single origin)
 *
 * e.g. 127.0.0.1:5291 vs localhost:5291, and 127.0.0.1:5292. The scan flow
 * goes `/t/<code>` → table menu → order → tracker on the guest host, and the
 * same on the single-origin server; the guest host refuses staff pages and
 * the staff API; old long links keep working.
 */

const GUEST = process.env.E2E_GUEST_ORIGIN ?? '';
const APP = process.env.E2E_APP_ORIGIN ?? '';
const SINGLE = process.env.E2E_SINGLE_ORIGIN ?? '';
const API = process.env.E2E_API_URL ?? 'http://localhost:3000';

test.describe.configure({ mode: 'serial' });
test.skip(
  !GUEST || !APP || !SINGLE,
  'needs E2E_GUEST_ORIGIN, E2E_APP_ORIGIN and E2E_SINGLE_ORIGIN',
);

let seed: QrSimpleSeed;
let shortUrl: string;
let code: string;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function guest(browser: Browser): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await routeFood(page);
  return page;
}

async function order(page: Page, name: string, phone: string): Promise<void> {
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Add Masala chai' }).first().click();
  await page.getByRole('button', { name: /View cart/ }).click();
  await page
    .getByRole('dialog', { name: 'Your order' })
    .getByRole('button', { name: /Continue/ })
    .click();
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Mobile number').fill(phone);
  await page.getByRole('button', { name: /Send order to the restaurant/ }).click();
}

test.beforeAll(async () => {
  seed = await qrSimpleStore(`guest-d1-${Date.now()}`);
  const table = tableAt(seed);
  const qr = await seed.host.call<{ url: string; created: boolean }>(
    'POST',
    `/api/v1/business/${seed.host.business.id}/qr/table/${table.id}`,
  );
  shortUrl = qr.url;
  code = shortUrl.split('/t/')[1] ?? '';
});

test('the printed link is the short link on the guest origin', () => {
  expect(shortUrl).toMatch(new RegExp(`^${esc(GUEST)}/t/[0-9A-HJKMNP-TV-Z]{8}$`));
});

test('guest host: /t/<code> → short menu path → order → tracker, all same-origin', async ({
  browser,
}) => {
  const page = await guest(browser);
  const crossOrigin: string[] = [];
  page.on('request', (r) => {
    if (r.url().startsWith(API)) crossOrigin.push(r.url());
  });

  await page.goto(shortUrl);
  const table = tableAt(seed).tableNumber;
  await expect(page).toHaveURL(
    new RegExp(
      `^${esc(GUEST)}/${esc(seed.slug)}/${esc(encodeURIComponent(table))}\\?t=[\\w-]{22}$`,
    ),
  );
  await order(page, 'Ira', '9876500071');
  await expect(page).toHaveURL(new RegExp(`^${esc(GUEST)}/track/[^/?]+\\?placed=1$`));
  await expect(page.getByRole('heading', { name: 'Sent to the restaurant' })).toBeVisible();

  // The page never called the API's own origin: the guest host forwarded it.
  expect(crossOrigin).toEqual([]);
  // Every cookie on the guest host is host-only (no Domain attribute).
  const cookies = await page.context().cookies(GUEST);
  for (const c of cookies) expect(c.domain.startsWith('.')).toBe(false);
  await page.context().close();
});

test('guest host: a code in lower case with a dash still opens the table', async ({ browser }) => {
  const page = await guest(browser);
  const typed = `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase();
  await page.goto(`${GUEST}/t/${typed}`);
  await expect(page).toHaveURL(new RegExp(`^${esc(GUEST)}/${esc(seed.slug)}/`));
  await expect(page.getByRole('button', { name: 'Add Masala chai' }).first()).toBeVisible();
  await page.context().close();
});

test('guest host: an unknown code says so, with no hint whether it exists', async ({ browser }) => {
  const page = await guest(browser);
  await page.goto(`${GUEST}/t/ZZZZZZZZ`);
  await expect(page.getByRole('heading', { name: 'This QR code isn’t in use' })).toBeVisible();
  await page.goto(`${GUEST}/t/not-a-code`);
  await expect(page.getByRole('heading', { name: 'This QR code isn’t in use' })).toBeVisible();
  await page.context().close();
});

test('guest host: old long links keep working', async ({ browser }) => {
  const page = await guest(browser);
  const target = await (await fetch(`${API}/api/v1/public/qr/${code}`)).json();
  await page.goto(
    `${GUEST}/order/${seed.slug}/${encodeURIComponent(target.tableNumber)}?t=${target.token}`,
  );
  await expect(page.getByRole('button', { name: 'Add Masala chai' }).first()).toBeVisible();
  await page.goto(`${GUEST}/order-online/${seed.slug}`);
  await expect(page).toHaveURL(`${GUEST}/order-online/${seed.slug}`);
  await page.context().close();
});

test('guest host: staff pages and the staff API are not served', async ({ request }) => {
  const pos = await request.get(`${GUEST}${seed.host.business.base}/pos`, { maxRedirects: 0 });
  expect(pos.status()).toBe(404);
  const admin = await request.get(`${GUEST}/admin/businesses/x/y`, { maxRedirects: 0 });
  expect(admin.status()).toBe(404);
  for (const path of [
    '/api/auth/get-session',
    '/api/auth/sign-in/email',
    `/api/v1/business/${seed.host.business.id}/orders`,
    '/api/v1/account/dashboard',
  ]) {
    const res = await request.get(`${GUEST}${path}`, { maxRedirects: 0 });
    expect(res.status(), path).toBe(404);
  }
  // CX3: the guest host's root is the customer hub, no longer a redirect.
  const root = await request.get(`${GUEST}/`, { maxRedirects: 0 });
  expect(root.status()).toBe(200);
  // The same staff page on the app host is served.
  const appLogin = await request.get(`${APP}/login`, { maxRedirects: 0 });
  expect(appLogin.status()).toBe(200);
});

test('app host: the short link still opens the table (redirect flag off)', async ({ browser }) => {
  const page = await guest(browser);
  await page.goto(`${APP}/t/${code}`);
  await expect(page).toHaveURL(
    new RegExp(`^${esc(APP)}/order/${esc(seed.slug)}/[^?]+\\?t=[\\w-]{22}$`),
  );
  await expect(page.getByRole('button', { name: 'Add Masala chai' }).first()).toBeVisible();
  await page.context().close();
});

test('single origin (guest env unset): /t/<code> → menu → order → tracker at today’s paths', async ({
  browser,
}) => {
  const page = await guest(browser);
  await page.goto(`${SINGLE}/t/${code}`);
  await expect(page).toHaveURL(
    new RegExp(`^${esc(SINGLE)}/order/${esc(seed.slug)}/[^?]+\\?t=[\\w-]{22}$`),
  );
  await order(page, 'Kabir', '9876500072');
  await expect(page).toHaveURL(new RegExp(`^${esc(SINGLE)}/order/track/[^/?]+\\?placed=1$`));
  await expect(page.getByRole('heading', { name: 'Sent to the restaurant' })).toBeVisible();
  // Short guest paths mean nothing here: a slug-only path is not the menu.
  const res = await page.request.get(`${SINGLE}/${seed.slug}`, { maxRedirects: 0 });
  expect(res.status()).not.toBe(200);
  await page.context().close();
});

test('replacing the printed code retires the old one and the new one opens the table', async ({
  browser,
}) => {
  const table = tableAt(seed);
  const next = await seed.host.call<{ url: string }>(
    'POST',
    `/api/v1/business/${seed.host.business.id}/qr/table/${table.id}/reissue`,
  );
  expect(next.url).not.toBe(shortUrl);
  const page = await guest(browser);
  await page.goto(shortUrl);
  await expect(page.getByRole('heading', { name: 'This QR code isn’t in use' })).toBeVisible();
  await page.goto(next.url);
  await expect(page).toHaveURL(new RegExp(`^${esc(GUEST)}/${esc(seed.slug)}/`));
  await page.context().close();
});
