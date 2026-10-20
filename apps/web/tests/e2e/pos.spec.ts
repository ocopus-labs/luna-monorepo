import { expect, test, type BrowserContext, type Page, type Request } from '@playwright/test';
import { member, owner, type Owner } from './catalog-fixtures';
import { seedPosMenu, seedTables, serverOrder, type PosMenuSeed } from './pos-fixtures';
import { callOf, expectNoA11yViolations as axeCheck, passConsent, settle, signIn } from './support';

// PRD 03 §12 release criteria and the till redesign (pos-redesign-brief),
// against the real local API: axe on every till state, a keyboard-only
// sale, a clean console, the h1, no page-level overflow, money on screen
// equal to the server's figures, dine-in send-to-kitchen, later rounds,
// open orders, and the role / feature-off states.

test.describe.configure({ mode: 'serial' });

/** axe, after panel transitions settle (they fade for 100 ms with reduced motion). */
async function expectNoA11yViolations(page: Page) {
  await page.waitForTimeout(250);
  await axeCheck(page);
}

function watchConsole(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (m) => {
    const text = m.text();
    if (/Failed to load resource: the server responded with a status of (4\d\d|500)/.test(text))
      return;
    if (m.type() === 'error' || /\[svelte\]/.test(text)) problems.push(`${m.type()}: ${text}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  return problems;
}

async function expectNoOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** Every POST the till makes, by path, with its JSON body. */
function watchWrites(page: Page) {
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  page.on('request', (r: Request) => {
    if (r.method() !== 'POST') return;
    const path = new URL(r.url()).pathname;
    if (!/\/api\/v1\/business\//.test(path)) return;
    writes.push({ path: path.replace(/^.*\/business\/[^/]+/, ''), body: r.postDataJSON() ?? {} });
  });
  return writes;
}

let host: Owner;
let menu: PosMenuSeed;
let staff: { email: string };
let accountant: { email: string };
let other: Owner;
let viewing: Owner;

test.beforeAll(async () => {
  // Creating five users can wait out Better Auth's per-IP sign-up limit.
  test.setTimeout(600_000);
  host = await owner('pos-e2e', 'QA Till Cafe');
  menu = await seedPosMenu(host);
  await seedTables(host);
  // A cafe's till starts on takeaway (QA P1-8); this till seats guests, as
  // its owner chose in Settings › General.
  await host.call('PATCH', `/api/v1/business/${host.business.id}/settings`, {
    defaultOrderType: 'dine_in',
  });
  // The free plan has room for tables or a team, and two members: the till
  // with tables is the owner's; a counter cafe (no tables) has a cashier;
  // a third business has an accountant (who can't sell).
  other = await owner('pos-e2e-counter', 'QA Counter Cafe');
  await seedPosMenu(other);
  staff = await member(other, 'pos-e2e-staff', 'staff');
  viewing = await owner('pos-e2e-books', 'QA Books Cafe');
  accountant = await member(viewing, 'pos-e2e-accountant', 'accountant');
});

test.beforeEach(async ({ page }) => {
  // Receipts and KOTs print through window.print; headless has no printer.
  await page.addInitScript(() => {
    window.print = () => {};
  });
});

// Better Auth limits sign-ins per IP; sign in once per role and reuse the cookies.
const sessions = new Map<string, Awaited<ReturnType<BrowserContext['cookies']>>>();

async function signedIn(page: Page, email: string) {
  const saved = sessions.get(email);
  if (saved) {
    await page.context().addCookies(saved);
    return;
  }
  // Better Auth also limits sign-ins per IP; wait the window out.
  for (let attempt = 0; ; attempt++) {
    try {
      await Promise.race([
        signIn(page, email),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('sign-in timed out')), 20_000),
        ),
      ]);
      break;
    } catch (error) {
      if (attempt >= 4) throw error;
      await page.waitForTimeout(15_000);
    }
  }
  await passConsent(page);
  sessions.set(email, await page.context().cookies());
}

async function openTill(page: Page, at: Owner = host) {
  await page.goto(`${at.business.base}/pos`);
  await page.waitForLoadState('networkidle');
  await settle(page);
  await expect(page.getByRole('searchbox', { name: 'Search the menu' })).toBeVisible();
  // Start every test from an empty order.
  const order = ticket(page);
  if (await order.getByRole('list', { name: 'Items on the order' }).isVisible()) {
    await order.getByRole('button', { name: 'Order options' }).click();
    await page.getByRole('menuitem', { name: /Clear order|Discard this round/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Clear' }).click();
  }
}

const ticket = (page: Page) => page.getByRole('complementary', { name: 'Order' });
const total = (page: Page) => ticket(page).locator('[data-quote-total]');
const tile = (page: Page, name: string) =>
  page.locator('[data-tile-button]').filter({ hasText: name }).filter({ visible: true }).first();
const rupees = (s: string) => Number(s.replace(/[^\d.]/g, ''));
const payment = (page: Page) => page.getByRole('region', { name: 'Take payment' });
const paid = (page: Page) => page.getByRole('region', { name: 'Paid' });

async function takeaway(page: Page) {
  await ticket(page)
    .getByRole('button', { name: /^Order type/ })
    .click();
  await page.getByRole('menuitem', { name: 'Takeaway' }).click();
}

test('till mode at 375, 768, 1024 and 1280: axe clean, h1, no overflow, quiet console', async ({
  page,
}) => {
  const problems = watchConsole(page);
  await signedIn(page, host.email);
  for (const width of [1280, 1024, 768, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 800 });
    await openTill(page);
    await expect(page.locator('h1')).toHaveText('POS');
    // No app sidebar or bottom nav on the till; its own rail from 1024.
    await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Till' })).toHaveCount(width >= 1024 ? 1 : 0);
    await expect(tile(page, 'Filter coffee')).toHaveAttribute('aria-disabled', 'true');
    await expectNoOverflow(page);
    await expectNoA11yViolations(page);
  }
  // Esc never leaves the till; the old URL lands on it.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/pos$/);
  await page.goto(`${host.business.base}/pos/new-order?x=1`);
  await expect(page).toHaveURL(new RegExp(`${host.business.base}/pos\\?x=1$`));
  expect(problems).toEqual([]);
});

test('choices: the rule is enforced after Add; the order carries the menu ids; payment in place; money matches the server', async ({
  page,
}) => {
  const problems = watchConsole(page);
  const writes = watchWrites(page);
  await signedIn(page, host.email);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openTill(page);
  await takeaway(page);

  await tile(page, 'Masala dosa').click();
  const panel = page.getByRole('region', { name: 'Choices for Masala dosa' });
  await expect(panel.getByText('Pick 1–2 · Required')).toBeVisible();
  // Nothing is red before Add; Add with the rule unmet says what it needs.
  await expect(panel.getByRole('alert')).toHaveCount(0);
  await panel.getByRole('button', { name: /^Add · / }).click();
  await expect(panel.getByRole('alert')).toHaveText('Choose 1 from Chutneys');
  await panel.getByRole('radio', { name: /Large/ }).click();
  await panel.getByRole('button', { name: /^Tamarind/ }).click();
  await panel.getByRole('button', { name: /^Garlic/ }).click();
  await expect(panel.getByRole('button', { name: /^Mint/ })).toBeDisabled();
  await panel.getByRole('button', { name: /^Ghee roast/ }).click();
  await panel.getByRole('button', { name: 'No onion' }).click();
  await expectNoA11yViolations(page);
  await panel.getByRole('button', { name: 'Add · ₹210.00' }).click();
  await expect(panel).toBeHidden();

  const line = ticket(page).getByRole('listitem').filter({ hasText: 'Masala dosa' });
  await expect(line).toContainText('Large · Ghee roast · Tamarind · Garlic · No onion');
  await expect(total(page)).toBeVisible();
  const quoted = await total(page).innerText();
  const quote = writes.filter((w) => w.path === '/orders/quote').at(-1)!;
  expect(quote.body.items).toEqual([
    expect.objectContaining({
      menuItemId: menu.dosa,
      quantity: 1,
      basePrice: 120,
      modifiers: expect.objectContaining({
        size: expect.objectContaining({ name: 'Large', price: 40 }),
        addOns: [
          expect.objectContaining({ name: 'Ghee roast', price: 25 }),
          expect.objectContaining({ name: 'Tamarind', price: 10 }),
          expect.objectContaining({ name: 'Garlic', price: 15 }),
        ],
        removals: ['onion'],
      }),
    }),
  ]);

  const created = page.waitForResponse(
    (r) => r.request().method() === 'POST' && /\/orders$/.test(new URL(r.url()).pathname),
  );
  await ticket(page)
    .getByRole('button', { name: /^Charge/ })
    .click();
  const createdOrder = ((await (await created).json()) as { order: { orderNumber: string; dailyNumber?: number | null } })
    .order;
  const orderNumber = createdOrder.orderNumber;
  await expect(payment(page)).toBeVisible();
  // The ticket stays as the reference, read-only.
  await expect(ticket(page)).toContainText('Masala dosa');
  await expect(ticket(page).getByText(/^Paying order /)).toBeVisible();
  await expect(payment(page).locator('[data-balance-due]')).toHaveText(quoted);
  await expectNoA11yViolations(page);
  await payment(page).getByRole('button', { name: 'Exact' }).click();
  await payment(page)
    .getByRole('button', { name: /^Record .* cash/ })
    .click();

  await expect(paid(page)).toBeVisible();
  const order = writes.find((w) => w.path === '/orders')!;
  expect(order.body.idempotencyKey).toMatch(/^pos-/);
  expect(writes.filter((w) => w.path === '/orders')).toHaveLength(1);
  await expect(
    // The day's call number (BE-ORD-11), as the customer hears it.
    paid(page).getByRole('heading', { name: `Order ${callOf(createdOrder)}`, exact: true }),
  ).toBeVisible();
  await expect(paid(page).getByText(`Order number ${orderNumber}`)).toBeVisible();
  const payWrite = writes.find((w) => w.path === '/payments')!;
  expect(payWrite.body).toMatchObject({ method: 'cash', cashReceived: payWrite.body.amount });
  expect(rupees(quoted)).toBe(payWrite.body.amount);
  const server = await serverOrder(host, orderNumber);
  expect(server.pricing.total).toBe(payWrite.body.amount);
  expect(server.paymentStatus).toBe('paid');
  await expectNoA11yViolations(page);
  // Enter starts the next order.
  await page.keyboard.press('Enter');
  await expect(paid(page)).toBeHidden();
  await expect(ticket(page).getByText('Tap an item or scan to start')).toBeVisible();
  expect(problems).toEqual([]);
});

test('keyboard only on a takeaway counter: search, add, change qty, F10, Enter (exact cash), Enter (next)', async ({
  page,
}) => {
  const problems = watchConsole(page);
  await signedIn(page, other.email);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openTill(page, other);
  await page.keyboard.press('F2');
  await expect(page.getByRole('searchbox', { name: 'Search the menu' })).toBeFocused();
  await page.keyboard.type('chai');
  await page.keyboard.press('Enter');
  await page.keyboard.type('chai');
  await page.keyboard.press('Enter');
  const line = ticket(page).getByRole('button', { name: /^2×\s*Masala chai/ });
  await expect(line).toBeVisible();
  await line.focus();
  await page.keyboard.press('+');
  await expect(ticket(page).getByRole('button', { name: /^3×\s*Masala chai/ })).toBeVisible();
  await page.keyboard.press('-');
  await expect(total(page)).toBeVisible();

  await page.keyboard.press('F10');
  await expect(payment(page)).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(paid(page)).toBeVisible();
  await expect(paid(page).getByRole('button', { name: /^New order/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(paid(page)).toBeHidden();

  await page.keyboard.press('F1');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeHidden();
  expect(problems).toEqual([]);
});

test('payment keypad: register-style cash, change as the hero figure; split by amount with one key', async ({
  page,
}) => {
  const writes = watchWrites(page);
  await signedIn(page, other.email);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openTill(page, other);
  await tile(page, 'Paneer tikka').click();
  await expect(total(page)).toBeVisible();
  await ticket(page)
    .getByRole('button', { name: /^Charge/ })
    .click();
  // 5, 00, 00 → ₹500.00 on the keypad.
  const pad = payment(page).getByRole('group', { name: 'Cash received keypad' });
  await pad.getByRole('button', { name: '5', exact: true }).click();
  await pad.getByRole('button', { name: '00', exact: true }).click();
  await pad.getByRole('button', { name: '00', exact: true }).click();
  await expect(payment(page).locator('[data-tendered]')).toHaveText('₹500.00');
  const due = rupees(await payment(page).locator('[data-balance-due]').innerText());
  await expect(payment(page).locator('[data-change]')).toHaveText(`₹${(500 - due).toFixed(2)}`);

  await payment(page).getByRole('radio', { name: 'Split' }).click();
  await payment(page)
    .getByRole('radiogroup', { name: 'Part 2 method' })
    .getByRole('radio', { name: 'UPI' })
    .click();
  await expect(payment(page).getByText('₹0.00 left')).toBeVisible();
  await payment(page)
    .getByRole('button', { name: /^Record .* split/ })
    .click();
  await expect(paid(page)).toBeVisible();
  const splits = writes.filter((w) => w.path === '/payments/split');
  expect(splits).toHaveLength(1);
  const parts = splits[0]!.body.payments as { method: string; amount: number }[];
  expect(parts.map((p) => p.method)).toEqual(['cash', 'upi']);
  expect(Math.round((parts[0]!.amount + parts[1]!.amount) * 100)).toBe(Math.round(due * 100));
  expect(splits[0]!.body.idempotencyKey).toMatch(/^pos-/);
});

test('dine-in: Send to kitchen needs a table, seats it on create and prints the KOT; then open orders and pay', async ({
  page,
}) => {
  const writes = watchWrites(page);
  await signedIn(page, host.email);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openTill(page);
  // Food: a ready-to-serve drink has nothing for the kitchen (no KOT).
  await tile(page, 'Paneer tikka').click();
  await expect(total(page)).toBeVisible();
  // No table: Send opens the table picker instead.
  await ticket(page)
    .getByRole('button', { name: /^Send to kitchen/ })
    .click();
  const tables = page.getByRole('region', { name: 'Tables' });
  await expect(tables).toBeVisible();
  await expectNoA11yViolations(page);
  await tables.getByRole('button', { name: /^Table T2\W+Free/ }).click();
  await expect(ticket(page).getByRole('button', { name: 'Table: Table T2' })).toBeVisible();
  await expect(total(page)).toBeVisible();
  await ticket(page)
    .getByRole('button', { name: /^Send to kitchen/ })
    .click();
  await expect(page.getByText(/^Order .* sent · Table T2$/)).toBeVisible();
  await expect(ticket(page).getByText('Tap an item or scan to start')).toBeVisible();
  const create = writes.find((w) => w.path === '/orders')!;
  expect(create.body).toMatchObject({ orderType: 'dine_in' });
  expect(create.body.tableId).toBeTruthy();
  expect(writes.filter((w) => w.path.endsWith('/print-kot'))).toHaveLength(1);
  expect(writes.some((w) => w.path.endsWith('/session/start'))).toBe(false);

  // The table shows occupied with the server's running total.
  await page.keyboard.press('F4');
  await expect(tables.getByRole('button', { name: /^Table T2\W+Occupied/ })).toBeVisible();
  await page.keyboard.press('Escape');

  // Open orders lists it; Pay takes payment for it.
  await page.keyboard.press('F6');
  const open = page.getByRole('region', { name: 'Open orders' });
  await expect(open.getByRole('list', { name: 'Unpaid orders' })).toContainText('Dine-in · T2');
  await expectNoA11yViolations(page);
  await open
    .getByRole('listitem')
    .filter({ hasText: 'Dine-in · T2' })
    .getByRole('button', { name: 'Pay' })
    .click();
  await expect(payment(page)).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(paid(page)).toBeVisible();
});

test('dine-in drinks only: ready to serve, nothing for the kitchen, no KOT', async ({ page }) => {
  const writes = watchWrites(page);
  await signedIn(page, host.email);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openTill(page);
  await tile(page, 'Masala chai').click();
  await ticket(page).getByRole('button', { name: 'Choose a table' }).click();
  await page.getByRole('button', { name: /^Table T1\W+Free/ }).click();
  await expect(total(page)).toBeVisible();
  await ticket(page)
    .getByRole('button', { name: /^Send to kitchen/ })
    .click();
  await expect(page.getByText(/^Order .* sent · Table T1$/)).toBeVisible();
  await expect(page.getByText('Ready to serve. Nothing goes to the kitchen.')).toBeVisible();
  const create = writes.find((w) => w.path === '/orders')!;
  expect(create.body).toMatchObject({ orderType: 'dine_in' });
  expect(writes.filter((w) => w.path.endsWith('/print-kot'))).toHaveLength(0);
});

test('a later round goes to the open order with POST …/orders/:id/items', async ({ page }) => {
  const writes = watchWrites(page);
  await signedIn(page, host.email);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openTill(page);
  await tile(page, 'Paneer tikka').click();
  await ticket(page).getByRole('button', { name: 'Choose a table' }).click();
  await page.getByRole('button', { name: /^Table P1\W+Free/ }).click();
  await expect(total(page)).toBeVisible();
  await page.keyboard.press('F10');
  await expect(page.getByText(/sent · Table P1$/)).toBeVisible();

  await page.keyboard.press('F4');
  await page.getByRole('button', { name: /^Table P1\W+Occupied/ }).click();
  await page.getByRole('button', { name: 'Add items' }).click();
  await expect(ticket(page).getByRole('heading', { name: /· new round/ })).toBeVisible();
  await tile(page, 'Lime soda').click();
  await expect(total(page)).toBeVisible();
  await ticket(page)
    .getByRole('button', { name: /^Send round/ })
    .click();
  await expect(page.getByText(/^Added to order /)).toBeVisible();
  const round = writes.find((w) => /\/orders\/[^/]+\/items$/.test(w.path))!;
  expect(round.body.items).toEqual([
    expect.objectContaining({ menuItemId: menu.soda, quantity: 1, basePrice: 90 }),
  ]);
});

test('a simple item is chosen on the tile itself', async ({ page }) => {
  await signedIn(page, host.email);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openTill(page);
  await tile(page, 'Cold coffee').click();
  const inline = page.getByRole('group', { name: 'Cold coffee: choose and add' });
  await expect(inline).toBeVisible();
  await inline.getByRole('radio', { name: 'M' }).click();
  await inline.getByRole('radio', { name: 'Iced' }).click();
  await expectNoA11yViolations(page);
  await inline.getByRole('button', { name: /^Add · ₹130.00/ }).click();
  await expect(ticket(page).getByRole('listitem').filter({ hasText: 'Cold coffee' })).toContainText(
    'M · Iced',
  );
});

test('a refused line is flagged by its lineIndex and fixed in place; server line totals', async ({
  page,
}) => {
  await signedIn(page, host.email);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openTill(page);
  await takeaway(page);
  await tile(page, 'Masala chai').click();
  await expect(total(page)).toBeVisible();
  let refuse = true;
  await page.route('**/orders/quote', async (route) => {
    if (!refuse) return route.continue();
    refuse = false;
    const items = (route.request().postDataJSON() as { items: { menuItemId: string }[] }).items;
    await route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({
        statusCode: 400,
        code: 'ORDER_ITEM_INVALID',
        message: 'Option unavailable',
        details: { reason: 'option_unavailable', lineIndex: 1, menuItemId: items[1]?.menuItemId },
      }),
    });
  });
  await tile(page, 'Lime soda').click();
  const soda = ticket(page).getByRole('listitem').filter({ hasText: 'Lime soda' });
  await expect(soda).toContainText('An option on this line is off right now. Choose again.');
  await expect(
    ticket(page).getByRole('listitem').filter({ hasText: 'Masala chai' }),
  ).not.toContainText('Choose again');
  await expect(ticket(page).getByRole('button', { name: /^Charge/ })).toBeDisabled();
  await soda.locator('[data-line-button]').click();
  await soda.getByRole('button', { name: 'Choose again', exact: true }).click();
  await page
    .getByRole('region', { name: 'Choices for Lime soda' })
    .getByRole('button', { name: /^Update line/ })
    .click();
  await expect(total(page)).toBeVisible();
  await expect(ticket(page).locator('[data-line-total="server"]')).toHaveCount(2);
  await expect(ticket(page).getByRole('button', { name: /^Charge/ })).toBeEnabled();
});

test('a failed quote: no total, Charge disabled, Retry recovers', async ({ page }) => {
  await signedIn(page, other.email);
  await page.setViewportSize({ width: 1280, height: 800 });
  let fail = true;
  await page.route('**/orders/quote', (route) =>
    fail
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"boom"}' })
      : route.continue(),
  );
  await openTill(page, other);
  await tile(page, 'Masala chai').click();
  await expect(ticket(page).getByRole('alert').getByText('Total unavailable')).toBeVisible({
    timeout: 20_000,
  });
  await expect(ticket(page).getByRole('button', { name: /^Charge/ })).toBeDisabled();
  await expect(total(page)).toHaveCount(0);
  fail = false;
  await ticket(page).getByRole('button', { name: 'Retry' }).click();
  await expect(total(page)).toBeVisible();
  await expect(ticket(page).getByRole('button', { name: /^Charge/ })).toBeEnabled();
});

test('staff over 20 %: the manager choices; Set to 20 % re-quotes; no manager controls', async ({
  browser,
}) => {
  const page = await browser.newPage();
  await signedIn(page, staff.email);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openTill(page, other);
  await tile(page, 'Paneer tikka').click();
  await page.keyboard.press('F9');
  const d = page.getByRole('dialog', { name: 'Discount' });
  await d.getByLabel('Percent off').fill('25');
  await expect(d.getByText(/Over 20% needs a manager/)).toBeVisible();
  await d.getByRole('button', { name: 'Apply' }).click();
  await expect(ticket(page).getByText('25% is over your 20% limit.')).toBeVisible();
  await expect(ticket(page).getByRole('button', { name: /^Charge/ })).toBeDisabled();
  await expectNoA11yViolations(page);
  await ticket(page).getByRole('button', { name: 'Set to 20%' }).click();
  await expect(total(page)).toBeVisible();
  await expect(ticket(page).getByText(/^Discount · 20%/)).toBeVisible();
  // A cashier's tile menu has favourites, never "Mark sold out" (MANAGER+).
  await page.getByRole('button', { name: 'More for Masala chai' }).click({ force: true });
  await expect(page.getByRole('menuitem', { name: /favourites/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /sold out/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.close();
});

test('reload keeps the open order and stores no PII', async ({ page }) => {
  await signedIn(page, host.email);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openTill(page);
  await tile(page, 'Masala chai').click();
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(ticket(page).getByRole('listitem').filter({ hasText: 'Masala chai' })).toBeVisible();
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(stored).toContain('pos-cart');
  expect(stored).not.toMatch(/"phone"|"email"|"price"/);
  expect(stored).not.toContain('pos-held');
});

test('phone: rows with the thumb control, a bottom bar, the order sheet with Done; payment fits', async ({
  page,
}) => {
  await signedIn(page, other.email);
  await page.setViewportSize({ width: 375, height: 812 });
  await openTill(page, other);
  await page.getByRole('button', { name: 'Add Masala chai' }).click();
  await expect(page.getByRole('group', { name: 'Quantity of Masala chai' })).toBeVisible();
  await page.getByRole('button', { name: 'One more Masala chai' }).click();
  await expect(page.getByText('2 items · view order')).toBeVisible();
  await page.getByRole('button', { name: /view order/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Order' });
  // Clear lives in ⋯, away from Done.
  await expect(sheet.getByRole('button', { name: 'Clear' })).toHaveCount(0);
  await expectNoA11yViolations(page);
  await sheet.getByRole('button', { name: /^Charge/ }).click();
  const pay = page.getByRole('dialog', { name: 'Take payment' });
  await expect(pay.locator('[data-balance-due]')).toBeVisible();
  await expectNoOverflow(page);
  const box = await pay.getByRole('button', { name: /^Record/ }).boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(375);
  expect(box!.y + box!.height).toBeLessThanOrEqual(812);
  await expectNoA11yViolations(page);
  await pay.getByRole('button', { name: 'Pay later' }).click();
  await expect(page.getByText(/saved unpaid/)).toBeVisible();
});

test('accountant: the forbidden state, and no menu or quote request', async ({ browser }) => {
  const page = await browser.newPage();
  const calls: string[] = [];
  page.on('request', (r) => {
    if (/\/(menu|orders\/quote)$/.test(new URL(r.url()).pathname)) calls.push(r.url());
  });
  await signedIn(page, accountant.email);
  await page.goto(`${viewing.business.base}/pos`);
  await page.waitForLoadState('networkidle');
  await expect(page.locator('h1')).toHaveText('POS');
  await expect(page.getByText("You can't use the till")).toBeVisible();
  await expectNoA11yViolations(page);
  expect(calls).toEqual([]);
  await page.close();
});

test('tables off: takeaway only, Charge is the primary, and the order places', async ({ page }) => {
  await signedIn(page, other.email);
  await page.setViewportSize({ width: 768, height: 1024 });
  await openTill(page, other);
  await expect(ticket(page).getByRole('button', { name: /^Order type/ })).toHaveCount(0);
  await expect(ticket(page).getByRole('button', { name: /^Send to kitchen/ })).toHaveCount(0);
  await tile(page, 'Masala chai').click();
  await expect(total(page)).toBeVisible();
  await ticket(page)
    .getByRole('button', { name: /^Charge/ })
    .click();
  await expect(payment(page)).toBeVisible();
  await expectNoOverflow(page);
});
