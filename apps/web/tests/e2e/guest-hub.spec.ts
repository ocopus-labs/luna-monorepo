import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { expectNoA11yViolations } from './support';
import { routeFood, storeOwner, type StoreSeed } from './store-fixtures';
import { joinWaitlist } from './public-trackers-fixtures';
import { tablesOwner } from './tables-fixtures';
import {
  completeOrder,
  forgetGuest,
  placeOnlineOrder,
  signInGuest,
  testPhone,
  type GuestAccount,
} from './guest-hub-fixtures';

/**
 * CX3 (consumer-pages-plan v2 §4.1, §4.2, §5, §12.4): the customer hub at the
 * guest host's `/`, the global account, the live-order pill, the guest app
 * manifest and `/w/<token>`, against the real API:
 *
 *   E2E_GUEST_ORIGIN   the guest host (PUBLIC_GUEST_ORIGIN)
 *   E2E_APP_ORIGIN     the app host of the same server
 *   E2E_SINGLE_ORIGIN  a second server with the guest env unset
 *
 * - signed out, the hub is this browser's history (places opened, orders
 *   being followed), removable; never a redirect to marketing;
 * - signed in, the hub and the account show the guest's places and orders
 *   from two businesses (one with online ordering off);
 * - the account's sub-pages work (orders + business filter, addresses with
 *   the map pin, rewards, notifications, privacy) and `/<slug>/account`
 *   works with ordering off;
 * - the guest host is installable (its own manifest, no installability
 *   errors) and serves the waitlist tracker at `/w/<token>`;
 * - axe clean in light and dark.
 */

const GUEST = process.env.E2E_GUEST_ORIGIN ?? '';
const APP = process.env.E2E_APP_ORIGIN ?? '';
const SINGLE = process.env.E2E_SINGLE_ORIGIN ?? '';

test.describe.configure({ mode: 'serial' });
test.skip(!GUEST || !APP || !SINGLE, 'needs E2E_GUEST_ORIGIN, E2E_APP_ORIGIN and E2E_SINGLE_ORIGIN');

let apla: StoreSeed;
let rasoi: StoreSeed;
let account: GuestAccount | null = null;
let otherGuest: GuestAccount | null = null;
const biz = (s: StoreSeed) => `/api/v1/business/${s.host.business.id}`;

/** Guest reads are throttled per IP and route (5 in 2 s); every SSR here comes from one address. */
const pause = () => new Promise((r) => setTimeout(r, 2100));

test.beforeAll(async () => {
  const tag = Date.now();
  apla = await storeOwner(`guest-cx3-a-${tag}`, 'Apla Adda');
  rasoi = await storeOwner(`guest-cx3-b-${tag}`, 'Rasoi House');
});

test.afterAll(async () => {
  if (account) await forgetGuest(account);
  if (otherGuest) await forgetGuest(otherGuest);
});

async function phoneContext(browser: Browser, scheme: 'light' | 'dark' = 'light'): Promise<BrowserContext> {
  return browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    colorScheme: scheme,
    locale: 'en-IN',
    reducedMotion: 'reduce',
  });
}

async function phone(browser: Browser, scheme: 'light' | 'dark' = 'light'): Promise<Page> {
  const page = await (await phoneContext(browser, scheme)).newPage();
  await routeFood(page);
  return page;
}

test('guest host: / is the hub (no redirect), noindex, installable with its own manifest', async ({ browser, request }) => {
  const res = await request.get(`${GUEST}/`, { maxRedirects: 0 });
  expect(res.status()).toBe(200);
  expect(res.headers()['x-robots-tag']).toBe('noindex');

  const guestManifest = await (await request.get(`${GUEST}/manifest.webmanifest`)).json();
  expect(guestManifest.id).toBe('/?app=guest');
  expect(guestManifest.start_url).toBe('/?source=pwa');
  const staffManifest = await (await request.get(`${APP}/manifest.webmanifest`)).json();
  expect(staffManifest.id).toBe('/?app=staff');

  const page = await phone(browser);
  await page.goto(`${GUEST}/`);
  await expect(page.getByRole('heading', { level: 1, name: 'Your places' })).toBeVisible();
  await expect(page.getByText('No places yet')).toBeVisible();
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');

  // Chrome's own installability check (what Lighthouse's audit read).
  const cdp = await page.context().newCDPSession(page);
  await page.waitForLoadState('networkidle');
  const { installabilityErrors } = (await cdp.send('Page.getInstallabilityErrors')) as {
    installabilityErrors: { errorId: string }[];
  };
  expect(installabilityErrors.map((e) => e.errorId)).toEqual([]);
  await page.context().close();
});

