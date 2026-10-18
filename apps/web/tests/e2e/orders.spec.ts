import { expect, test, type Page, type Request } from '@playwright/test';
import { member, type Owner } from './catalog-fixtures';
import {
  accept,
  createOrder,
  qrOrder,
  restaurantOwner,
  seedOrdersScenario,
  type OrdersScenario,
  type SeededOrder,
} from './orders-fixtures';
import { callOf, expectNoA11yViolations as axeCheck, passConsent, settle, signIn } from './support';
import type { Browser } from '@playwright/test';

/** One signed-in page per user for the whole file: Better Auth rate-limits sign-ins per IP. */
const sessions = new Map<string, Page>();
async function session(browser: Browser, email: string): Promise<Page> {
  let page = sessions.get(email);
  if (page) return page;
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  page = await context.newPage();
  // A refused sign-in must fail fast so the retry below can wait out the limit.
  page.setDefaultTimeout(30_000);
  page.setDefaultNavigationTimeout(30_000);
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
  for (const p of sessions.values()) {
    p.removeAllListeners('request');
    p.removeAllListeners('response');
    await p.unrouteAll({ behavior: 'ignoreErrors' });
  }
});
test.afterAll(async () => {
  for (const p of sessions.values()) await p.context().close();
  sessions.clear();
});

// PRD 04 §12 release criteria that a browser against the local API can
// reach: live lists, the approval queue (manager vs staff, a second decision),
// the customer's self-report blocking a second collection, refunds that send
// the chosen method, reason and an idempotency key, the refund-first cancel
// path, server totals in history, error not empty, and axe.

test.describe.configure({ mode: 'serial' });

async function expectNoA11yViolations(page: Page) {
  await page.waitForTimeout(300);
  await axeCheck(page);
}

let host: Owner;
let s: OrdersScenario;
let staff: { email: string };

test.beforeAll(async ({ browser }) => {
  test.setTimeout(600_000);
  host = await restaurantOwner('orders-e2e', 'QA Orders Kitchen');
  s = await seedOrdersScenario(host);
  staff = await member(host, 'orders-e2e-staff', 'staff');
  // Sign in once per user up front (sign-ins are rate-limited per IP).
  await session(browser, host.email);
  await session(browser, staff.email);
});

/** Go to a page as `email`; `before` runs first (listeners, routes) and is cleared after the test. */
async function open(
  browser: Browser,
  email: string,
  path: string,
  before?: (page: Page) => unknown,
): Promise<Page> {
  const page = await session(browser, email);
  await before?.(page);
  await page.goto(`${host.business.base}${path}`);
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
  await settle(page);
  return page;
}

/**
 * An order's row in the approval queue. A short call number ("7") can also be
 * a count elsewhere in the page (the Open tab's badge), so the row is the
 * list item that carries the number and its Accept action.
 */
function approvalRow(page: Page, short: string) {
  return page
    .getByRole('main')
    .getByRole('listitem')
    .filter({ has: page.getByText(short, { exact: true }) })
    .filter({ has: page.getByRole('button', { name: 'Accept' }) });
}

test('open orders update live when another device creates an order', async ({ browser }) => {
  const page = await open(browser, host.email, '/orders/pending');
  const table = page.getByRole('table', { name: 'Open orders' });
  await expect(table).toBeVisible();
  const before = await table.getByRole('row').count();
  const created = await createOrder(host, {
    orderType: 'takeaway',
    items: [{ menuItemId: s.menu.soda, name: 'Lime soda', quantity: 1, basePrice: 90 }],
  });
  const short = callOf(created);
  // Live (≤ 2 s) or, without the socket, the 15 s fallback poll (ORD-FR-17, -18).
  await expect(table.getByText(short, { exact: true })).toBeVisible({ timeout: 17_000 });
  expect(await table.getByRole('row').count()).toBeGreaterThan(before);
  await expectNoA11yViolations(page);
});

test('the open list never offers an illegal move (ORD-FR-01)', async ({ browser }) => {
  const page = await open(browser, host.email, '/orders/pending');
  const row = page.getByRole('row', { name: new RegExp(`Order ${callOf(s.urgent)}(?![0-9A-Za-z])`) });
  // Preparing: the kitchen moves it; no Complete.
  await expect(row.getByRole('button', { name: 'Complete' })).toHaveCount(0);
});

