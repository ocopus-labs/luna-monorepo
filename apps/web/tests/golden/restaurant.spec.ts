import { test, type Response } from '@playwright/test';
import type { Owner } from '../e2e/catalog-fixtures';
import {
  expect,
  goldenOwner,
  openPage,
  rupees,
  seedCatalog,
  serverOrder,
  signInAs,
  watchConsole,
} from './golden-fixtures';

// E2E-1 restaurant golden flow, in the browser over the real API and a
// production web build: open the till (cash drawer) → sell at the POS →
// take cash → the order is paid on the server, shows in Orders, and its cash
// is in the drawer's expected amount. The API-level money path (GST split,
// KOT, refunds, QR, offline replay) is frozen in apps/api/test/golden-*.

test.describe.configure({ mode: 'serial' });

let host: Owner;
const FLOAT = 1000;
const paise = (n: number) => Math.round(n * 100);

test.beforeAll(async () => {
  test.setTimeout(180_000);
  host = await goldenOwner('golden-rest', 'restaurant', 'QA Golden Restaurant');
  await seedCatalog(host, { name: 'Mains', requiresKitchen: true }, [
    { name: 'Masala dosa', price: 120 },
    { name: 'Paneer tikka', price: 260 },
  ]);
  // A counter sale: no table needed (a restaurant otherwise starts on dine-in).
  await host.call('PATCH', `/api/v1/business/${host.business.id}/settings`, {
    defaultOrderType: 'takeaway',
  });
});

test.beforeEach(async ({ page }) => {
  // Receipts and KOTs print through window.print; headless has no printer.
  await page.addInitScript(() => {
    window.print = () => {};
  });
});

test('restaurant: open the till, sell, take cash, the order is paid and listed', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const problems = watchConsole(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAs(page, host.email);

  // 1. Open the till: the cash drawer with a float.
  await openPage(page, host, '/cash-drawer');
  await expect(page.getByText('Closed', { exact: true })).toBeVisible();
  await expect(async () => {
    await page.getByRole('button', { name: 'Open drawer' }).click();
    await expect(page.getByRole('dialog', { name: 'Open the drawer' })).toBeVisible({
      timeout: 2_000,
    });
  }).toPass({ timeout: 20_000 });
  await page.getByLabel(/Opening float/).fill(String(FLOAT));
  await page.getByRole('dialog').getByRole('button', { name: 'Open drawer' }).click();
  await expect(page.getByRole('heading', { name: 'Reconciliation' })).toBeVisible();

  // 2. Sell: two dishes on the POS, priced by the server's quote.
  await openPage(page, host, '/pos');
  await expect(page.getByRole('searchbox', { name: 'Search the menu' })).toBeVisible();
  const ticket = page.getByRole('complementary', { name: 'Order' });
  const tile = (name: string) =>
    page.locator('[data-tile-button]').filter({ hasText: name }).filter({ visible: true }).first();
  await tile('Masala dosa').click();
  await tile('Paneer tikka').click();
  await expect(ticket.getByRole('button', { name: /Masala dosa/ })).toBeVisible();
  const total = ticket.locator('[data-quote-total]');
  await expect(total).toBeVisible();
  const shownTotal = rupees(await total.innerText());
  expect(shownTotal).toBeGreaterThanOrEqual(380);

  // 3. Pay: exact cash.
  const created = page.waitForResponse(
    (r: Response) => r.request().method() === 'POST' && /\/orders$/.test(new URL(r.url()).pathname),
  );
  await ticket.getByRole('button', { name: /^Charge/ }).click();
  const payment = page.getByRole('region', { name: 'Take payment' });
  await expect(payment).toBeVisible();
  const orderRes = await created;
  expect(orderRes.ok()).toBe(true);
  const placed = ((await orderRes.json()) as { order: { id: string } }).order;
  await payment.getByRole('button', { name: /^Record .* cash/ }).click();
  await expect(page.getByRole('region', { name: 'Paid' })).toBeVisible();

  // The server agrees: paid in full in cash, at the total the till showed.
  const order = await serverOrder(host, placed.id);
  expect(order.paymentStatus).toBe('paid');
  expect(paise(order.pricing.total)).toBe(paise(shownTotal));
  expect(order.items.map((i) => i.name).sort()).toEqual(['Masala dosa', 'Paneer tikka']);
  expect(order.payments?.map((p) => p.method)).toEqual(['cash']);

  // 4. The order appears in Orders.
  await openPage(page, host, '/orders');
  // Overview's live queue: the order's row links to it and says Paid.
  const row = page
    .getByRole('main')
    .getByRole('listitem')
    .filter({ has: page.locator(`a[href$="/orders/${order.id}"]`) });
  await expect(row).toBeVisible({ timeout: 20_000 });
  await expect(row).toContainText('Paid');
  await expect(row).toContainText('Masala dosa');

  // 5. Its cash is in the till.
  const drawer = await host.call<{ session: { expectedAmount: number } }>(
    'GET',
    `/api/v1/business/${host.business.id}/cash-drawer/current`,
  );
  expect(paise(drawer.session.expectedAmount)).toBe(paise(FLOAT + order.pricing.total));

  expect(problems).toEqual([]);
});