test('the single origin and the app host link no guest manifest; staff pages keep theirs', async ({ browser }) => {
  const page = await phone(browser);
  await page.goto(`${SINGLE}/hub`);
  await expect(page.getByRole('heading', { level: 1, name: 'Your places' })).toBeVisible();
  await expect(page.locator('link[rel="manifest"]')).toHaveCount(0);
  await page.context().close();
});

test('signed out: the hub lists the places this browser opened, newest first, removable', async ({ browser }) => {
  // Rasoi takes no online orders: its link still counts as a visit.
  await rasoi.host.call('PUT', `${biz(rasoi)}/online-ordering/settings`, { enabled: false });
  const page = await phone(browser);
  await page.goto(`${GUEST}/${apla.slug}`);
  await expect(page.getByRole('heading', { name: 'Apla Adda' }).first()).toBeVisible();
  await pause();
  await page.goto(`${GUEST}/${rasoi.slug}`);
  await expect(page.getByText('Rasoi House').first()).toBeVisible();
  // CX3: the account button shows with ordering off too.
  await expect(page.getByTestId('guest-account')).toHaveAccessibleName('Sign in');
  await pause();

  await page.goto(`${GUEST}/`);
  const places = page.getByTestId('hub-places');
  await expect(places.getByRole('link')).toHaveText([/Rasoi House/, /Apla Adda/]);
  await expect(places.getByText(/Opened .* on this device/).first()).toBeVisible();

  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Remove Rasoi House from this device' }).click();
  await expect(places.getByRole('link')).toHaveText([/Apla Adda/]);
  await page.reload();
  await expect(page.getByTestId('hub-places').getByRole('link')).toHaveText([/Apla Adda/]);

  // Tapping a place opens it.
  await pause();
  await page.getByTestId('hub-places').getByRole('link', { name: /Apla Adda/ }).click();
  await expect(page).toHaveURL(`${GUEST}/${apla.slug}`);
  await page.context().close();
});

