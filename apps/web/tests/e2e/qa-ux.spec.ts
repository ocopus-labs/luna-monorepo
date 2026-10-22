import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import pg from 'pg';
import { member, apiSession, owner, setFeature, type Call, type Owner } from './catalog-fixtures';
import { enableKitchen, restaurantOwner, upgradeToPro } from './orders-fixtures';
import { registerForGst } from './gst-fixtures';
import { seedPosMenu, seedTables, type PosMenuSeed } from './pos-fixtures';
import { API_URL, BASE_URL, passConsent, settle, signIn } from './support';

/**
 * QA fix PR 4 (2026-10-20 role-play audit, tmp-inv/qa-audit/REPORT.md):
 * screens and UX, in the browser against the real API on pos_test.
 *
 *   P1-8  a cafe till starts on Takeaway, Charge works with no table, and the
 *         type picked on a till sticks between sales; the business default
 *   P2-1  split bill on one order: equal parts and by item, a receipt per
 *         share, totals and each tax head adding up, one invoice
 *   P2-2  hold a sale and recall it on the counter till
 *   P2-9  800 × 1280 (the tablet): the app rail folds to icons, nothing is
 *         clipped on POS, Orders, KDS, Tables, Settings
 *         staff Reviews page loads; Appointments is not reachable
 *         guest host: an unknown slug (`/login`) answers 404
 *   P3-1  void reasons listed in the error; P3-7 bulk tables never clash;
 *   P3-8  the KDS doesn't ask for sound again on a device that turned it on
 *
 * Screenshots go to QA4_SHOTS when it is set (800 × 1280 and 1280 × 800).
 */

const SHOTS = process.env.QA4_SHOTS ?? '';
const GUEST = process.env.E2E_GUEST_ORIGIN ?? '';
const key = () => `qa4-${crypto.randomUUID()}`;

test.describe.configure({ mode: 'serial' });

let cafe: Owner;
let cafeMenu: PosMenuSeed;
let rest: Owner;
let restItems: { paneer: string; naan: string; chai: string };
let restTables: Record<string, string>;
let staffCall: Call;

const biz = (o: Owner) => `/api/v1/business/${o.business.id}`;

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.waitForTimeout(400); // panels fade in
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}

const sessions = new Map<string, Awaited<ReturnType<BrowserContext['cookies']>>>();
async function signedIn(page: Page, email: string) {
  const saved = sessions.get(email);
  if (saved) {
    await page.context().addCookies(saved);
    return;
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await signIn(page, email);
      break;
    } catch (error) {
      if (attempt >= 4) throw error;
      await page.waitForTimeout(15_000);
    }
  }
  await passConsent(page);
  sessions.set(email, await page.context().cookies());
}

async function context(browser: Browser, width: number, height: number) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    hasTouch: width < 1024,
    reducedMotion: 'reduce',
  });
  await ctx.addInitScript(() => {
    window.print = () => {};
  });
  return ctx;
}

const ticket = (page: Page) => page.getByRole('complementary', { name: 'Order' });
const payment = (page: Page) => page.getByRole('region', { name: 'Take payment' });
const tile = (page: Page, name: string) =>
  page.locator('[data-tile-button]').filter({ hasText: name }).filter({ visible: true }).first();

async function openTill(page: Page, o: Owner) {
  await page.goto(`${o.business.base}/pos`);
  await page.waitForLoadState('networkidle');
  await settle(page);
  await expect(page.getByRole('searchbox', { name: 'Search the menu' })).toBeVisible();
}

async function payByCard(page: Page) {
  await payment(page).getByRole('radio', { name: 'Card' }).click();
  await payment(page).getByLabel('Card slip reference').fill('4242');
  await payment(page)
    .getByRole('button', { name: /^Record/ })
    .click();
}

