import { expect, test, type Browser, type Page } from '@playwright/test';
import { apiSession, member, type Owner } from './catalog-fixtures';
import {
  QrLimitError,
  armGatewayAttempt,
  createOrder,
  enableKitchen,
  enableQrOrdering,
  orderTotal,
  qrOrder,
  restaurantOwner,
  upgradeToPro,
} from './orders-fixtures';
import { seedPosMenu, seedTables, type PosMenuSeed } from './pos-fixtures';
import { callOf, expectNoA11yViolations, passConsent, settle, signIn } from './support';

// PRD 04 money follow-ups (fix/orders-money-followups): the server-side
// gateway guard and its audited manager clear (BE-POS-06, ORD-FR-23, -72),
// the reject → refund routing (BE-44, ORD-FR-48), plan features from the
// owner (BE-15, ORD-FR-50) and revenue only for MANAGER+ / ACCOUNTANT
// (BE-ORD-09, Q33).

test.describe.configure({ mode: 'serial' });

const sessions = new Map<string, Page>();
async function session(browser: Browser, email: string): Promise<Page> {
  let page = sessions.get(email);
  if (page) return page;
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  page = await context.newPage();
  page.setDefaultTimeout(30_000);
  for (let attempt = 0; ; attempt++) {
    try {
      await signIn(page, email);
      break;
    } catch (error) {
      if (attempt >= 8) throw error;
      await page.waitForTimeout(20_000);
    }
  }
  await passConsent(page);
  sessions.set(email, page);
  return page;
}
test.afterEach(async () => {
  for (const p of sessions.values()) await p.unrouteAll({ behavior: 'ignoreErrors' });
});
test.afterAll(async () => {
  for (const p of sessions.values()) await p.context().close();
  sessions.clear();
});

let host: Owner;
let menu: PosMenuSeed;
let pro = false;
let manager: { email: string };
let staff: { email: string };

test.beforeAll(async ({ browser }) => {
  test.setTimeout(600_000);
  host = await restaurantOwner('orders-money', 'QA Money Kitchen');
  menu = await seedPosMenu(host);
  await seedTables(host);
  pro = await upgradeToPro(host).catch(() => false);
  if (pro) await enableKitchen(host);
  await enableQrOrdering(host);
  manager = await member(host, 'orders-money-mgr', 'manager');
  staff = await member(host, 'orders-money-staff', 'staff');
  await session(browser, manager.email);
  await session(browser, staff.email);
});

async function open(browser: Browser, email: string, path: string): Promise<Page> {
  const page = await session(browser, email);
  await page.goto(`${host.business.base}${path}`);
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
  await settle(page);
  return page;
}

const chai = (q = 1) => ({ menuItemId: menu.chai, name: 'Masala chai', quantity: q, basePrice: 40 });

test('a pending card charge guards the order on every device; STAFF get no clear (ORD-FR-23, BE-POS-06)', async ({ browser }) => {
  const order = await createOrder(host, { orderType: 'takeaway', items: [chai(2)] });
  const total = await orderTotal(host, order.id);
  await armGatewayAttempt(host, order.id, total);

  const mgr = await open(browser, manager.email, `/orders/${order.id}`);
  await expect(mgr.getByText("Don't charge the customer again")).toBeVisible();
  await expect(mgr.getByRole('button', { name: /^Take payment/ })).toHaveCount(0);
  await expect(mgr.getByRole('button', { name: 'Clear payment guard' })).toBeVisible();
  await expectNoA11yViolations(mgr);

  const till = await open(browser, staff.email, `/orders/${order.id}`);
  await expect(till.getByText("Don't charge the customer again")).toBeVisible();
  await expect(till.getByRole('button', { name: 'Check again' })).toBeVisible();
  await expect(till.getByRole('button', { name: 'Clear payment guard' })).toHaveCount(0);

  // The server refuses a second payment too, whatever the client shows.
  const staffCall = await apiSession(staff.email);
  const refused = await staffCall('POST', `/api/v1/business/${host.business.id}/payments`, {
    orderId: order.id,
    amount: total,
    method: 'cash',
    cashReceived: total,
    idempotencyKey: `e2e-${crypto.randomUUID()}`,
  }).catch((e: Error) => e);
  expect(String(refused)).toMatch(/409/);
  expect(String(refused)).toMatch(/GATEWAY_ATTEMPT_PENDING/);
});

test('Check again says the charge is unconfirmed and keeps the guard', async ({ browser }) => {
  const order = await createOrder(host, { orderType: 'takeaway', items: [chai(1)] });
  await armGatewayAttempt(host, order.id, await orderTotal(host, order.id));
  const page = await open(browser, staff.email, `/orders/${order.id}`);
  await page.getByRole('button', { name: 'Check again' }).click();
  // No Stripe account locally: the server can't confirm, so the guard stays.
  await expect(page.getByRole('status').filter({ hasText: /Stripe|confirm|credentials|configured/i }).first()).toBeVisible();
  await expect(page.getByText("Don't charge the customer again")).toBeVisible();
});

