import { expect, test, type BrowserContext, type Page, type Request } from '@playwright/test';
import { member, owner, type Owner } from './catalog-fixtures';
import { seedPosMenu, seedTables, serverOrder, type PosMenuSeed } from './pos-fixtures';
import { expectNoA11yViolations, passConsent, settle, signIn } from './support';

// PRD 03 §12 release criteria, against the real local API: axe on every POS
// state, keyboard-only sale, a clean console, the h1 on each state, no
// page-level overflow, money on screen equal to the server's figures, and
// the role / feature-off states.

test.describe.configure({ mode: 'serial' });

function watchConsole(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (m) => {
    const text = m.text();
    if (/Failed to load resource: the server responded with a status of (4\d\d|500)/.test(text)) return;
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
let tables: { id: string; name: string }[];
let staff: { email: string };
let viewer: { email: string };
let other: Owner;
let viewing: Owner;

test.beforeAll(async () => {
  host = await owner('pos-e2e', 'QA Till Cafe');
  menu = await seedPosMenu(host);
  tables = await seedTables(host);
  // The free plan has room for tables or a team, and two members: the till
  // with tables is the owner's; a counter cafe (no tables) has a cashier;
  // a third business has a viewer.
  other = await owner('pos-e2e-counter', 'QA Counter Cafe');
  await seedPosMenu(other);
  staff = await member(other, 'pos-e2e-staff', 'staff');
  viewing = await owner('pos-e2e-viewing', 'QA Viewing Cafe');
  viewer = await member(viewing, 'pos-e2e-viewer', 'viewer');
});

// Better Auth limits sign-ins per IP; sign in once per role and reuse the cookies.
const sessions = new Map<string, Awaited<ReturnType<BrowserContext['cookies']>>>();

async function signedIn(page: Page, email: string) {
  const saved = sessions.get(email);
  if (saved) {
    await page.context().addCookies(saved);
    return;
  }
  await signIn(page, email);
  await passConsent(page);
  sessions.set(email, await page.context().cookies());
}

async function asOwner(page: Page) {
  await signedIn(page, host.email);
}

async function openTill(page: Page, query = '', at: Owner = host) {
  await page.goto(`${at.business.base}/pos${query}`);
  await page.waitForLoadState('networkidle');
  await settle(page);
  await expect(page.getByRole('searchbox', { name: 'Search the menu' })).toBeVisible();
}

const bill = (page: Page) => page.getByRole('complementary', { name: 'Bill' });
const total = (page: Page) => bill(page).locator('[data-quote-total]');
const tile = (page: Page, name: string) =>
  page.locator('[data-tile-button]').filter({ hasText: name });
const rupees = (s: string) => Number(s.replace(/[^\d.]/g, ''));

test('the till at 375, 768 and 1280: axe clean, h1, no overflow, quiet console', async ({ page }) => {
  const problems = watchConsole(page);
  await asOwner(page);
  for (const width of [1280, 768, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
    await openTill(page);
    await expect(page.locator('h1')).toHaveText('POS');
    await expect(page.getByRole('tab', { name: /^All/ })).toHaveAttribute('aria-selected', 'true');
    await expect(tile(page, 'Filter coffee')).toHaveAccessibleName(/Filter coffee.*Sold out/);
    await expect(tile(page, 'Filter coffee')).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await expectNoOverflow(page);
    await expectNoA11yViolations(page);
  }
  // The old URL lands on the till with its query.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${host.business.base}/pos/new-order?x=1`);
  await expect(page).toHaveURL(new RegExp(`${host.business.base}/pos\\?x=1$`));
  expect(problems).toEqual([]);
});

test('modifier picker enforces the group rule; the order carries the menu option ids; money matches the server', async ({
  page,
}) => {
  const problems = watchConsole(page);
  const writes = watchWrites(page);
  await asOwner(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openTill(page);
  await page.getByRole('radio', { name: 'Takeaway' }).click();

  await tile(page, 'Masala dosa').click();
  const dialog = page.getByRole('dialog', { name: 'Masala dosa' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Pick 1–2 · Required')).toBeVisible();
  // Add without the required group: refused in place, nothing sent.
  await dialog.getByRole('button', { name: /^Add · / }).click();
  await expect(dialog.locator('[data-choice-error]')).toHaveText('Choose 1 from Chutneys');
  await dialog.getByRole('radio', { name: /Large/ }).click();
  await dialog.getByRole('button', { name: /Tamarind/ }).click();
  await dialog.getByRole('button', { name: /Garlic/ }).click();
  await expect(dialog.getByRole('button', { name: /Mint/ })).toBeDisabled();
  await dialog.getByRole('button', { name: /Ghee roast/ }).click();
  await dialog.getByRole('button', { name: 'No onion' }).click();
  await expectNoA11yViolations(page);
  // Menu price for the line: 120 + 40 + 10 + 15 + 25.
  await dialog.getByRole('button', { name: 'Add · ₹210.00' }).click();
  await expect(dialog).toBeHidden();

  const line = bill(page).getByRole('listitem').filter({ hasText: 'Masala dosa' });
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

  await page.getByRole('button', { name: /^Charge/ }).click();
  const pay = page.getByRole('dialog', { name: 'Take payment' });
  await expect(pay).toBeVisible();
  // Payment charges the order's balance, which is the quoted total.
  await expect(pay.locator('[data-balance-due]')).toHaveText(quoted);
  await expectNoA11yViolations(page);
  await pay.getByRole('button', { name: 'Exact' }).click();
  await pay.getByRole('button', { name: /^Record .* cash$/ }).click();

  const receipt = page.getByRole('dialog', { name: 'Paid' });
  await expect(receipt).toBeVisible();
  const orderNumber = (await receipt.getByText(/^Order .* is settled\.$/).innerText()).replace(
    /^Order (.*) is settled\.$/,
    '$1',
  );
  const order = await serverOrder(host, orderNumber);
  expect(rupees(await receipt.locator('[data-receipt-total]').innerText())).toBe(order.pricing.total);
  expect(rupees(quoted)).toBe(order.pricing.total);
  expect(order.paymentStatus).toBe('paid');
  const create = writes.find((w) => w.path === '/orders')!;
  expect(create.body.idempotencyKey).toMatch(/^pos-/);
  expect(writes.filter((w) => w.path === '/orders')).toHaveLength(1);
  expect(writes.find((w) => w.path === '/payments')!.body).toMatchObject({
    method: 'cash',
    amount: order.pricing.total,
    cashReceived: order.pricing.total,
  });
  await expectNoA11yViolations(page);
  await receipt.getByRole('button', { name: /^New sale/ }).click();
  await expect(bill(page).getByText('No items yet')).toBeVisible();
  expect(problems).toEqual([]);
});

test('keyboard only: search, add, charge, exact cash, receipt, next sale', async ({ page }) => {
  const problems = watchConsole(page);
  await asOwner(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openTill(page);
  await page.getByRole('radio', { name: 'Takeaway' }).click();
  await page.locator('body').click({ position: { x: 5, y: 5 } });

  await page.keyboard.press('F2');
  await expect(page.getByRole('searchbox', { name: 'Search the menu' })).toBeFocused();
  await page.keyboard.type('chai');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  const line = bill(page).getByRole('listitem').filter({ hasText: 'Masala chai' });
  await expect(line).toHaveAttribute('aria-label', /^2 × Masala chai/);
  // On the line: + and - change the quantity.
  await line.focus();
  await page.keyboard.press('+');
  await expect(line).toHaveAttribute('aria-label', /^3 × Masala chai/);
  await page.keyboard.press('-');
  await expect(line).toHaveAttribute('aria-label', /^2 × Masala chai/);
  await expect(total(page)).toBeVisible();

  await page.keyboard.press('F10');
  const pay = page.getByRole('dialog', { name: 'Take payment' });
  await expect(pay).toBeVisible();
  await expect(pay.getByRole('button', { name: /^Record/ })).toBeFocused();
  await page.keyboard.press('Enter');
  const receipt = page.getByRole('dialog', { name: 'Paid' });
  await expect(receipt).toBeVisible();
  await expect(receipt.getByRole('button', { name: /^New sale/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(receipt).toBeHidden();
  await expect(bill(page).getByText('No items yet')).toBeVisible();

  // F1 lists the shortcuts; Escape closes it.
  await page.keyboard.press('F1');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeHidden();
  expect(problems).toEqual([]);
});

test('split payment: cash + UPI in one request with one key; the receipt lists both', async ({ page }) => {
  const writes = watchWrites(page);
  await asOwner(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openTill(page);
  await page.getByRole('radio', { name: 'Takeaway' }).click();
  await tile(page, 'Paneer tikka').click();
  await expect(total(page)).toBeVisible();
  await page.getByRole('button', { name: /^Charge/ }).click();
  const pay = page.getByRole('dialog', { name: 'Take payment' });
  const due = rupees(await pay.locator('[data-balance-due]').innerText());
  await pay.getByRole('radio', { name: 'Split' }).click();
  // Cash first, then the first other tender: here cash + card; make it UPI.
  await pay.getByRole('radiogroup', { name: 'Part 2 method' }).getByRole('radio', { name: 'UPI' }).click();
  await expect(pay.getByText('Adds up')).toBeVisible();
  await pay.getByRole('button', { name: /split$/ }).click();
  const receipt = page.getByRole('dialog', { name: 'Paid' });
  await expect(receipt).toBeVisible();
  const splits = writes.filter((w) => w.path === '/payments/split');
  expect(splits).toHaveLength(1);
  const parts = splits[0]!.body.payments as { method: string; amount: number }[];
  expect(parts.map((p) => p.method)).toEqual(['cash', 'upi']);
  expect(Math.round((parts[0]!.amount + parts[1]!.amount) * 100)).toBe(Math.round(due * 100));
  expect(splits[0]!.body.idempotencyKey).toMatch(/^pos-/);
  await expect(receipt.getByRole('article', { name: 'Receipt' })).toContainText('Cash');
  await expect(receipt.getByRole('article', { name: 'Receipt' })).toContainText('UPI');
});

test('park and resume a sale; reload keeps the open sale and stores no PII', async ({ page }) => {
  await asOwner(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openTill(page);
  await page.getByRole('radio', { name: 'Takeaway' }).click();
  await tile(page, 'Lime soda').click();
  await page.keyboard.press('F4');
  const park = page.getByRole('dialog', { name: 'Park this sale' });
  await park.getByLabel('Name it').fill('Ravi, window');
  await park.getByRole('button', { name: 'Park sale' }).click();
  await expect(bill(page).getByText('No items yet')).toBeVisible();

  await tile(page, 'Masala chai').click();
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(bill(page).getByRole('listitem').filter({ hasText: 'Masala chai' })).toBeVisible();
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(stored).toContain('pos-cart');
  expect(stored).not.toMatch(/"phone"|"email"|"price"/);

  await bill(page).getByRole('button', { name: /^Parked · 1/ }).click();
  await page.getByRole('button', { name: 'Resume Ravi, window' }).click();
  await expect(bill(page).getByRole('listitem').filter({ hasText: 'Lime soda' })).toBeVisible();
  // The open sale (back on the default, dine-in) was parked in its place, not lost.
  await bill(page).getByRole('button', { name: /^Parked · 1/ }).click();
  await expect(page.getByRole('dialog', { name: 'Parked sales' })).toContainText('Dine-in · 1 item');
  await page.keyboard.press('Escape');
});

test('dine-in needs a table, and a seated table is not offered again', async ({ page }) => {
  await asOwner(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openTill(page);
  // Clear anything left from the last test.
  if (await bill(page).getByRole('button', { name: 'Clear' }).isVisible()) {
    await bill(page).getByRole('button', { name: 'Clear' }).click();
    await page.getByRole('button', { name: 'Clear sale' }).click();
  }
  await page.getByRole('radio', { name: 'Dine-in' }).click();
  await tile(page, 'Masala chai').click();
  await expect(bill(page).getByText('Choose a table to place a dine-in order.')).toBeVisible();
  await bill(page).getByRole('button', { name: 'Choose a table' }).click();
  const picker = page.getByRole('dialog', { name: 'Choose a table' });
  await expect(picker.getByText('Patio')).toBeVisible();
  await expectNoA11yViolations(page);
  await picker.getByRole('button', { name: /^Table T1, 4 seats/ }).click();
  await expect(bill(page).getByRole('button', { name: 'Table T1' })).toBeVisible();
  await expect(total(page)).toBeVisible();
  await page.getByRole('button', { name: /^Charge/ }).click();
  const pay = page.getByRole('dialog', { name: 'Take payment' });
  await expect(pay).toBeVisible();
  await pay.getByRole('button', { name: 'Pay later', exact: true }).click();
  await expect(page.getByText(/saved unpaid/)).toBeVisible();

  // F8 reopens the unpaid order.
  await page.keyboard.press('F8');
  await expect(page.getByRole('dialog', { name: 'Take payment' })).toBeVisible();
  await page.keyboard.press('Escape');

  await tile(page, 'Paneer tikka').click();
  await bill(page).getByRole('button', { name: 'Choose a table' }).click();
  await expect(picker.getByRole('button', { name: /^Table T1, Occupied/ })).toBeDisabled();
  void tables;
});

async function clearTill(page: Page) {
  if (await bill(page).getByRole('button', { name: 'Clear' }).isVisible()) {
    await bill(page).getByRole('button', { name: 'Clear' }).click();
    await page.getByRole('button', { name: 'Clear sale' }).click();
  }
}

test('server line totals; a refused line is flagged by its lineIndex and fixed in place', async ({
  page,
}) => {
  await asOwner(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openTill(page);
  await clearTill(page);
  await page.getByRole('radio', { name: 'Takeaway' }).click();
  await tile(page, 'Masala chai').click();
  await expect(total(page)).toBeVisible();
  // The next quote (two lines) is refused for the second line.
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
  const soda = bill(page).getByRole('listitem').filter({ hasText: 'Lime soda' });
  await expect(soda).toContainText('An option on this line is off right now. Choose again.');
  await expect(
    bill(page).getByRole('listitem').filter({ hasText: 'Masala chai' }),
  ).not.toContainText('Choose again');
  await expect(page.getByRole('button', { name: /^Charge/ })).toBeDisabled();
  await soda.getByRole('button', { name: 'Choose again Lime soda' }).click();
  await page
    .getByRole('dialog', { name: 'Lime soda' })
    .getByRole('button', { name: /^Update/ })
    .click();
  await expect(total(page)).toBeVisible();
  // Once quoted, each line shows the server's own total.
  await expect(bill(page).locator('[data-line-total="server"]')).toHaveCount(2);
  await expect(page.getByRole('button', { name: /^Charge/ })).toBeEnabled();
});

test('kitchen ticket: the first print is the KOT, the next is a reprint', async ({ page }) => {
  await page.addInitScript(() => {
    window.print = () => {};
  });
  const writes = watchWrites(page);
  await asOwner(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openTill(page);
  await clearTill(page);
  await page.getByRole('radio', { name: 'Takeaway' }).click();
  await tile(page, 'Paneer tikka').click();
  await expect(total(page)).toBeVisible();
  await page.keyboard.press('F10');
  await page.getByRole('dialog', { name: 'Take payment' }).waitFor();
  await page.keyboard.press('Enter');
  const receipt = page.getByRole('dialog', { name: 'Paid' });
  await receipt.getByRole('button', { name: 'Kitchen ticket' }).click();
  await expect(page.getByText('Kitchen ticket sent to print')).toBeVisible();
  await receipt.getByRole('button', { name: 'Kitchen ticket' }).click();
  await expect(page.getByText('Kitchen ticket reprinted')).toBeVisible();
  expect(writes.filter((w) => w.path.endsWith('/print-kot'))).toHaveLength(2);
  // The server seats tables inside create now; the till never starts a session itself.
  expect(writes.some((w) => w.path.endsWith('/session/start'))).toBe(false);
});

test('a failed quote: no total, Charge disabled, Retry recovers', async ({ page }) => {
  await asOwner(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  let fail = true;
  await page.route('**/orders/quote', (route) =>
    fail
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"boom"}' })
      : route.continue(),
  );
  await openTill(page);
  if (await bill(page).getByRole('button', { name: 'Clear' }).isVisible()) {
    await bill(page).getByRole('button', { name: 'Clear' }).click();
    await page.getByRole('button', { name: 'Clear sale' }).click();
  }
  await page.getByRole('radio', { name: 'Takeaway' }).click();
  await tile(page, 'Masala chai').click();
  await expect(bill(page).getByText('Total unavailable', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: /^Charge/ })).toBeDisabled();
  await expect(total(page)).toHaveCount(0);
  fail = false;
  await bill(page).getByRole('button', { name: 'Retry' }).click();
  await expect(total(page)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Charge/ })).toBeEnabled();
});

test('staff over 20 %: the manager choices; Set to 20 % re-quotes', async ({ browser }) => {
  const page = await browser.newPage();
  await signedIn(page, staff.email);
  await page.setViewportSize({ width: 1280, height: 900 });
  // The counter cafe has no tables: takeaway is the only order type.
  await openTill(page, '', other);
  await tile(page, 'Paneer tikka').click();
  await page.keyboard.press('F9');
  const d = page.getByRole('dialog', { name: 'Discount' });
  await d.getByLabel('Percent off').fill('25');
  await expect(d.getByText(/Over 20% needs a manager/)).toBeVisible();
  await d.getByRole('button', { name: 'Apply' }).click();
  await expect(bill(page).getByText('This discount needs a manager')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Charge/ })).toBeDisabled();
  await bill(page).getByRole('button', { name: 'Set to 20%' }).click();
  await expect(total(page)).toBeVisible();
  await expect(bill(page).getByText('Discount')).toBeVisible();
  // STAFF see no "Mark sold out" and no tab editor.
  await expect(page.getByRole('link', { name: 'Edit POS tabs' })).toHaveCount(0);
  await page.close();
});

test('viewer: the forbidden state, and no menu or quote request', async ({ browser }) => {
  const page = await browser.newPage();
  const calls: string[] = [];
  page.on('request', (r) => {
    if (/\/(menu|orders\/quote)$/.test(new URL(r.url()).pathname)) calls.push(r.url());
  });
  await signedIn(page, viewer.email);
  await page.goto(`${viewing.business.base}/pos`);
  await page.waitForLoadState('networkidle');
  await expect(page.locator('h1')).toHaveText('POS');
  await expect(page.getByText("You can't use the till")).toBeVisible();
  await expectNoA11yViolations(page);
  expect(calls).toEqual([]);
  await page.close();
});

test('tables off: takeaway only, and the order places', async ({ browser }) => {
  const page = await browser.newPage();
  await signedIn(page, other.email);
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto(`${other.business.base}/pos`);
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('radiogroup', { name: 'Order type' })).toHaveCount(0);
  await tile(page, 'Masala chai').click();
  await expect(bill(page).locator('[data-quote-total]')).toBeVisible();
  await page.getByRole('button', { name: /^Charge/ }).click();
  await expect(page.getByRole('dialog', { name: 'Take payment' })).toBeVisible();
  await expectNoOverflow(page);
  await page.close();
});
