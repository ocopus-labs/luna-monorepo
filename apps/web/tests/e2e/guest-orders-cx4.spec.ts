import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { expectNoA11yViolations } from './support';
import { routeFood, storeOwner, type StoreSeed } from './store-fixtures';
import { saveStorefront } from './guest-customization-fixtures';
import {
  completeOrder,
  db,
  forgetGuest,
  placeOnlineOrder,
  signInGuest,
  testPhone,
  type GuestAccount,
  type PlacedTestOrder,
} from './guest-hub-fixtures';

/**
 * CX4 (consumer-pages-plan v2 §4.4, §4.11, §4.14, §4.15): orders polish on
 * the guest host, against the real API (`pos_test`):
 *
 *   E2E_GUEST_ORIGIN   the guest host (PUBLIC_GUEST_ORIGIN)
 *   E2E_SINGLE_ORIGIN  a second server with the guest env unset
 *
 * - with sign-in at checkout OFF, an order placed while signed in joins the
 *   account (`/account/orders`, the hub); signed out it doesn't;
 * - order history filters (`?status=`) with receipt + detail links;
 * - reorder with a changed price and an unavailable item shows the diff,
 *   then adds what can be added; the "Order again" row on the ordering page;
 * - the tracker as order detail: refund started, receipt, order again;
 * - the printable receipt: one A4 page and one 80 mm page, Devanagari
 *   intact, every amount the server's; never reachable without the token;
 * - the cart pill goes to the full-page cart on phones;
 * - axe clean in light and dark. Screenshots: CX4_SHOTS_DIR (optional).
 */

const GUEST = process.env.E2E_GUEST_ORIGIN ?? '';
const SINGLE = process.env.E2E_SINGLE_ORIGIN ?? '';
const SHOTS = process.env.CX4_SHOTS_DIR ?? '';

test.describe.configure({ mode: 'serial' });
test.skip(!GUEST || !SINGLE, 'needs E2E_GUEST_ORIGIN and E2E_SINGLE_ORIGIN');

let apla: StoreSeed;
let account: GuestAccount | null = null;
let other: GuestAccount | null = null;
/** Paneer tikka ×1 + Masala chai ×2, placed signed in, then completed. */
let past: PlacedTestOrder;
/** A prepaid order the restaurant cancelled and refunded. */
let refunded: PlacedTestOrder;
const biz = (s: StoreSeed) => `/api/v1/business/${s.host.business.id}`;

/** Guest reads are throttled per IP and route (5 in 2 s); every SSR here comes from one address. */
const pause = () => new Promise((r) => setTimeout(r, 2100));

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

test.beforeAll(async () => {
  apla = await storeOwner(`guest-cx4-${Date.now()}`, 'Apla Adda');
  // Hindi names on the bill's local line (i18n PR 4), and Hindi offered.
  await apla.host.call('PATCH', `${biz(apla)}/menu/items/${apla.items.paneer}`, {
    translations: { hi: { name: 'पनीर टिक्का' }, mr: { name: 'पनीर टिक्का' } },
  });
  await saveStorefront(apla, { languages: { offered: ['en', 'hi', 'mr'], default: 'en' } });
});

test.afterAll(async () => {
  if (account) await forgetGuest(account);
  if (other) await forgetGuest(other);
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

/** The signed-in guest's cookies (OTP sends are throttled per phone: sign in once, reuse). */
let authState: Awaited<ReturnType<BrowserContext['storageState']>> | null = null;

/** A phone context signed in as the account from the first test. */
async function signedInPhone(browser: Browser, scheme: 'light' | 'dark' = 'light'): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    colorScheme: scheme,
    locale: 'en-IN',
    reducedMotion: 'reduce',
    ...(authState && { storageState: authState }),
  });
  const page = await context.newPage();
  await routeFood(page);
  return page;
}

/** Two lines in one takeaway order, paid at pickup. */
async function placeTwoLines(request: APIRequestContext, name: string, phoneNo: string): Promise<PlacedTestOrder> {
  const send = () =>
    request.post(`${GUEST}/api/v1/order-online/${apla.slug}/checkout`, {
      headers: { origin: GUEST, 'content-type': 'application/json', 'x-device-id': `e2e-${randomUUID()}` },
      data: {
        customerName: name,
        customerPhone: phoneNo,
        orderType: 'takeaway',
        paymentMethod: 'cash',
        idempotencyKey: randomUUID(),
        items: [
          { menuItemId: apla.items.paneer, name: 'Paneer tikka', basePrice: 290, quantity: 1 },
          { menuItemId: apla.items.chai, name: 'Masala chai', basePrice: 60, quantity: 2 },
        ],
      },
    });
  let res = await send();
  if (res.status() === 429) {
    await new Promise((r) => setTimeout(r, 8000));
    res = await send();
  }
  const body = (await res.json()) as Record<string, unknown>;
  expect(res.status(), JSON.stringify(body)).toBeLessThan(300);
  const order = (body.order ?? body) as Record<string, unknown>;
  return { orderId: String(order.id ?? ''), trackingToken: String(body.trackingToken ?? order.trackingToken ?? '') };
}