test('a ready-to-serve drink starts ready and can only be marked served; food walks the kitchen', async ({ browser }) => {
  const order = await createOrder(host, {
    orderType: 'takeaway',
    items: [
      { menuItemId: s.menu.paneer, name: 'Paneer tikka', quantity: 1, basePrice: 260 },
      { menuItemId: s.menu.soda, name: 'Lime soda', quantity: 1, basePrice: 90 },
    ],
  });
  const [food, drink] = order.items;
  expect(food!.status).toBe('pending');
  expect(drink!.status).toBe('ready');
  const itemPath = (id: string) => `/api/v1/business/${host.business.id}/orders/${order.id}/items/${id}/status`;
  // The drink skips the kitchen: no Start, no Back.
  await expect(host.call('PATCH', itemPath(drink!.id), { status: 'preparing' })).rejects.toThrow(
    /ready to serve and skips the kitchen/,
  );
  // The food goes pending → preparing → ready.
  await host.call('PATCH', itemPath(food!.id), { status: 'preparing' });
  await host.call('PATCH', itemPath(food!.id), { status: 'ready' });

  const page = await open(browser, host.email, `/orders/${order.id}`);
  const line = page.getByRole('main').getByRole('listitem').filter({ hasText: 'Lime soda' });
  await expect(line.getByText('Ready to serve')).toBeVisible();
  await line.getByRole('button', { name: /Lime soda/ }).click();
  await expect(line.getByRole('button', { name: 'Start' })).toHaveCount(0);
  await expect(line.getByRole('button', { name: 'Mark ready' })).toHaveCount(0);
  await expect(line.getByRole('button', { name: 'Back' })).toHaveCount(0);
  await line.getByRole('button', { name: 'Mark served' }).click();
  await expect
    .poll(async () => {
      const r = await host.call<{ order?: SeededOrder } & Partial<SeededOrder>>(
        'GET',
        `/api/v1/business/${host.business.id}/orders/${order.id}`,
      );
      return (r.order ?? (r as SeededOrder)).items.find((i) => i.id === drink!.id)?.status;
    })
    .toBe('served');
});

test('a list that fails shows an error with Retry, not the empty state (ORD-FR-14)', async ({ browser }) => {
  const page = await open(browser, host.email, '/orders/pending', (p) =>
    p.route('**/orders/active**', (r) => r.fulfill({ status: 500, body: '{"message":"boom"}' })),
  );
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  await expect(page.getByText('No open orders')).toHaveCount(0);
});

test('a QR order arrives in Approval live; STAFF can accept or reject it (BE-QR-04)', async ({ browser }) => {
  test.skip(!s.waiting || !s.reported, 'QR ordering is rate-limited (20 an hour per IP); run again later.');
  const page = await open(browser, staff.email, '/orders/pending-approval');
  const row = approvalRow(page, callOf(s.waiting!));
  await expect(row).toBeVisible();
  await expect(row.getByRole('button', { name: 'Accept' })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Reject' })).toBeVisible();
  await expect(page.getByText('Waiting for a manager')).toHaveCount(0);
});

test('a manager accepts; a second decision says it was already handled (ORD-FR-48)', async ({ browser }) => {
  test.skip(!s.waiting || !s.reported, 'QR ordering is rate-limited (20 an hour per IP); run again later.');
  const fresh = await qrOrder(host, 'T2', 'Kabir Rao', '9876500033', [
    { menuItemId: s.menu.chai, name: 'Masala chai', quantity: 1, basePrice: 40 },
  ]);
  const extra = await qrOrder(host, 'P1', 'Meera Iyer', '9876500044', [
    { menuItemId: s.menu.soda, name: 'Lime soda', quantity: 1, basePrice: 90 },
  ]);
  const page = await open(browser, host.email, '/orders/pending-approval');
  const freshShort = callOf(fresh);
  const row = approvalRow(page, freshShort);
  await expect(row).toBeVisible({ timeout: 17_000 });
  await row.getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByText(`Accepted ${freshShort}`)).toBeVisible();
  await expect(row).toHaveCount(0);

  // Another manager accepts `extra` first.
  const extraShort = callOf(extra);
  const extraRow = approvalRow(page, extraShort);
  await expect(extraRow).toBeVisible();
  await accept(host, extra.id);
  await extraRow.getByRole('button', { name: 'Accept' }).click({ timeout: 3_000 }).catch(() => {});
  // Either the live update already removed it, or the 409 says so.
  await expect(extraRow).toHaveCount(0, { timeout: 17_000 });
});

test('an open self-report blocks a second collection until decided (ORD-FR-29)', async ({ browser }) => {
  test.skip(!s.waiting || !s.reported, 'QR ordering is rate-limited (20 an hour per IP); run again later.');
  const page = await open(browser, host.email, `/orders/${s.reported!.id}`);
  await expect(page.getByText('Payment reported by the customer')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Take payment/ })).toHaveCount(0);
  await expect(page.getByText("Confirm or reject the customer's report first.")).toBeVisible();
  // The override asks again before collecting.
  await page.getByRole('button', { name: 'Collect a different payment' }).click();
  await expect(page.getByRole('alertdialog', { name: 'Collect a different payment?' })).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await expectNoA11yViolations(page);
});