test('restaurant: a counter sale is paid now in one go (ORD-3b)', async ({ page }) => {
  test.setTimeout(180_000);
  const problems = watchConsole(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAs(page, host.email);
  const before = await host.call<{ session: { expectedAmount: number } }>(
    'GET',
    `/api/v1/business/${host.business.id}/cash-drawer/current`,
  );

  await openPage(page, host, '/pos');
  await expect(page.getByRole('searchbox', { name: 'Search the menu' })).toBeVisible();
  const ticket = page.getByRole('complementary', { name: 'Order' });
  await ticket.getByRole('button', { name: /^Order type:/ }).click();
  await page.getByRole('menuitem', { name: 'Counter' }).click();
  const tile = page
    .locator('[data-tile-button]')
    .filter({ hasText: 'Masala dosa' })
    .filter({ visible: true })
    .first();
  await tile.click();
  await tile.click();
  const total = ticket.locator('[data-quote-total]');
  await expect(total).toBeVisible();
  const shownTotal = rupees(await total.innerText());
  expect(shownTotal).toBeGreaterThanOrEqual(240);

  // Pay now: nothing is created until the tenders are chosen.
  const posts: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/(orders|payments)(\/split)?$/.test(new URL(r.url()).pathname))
      posts.push(new URL(r.url()).pathname);
  });
  await ticket.getByRole('button', { name: /^Pay now/ }).click();
  const panel = page.getByRole('region', { name: 'Pay now' });
  await expect(panel).toBeVisible();
  expect(posts).toEqual([]);
  // A restaurant's counter sale is never left unpaid.
  await expect(panel.locator('[data-counter-pay-later]')).toHaveCount(0);
  const handed = Math.ceil((shownTotal + 1) / 100) * 100;
  await panel.getByRole('button', { name: `₹${handed}`, exact: true }).click();
  await expect(panel.locator('[data-change]')).toContainText((handed - shownTotal).toFixed(2));
  if (process.env.GOLDEN_SHOT_DIR) {
    await page.screenshot({ path: `${process.env.GOLDEN_SHOT_DIR}/pay-now-panel.png` });
  }

  const created = page.waitForResponse(
    (r: Response) => r.request().method() === 'POST' && /\/orders$/.test(new URL(r.url()).pathname),
  );
  await panel.locator('[data-counter-pay-submit]').click();
  const res = await created;
  expect(res.ok()).toBe(true);
  const body = (await res.json()) as {
    order: { id: string };
    sale?: { change?: number; drawerRecorded?: boolean };
  };
  expect(body.sale?.change).toBeCloseTo(handed - shownTotal, 2);
  expect(body.sale?.drawerRecorded).toBe(true);
  await expect(page.getByRole('region', { name: 'Paid' })).toBeVisible();
  if (process.env.GOLDEN_SHOT_DIR) {
    await page.screenshot({ path: `${process.env.GOLDEN_SHOT_DIR}/pay-now-paid.png` });
  }
  // One request did it all: no separate payment call.
  expect(posts.filter((p) => /payments/.test(p))).toEqual([]);

  const order = (await serverOrder(host, body.order.id)) as Awaited<
    ReturnType<typeof serverOrder>
  > & { orderType?: string; invoiceNumber?: string | null };
  expect(order.orderType).toBe('counter');
  expect(order.status).toBe('completed');
  expect(order.paymentStatus).toBe('paid');
  expect(order.invoiceNumber).toMatch(/^INV\d{4}\//);
  expect(paise(order.pricing.total)).toBe(paise(shownTotal));
  expect(order.payments?.map((p) => p.method)).toEqual(['cash']);

  const after = await host.call<{ session: { expectedAmount: number } }>(
    'GET',
    `/api/v1/business/${host.business.id}/cash-drawer/current`,
  );
  expect(paise(after.session.expectedAmount)).toBe(
    paise(before.session.expectedAmount + order.pricing.total),
  );

  expect(problems).toEqual([]);
});