async function addMenuItem(o: Owner, categoryId: string, name: string, price: number) {
  const r = await o.call<{ item?: { id: string }; id?: string }>('POST', `${biz(o)}/menu/items`, {
    name,
    price,
    categoryId,
    customTaxRate: 5,
  });
  return r.item?.id ?? (r.id as string);
}

test.beforeAll(async () => {
  test.setTimeout(600_000);
  // A cafe with tables: dine-in is on offer, but a cafe starts on takeaway.
  cafe = await owner('qa4-cafe', 'QA4 Bean Counter');
  cafeMenu = await seedPosMenu(cafe);
  await seedTables(cafe);

  // A GST restaurant with a 10 % service charge, the KDS and tables.
  rest = await restaurantOwner('qa4-rest', 'QA4 Spice Table');
  await upgradeToPro(rest);
  await setFeature(rest, 'tables', true);
  await enableKitchen(rest);
  await registerForGst(rest, 10);
  const cat = await rest.call<{ category?: { id: string }; id?: string }>(
    'POST',
    `${biz(rest)}/menu/categories`,
    { name: 'Mains', requiresKitchen: false },
  );
  const mains = cat.category?.id ?? (cat.id as string);
  restItems = {
    paneer: await addMenuItem(rest, mains, 'Paneer Tikka', 285),
    naan: await addMenuItem(rest, mains, 'Butter Naan', 65),
    chai: await addMenuItem(rest, mains, 'Masala Chai', 49),
  };
  restTables = {};
  for (const n of ['S1', 'S2', 'S3']) {
    const r = await rest.call<{ table?: { id: string }; id?: string }>(
      'POST',
      `${biz(rest)}/tables`,
      {
        tableNumber: n,
        displayName: `Table ${n}`,
        capacity: 4,
        position: { x: 0, y: 0, section: 'Inside' },
      },
    );
    restTables[n] = r.table?.id ?? (r.id as string);
  }
  const staff = await member(rest, 'qa4-staff', 'staff');
  staffCall = await apiSession(staff.email);
});

// ── P1-8 ────────────────────────────────────────────────────────────────

test('P1-8: a cafe till starts on Takeaway, charges with no table, and keeps the type picked on it', async ({
  browser,
}) => {
  const ctx = await context(browser, 800, 1280);
  const page = await ctx.newPage();
  await signedIn(page, cafe.email);
  await openTill(page, cafe);
  const type = ticket(page).getByRole('button', { name: /^Order type/ });
  await expect(type).toContainText('Takeaway');
  await shot(page, 'p1-8-cafe-till-800');

  // Charge is on for takeaway with no table.
  await tile(page, 'Masala chai').click();
  const charge = ticket(page).getByRole('button', { name: /^Charge/ });
  await expect(charge).toBeEnabled();
  await charge.click();
  await payByCard(page);
  await page
    .getByRole('region', { name: 'Paid' })
    .getByRole('button', { name: /^New order/ })
    .click();
  // The next sale starts on Takeaway again (it used to reset to Dine-in).
  await expect(type).toContainText('Takeaway');

  // Picking Dine-in on this till sticks across sales and reloads.
  await type.click();
  await page.getByRole('menuitem', { name: 'Dine-in' }).click();
  await expect(type).toContainText('Dine-in');
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(ticket(page).getByRole('button', { name: /^Order type/ })).toContainText('Dine-in');
  await ctx.close();

  // Another device starts on the business default; the owner can set it.
  await cafe.call('PATCH', `${biz(cafe)}/settings`, { defaultOrderType: 'dine_in' });
  const other = await context(browser, 1280, 800);
  const p2 = await other.newPage();
  await signedIn(p2, cafe.email);
  await openTill(p2, cafe);
  await expect(ticket(p2).getByRole('button', { name: /^Order type/ })).toContainText('Dine-in');
  await cafe.call('PATCH', `${biz(cafe)}/settings`, { defaultOrderType: null });
  await other.close();
});

// ── P2-2 ────────────────────────────────────────────────────────────────