test('sign-in at checkout OFF: an order placed signed in joins the account; signed out it does not', async ({ browser }) => {
  const settings = await apla.host.call<{ authEnabled?: boolean }>('GET', `${biz(apla)}/online-ordering/settings`);
  expect(settings.authEnabled ?? false).toBe(false);

  const page = await phone(browser);
  account = await signInGuest(page, GUEST, 'Asha Rao');
  authState = await page.context().storageState();
  past = await placeTwoLines(page.request, account.name, account.phone);
  await completeOrder(past.orderId);

  // A second browser, signed out, same phone: a guest order, not the account's.
  const anon = await phone(browser);
  const guestOrder = await placeOnlineOrder(anon.request, GUEST, apla, { name: 'Asha', phone: testPhone() });
  await anon.context().close();

  const mine = await page.request.get(`${GUEST}/api/v1/customer-auth/me/orders`, { headers: { origin: GUEST } });
  const list = (await mine.json()) as { orders: { id: string; trackingToken: string | null }[] };
  expect(list.orders.map((o) => o.id)).toContain(past.orderId);
  expect(list.orders.map((o) => o.id)).not.toContain(guestOrder.orderId);
  // A completed order keeps its tracker (the detail page and its receipt).
  expect(list.orders.find((o) => o.id === past.orderId)?.trackingToken).toBe(past.trackingToken);

  await page.goto(`${GUEST}/account/orders`);
  await expect(page.getByTestId('orders-past')).toContainText('Apla Adda');
  await page.context().close();
});

test('order history filters live in the URL; a row opens to Details, Receipt and Order again', async ({ browser }) => {
  test.skip(!account, 'needs the signed-in guest');
  for (const scheme of ['light', 'dark'] as const) {
    const page = await signedInPhone(browser, scheme);
    await page.goto(`${GUEST}/account/orders`);
    const filter = page.getByRole('radiogroup', { name: 'Order status' });
    await expect(filter).toBeVisible();
    await filter.getByRole('radio', { name: 'Completed' }).click();
    await expect(page).toHaveURL(`${GUEST}/account/orders?status=completed`);
    await expect(page.getByTestId('orders-past')).toContainText('Apla Adda');
    await page.getByTestId('orders-past').getByRole('button').first().click();
    await expect(page.getByRole('link', { name: 'Details' })).toHaveAttribute('href', `/track/${past.trackingToken}`);
    await expect(page.getByTestId('account-order-receipt')).toHaveAttribute('href', `/track/${past.trackingToken}/receipt`);
    await expectNoA11yViolations(page);
    await shot(page, `orders-filter-390-${scheme}-en`);

    await filter.getByRole('radio', { name: 'Cancelled' }).click();
    await expect(page.getByTestId('orders-filtered-empty')).toContainText('No orders match this filter.');
    await page.getByRole('button', { name: 'Show all orders' }).click();
    await expect(page).toHaveURL(`${GUEST}/account/orders`);
    await page.context().close();
    await pause();
  }
});

