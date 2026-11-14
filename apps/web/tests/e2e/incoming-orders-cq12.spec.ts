import { expect, test, type Page } from '@playwright/test';
import { API_URL, BASE_URL, PASSWORD, passConsent } from './support';
import { tableAt } from './store-fixtures';
import { qrSimpleStore, type QrSimpleSeed } from './qr-simple-fixtures';

/**
 * CQ-12 (QA customer role-play R-7, A-9): incoming QR and online orders are
 * visible at the till and on the floor, against the real API.
 *
 *  - A till opened with an order already waiting says so (it used to stay
 *    silent until the count rose), and the header keeps an "N waiting" link
 *    to the Approval list, rail or no rail.
 *  - A new online order while on the till toasts and moves the chip.
 *  - The floor marks the free table whose guest's QR order waits, and its
 *    details say so instead of only "Free · Start order".
 */

test.describe.configure({ mode: 'serial', timeout: 240_000 });

/**
 * The till and the floor are the app's largest pages: against a cold
 * `vite dev` the first visit compiles them for well over 20 s, and the page
 * sits on its server-rendered "Loading the menu…" until the client runs.
 * The alerts only start once it does, so the first look waits that long.
 */
const FIRST_PAINT = 120_000;

let seed: QrSimpleSeed;
let n = 0;
const uid = () => `${Date.now().toString(36)}${(n++).toString(36)}`.padEnd(20, 'x').slice(0, 32);
const phone = () => `98${String(Date.now() + n++).slice(-8)}`;
const item = () => ({
  menuItemId: seed.items.chai,
  name: 'Masala chai',
  quantity: 1,
  basePrice: 60,
});

async function placeQr(tableNumber: string): Promise<void> {
  const res = await fetch(`${API_URL}/api/v1/public/order/${seed.slug}/place`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL, 'x-device-id': uid() },
    body: JSON.stringify({
      tableNumber,
      customerName: 'Guest',
      customerPhone: phone(),
      items: [item()],
      idempotencyKey: `cq12-${uid()}`,
    }),
  });
  expect(res.status, await res.clone().text()).toBe(201);
}

async function placeOnline(): Promise<void> {
  const res = await fetch(`${API_URL}/api/v1/order-online/${seed.slug}/checkout`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL, 'x-device-id': uid() },
    body: JSON.stringify({
      customerName: 'Meera Joshi',
      customerPhone: phone(),
      orderType: 'takeaway',
      paymentMethod: 'cash',
      idempotencyKey: crypto.randomUUID(),
      items: [item()],
    }),
  });
  expect(res.status, await res.clone().text()).toBeLessThan(300);
}

/** Signed in through the API (the page's own origin, so the cookie lands on it). */
async function signInFast(page: Page, email: string): Promise<void> {
  const res = await page.request.post('/api/auth/sign-in/email', {
    headers: { origin: BASE_URL },
    data: { email, password: PASSWORD },
  });
  expect(res.ok()).toBe(true);
}

const toasts = (page: Page) => page.locator('ol[aria-live] > li');
const chip = (page: Page) => page.locator('a[data-waiting-orders]');

test.beforeAll(async () => {
  seed = await qrSimpleStore(`cq12${Date.now().toString(36)}`);
});

test('a till opened with a QR order waiting says so, and keeps an "N waiting" link', async ({
  page,
}) => {
  await placeQr(tableAt(seed, 1).tableNumber);
  await signInFast(page, seed.host.email);
  await page.goto(`${seed.host.business.base}/pos`);
  await passConsent(page);

  await expect(toasts(page).filter({ hasText: 'An order is waiting for approval' })).toBeVisible({
    timeout: FIRST_PAINT,
  });
  // Who accepts: staff for a table QR order, a manager for an online one.
  await expect(toasts(page).first()).toContainText(
    'QR orders reach the kitchen once staff accept them. Online orders need a manager.',
  );
  await expect(chip(page)).toHaveText(/1 waiting/);
  await expect(chip(page)).toHaveAttribute(
    'href',
    `${seed.host.business.base}/orders/pending-approval`,
  );

  // A new online order while the till is open: the toast and the chip follow.
  await placeOnline();
  await expect(toasts(page).filter({ hasText: 'New order waiting for approval' })).toBeVisible({
    timeout: 45_000,
  });
  await expect(chip(page)).toHaveText(/2 waiting/);
});

test('the floor marks the free table whose QR order waits', async ({ page }) => {
  await signInFast(page, seed.host.email);
  await page.goto(`${seed.host.business.base}/tables/layout`);
  await passConsent(page);

  const free = tableAt(seed, 1);
  const marked = page.locator(`[data-table-id="${free.id}"]`);
  await expect(marked).toHaveAttribute('aria-label', /QR orders waiting for approval: 1/, {
    timeout: FIRST_PAINT,
  });
  await expect(chip(page)).toHaveText(/2 waiting/);

  await marked.click();
  const notice = page.locator('[data-waiting-order]');
  await expect(notice).toContainText('waiting for someone to accept it');
  await expect(notice.getByRole('link', { name: 'Review order' })).toHaveAttribute(
    'href',
    `${seed.host.business.base}/orders/pending-approval`,
  );
});