test('P2-2: hold a sale, serve the next guest, recall the held one', async ({ browser }) => {
  const ctx = await context(browser, 1280, 800);
  const page = await ctx.newPage();
  await signedIn(page, cafe.email);
  await openTill(page, cafe);
  await tile(page, 'Lime soda').click();
  await tile(page, 'Lime soda').click();
  await expect(ticket(page).getByRole('list', { name: 'Items on the order' })).toContainText(
    'Lime soda',
  );

  await ticket(page).getByRole('button', { name: 'Order options' }).click();
  await page.getByRole('menuitem', { name: 'Hold sale' }).click();
  await expect(ticket(page).getByRole('list', { name: 'Items on the order' })).toBeHidden();
  const held = ticket(page).locator('[data-held-button]');
  await expect(held).toContainText('1');

  // The next guest's sale is taken and paid meanwhile.
  await tile(page, 'Masala chai').click();
  await ticket(page)
    .getByRole('button', { name: /^Charge/ })
    .click();
  await payByCard(page);
  await page
    .getByRole('region', { name: 'Paid' })
    .getByRole('button', { name: /^New order/ })
    .click();

  await held.click();
  const panel = page.locator('[data-held-panel]');
  await expect(panel.locator('[data-held-sale]')).toHaveCount(1);
  await shot(page, 'p2-2-held-1280');
  await panel.getByRole('button', { name: 'Recall' }).click();
  const lines = ticket(page).getByRole('list', { name: 'Items on the order' });
  await expect(lines).toContainText('Lime soda');
  await expect(ticket(page).locator('[data-held-button]')).toBeHidden();
  await ctx.close();
});

// ── P2-1 ────────────────────────────────────────────────────────────────

type ApiOrder = {
  id: string;
  paymentStatus: string;
  invoiceNumber: string | null;
  balanceDue: string | number;
  pricing: {
    total: number;
    serviceCharge: number;
    taxBreakdown?: { componentTotals: Record<string, number> };
  };
};

async function tableOrder(table: string): Promise<ApiOrder> {
  const r = await rest.call<{ order: { id: string } }>('POST', `${biz(rest)}/orders`, {
    orderType: 'dine_in',
    tableId: restTables[table],
    idempotencyKey: key(),
    items: [
      { menuItemId: restItems.paneer, name: 'Paneer Tikka', quantity: 1, basePrice: 285 },
      { menuItemId: restItems.naan, name: 'Butter Naan', quantity: 3, basePrice: 65 },
      { menuItemId: restItems.chai, name: 'Masala Chai', quantity: 2, basePrice: 49 },
    ],
  });
  return orderOf(r.order.id);
}
async function orderOf(id: string): Promise<ApiOrder> {
  const r = await rest.call<{ order?: ApiOrder } & ApiOrder>('GET', `${biz(rest)}/orders/${id}`);
  return r.order ?? r;
}
type ReceiptPayment = {
  amount: number;
  split?: { part: number; total: number; taxLines: { name: string; amount: number }[] };
};
async function receiptOf(id: string) {
  const r = await rest.call<{
    receipt: { payments: ReceiptPayment[]; pricing: { total: number } };
  }>('GET', `${biz(rest)}/orders/${id}/receipt`);
  return r.receipt;
}
const r2 = (n: number) => Math.round(n * 100) / 100;

async function payOpenOrder(page: Page) {
  const rail = page.getByRole('button', { name: 'Open orders' }).first();
  if (await rail.isVisible()) {
    await rail.click();
  } else {
    // Portrait tablet: the till's destinations are in its menu sheet.
    await page.getByRole('button', { name: 'Open menu' }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /Open orders/ })
      .first()
      .click();
  }
  await page
    .getByRole('region', { name: 'Open orders' })
    .getByRole('button', { name: 'Pay' })
    .first()
    .click();
  await expect(payment(page)).toBeVisible();
}

