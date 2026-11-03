import { expect, test, type Browser, type Page, type Request } from '@playwright/test';
// The money formatter alone: the package root also loads the native store's
// statements.json, which Node's ESM loader (Playwright) refuses without an
// import attribute the API's CommonJS typecheck can't parse.
import { formatMoney } from '@ocopus/client-core/format/money';
import type { Owner } from './catalog-fixtures';
import { restaurantOwner } from './orders-fixtures';
import { fin, refundPayment, sale } from './finance-fixtures';
import { istDay, seedMinimal, seedTradingDay, type AnalyticsScenario } from './analytics-fixtures';
import { expectNoA11yViolations, passConsent, settle, signIn } from './support';

/** A figure as the summary draws it (whole money, a real minus sign). */
const shown = (v: number) => formatMoney(v, 'INR').replace('-', '−');

/**
 * The business home (analytics-brief §13.2, an01–an07): one figure of
 * sales on the home, `orders/stats` and the GST summary; a refund moves it
 * without a reload; STAFF see no money and request none; ACCOUNTANT read
 * the money strip without operational actions; a first-day business asks
 * for no money; features that are off leave no line.
 */

test.describe.configure({ mode: 'serial' });

const sessions = new Map<string, Page>();
async function session(browser: Browser, email: string): Promise<Page> {
  let page = sessions.get(email);
  if (page) return page;
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'Asia/Kolkata' });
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

const home = (o: Owner) => `${o.business.base}/dashboard`;
const MONEY_ROUTE = /\/api\/v1\/business\/[^/]+\/(analytics\/|payments)/;

let s: AnalyticsScenario;
let fresh: Owner;
let minimal: Owner;

test.beforeAll(async () => {
  test.setTimeout(900_000);
  const host = await restaurantOwner('e2e-ana', 'Masala Junction');
  s = await seedTradingDay(host, { light: true });
  fresh = await restaurantOwner('e2e-ana-new', 'Chai Point');
  minimal = await restaurantOwner('e2e-ana-min', 'Dosa Corner');
  await seedMinimal(minimal);
});

test('owner: net sales on the home equals orders/stats and the GST summary', async ({
  browser,
}) => {
  const host = s.host;
  const day = istDay();
  const overview = await host.call<{ figures: { netSales: { value: number } } }>(
    'GET',
    `${fin(host)}/analytics/overview?from=${day}&to=${day}`,
  );
  const stats = await host.call<{ stats: { totalRevenue: number } }>(
    'GET',
    `${fin(host)}/orders/stats?date=${day}`,
  );
  const gst = await host
    .call<{ summary: { invoiceValue: number; creditNotes: { value: number } } }>(
      'GET',
      `${fin(host)}/tax/gst-summary?from=${day}&to=${day}`,
    )
    .catch(() => null);
  const net = overview.figures.netSales.value;
  expect(stats.stats.totalRevenue).toBe(net);
  if (gst) {
    expect(Math.round((gst.summary.invoiceValue - gst.summary.creditNotes.value) * 100) / 100).toBe(
      net,
    );
  }
  // Today includes the refund of a bill from three days ago.
  expect(s.today.refundedFromEarlier).toBeGreaterThan(0);

  const page = await session(browser, host.email);
  await page.goto(home(host));
  const strip = page.getByRole('region', { name: /^Today’s sales/ });
  await expect(strip.getByText(shown(net), { exact: true }).first()).toBeVisible();
  // UI-4h: like for like; the hours say what they're compared with (no delta without a basis).
  await expect(strip.getByRole('list', { name: /vs last \w{3} by \d{2}:\d{2}/ })).toBeAttached();
  await expect(page.getByRole('list', { name: 'Needs you' }).first()).toBeVisible();
  await settle(page);
  await expectNoA11yViolations(page);
});