test('reorder with a changed price and an unavailable item shows the diff, then adds what it can', async ({ browser }) => {
  test.skip(!account, 'needs the signed-in guest');
  // Since the order: Paneer tikka 290 → 340, Masala chai off sale.
  await apla.host.call('PATCH', `${biz(apla)}/menu/items/${apla.items.paneer}`, { price: 340 });
  await apla.host.call('PATCH', `${biz(apla)}/menu/items/${apla.items.chai}`, { isAvailable: false });

  for (const scheme of ['light', 'dark'] as const) {
    const page = await signedInPhone(browser, scheme);
    await page.goto(`${GUEST}/${apla.slug}/order`);
    // The "Order again" row: the completed order, as a card.
    const row = page.getByTestId('order-again-row');
    await expect(row).toBeVisible();
    await expect(row.getByRole('button').first()).toContainText('Paneer tikka');
    await shot(page, `order-again-row-390-${scheme}-en`);
    await row.getByRole('button').first().click();

    const dialog = page.getByTestId('reorder-diff');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'A few things changed' })).toBeVisible();
    // Server prices only: was ₹290, now ₹340.
    const prices = dialog.getByTestId('reorder-price-changes');
    await expect(prices).toContainText('Paneer tikka');
    await expect(prices).toContainText('was ₹290, now ₹340');
    await expect(dialog.getByTestId('reorder-unavailable')).toContainText('Masala chai');
    await expect(dialog.getByTestId('reorder-unavailable')).toContainText('Not available right now');
    await expectNoA11yViolations(page);
    await shot(page, `reorder-diff-390-${scheme}-en`);

    await dialog.getByTestId('reorder-confirm').click();
    await expect(page.getByRole('status').filter({ hasText: '1 item added to your cart.' })).toBeVisible();
    await expect(page.getByTestId('cart-pill')).toContainText('View cart · 1 item');
    await page.context().close();
    await pause();
  }

  // Back on sale for the tests that follow.
  await apla.host.call('PATCH', `${biz(apla)}/menu/items/${apla.items.chai}`, { isAvailable: true });
});

test('the cart pill opens the full-page cart on phones; desktop keeps the rail', async ({ browser }) => {
  const page = await phone(browser);
  await page.goto(`${GUEST}/${apla.slug}/order`);
  await page.getByRole('button', { name: /Add Cafe latte/ }).first().click();
  const pill = page.getByTestId('cart-pill');
  await expect(pill).toContainText('View cart · 1 item');
  await expect(pill).toHaveAttribute('href', `/${apla.slug}/cart`);
  await pill.click();
  await expect(page).toHaveURL(`${GUEST}/${apla.slug}/cart`);
  await expect(page.getByRole('heading', { level: 1, name: 'Your order' })).toBeVisible();
  await expect(page.getByRole('main').getByText('Cafe latte')).toBeVisible();
  await expect(page.getByTestId('cart-add-more')).toHaveAttribute('href', `/${apla.slug}/order`);
  await expect(page.getByTestId('cart-checkout')).toBeEnabled({ timeout: 15_000 });
  await expectNoA11yViolations(page);
  await shot(page, 'cart-page-390-light-en');
  await page.getByTestId('cart-checkout').click();
  await expect(page).toHaveURL(`${GUEST}/${apla.slug}/checkout`);
  await page.context().close();
  await pause();

  const dark = await phone(browser, 'dark');
  await dark.goto(`${GUEST}/${apla.slug}/order`);
  await dark.getByRole('button', { name: /Add Cafe latte/ }).first().click();
  await expect(dark.getByTestId('cart-pill')).toContainText('View cart · 1 item');
  await dark.getByTestId('cart-pill').click();
  await expect(dark).toHaveURL(`${GUEST}/${apla.slug}/cart`);
  await expect(dark.getByRole('main').getByText('Cafe latte')).toBeVisible();
  await expect(dark.getByTestId('cart-checkout')).toBeEnabled({ timeout: 15_000 });
  await expectNoA11yViolations(dark);
  await shot(dark, 'cart-page-390-dark-en');
  await dark.context().close();
  await pause();

  const wide = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await routeFood(wide);
  await wide.goto(`${GUEST}/${apla.slug}/order`);
  await wide.getByRole('button', { name: /Add Cafe latte/ }).first().click();
  await expect(wide.getByTestId('cart-pill')).toBeHidden();
  await expect(wide.getByRole('heading', { name: 'Your order' })).toBeVisible();
  await wide.close();
  await pause();
});