function expectSharesAddUp(order: ApiOrder, payments: ReceiptPayment[]) {
  expect(payments.every((p) => !!p.split)).toBe(true);
  expect(r2(payments.reduce((s, p) => s + p.amount, 0))).toBe(order.pricing.total);
  for (const [head, amount] of Object.entries(order.pricing.taxBreakdown?.componentTotals ?? {})) {
    const paid = r2(
      payments.reduce(
        (s, p) => s + (p.split!.taxLines.find((t) => t.name === head)?.amount ?? 0),
        0,
      ),
    );
    expect(paid, head).toBe(r2(amount));
  }
}

test('P2-1: split one table bill in equal parts: three payments, a receipt each, one invoice', async ({
  browser,
}) => {
  const order = await tableOrder('S1');
  expect(order.pricing.serviceCharge).toBeGreaterThan(0);
  const ctx = await context(browser, 1280, 800);
  const page = await ctx.newPage();
  await signedIn(page, rest.email);
  await openTill(page, rest);
  await payOpenOrder(page);
  await payment(page).locator('[data-split-toggle]').click();
  const section = payment(page).locator('[data-split-bill]');
  await section.getByRole('button', { name: 'One more parts' }).click();
  await expect(section.locator('[data-split-share-summary]')).toContainText('Share 1 of 3');
  await expect(section.locator('[data-split-share-summary]')).toContainText('CGST');
  await expect(section.locator('[data-split-share-summary]')).toContainText('SGST');
  await shot(page, 'p2-1-split-equal-1280');
  for (let part = 1; part <= 3; part++) {
    await expect(section.locator('[data-split-share-summary]')).toContainText(`Share ${part} of 3`);
    await payByCard(page);
    if (part < 3) {
      await expect(payment(page).locator('[data-split-receipts] [data-split-share]')).toHaveCount(
        part,
      );
    }
  }
  const paid = page.getByRole('region', { name: 'Paid' });
  await expect(paid.locator('[data-split-share]')).toHaveCount(3);
  await shot(page, 'p2-1-split-equal-paid-1280');
  // Each share prints its own receipt (the browser print is stubbed).
  await paid.getByRole('button', { name: /Print the receipt for Share 2 of 3/ }).click();

  const after = await orderOf(order.id);
  expect(after.paymentStatus).toBe('paid');
  expect(Number(after.balanceDue)).toBe(0);
  expect(after.invoiceNumber).toBeTruthy();
  expect(after.pricing.total).toBe(order.pricing.total);
  const receipt = await receiptOf(order.id);
  expect(receipt.payments).toHaveLength(3);
  expectSharesAddUp(order, receipt.payments);
  await ctx.close();
});

test('P2-1: split by item: each guest pays their own lines with their share of service and GST', async ({
  browser,
}) => {
  const order = await tableOrder('S2');
  const ctx = await context(browser, 800, 1280);
  const page = await ctx.newPage();
  await signedIn(page, rest.email);
  await openTill(page, rest);
  await payOpenOrder(page);
  await payment(page).locator('[data-split-toggle]').click();
  const section = payment(page).locator('[data-split-bill]');
  await section.getByRole('radio', { name: 'By item' }).click();
  // Guest 1: the paneer and one naan.
  await section.getByRole('button', { name: 'One more Paneer Tikka' }).click();
  await section.getByRole('button', { name: 'One more Butter Naan' }).click();
  await expect(section.locator('[data-split-share-summary]')).toContainText('Guest 1');
  await shot(page, 'p2-1-split-items-800');
  await payByCard(page);
  // Guest 2: the rest completes the bill.
  await expect(section.getByText('2 of 3 left')).toBeVisible();
  await section.getByRole('button', { name: 'One more Butter Naan' }).click();
  await section.getByRole('button', { name: 'One more Butter Naan' }).click();
  await section.getByRole('button', { name: 'One more Masala Chai' }).click();
  await section.getByRole('button', { name: 'One more Masala Chai' }).click();
  await expect(section.locator('[data-split-share-summary]')).toContainText('Guest 2');
  await payByCard(page);
  await expect(
    page.getByRole('region', { name: 'Paid' }).locator('[data-split-share]'),
  ).toHaveCount(2);

  const after = await orderOf(order.id);
  expect(after.paymentStatus).toBe('paid');
  const receipt = await receiptOf(order.id);
  expectSharesAddUp(order, receipt.payments);
  // The server refuses a split amount that isn't the share.
  const fresh = await tableOrder('S3');
  const res = await fetch(`${API_URL}${biz(rest)}/payments/split/preview`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL },
    body: JSON.stringify({ orderId: fresh.id }),
  });
  expect(res.status).toBe(401);
  await expect(
    rest.call('POST', `${biz(rest)}/payments`, {
      orderId: fresh.id,
      amount: 10,
      method: 'card',
      transactionReference: '1',
      idempotencyKey: key(),
      split: { mode: 'equal', parts: 2 },
    }),
  ).rejects.toThrow(/SPLIT_BALANCE_MISMATCH/);
  await ctx.close();
});