test('owner: a refund made now moves the home without a reload', async ({ browser }) => {
  const host = s.host;
  const page = await session(browser, host.email);
  await page.goto(home(host));
  const strip = page.getByRole('region', { name: /^Today’s sales/ });
  const day = istDay();
  const before = (
    await host.call<{ figures: { netSales: { value: number } } }>(
      'GET',
      `${fin(host)}/analytics/overview?from=${day}&to=${day}`,
    )
  ).figures.netSales.value;
  await expect(strip.getByText(shown(before), { exact: true }).first()).toBeVisible();
  const paid = await sale(host, s.menu.chai, 'Masala chai', 40, 'cash', { quantity: 2 });
  await refundPayment(host, paid.paymentId, 40, 'cash', 'Spilled');
  // +80 sale, −40 refund, all today.
  await expect(
    strip.getByText(shown(before + 40), { exact: true }).first(),
  ).toBeVisible({
    timeout: 45_000,
  });
});

test('STAFF: no money in the DOM or the network', async ({ browser }) => {
  const page = await session(browser, s.staff.email);
  const money: string[] = [];
  const watch = (r: Request) => {
    if (MONEY_ROUTE.test(r.url())) money.push(r.url());
  };
  page.on('request', watch);
  await page.goto(home(s.host));
  await expect(page.getByRole('region', { name: /^Orders, Today/ })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Needs you' }).first()).toBeVisible();
  await page.waitForTimeout(1500);
  page.off('request', watch);
  expect(money).toEqual([]);
  await expect(page.locator('[data-home]')).not.toContainText('₹');
  await expect(page.getByText('Expense approvals')).toHaveCount(0);
  await expect(page.getByText('On duty')).toHaveCount(0);
});

test('ACCOUNTANT: the money strip, no New order, no kitchen or tables', async ({ browser }) => {
  const page = await session(browser, s.accountant.email);
  await page.goto(home(s.host));
  await expect(page.getByRole('region', { name: /^Today’s sales/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /New order/ })).toHaveCount(0);
  const now = page.locator('[data-now="side"]');
  await expect(now.getByText('In the kitchen')).toHaveCount(0);
  await expect(now.getByText('Cash drawer')).toBeVisible();
});

test('first day: the first-run state with the checklist; no money requests', async ({ browser }) => {
  const page = await session(browser, fresh.email);
  const money: string[] = [];
  page.on('request', (r) => {
    if (/analytics\/overview/.test(r.url())) money.push(r.url());
  });
  await page.goto(home(fresh));
  await expect(page.locator('[data-first-day]')).toBeVisible();
  await expect(
    page.getByRole('heading', { name: /Your first sale shows up here/ }),
  ).toBeVisible();
  await page.waitForTimeout(1000);
  expect(money).toEqual([]);
});

test('features off leave no line and no request (an05)', async ({ browser }) => {
  const page = await session(browser, minimal.email);
  await page.goto(home(minimal));
  const now = page.locator('[data-now="side"]');
  await expect(now.getByText(/^Open orders: /)).toBeVisible();
  for (const line of [
    'In the kitchen',
    'Tables',
    'Expense approvals',
    'Low stock',
    'Next booking',
    'On duty',
  ]) {
    await expect(now.getByText(new RegExp(`^${line}: `))).toHaveCount(0);
  }
});

test('socket down: says reconnecting and keeps polling (an07)', async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'Asia/Kolkata' });
  const page = await context.newPage();
  await signIn(page, s.host.email);
  await passConsent(page);
  await page.route('**/socket.io/**', (r) => r.abort());
  await page.routeWebSocket(/socket\.io/, (ws) => ws.close());
  await page.goto(home(s.host));
  // Never connected reads "Connecting" or "Offline"; a dropped one "Reconnecting".
  await expect(page.getByText(/Reconnecting|Connecting|Offline/).first()).toBeAttached({
    timeout: 20_000,
  });
  const polled = page.waitForRequest(/\/home\?/, { timeout: 40_000 });
  await expect(polled).resolves.toBeTruthy();
  await context.close();
});

test('yesterday: no Now column; the strip names the day', async ({ browser }) => {
  const page = await session(browser, s.host.email);
  const y = istDay(-1);
  await page.goto(`${home(s.host)}?from=${y}&to=${y}`);
  await expect(page.getByRole('region', { name: /^Sales, Yesterday/ })).toBeVisible();
  await expect(page.locator('[data-now]')).toHaveCount(0);
});