test('a manager clears a stuck guard with a reason; it is audited and payment returns (ORD-FR-72)', async ({ browser }) => {
  const order = await createOrder(host, { orderType: 'takeaway', items: [chai(3)] });
  await armGatewayAttempt(host, order.id, await orderTotal(host, order.id));
  const page = await open(browser, manager.email, `/orders/${order.id}`);
  await page.getByRole('button', { name: 'Clear payment guard' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Clear the payment guard?' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Stripe');
  // The reason is required.
  await expect(dialog.getByRole('button', { name: 'Clear guard' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Not charged in Stripe' }).click();
  await dialog.getByRole('button', { name: 'Clear guard' }).click();
  await expect(page.getByText('Payment guard cleared')).toBeVisible();
  await expect(page.getByText("Don't charge the customer again")).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Take payment/ }).first()).toBeVisible();
  await expect(page.getByText(/cleared the Stripe payment guard/)).toBeVisible();
  await expect(page.getByText('Not charged in Stripe').last()).toBeVisible();
});

test('the POS payment panel shows the guard when another device started a charge', async ({ browser }) => {
  const order = await createOrder(host, { orderType: 'takeaway', items: [chai(1)] });
  const page = await open(browser, staff.email, `/orders/${order.id}?pay=1`);
  await expect(page.getByRole('region', { name: 'Take payment' })).toBeVisible();
  // Meanwhile a card charge starts on another device.
  await armGatewayAttempt(host, order.id, await orderTotal(host, order.id));
  await page.getByRole('button', { name: /^Record .* cash$/ }).click();
  const panel = page.getByRole('region', { name: 'Take payment' });
  await expect(panel.getByText("Don't charge the customer again")).toBeVisible();
  // No Pay button while the charge may have gone through (POS-FR-44).
  await expect(panel.getByRole('button', { name: /^Record/ })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Leave for now' })).toBeVisible();
});

test('rejecting a QR order whose refund is still pending says so and keeps it waiting (ORD-FR-48)', async ({ browser }) => {
  let waiting: { id: string; orderNumber: string };
  try {
    waiting = await qrOrder(host, 'T1', 'Ira Menon', '9876500055', [chai(2)]);
  } catch (error) {
    test.skip(error instanceof QrLimitError, 'QR ordering is rate-limited (20 an hour per IP); run again later.');
    throw error;
  }
  const page = await open(browser, manager.email, '/orders/pending-approval');
  await page.route(`**/orders/${waiting.id}/reject`, (r) =>
    r.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        statusCode: 503,
        code: 'GATEWAY_REFUND_PENDING',
        message: "The refund of 80 is still pending at Razorpay. The order stays waiting; reject it again in a few minutes to finish. Don't refund it another way.",
      }),
    }),
  );
  const short = callOf(waiting);
  const row = page.getByRole('main').getByRole('listitem').filter({ has: page.getByText(short, { exact: true }) });
  await row.getByRole('button', { name: 'Reject' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Reject order' }).click();
  await expect(page.getByText(`Refund for ${short} is still pending`)).toBeVisible();
  await expect(row).toBeVisible();
});

test('a manager on a Pro business opens the kitchen display: the plan is the owner\'s (BE-15)', async ({ browser }) => {
  test.skip(!pro, 'The KDS needs the Pro plan (set E2E_SUPER_ADMIN_EMAIL / _PASSWORD).');
  const mgrCall = await apiSession(manager.email);
  const r = await mgrCall<{ stations: unknown[] }>('GET', `/api/v1/business/${host.business.id}/kitchen-stations`);
  expect(Array.isArray(r.stations)).toBe(true);
  const page = await open(browser, manager.email, '/kitchen-display/orders');
  await expect(page.getByText("The kitchen display isn't on your plan")).toHaveCount(0);
});

test('a plan change seen at runtime renders the upgrade state, not "no stations" (ORD-FR-50)', async ({ browser }) => {
  test.skip(!pro, 'The KDS needs the Pro plan (set E2E_SUPER_ADMIN_EMAIL / _PASSWORD).');
  const page = await session(browser, manager.email);
  await page.route('**/kitchen-stations', (r) =>
    r.fulfill({
      status: 403,
      contentType: 'application/json',
      body: JSON.stringify({ statusCode: 403, code: 'PLAN_FEATURE_REQUIRED', message: 'The kitchen display isn\'t on this business\'s plan.', details: { feature: 'kitchenDisplay' } }),
    }),
  );
  await page.goto(`${host.business.base}/kitchen-display/orders`);
  await expect(page.getByText("The kitchen display isn't on your plan")).toBeVisible();
  await expect(page.getByRole('link', { name: 'See plans' })).toBeVisible();
});

test('STAFF get no revenue from the server; managers do (BE-ORD-09)', async ({ browser }) => {
  const base = `/api/v1/business/${host.business.id}/orders`;
  const staffCall = await apiSession(staff.email);
  const mgrCall = await apiSession(manager.email);
  const [sStats, sSummary, mStats, mSummary] = await Promise.all([
    staffCall<{ stats: Record<string, unknown> }>('GET', `${base}/stats`),
    staffCall<{ summary: Record<string, unknown> }>('GET', `${base}/summary`),
    mgrCall<{ stats: Record<string, unknown> }>('GET', `${base}/stats`),
    mgrCall<{ summary: Record<string, unknown> }>('GET', `${base}/summary`),
  ]);
  expect(sStats.stats).not.toHaveProperty('totalRevenue');
  expect(sStats.stats).not.toHaveProperty('averageOrderValue');
  expect(sSummary.summary).not.toHaveProperty('net');
  expect(sSummary.summary).not.toHaveProperty('gross');
  expect(mStats.stats).toHaveProperty('totalRevenue');
  expect(mSummary.summary).toHaveProperty('net');

  const page = await open(browser, staff.email, '/orders');
  await expect(page.getByText('Orders today')).toBeVisible();
  await expect(page.getByText(/Net revenue/)).toHaveCount(0);
});