// ── P2-9 ────────────────────────────────────────────────────────────────

test('P2-9: at 800 × 1280 the rail folds to icons and nothing is clipped on the main screens', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  for (const [w, h, tag] of [
    [800, 1280, '800'],
    [1280, 800, '1280'],
  ] as const) {
    const ctx = await context(browser, w, h);
    const page = await ctx.newPage();
    await signedIn(page, rest.email);
    for (const [path, name] of [
      ['/pos', 'pos'],
      ['/orders', 'orders'],
      ['/kitchen-display/orders', 'kds'],
      ['/tables', 'tables'],
      ['/settings', 'settings'],
      ['/reviews', 'reviews'],
    ] as const) {
      await page.goto(`${rest.business.base}${path}`);
      await page.waitForLoadState('networkidle');
      await settle(page);
      await shot(page, `p2-9-${name}-${tag}`);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${name} @${tag}`).toBeLessThanOrEqual(0);
      const rail = page.locator('aside[data-rail]').filter({ visible: true });
      if (w === 800 && (await rail.count()) > 0) {
        const box = await rail.first().boundingBox();
        expect(box!.width, `${name} rail @800`).toBeLessThanOrEqual(80);
      }
      if (name === 'orders') {
        // Every tab and the page's actions are inside the screen.
        for (const link of await page.getByRole('navigation').last().getByRole('link').all()) {
          const box = await link.boundingBox();
          if (box) expect(box.x + box.width, `orders tab @${tag}`).toBeLessThanOrEqual(w);
        }
      }
    }
    await ctx.close();
  }
});

// ── Reviews and Appointments ────────────────────────────────────────────

test('Reviews: the staff page lists visit feedback; Appointments is not reachable', async ({
  browser,
}) => {
  // Two finished visits with guest feedback (as the tracker writes it).
  const a = await tableOrder('S3');
  const db = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  await db.connect();
  try {
    // CX8 moved tracker feedback to business_reviews (the old JSON is backfilled there).
    await db.query(
      `insert into business_reviews (id, restaurant_id, order_id, rating, text, visibility, source, updated_at)
       values (gen_random_uuid()::text, $1, $2, 5, 'Best naan in town', 'private', 'tracker', now())
       on conflict (order_id) do nothing`,
      [rest.business.id, a.id],
    );
  } finally {
    await db.end();
  }
  const ctx = await context(browser, 1280, 800);
  const page = await ctx.newPage();
  await signedIn(page, rest.email);
  await page.goto(`${rest.business.base}/dashboard`);
  await page.waitForLoadState('networkidle');
  const nav = page.locator('aside[data-rail]');
  await expect(nav.getByRole('link', { name: 'Reviews' })).toBeVisible();
  await expect(nav.getByRole('link', { name: /Appointments/ })).toHaveCount(0);
  await nav.getByRole('link', { name: 'Reviews' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Reviews' })).toBeVisible();
  await expect(page.locator('[data-review-row]').first()).toContainText('Best naan in town');
  await expect(page.locator('[data-reviews-average]')).toContainText('5.0');
  await shot(page, 'reviews-feedback-1280');
  // CX9: the star filter is one of the page's filters, kept in the URL.
  await page.goto(`${rest.business.base}/reviews?stars=1`);
  await expect(page.getByText('Nothing matches these filters.')).toBeVisible();
  await page.getByRole('link', { name: 'Dishes' }).click();
  await expect(page.getByText('No dish reviews yet')).toBeVisible();
  // A typed Appointments URL is the tenant's not-found page, not a crash.
  await page.goto(`${rest.business.base}/appointments`);
  await expect(page.getByText(/doesn.t exist/i).first()).toBeVisible();
  await ctx.close();
  // STAFF get no reviews (the API says so too).
  await expect(staffCall('GET', `${biz(rest)}/reviews/visits`)).rejects.toThrow(/403/);
});

// ── Guest host ──────────────────────────────────────────────────────────

test('guest host: an unknown slug answers 404, a real one 200', async () => {
  test.skip(!GUEST, 'needs E2E_GUEST_ORIGIN');
  for (const path of ['/login', '/admin', '/no-such-place-qa4']) {
    const res = await fetch(`${GUEST}${path}`, { redirect: 'manual' });
    expect(res.status, path).toBe(404);
  }
  // A real restaurant's page is a page (200), whatever state it is in.
  const real = await fetch(`${GUEST}/${rest.business.slug}`, { redirect: 'manual' });
  expect(real.status).toBe(200);
  const app = await fetch(`${BASE_URL}/order-online/no-such-place-qa4`, { redirect: 'manual' });
  expect(app.status).toBe(404);
});

// ── P3 ──────────────────────────────────────────────────────────────────

test('P3-1, P3-7: the void error lists the reasons; bulk tables never clash', async () => {
  const o = await tableOrder('S1').catch(async () => tableOrder('S2'));
  const full = await rest.call<{ order?: { items: { id: string }[] }; items?: { id: string }[] }>(
    'GET',
    `${biz(rest)}/orders/${o.id}`,
  );
  const itemId = (full.order ?? full).items![0]!.id;
  await expect(
    rest.call('PATCH', `${biz(rest)}/orders/${o.id}/items/${itemId}/cancel`, { reason: 'nope' }),
  ).rejects.toThrow(/customer_changed_mind/);

  // S1–S3 exist; a bulk add continues after the highest T<n> without a clash.
  await rest.call('POST', `${biz(rest)}/tables`, {
    tableNumber: 'T5',
    displayName: 'T5',
    capacity: 2,
    position: { x: 0, y: 0, section: 'Inside' },
  });
  const created = await rest.call<
    { tables?: { tableNumber: string }[] } | { tableNumber: string }[]
  >('POST', `${biz(rest)}/tables/bulk`, { count: 2 });
  const list = Array.isArray(created) ? created : (created.tables ?? []);
  expect(list.map((t) => t.tableNumber)).toEqual(['T6', 'T7']);
});

test('P3-8: the KDS does not ask for sound again on a device that turned it on', async ({
  browser,
}) => {
  const ctx = await context(browser, 1280, 800);
  const page = await ctx.newPage();
  await signedIn(page, rest.email);
  await page.goto(`${rest.business.base}/kitchen-display/orders`);
  await page.waitForLoadState('networkidle');
  const blocked = page.getByRole('button', { name: /Sound is blocked|Turn on sound/ });
  await expect(blocked.first()).toBeVisible();
  // Turning it on (any tap unlocks the audio) is remembered on this device.
  await page.mouse.click(5, 5);
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('device:kds-sound-on')))
    .not.toBeNull();
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('Sound is blocked')).toHaveCount(0);
  await ctx.close();
});