test('tracker as order detail: refund started, receipt and order again', async ({ browser }) => {
  test.skip(!account, 'needs the signed-in guest');
  // A prepaid order the restaurant cancelled and refunded (pos_test rows).
  const page = await signedInPhone(browser);
  refunded = await placeOnlineOrder(page.request, GUEST, apla, { name: account!.name, phone: account!.phone });
  const paymentId = randomUUID();
  await db(async (c) => {
    const o = await c.query<{ order_number: string; restaurant_id: string }>(
      'select order_number, restaurant_id from orders where id = $1',
      [refunded.orderId],
    );
    const { order_number, restaurant_id } = o.rows[0]!;
    await c.query(
      `insert into payments (id, restaurant_id, order_id, order_number, payment_number, amount, method, status, customer_info, tax_details, updated_at)
       values ($1, $2, $3, $4, $5, 126, 'upi', 'completed', '{}', '{}', now())`,
      [paymentId, restaurant_id, refunded.orderId, order_number, `PAY-E2E-${paymentId.slice(0, 8)}`],
    );
    await c.query(
      `insert into refunds (id, payment_id, restaurant_id, amount, reason, method, refunded_by, status, refunded_at)
       values ($1, $2, $3, 126, 'Kitchen closed early', 'original', 'e2e', 'pending', now())`,
      [randomUUID(), paymentId, restaurant_id],
    );
    await c.query(
      "update orders set status = 'cancelled', payment_status = 'paid', timestamps = timestamps || '{\"cancelledAt\":\"2026-10-22T06:00:00.000Z\"}'::jsonb where id = $1",
      [refunded.orderId],
    );
  });

  for (const scheme of ['light', 'dark'] as const) {
    if (scheme === 'dark') {
      await page.context().close();
      const p2 = await signedInPhone(browser, 'dark');
      await trackerChecks(p2, scheme);
      await p2.context().close();
    } else {
      await trackerChecks(page, scheme);
    }
    await pause();
  }
});

async function trackerChecks(page: Page, scheme: 'light' | 'dark'): Promise<void> {
  await page.goto(`${GUEST}/track/${refunded.trackingToken}`);
  const refund = page.getByTestId('tracker-refund');
  await expect(refund).toContainText(/Refund of ₹126(\.00)? started/);
  await expect(refund).toContainText('Apla Adda started it on');
  await expect(page.getByTestId('tracker-receipt')).toHaveAttribute('href', `/track/${refunded.trackingToken}/receipt`);
  await expect(page.getByTestId('tracker-order-again')).toHaveAttribute(
    'href',
    `/${apla.slug}/order?reorder=${refunded.orderId}`,
  );
  await expectNoA11yViolations(page);
  await shot(page, `tracker-refund-390-${scheme}-en`);
}

test('the receipt prints on one A4 page and one 80 mm page, Devanagari intact, amounts from the server', async ({ browser, request }) => {
  test.skip(!account, 'needs the signed-in guest');
  const api = (await (
    await request.get(`${GUEST}/api/v1/public/order/track/${past.trackingToken}/receipt`, { headers: { origin: GUEST } })
  ).json()) as { pricing: { total: number }; lines: { name: string }[] };
  expect(api.lines.map((l) => l.name)).toEqual(['Paneer tikka', 'Masala chai']);

  for (const [lang, scheme] of [
    ['en', 'light'],
    ['en', 'dark'],
    ['hi', 'light'],
    ['mr', 'light'],
  ] as const) {
    const page = await phone(browser, scheme);
    await page.goto(`${GUEST}/track/${past.trackingToken}/receipt?lang=${lang}`);
    const receipt = page.getByTestId('receipt');
    await expect(receipt).toBeVisible();
    await expect(receipt).toContainText('Apla Adda');
    // The total is the server's figure, as formatted.
    const shown = (await page.getByTestId('receipt-total').innerText()).replace(/[^\d.]/g, '');
    expect(Number(shown)).toBe(api.pricing.total);
    if (lang !== 'en') {
      // The bill's local line: the Hindi / Marathi name under the English one.
      await expect(receipt.locator(`[lang="${lang}"]`).first()).toHaveText('पनीर टिक्का');
      await expect(page.getByTestId('receipt-print')).toContainText(lang === 'hi' ? 'प्रिंट करें' : 'प्रिंट करा');
    }
    await expectNoA11yViolations(page);
    await shot(page, `receipt-390-${scheme}-${lang}`);
    if (lang === 'hi' && SHOTS) {
      // What the 80 mm printer gets (print media at its width).
      await page.setViewportSize({ width: 302, height: 900 });
      await page.emulateMedia({ media: 'print' });
      await shot(page, 'receipt-print-80mm-hi');
      await page.emulateMedia({ media: 'screen' });
    }
    await page.context().close();
    await pause();
  }

  // One page each on A4 and on an 80 mm roll, in Hindi (Devanagari shaped by the browser).
  const pdfPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await routeFood(pdfPage);
  await pdfPage.goto(`${GUEST}/track/${past.trackingToken}/receipt?lang=hi`);
  await expect(pdfPage.getByTestId('receipt')).toBeVisible();
  const pages = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type\s*\/Page(?!s)/g) ?? []).length;
  const a4 = await pdfPage.pdf({ format: 'A4' });
  expect(pages(a4)).toBe(1);
  const roll = await pdfPage.pdf({ width: '80mm', height: '297mm' });
  expect(pages(roll)).toBe(1);
  // The toolbar never prints.
  await pdfPage.emulateMedia({ media: 'print' });
  await expect(pdfPage.getByTestId('receipt-print')).toBeHidden();
  await pdfPage.close();
});

