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
let dishes: Record<string, string> = {};
const FLOAT = 1000;
const paise = (n: number) => Math.round(n * 100);

test.beforeAll(async () => {
  test.setTimeout(180_000);
  host = await goldenOwner('golden-rest', 'restaurant', 'QA Golden Restaurant');
  dishes = await seedCatalog(host, { name: 'Mains', requiresKitchen: true }, [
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
  // UI-4d: a drawer never opened is a first-run step; one closed before says "Closed".
  await expect(
    page
      .getByText('Closed', { exact: true })
      .or(page.getByText('The drawer hasn’t been opened yet'))
      .first(),
  ).toBeVisible();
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

  // 4b. We left the Paid screen without New order: back on the till, the
  // paid sale must not come back to be rung up a second time.
  await openPage(page, host, '/pos');
  await expect(page.getByRole('searchbox', { name: 'Search the menu' })).toBeVisible();
  const ticketAgain = page.getByRole('complementary', { name: 'Order' });
  await expect(ticketAgain.getByText('Tap an item or scan to start')).toBeVisible();
  await expect(ticketAgain.locator('[data-ticket-lines]')).toHaveCount(0);

  // 5. Its cash is in the till.
  const drawer = await host.call<{ session: { expectedAmount: number } }>(
    'GET',
    `/api/v1/business/${host.business.id}/cash-drawer/current`,
  );
  expect(paise(drawer.session.expectedAmount)).toBe(paise(FLOAT + order.pricing.total));

  expect(problems).toEqual([]);
});

test('restaurant: a round whose response is lost is retried after a reload and added once', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const problems = watchConsole(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAs(page, host.email);

  // An open order (a table's first round), placed through the API.
  const { order: open } = await host.call<{ order: { id: string } }>(
    'POST',
    `/api/v1/business/${host.business.id}/orders`,
    {
      orderType: 'takeaway',
      items: [
        { menuItemId: dishes['Masala dosa'], name: 'Masala dosa', quantity: 1, basePrice: 120 },
      ],
    },
  );

  // The first round reaches the server, but its answer never comes back.
  const keys: string[] = [];
  const roundPath = new RegExp(`/orders/${open.id}/items$`);
  let dropNext = true;
  await page.route(
    (url) => roundPath.test(url.pathname),
    async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      keys.push((route.request().postDataJSON() as { idempotencyKey: string }).idempotencyKey);
      if (!dropNext) return route.continue();
      dropNext = false;
      await route.fetch(); // the server adds the round…
      await route.abort('failed'); // …and the till never hears about it
    },
  );

  await openPage(page, host, `/pos?addTo=${open.id}`);
  const ticket = page.getByRole('complementary', { name: 'Order' });
  const tile = (name: string) =>
    page.locator('[data-tile-button]').filter({ hasText: name }).filter({ visible: true }).first();
  await expect(ticket.getByRole('button', { name: /Send round/ })).toBeVisible({ timeout: 20_000 });
  await tile('Paneer tikka').click();
  await expect(ticket.getByRole('button', { name: /Paneer tikka/ })).toBeVisible();
  await ticket.getByRole('button', { name: /Send round/ }).click();
  await expect(page.getByText("Couldn't confirm the round was added")).toBeVisible();
  expect(keys).toHaveLength(1);

  // The cashier reloads: the round and its key are still there, locked.
  await page.reload();
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  const again = page.getByRole('complementary', { name: 'Order' });
  await expect(again.getByRole('button', { name: /Paneer tikka/ })).toBeVisible({
    timeout: 20_000,
  });
  await again.getByRole('button', { name: /^Retry/ }).click();
  await expect(again.getByText('Tap an item or scan to start')).toBeVisible({ timeout: 20_000 });

  // The same key both times; the server added the round exactly once.
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  const order = await serverOrder(host, open.id);
  expect(order.items.map((i) => i.name).sort()).toEqual(['Masala dosa', 'Paneer tikka']);

  expect(problems.filter((p) => !/ERR_FAILED|WebSocket connection/.test(p))).toEqual([]);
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

  // A reload on the Paid screen (no New order) opens an empty till: the paid
  // counter sale is never offered again.
  await page.reload();
  await expect(page.getByRole('searchbox', { name: 'Search the menu' })).toBeVisible();
  await expect(ticket.getByText('Tap an item or scan to start')).toBeVisible();
  await expect(ticket.locator('[data-ticket-lines]')).toHaveCount(0);

  const order = (await serverOrder(host, body.order.id)) as Awaited<
    ReturnType<typeof serverOrder>
  > & { orderType?: string };
  expect(order.orderType).toBe('counter');
  expect(order.status).toBe('completed');
  expect(order.paymentStatus).toBe('paid');
  // Invoice numbering (GST on) is frozen in apps/api/test/golden-counter.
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

test('restaurant: a partial cash return, an exchange-credit return, and a new sale paid with the credit (ORD-4/5)', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const problems = watchConsole(page);
  const shots = process.env.GOLDEN_SHOT_DIR;
  const shot = async (name: string) => {
    if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
  };
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAs(page, host.email);
  const drawer = async () =>
    (
      await host.call<{ session: { expectedAmount: number } }>(
        'GET',
        `/api/v1/business/${host.business.id}/cash-drawer/current`,
      )
    ).session.expectedAmount;

  // 1. The bill: three dosas, a counter sale paid now in cash.
  await openPage(page, host, '/pos');
  const ticket = page.getByRole('complementary', { name: 'Order' });
  await ticket.getByRole('button', { name: /^Order type:/ }).click();
  await page.getByRole('menuitem', { name: 'Counter' }).click();
  const tile = (name: string) =>
    page.locator('[data-tile-button]').filter({ hasText: name }).filter({ visible: true }).first();
  for (let i = 0; i < 3; i++) await tile('Masala dosa').click();
  await expect(ticket.locator('[data-quote-total]')).toBeVisible();
  await ticket.getByRole('button', { name: /^Pay now/ }).click();
  const sold = page.waitForResponse(
    (r: Response) => r.request().method() === 'POST' && /\/orders$/.test(new URL(r.url()).pathname),
  );
  await page.getByRole('region', { name: 'Pay now' }).locator('[data-counter-pay-submit]').click();
  const billId = ((await (await sold).json()) as { order: { id: string } }).order.id;
  await expect(page.getByRole('region', { name: 'Paid' })).toBeVisible();
  // Next order: the till starts empty for the exchange later on.
  await page
    .getByRole('region', { name: 'Paid' })
    .getByRole('button', { name: /^New order/ })
    .click();
  const bill = await serverOrder(host, billId);
  expect(bill.paymentStatus).toBe('paid');

  // 2. Partial return in cash: one of the three, from the order page.
  const beforeCash = await drawer();
  await openPage(page, host, `/orders/${billId}`);
  await page.locator('[data-return-open]').click();
  const sheet = page.locator('[data-return-sheet]');
  await expect(sheet.locator('[data-return-line]')).toHaveCount(1);
  await sheet.locator('[data-return-line]').getByRole('checkbox').click();
  // Ticked = all 3 that can come back; down to 1.
  await sheet.getByRole('button', { name: 'One less Masala dosa' }).click();
  await sheet.getByRole('button', { name: 'One less Masala dosa' }).click();
  const quoted = page.waitForResponse(
    (r) => r.request().method() === 'POST' && /\/returns\/quote$/.test(new URL(r.url()).pathname),
  );
  await sheet.getByRole('radio', { name: 'Cash' }).click();
  const quote = (await (await quoted).json()) as { totalValue: number; lines: { qty: number }[] };
  await expect(sheet.locator('[data-return-total]')).toContainText(quote.totalValue.toFixed(2));
  await shot('return-sheet-cash');
  await sheet.locator('[data-return-review]').click();
  const returned = page.waitForResponse(
    (r) => r.request().method() === 'POST' && /\/returns$/.test(new URL(r.url()).pathname),
  );
  await sheet.locator('[data-return-confirm]').click();
  const cashReturn = (await (await returned).json()) as {
    salesReturn: {
      id: string;
      totalValue: string;
      settlement: string;
      lines: { quantity: number }[];
    };
  };
  await expect(sheet.locator('[data-return-done]')).toBeVisible();
  await shot('return-done-cash');
  expect(cashReturn.salesReturn.settlement).toBe('refund');
  expect(cashReturn.salesReturn.lines.map((l) => l.quantity)).toEqual([1]);
  // The return is worth exactly what the server quoted; the cash left the drawer.
  expect(paise(Number(cashReturn.salesReturn.totalValue))).toBe(paise(quote.totalValue));
  expect(paise(await drawer())).toBe(paise(beforeCash - quote.totalValue));
  await sheet.getByRole('button', { name: 'Done' }).click();

  // 3. The other two come back as exchange credit.
  await expect(page.locator('[data-order-returns]')).toContainText('Refund');
  await page.locator('[data-return-open]').click();
  await expect(sheet.locator('[data-return-line]')).toContainText('2 of 3 can still come back');
  await sheet.locator('[data-return-line]').getByRole('checkbox').click();
  await sheet.getByRole('radio', { name: 'Exchange credit' }).click();
  await expect(sheet.locator('[data-return-review]')).toBeEnabled();
  await sheet.locator('[data-return-review]').click();
  const exchanged = page.waitForResponse(
    (r) => r.request().method() === 'POST' && /\/returns$/.test(new URL(r.url()).pathname),
  );
  await sheet.locator('[data-return-confirm]').click();
  const credit = (await (await exchanged).json()) as {
    salesReturn: { id: string; creditAmount: string; settlement: string };
  };
  expect(credit.salesReturn.settlement).toBe('exchange_credit');
  const creditValue = Number(credit.salesReturn.creditAmount);
  await expect(sheet.locator('[data-credit-balance]')).toContainText(creditValue.toFixed(2));
  await shot('return-done-credit');

  // 4. Start the exchange sale: the till opens with the credit offered.
  await sheet.locator('[data-start-exchange]').click();
  await page.waitForURL(/\/pos(\?|$)/);
  await expect(page.getByRole('searchbox', { name: 'Search the menu' })).toBeVisible();
  // QA-F2 (POS-7): the till holds the credit; the address drops `?credit=`.
  await expect.poll(() => new URL(page.url()).searchParams.has('credit')).toBe(false);
  await ticket.getByRole('button', { name: /^Order type:/ }).click();
  await page.getByRole('menuitem', { name: 'Counter' }).click();
  await tile('Paneer tikka').click();
  await expect(ticket.locator('[data-quote-total]')).toBeVisible();
  const newTotal = rupees(await ticket.locator('[data-quote-total]').innerText());
  expect(newTotal).toBeGreaterThan(creditValue);
  await ticket.getByRole('button', { name: /^Pay now/ }).click();
  const pay = page.getByRole('region', { name: 'Pay now' });
  // QA-F2 (POS-2): the exchange's credit is applied as Pay now opens.
  await expect(pay.locator('[data-credit-applied]')).toBeVisible();
  await expect(pay.locator('[data-credit-applied]')).toContainText(creditValue.toFixed(2));
  // What is left to pay is the bill less the credit.
  await expect(pay.locator('[data-counter-total]')).toContainText(
    (newTotal - creditValue).toFixed(2),
  );
  await shot('pay-now-with-credit');
  const beforeSale = await drawer();
  const sale = page.waitForResponse(
    (r: Response) => r.request().method() === 'POST' && /\/orders$/.test(new URL(r.url()).pathname),
  );
  await pay.locator('[data-counter-pay-submit]').click();
  const saleRes = await sale;
  expect(saleRes.ok()).toBe(true);
  const saleId = ((await saleRes.json()) as { order: { id: string } }).order.id;
  await expect(page.getByRole('region', { name: 'Paid' })).toBeVisible();

  // The server: paid with the credit plus cash for the rest; the credit is spent;
  // only the cash reached the drawer.
  const newOrder = await serverOrder(host, saleId);
  expect(newOrder.paymentStatus).toBe('paid');
  expect(newOrder.payments?.map((p) => p.method).sort()).toEqual(['cash', 'return_credit']);
  const spent = await host.call<{ creditBalance: number }>(
    'GET',
    `/api/v1/business/${host.business.id}/returns/credits/${credit.salesReturn.id}`,
  );
  expect(spent.creditBalance).toBe(0);
  expect(paise(await drawer())).toBe(paise(beforeSale + newOrder.pricing.total - creditValue));

  // 5. Orders › Returns lists both.
  await openPage(page, host, '/orders/returns');
  await expect(page.locator('[data-returns-list] a[data-row-primary]')).toHaveCount(2);
  await shot('returns-list');
  await page.locator('[data-returns-list] a[data-row-primary]').first().click();
  await expect(page.locator('[data-return-detail]')).toContainText('Exchange credit');
  await shot('return-detail');

  // The realtime socket may be refused by the preview proxy while the page
  // navigates (the till opens from the return); that is not an app error.
  expect(problems.filter((p) => !/WebSocket connection to .*\/socket\.io\//.test(p))).toEqual([]);
});