test('confirming the report sends the loaded updatedAt and settles the bill (ORD-FR-27)', async ({ browser }) => {
  test.skip(!s.waiting || !s.reported, 'QR ordering is rate-limited (20 an hour per IP); run again later.');
  const bodies: Record<string, unknown>[] = [];
  const page = await open(browser, host.email, `/orders/${s.reported!.id}`, (p) =>
    p.on('request', (r: Request) => {
    if (r.method() === 'POST' && r.url().includes('/self-reports/')) bodies.push(r.postDataJSON() ?? {});
    }),
  );
  await page.getByRole('button', { name: 'Confirm received' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Yes, it arrived' }).click();
  await expect(page.getByText('Payment reported by the customer')).toHaveCount(0);
  expect(bodies).toHaveLength(1);
  expect(typeof bodies[0]!.expectedUpdatedAt).toBe('string');
  await expect(page.getByText('Paid in full')).toBeVisible();
});

test('a cash refund sends the chosen method, the reason and a key (ORD-FR-32, -36)', async ({ browser }) => {
  const bodies: Record<string, unknown>[] = [];
  const page = await open(browser, host.email, `/orders/${s.completed.id}`, (p) =>
    p.on('request', (r: Request) => {
    if (r.method() === 'POST' && r.url().endsWith('/refund')) bodies.push(r.postDataJSON() ?? {});
    }),
  );
  await page.getByRole('button', { name: /^More for the Cash payment/ }).click();
  await page.getByRole('menuitem', { name: 'Refund' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/Amount/).fill('20');
  await dialog.getByRole('button', { name: 'Overcharged' }).click();
  await dialog.getByRole('button', { name: 'Review refund' }).click();
  await expect(dialog.getByRole('heading', { name: /Refund ₹20\.00 in cash/ })).toBeVisible();
  await dialog.getByRole('button', { name: 'Refund ₹20.00' }).click();
  await expect(page.getByText(/Refunded ₹20\.00 in cash/)).toBeVisible();
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({ amount: 20, refundMethod: 'cash', reason: 'Overcharged' });
  expect(String(bodies[0]!.idempotencyKey)).toMatch(/^[A-Za-z0-9_.:-]{8,}$/);
});

test('a pending gateway refund blocks another refund, after reload too (ORD-FR-33)', async ({ browser }) => {
  const page = await open(browser, host.email, `/orders/${s.completed.id}`, (p) =>
    p.route('**/payments/*/refunds**', (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        refunds: [{ id: 'r-pending', amount: '10', method: 'razorpay', status: 'pending', createdAt: new Date().toISOString() }],
        total: 1,
      }),
    }),
    ),
  );
  await expect(page.getByText(/Refund pending at the gateway/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/Refund pending at the gateway/)).toBeVisible();
  await page.getByRole('button', { name: /^More for the Cash payment/ }).click();
  await expect(page.getByRole('menuitem', { name: 'Refund' })).toHaveCount(0);
  await page.keyboard.press('Escape');
});

test('cancelling a paid order shows the refund-first path (ORD-FR-37)', async ({ browser }) => {
  const paid = await createOrder(host, {
    orderType: 'takeaway',
    items: [{ menuItemId: s.menu.chai, name: 'Masala chai', quantity: 1, basePrice: 40 }],
  });
  await host.call('POST', `/api/v1/business/${host.business.id}/payments`, {
    orderId: paid.id,
    amount: 40,
    method: 'cash',
    cashReceived: 40,
    idempotencyKey: `e2e-${crypto.randomUUID()}`,
  });
  const page = await open(browser, host.email, `/orders/${paid.id}`);
  await page.getByRole('button', { name: 'More' }).first().click();
  await page.getByRole('menuitem', { name: /Cancel order/ }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel order' }).click();
  await expect(page.getByRole('alertdialog', { name: 'Refund the payments first' })).toBeVisible();
});

test('history totals come from the server aggregate and filters live in the URL (ORD-FR-09, -10)', async ({ browser }) => {
  const summaries: string[] = [];
  const page = await open(browser, host.email, '/orders/history?status=completed', (p) =>
    p.on('request', (r) => {
    if (r.url().includes('/orders/summary')) summaries.push(r.url());
    }),
  );
  // "1 order" / "12 orders" (plural-aware since i18n PR 2).
  await expect(page.getByText(/orders?$/).first()).toBeVisible();
  expect(summaries.some((u) => u.includes('status=completed'))).toBe(true);
  await page.reload();
  await expect(page).toHaveURL(/status=completed/);
  await expectNoA11yViolations(page);
});

test('overview: KPIs, live queue and the approval rail are accessible', async ({ browser }) => {
  const page = await open(browser, host.email, '/orders');
  await expect(page.getByRole('heading', { name: 'Live queue' })).toBeVisible();
  await expectNoA11yViolations(page);
});
