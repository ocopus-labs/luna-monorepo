import { expect, test, type Browser, type Page, type Request } from '@playwright/test';
import { type Owner } from './catalog-fixtures';
import {
  allItems,
  createOrder,
  enableKitchen,
  orderStatus,
  orderTotal,
  payCash,
  restaurantOwner,
  upgradeToPro,
  type Line,
} from './orders-fixtures';
import { seedPosMenu, type PosMenuSeed } from './pos-fixtures';
import { callOf, expectNoA11yViolations, orderName, passConsent, settle, signIn } from './support';

// PRD 04 follow-ups (feat/orders-kds-followups): the daily call number
// (BE-ORD-11), receipt print/send on the order page (ORD-FR-67/68), the
// Open orders peek (ORD-FR-78), Recall on the KDS (BE-ORD-08), long tickets
// that continue, and the hall board's Picked up column and light theme
// (BE-ORD-07).

test.describe.configure({ mode: 'serial' });

let host: Owner;
let menu: PosMenuSeed;
let pro = false;
let page: Page;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(600_000);
  host = await restaurantOwner('orders-followups', 'QA Followups Kitchen');
  menu = await seedPosMenu(host);
  pro = await upgradeToPro(host).catch(() => false);
  if (pro) await enableKitchen(host);
  page = await signedIn(browser, host.email);
});
test.afterEach(async () => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  page.removeAllListeners('request');
});
test.afterAll(async () => {
  await page.context().close();
});

async function signedIn(browser: Browser, email: string): Promise<Page> {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const p = await context.newPage();
  p.setDefaultTimeout(30_000);
  for (let attempt = 0; ; attempt++) {
    try {
      await signIn(p, email);
      break;
    } catch (error) {
      if (attempt >= 8) throw error;
      await p.waitForTimeout(20_000);
    }
  }
  await passConsent(p);
  return p;
}

async function go(path: string) {
  await page.goto(`${host.business.base}${path}`);
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
  await settle(page);
}

const chai = (q = 1): Line => ({ menuItemId: menu.chai, name: 'Masala chai', quantity: q, basePrice: 40 });
// Kitchen food: the KDS never shows ready-to-serve drinks (seedPosMenu's Drinks).
const paneer = (q = 1): Line => ({ menuItemId: menu.paneer, name: 'Paneer tikka', quantity: q, basePrice: 260 });

test('orders get the day’s call number, shown on the order page (BE-ORD-11)', async () => {
  const a = await createOrder(host, { orderType: 'takeaway', items: [chai()] });
  const b = await createOrder(host, { orderType: 'takeaway', items: [chai()] });
  expect(typeof a.dailyNumber).toBe('number');
  expect(b.dailyNumber).toBe((a.dailyNumber ?? 0) + 1);
  await go(`/orders/${b.id}`);
  await expect(page.getByRole('heading', { level: 1, name: `Order ${callOf(b)}`, exact: true })).toBeVisible();
});

test('?print=true prints the receipt once and leaves the URL; email sends {channel, recipient} (ORD-FR-67, -68)', async () => {
  const order = await createOrder(host, { orderType: 'takeaway', items: [chai(2)] });
  await payCash(host, order.id, await orderTotal(host, order.id));
  await page.addInitScript(() => {
    (window as unknown as { __prints: number }).__prints = 0;
    window.print = () => {
      (window as unknown as { __prints: number }).__prints += 1;
    };
  });
  const sends: Record<string, unknown>[] = [];
  page.on('request', (r: Request) => {
    if (r.method() === 'POST' && r.url().endsWith('/send-receipt')) sends.push(r.postDataJSON() ?? {});
  });
  await page.route('**/send-receipt', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ message: 'Receipt sent' }) }),
  );
  await go(`/orders/${order.id}?print=true`);
  await expect(page).not.toHaveURL(/print=true/);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __prints: number }).__prints)).toBe(1);
  await page.reload();
  await settle(page);
  expect(await page.evaluate(() => (window as unknown as { __prints: number }).__prints)).toBe(0);

  const receipt = page.getByRole('region', { name: 'Receipt' });
  await receipt.getByRole('button', { name: 'Email' }).click();
  await receipt.getByLabel('Email address').fill('guest@example.test');
  await receipt.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Receipt emailed')).toBeVisible();
  expect(sends).toEqual([{ channel: 'email', recipient: 'guest@example.test' }]);
  await expectNoA11yViolations(page);
});

test('at 1280 an open order opens in a peek panel without leaving the list (ORD-FR-78)', async () => {
  const order = await createOrder(host, { orderType: 'takeaway', items: [chai(3)] });
  await page.setViewportSize({ width: 1280, height: 800 });
  await go('/orders/pending');
  const table = page.getByRole('table', { name: 'Open orders' });
  await table.getByRole('link', { name: new RegExp(`^${callOf(order)}(?![0-9A-Za-z])`) }).click();
  const peek = page.getByRole('dialog', { name: orderName(order) });
  await expect(peek).toBeVisible();
  await expect(page).toHaveURL(/\/orders\/pending$/);
  await expect(peek.getByText('Masala chai')).toBeVisible();
  await expect(peek.getByRole('link', { name: /Open order/ })).toHaveAttribute('href', new RegExp(`/orders/${order.id}$`));
  await expectNoA11yViolations(page);
  await page.keyboard.press('Escape');
});