test('another guest’s receipt or order is never reachable: the token is required', async ({ browser, request }) => {
  const bad = await request.get(`${GUEST}/api/v1/public/order/track/${randomUUID()}/receipt`, { headers: { origin: GUEST } });
  expect(bad.status()).toBe(404);
  const none = await request.get(`${GUEST}/api/v1/public/order/track//receipt`, { headers: { origin: GUEST } });
  expect(none.status()).toBe(404);
  const body = await bad.text();
  expect(body).not.toContain('Apla');

  const page = await phone(browser);
  await page.goto(`${GUEST}/track/${randomUUID()}/receipt`);
  await expect(page.getByText('We couldn’t find this order').or(page.getByRole('heading', { level: 2 }))).toBeVisible();
  await expect(page.getByTestId('receipt')).toHaveCount(0);
  await pause();

  // Another signed-in guest sees none of the first guest's orders, tokens or receipts.
  other = await signInGuest(page, GUEST, 'Ravi Kumar');
  const theirs = await page.request.get(`${GUEST}/api/v1/customer-auth/me/orders`, { headers: { origin: GUEST } });
  const text = await theirs.text();
  expect(text).not.toContain(past.trackingToken);
  expect(text).not.toContain(past.orderId);
  // Reordering someone else's order is refused.
  const steal = await page.request.post(`${GUEST}/api/v1/customer-auth/me/orders/${past.orderId}/reorder`, {
    headers: { origin: GUEST },
  });
  expect(steal.status()).toBe(404);
  await page.context().close();
});

test('single origin: the receipt and the full-page cart at their app paths', async ({ browser }) => {
  test.skip(!account, 'needs the signed-in guest');
  const page = await phone(browser);
  await page.goto(`${SINGLE}/order/track/${past.trackingToken}/receipt`);
  await expect(page.getByTestId('receipt')).toContainText('Apla Adda');
  await expect(page.getByRole('link', { name: 'Back to order' })).toHaveAttribute(
    'href',
    `/order/track/${past.trackingToken}`,
  );
  await pause();
  await page.goto(`${SINGLE}/order-online/${apla.slug}/order`);
  await page.getByRole('button', { name: /Add Cafe latte/ }).first().click();
  await expect(page.getByTestId('cart-pill')).toHaveAttribute('href', `/order-online/${apla.slug}/cart`);
  await page.getByTestId('cart-pill').click();
  await expect(page).toHaveURL(`${SINGLE}/order-online/${apla.slug}/cart`);
  await expect(page.getByRole('main').getByText('Cafe latte')).toBeVisible();
  await page.context().close();
});

test('design shots: 1280 px, and the account orders and tracker in hi / mr', async ({ browser }) => {
  test.skip(!SHOTS || !account || !authState, 'shots only (CX4_SHOTS_DIR)');
  for (const scheme of ['light', 'dark'] as const) {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      colorScheme: scheme,
      locale: 'en-IN',
      reducedMotion: 'reduce',
      storageState: authState!,
    });
    const page = await context.newPage();
    await routeFood(page);
    await page.goto(`${GUEST}/account/orders?status=completed`);
    await expect(page.getByTestId('orders-past')).toBeVisible();
    await shot(page, `orders-filter-1280-${scheme}-en`);
    await pause();
    await page.goto(`${GUEST}/track/${refunded.trackingToken}`);
    await expect(page.getByTestId('tracker-refund')).toBeVisible();
    await shot(page, `tracker-refund-1280-${scheme}-en`);
    await pause();
    await page.goto(`${GUEST}/track/${past.trackingToken}/receipt`);
    await expect(page.getByTestId('receipt')).toBeVisible();
    await shot(page, `receipt-1280-${scheme}-en`);
    await context.close();
    await pause();
  }
  for (const lang of ['hi', 'mr'] as const) {
    const page = await signedInPhone(browser);
    await page.goto(`${GUEST}/track/${refunded.trackingToken}?lang=${lang}`);
    await expect(page.getByTestId('tracker-refund')).toBeVisible();
    await shot(page, `tracker-refund-390-light-${lang}`);
    await pause();
    await page.goto(`${GUEST}/${apla.slug}/order?lang=${lang}`);
    await expect(page.getByTestId('order-again-row')).toBeVisible();
    await shot(page, `order-again-row-390-light-${lang}`);
    await page.context().close();
    await pause();
  }
});