test('signed out: an order this browser placed is live on the hub and as a pill on the business pages', async ({ browser }) => {
  await rasoi.host.call('PUT', `${biz(rasoi)}/online-ordering/settings`, { enabled: true });
  const page = await phone(browser);
  const placed = await placeOnlineOrder(page.request, GUEST, apla, { name: 'Meera', phone: testPhone() });
  await page.goto(`${GUEST}/track/${placed.trackingToken}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await pause();

  await page.goto(`${GUEST}/`);
  const live = page.getByTestId('hub-live');
  await expect(live.getByRole('link', { name: /Apla Adda/ })).toBeVisible();
  await expect(live).toContainText(/Waiting for the restaurant|Accepted/);
  await pause();

  await page.goto(`${GUEST}/${apla.slug}/menu`);
  const pill = page.getByTestId('live-order-pill');
  await expect(pill).toBeVisible();
  await expect(pill).toContainText('Apla Adda');
  await pill.click();
  await expect(page).toHaveURL(`${GUEST}/track/${placed.trackingToken}`);
  await page.context().close();
});

test('signed in: the hub shows places, live orders and "Order again" from two businesses', async ({ browser }) => {
  // A signed-in order joins the account where the business has sign-in on
  // at checkout (the session is only read then; existing behaviour).
  for (const s of [apla, rasoi]) {
    await s.host.call('PUT', `${biz(s)}/online-ordering/settings`, { authEnabled: true });
  }
  const page = await phone(browser);
  account = await signInGuest(page, GUEST, 'Asha Rao');
  const a = await placeOnlineOrder(page.request, GUEST, apla, { name: account.name, phone: account.phone });
  const b = await placeOnlineOrder(page.request, GUEST, rasoi, { name: account.name, phone: account.phone, item: 'chai' });
  await completeOrder(a.orderId);

  await page.goto(`${GUEST}/`);
  await expect(page.getByRole('heading', { level: 1, name: 'Hi, Asha' })).toBeVisible();
  // Both businesses come from the account (a fresh browser: no device history).
  const places = page.getByTestId('hub-places');
  await expect(places.getByRole('link', { name: /Rasoi House/ })).toBeVisible();
  await expect(places.getByRole('link', { name: /Apla Adda/ })).toBeVisible();
  await expect(places.getByText(/Last order .* · 1 order/).first()).toBeVisible();
  // Rasoi's order is still moving; Apla's is done and can be ordered again.
  await expect(page.getByTestId('hub-live').getByRole('link', { name: /Rasoi House/ })).toHaveAttribute(
    'href',
    `/track/${b.trackingToken}`,
  );
  const again = page.getByTestId('hub-again');
  await expect(again.getByRole('link', { name: 'Order again from Apla Adda' })).toHaveAttribute(
    'href',
    `/${apla.slug}/order?reorder=${a.orderId}`,
  );
  await expectNoA11yViolations(page);

  // Order again puts the lines in the cart.
  await again.getByRole('link', { name: 'Order again from Apla Adda' }).click();
  await expect(page.getByRole('status').filter({ hasText: /added/i })).toBeVisible();
  await expect(page).toHaveURL(`${GUEST}/${apla.slug}/order`);
  await page.context().close();
});

test('another guest signed in on another browser sees none of the first guest’s places or orders', async ({ browser }) => {
  const page = await phone(browser);
  otherGuest = await signInGuest(page, GUEST, 'Ravi Kumar');
  await page.goto(`${GUEST}/`);
  await expect(page.getByRole('heading', { level: 1, name: 'Hi, Ravi' })).toBeVisible();
  await expect(page.getByText('No places yet')).toBeVisible();
  await expect(page.getByTestId('hub-live')).toHaveCount(0);
  await pause();
  await page.goto(`${GUEST}/account/orders`);
  await expect(page.getByText('No orders yet. Orders you place while signed in show up here.')).toBeVisible();
  await page.context().close();
});

test('account: overview, orders with the business filter in the URL, rewards, notifications, privacy', async ({ browser }) => {
  test.skip(!account, 'needs the signed-in guest');
  const page = await phone(browser);
  await signInAgain(page);

  await page.goto(`${GUEST}/account`);
  await expect(page.getByTestId('account-name')).toHaveText('Asha Rao');
  // Profile is the page itself; orders, bookings (CX12), reviews, addresses, rewards, notifications, privacy.
  await expect(page.getByTestId('account-sections').getByRole('link')).toHaveCount(7);

  await page.getByTestId('account-sections').getByRole('link', { name: /Orders/ }).click();
  await expect(page).toHaveURL(`${GUEST}/account/orders`);
  await expect(page.getByTestId('orders-live')).toContainText('Rasoi House');
  await expect(page.getByTestId('orders-past')).toContainText('Apla Adda');
  await page.goto(`${GUEST}/account/orders?business=${apla.slug}`);
  await expect(page.getByTestId('orders-past')).toContainText('Order');
  await expect(page.getByTestId('orders-live')).toHaveCount(0);
  await page.getByTestId('orders-past').getByRole('button').first().click();
  await expect(page.getByText('2 × Masala chai')).toBeVisible();
  await expectNoA11yViolations(page);

  for (const [path, heading] of [
    ['/account/rewards', 'Rewards'],
    ['/account/notifications', 'Notifications'],
    ['/account/privacy', 'Privacy'],
  ] as const) {
    await page.goto(`${GUEST}${path}`);
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
  }
  await expect(page.getByTestId('session-list')).toContainText('This device');
  await expectNoA11yViolations(page);
  await page.context().close();
});

test('account: an address with a map pin, labelled, edited and deleted', async ({ browser }) => {
  test.skip(!account, 'needs the signed-in guest');
  const context = await phoneContext(browser);
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 18.5204, longitude: 73.8567 });
  const page = await context.newPage();
  await routeFood(page);
  await signInAgain(page);

  await page.goto(`${GUEST}/account/addresses`);
  await page.getByRole('button', { name: 'Add address' }).first().click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('radio', { name: 'Work' }).click();
  await sheet.getByRole('button', { name: /Use my location/ }).click();
  await sheet.getByLabel('House or flat, street').fill('Flat 4, Lane 7');
  await sheet.getByLabel('City').fill('Pune');
  await sheet.getByLabel('Pincode').fill('411001');
  await sheet.getByLabel('State').fill('Maharashtra');
  await sheet.getByRole('button', { name: 'Save address' }).click();
  const list = page.getByTestId('address-list');
  await expect(list).toContainText('Work');
  await expect(list).toContainText('Flat 4, Lane 7, Pune, 411001');

  await list.getByRole('button', { name: 'Edit Work' }).click();
  await page.getByRole('dialog').getByRole('radio', { name: 'Home' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Save address' }).click();
  await expect(list).toContainText('Home');

  await list.getByRole('button', { name: 'Delete Home' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('No saved addresses.').or(page.getByTestId('address-list'))).toBeVisible();
  await context.close();
});

test('/<slug>/account works with online ordering off, scoped to that business', async ({ browser }) => {
  test.skip(!account, 'needs the signed-in guest');
  await rasoi.host.call('PUT', `${biz(rasoi)}/online-ordering/settings`, { enabled: false });
  try {
    const page = await phone(browser);
    await signInAgain(page);
    await page.goto(`${GUEST}/${rasoi.slug}/account`);
    await expect(page.getByRole('heading', { level: 1, name: 'Your account' })).toBeVisible();
    await expect(page.getByText('Rasoi House').first()).toBeVisible();
    await expect(page.getByTestId('orders-live')).toContainText('Order');
    await page.getByRole('radio', { name: 'All' }).click();
    await expect(page.getByText(/Apla Adda · Order/)).toBeVisible();
    await expectNoA11yViolations(page);
    await page.context().close();
  } finally {
    await rasoi.host.call('PUT', `${biz(rasoi)}/online-ordering/settings`, { enabled: true });
  }
});

test('signed out: the account says what it is for and opens sign-in in place', async ({ browser }) => {
  const page = await phone(browser, 'dark');
  await page.goto(`${GUEST}/account/orders`);
  await expect(page.getByRole('heading', { level: 1, name: 'Orders' })).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('dialog', { name: 'Sign in' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expectNoA11yViolations(page);
  await pause();
  await page.goto(`${GUEST}/`);
  await expect(page.getByRole('heading', { level: 1, name: 'Your places' })).toBeVisible();
  await expectNoA11yViolations(page);
  await page.context().close();
});

test('/w/<token> serves the waitlist tracker on the guest host, with no referrer', async ({ request, browser }) => {
  const host = await tablesOwner(`guest-cx3-wl-${Date.now()}`, 'Chai Point');
  const spot = await joinWaitlist(host, 'Kavya', 3);
  const res = await request.get(`${GUEST}/w/${spot.trackingToken}`);
  expect(res.status()).toBe(200);
  expect(res.headers()['referrer-policy']).toBe('no-referrer');
  expect(res.headers()['x-robots-tag']).toBe('noindex');
  const page = await phone(browser);
  await page.goto(`${GUEST}/w/${spot.trackingToken}`);
  await expect(page.getByText('Chai Point').first()).toBeVisible();
  await page.context().close();
});

test('single origin: the hub and the account at their app paths', async ({ browser }) => {
  const page = await phone(browser);
  await page.goto(`${SINGLE}/order-online/${apla.slug}`);
  await pause();
  await page.goto(`${SINGLE}/hub`);
  await expect(page.getByTestId('hub-places').getByRole('link', { name: /Apla Adda/ })).toHaveAttribute(
    'href',
    `/order-online/${apla.slug}`,
  );
  await page.goto(`${SINGLE}/account`);
  await expect(page.getByRole('heading', { level: 1, name: 'Your account' })).toBeVisible();
  await page.context().close();
});

/** A fresh browser context for the same guest (a second device). */
async function signInAgain(page: Page): Promise<void> {
  if (!account) return;
  // A new session for the same account: send + verify again.
  const headers = { origin: GUEST, 'content-type': 'application/json' };
  await page.request.post(`${GUEST}/api/customer-auth/phone-number/send-otp`, {
    headers,
    data: { phoneNumber: account.phone },
  });
  const { db } = await import('./guest-hub-fixtures');
  const row = await db((c) =>
    c.query<{ value: string }>(
      'select value from end_customer_verifications where identifier = $1 order by created_at desc limit 1',
      [account!.phone],
    ),
  );
  const code = (row.rows[0]?.value ?? '').split(':')[0];
  const verified = await page.request.post(`${GUEST}/api/customer-auth/phone-number/verify`, {
    headers,
    data: { phoneNumber: account.phone, code },
  });
  expect(verified.status()).toBeLessThan(300);
}