test('Recall puts a just-completed order back on the KDS as ready (BE-ORD-08)', async () => {
  test.skip(!pro, 'The KDS needs the Pro plan (set E2E_SUPER_ADMIN_EMAIL / _PASSWORD).');
  const order = await createOrder(host, { orderType: 'takeaway', items: [paneer(1)] });
  await allItems(host, order, 'ready');
  await orderStatus(host, order.id, 'completed');
  await go('/kitchen-display/orders');
  await page.getByRole('button', { name: 'Recent' }).click();
  const sheet = page.getByRole('dialog', { name: 'Recently done' });
  await sheet.getByRole('button', { name: `Recall order ${callOf(order)}` }).click();
  await expect(page.getByText(`Order ${callOf(order)} is back on the board`)).toBeVisible();
  const r = await host.call<{ order?: { status: string }; status?: string }>(
    'GET',
    `/api/v1/business/${host.business.id}/orders/${order.id}`,
  );
  expect((r.order ?? r).status).toBe('ready');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('article', { name: orderName(order) })).toBeVisible({ timeout: 12_000 });
});

test('a long ticket continues in the next block with a "continued" header', async () => {
  test.skip(!pro, 'The KDS needs the Pro plan (set E2E_SUPER_ADMIN_EMAIL / _PASSWORD).');
  // Kitchen lines only: ready-to-serve drinks are not on the ticket at all.
  const items: Line[] = Array.from({ length: 14 }, (_, i) => ({
    ...paneer(1),
    modifiers: { specialInstructions: `Seat ${i + 1}` },
  }));
  const order = await createOrder(host, { orderType: 'takeaway', items });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await go('/kitchen-display/orders');
  const blocks = page.getByRole('article', { name: orderName(order) });
  await expect(blocks).toHaveCount(2);
  await expect(blocks.nth(1)).toContainText('continued');
  // The action sits on the last block only.
  await expect(blocks.nth(0).getByRole('button', { name: /^(Start all|Complete)/ })).toHaveCount(0);
});

test('a bill line is one Tab stop: its hover −/+ stays out of the Tab order (POS polish)', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await go('/pos');
  await page.locator('[data-tile-button]').filter({ hasText: 'Masala chai' }).filter({ visible: true }).first().click();
  await page.locator('[data-tile-button]').filter({ hasText: 'Lime soda' }).filter({ visible: true }).first().click();
  const bill = page.getByRole('complementary', { name: 'Order' });
  // Every quick stepper button is pointer-only.
  const quick = bill.locator('[role="group"][aria-hidden="true"] button');
  expect(await quick.count()).toBeGreaterThan(0);
  for (const b of await quick.all()) await expect(b).toHaveAttribute('tabindex', '-1');
  await expectNoA11yViolations(page);
});

test('the hall board lists recent pickups and can switch this screen to light (BE-ORD-07)', async () => {
  test.skip(!pro, 'The KDS needs the Pro plan (set E2E_SUPER_ADMIN_EMAIL / _PASSWORD).');
  const order = await createOrder(host, { orderType: 'takeaway', items: [chai(1)] });
  await allItems(host, order, 'ready');
  // Picked up = paid and handed over (QA P0-1: unpaid stays open).
  await payCash(host, order.id, await orderTotal(host, order.id));
  await orderStatus(host, order.id, 'completed');
  await page.setViewportSize({ width: 1280, height: 800 });
  await go('/kitchen-display/status');
  await expect(page.getByRole('region', { name: 'Picked up' }).getByText(callOf(order), { exact: true })).toBeVisible();
  // The staff board follows the app's theme until this screen picks its own
  // (OrderBoard `useSurfaceTheme`, since the public board shared it); the
  // public board is the one that is dark by default.
  const html = page.locator('html');
  const startedDark = ((await html.getAttribute('class')) ?? '').split(/\s+/).includes('dark');
  const [flip, back] = startedDark ? ['Light screen', 'Dark screen'] : ['Dark screen', 'Light screen'];
  const flipped = (h: typeof html) => (startedDark ? expect(h).not.toHaveClass(/dark/) : expect(h).toHaveClass(/dark/));
  await page.mouse.move(400, 400);
  await page.getByRole('button', { name: flip }).click();
  await flipped(html);
  await page.reload();
  await settle(page);
  await flipped(html);
  await expectNoA11yViolations(page);
  await page.mouse.move(420, 420);
  await page.getByRole('button', { name: back }).click();
});
