import { expect, test, type Browser, type Page, type Request } from '@playwright/test';
// The money formatter alone: the package root also loads the native store's
// statements.json, which Node's ESM loader (Playwright) refuses without an
// import attribute the API's CommonJS typecheck can't parse.
import { formatMoney } from '@ocopus/client-core/format/money';
import type { Owner } from './catalog-fixtures';
import { restaurantOwner } from './orders-fixtures';
import { fin, sale } from './finance-fixtures';
import {
  istDay,
  istInstant,
  retimeOrder,
  seedMinimal,
  seedTradingDay,
  type AnalyticsScenario,
} from './analytics-fixtures';
import { expectNoA11yViolations, passConsent, settle, signIn } from './support';

/**
 * The analytics page (analytics-brief §13.2, an09–an12): every widget follows
 * the range; the strip and the trend equal the API (and so the overview and
 * GST, proven in the API's parity spec); sources add up to net sales; a
 * 00:30 IST order sits on its business day, hour and weekday; drill-ins carry
 * the range; STAFF and ACCOUNTANT get the forbidden state and make no
 * analytics request; a business without expenses or inventory shows no cost
 * figure and no heatmap before two weeks.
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

const analytics = (o: Owner) => `${o.business.base}/dashboard/analytics`;
const ANALYTICS_ROUTE = /\/api\/v1\/business\/[^/]+\/analytics\//;

let s: AnalyticsScenario;
let minimal: Owner;
/** The day the 00:30 IST order was moved to (two days ago). */
const lateDay = () => istDay(-2);

test.beforeAll(async () => {
  test.setTimeout(900_000);
  const host = await restaurantOwner('e2e-anb', 'Masala Junction');
  s = await seedTradingDay(host, { light: true });
  // A 00:30 IST order: on the business clock it is that day, hour 0; in UTC
  // it is the evening before.
  const late = await sale(host, s.menu.thali, 'Veg thali', 280, 'upi', { quantity: 1 });
  await retimeOrder(late.orderId, istInstant(-2, '00:30'));
  minimal = await restaurantOwner('e2e-anb-min', 'Dosa Corner');
  await seedMinimal(minimal);
});

test('owner: the last 30 days on every request; strip and trend equal the API', async ({
  browser,
}) => {
  const host = s.host;
  const page = await session(browser, host.email);
  const from = istDay(-29);
  const to = istDay(0);
  const urls: string[] = [];
  const watch = (r: Request) => {
    if (ANALYTICS_ROUTE.test(r.url())) urls.push(r.url());
  };
  page.on('request', watch);
  await page.goto(analytics(host));
  const strip = page.getByRole('region', { name: /^Sales, Last 30 days/ });
  await expect(strip).toBeVisible();

  const api = await host.call<{
    figures: { netSales: { value: number } };
    summary: { bills: number };
  }>('GET', `${fin(host)}/analytics/sales?from=${from}&to=${to}`);
  const overview = await host.call<{ figures: { netSales: { value: number } } }>(
    'GET',
    `${fin(host)}/analytics/overview?from=${from}&to=${to}`,
  );
  const trend = await host.call<{ total: { netSales: number } }>(
    'GET',
    `${fin(host)}/analytics/trend?from=${from}&to=${to}`,
  );
  const sources = await host.call<{ total: { value: number }; rows: { value: number }[] }>(
    'GET',
    `${fin(host)}/analytics/breakdown?by=source&from=${from}&to=${to}`,
  );
  const net = api.figures.netSales.value;
  expect(overview.figures.netSales.value).toBe(net);
  expect(trend.total.netSales).toBe(net);
  expect(sources.total.value).toBe(net);
  expect(Math.round(sources.rows.reduce((a, r) => a + r.value * 100, 0)) / 100).toBe(net);
  await expect(strip.getByText(formatMoney(net, 'INR'), { exact: true }).first()).toBeVisible();
  // UI-4h: the comparison is on the header's meta line (a delta only with a basis).
  await expect(page.getByText(/vs previous 30 days/).first()).toBeVisible();

  await page.locator('[data-trend-chart]').waitFor();
  await page.locator('[data-section="items"]').waitFor();
  await page.waitForTimeout(1500);
  page.off('request', watch);
  const ranged = urls.filter((u) => !/overview/.test(u));
  expect(ranged.length).toBeGreaterThanOrEqual(5);
  for (const u of ranged) {
    expect(u).toContain(`from=${from}`);
    expect(u).toContain(`to=${to}`);
  }
  await settle(page);
  await expectNoA11yViolations(page);
});

test('the 00:30 IST order is on its own day, hour 0 and weekday in every widget', async ({
  browser,
}) => {
  const host = s.host;
  const day = lateDay();
  const trend = await host.call<{ points: { from: string; bills: number }[] }>(
    'GET',
    `${fin(host)}/analytics/trend?from=${istDay(-6)}&to=${istDay(0)}`,
  );
  const heat = await host.call<{ cells: { weekday: number; hour: number; orders: number }[] }>(
    'GET',
    `${fin(host)}/analytics/heatmap?from=${day}&to=${day}`,
  );
  const weekday = ((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
  expect(heat.cells.find((c) => c.weekday === weekday && c.hour === 0)?.orders).toBe(1);
  // Nothing in hour 0 of the UTC day before.
  const prevWeekday = ((weekday + 5) % 7) + 1;
  expect(heat.cells.find((c) => c.weekday === prevWeekday && c.hour === 19)?.orders ?? 0).toBe(0);
  expect(trend.points.find((p) => p.from === day)?.bills ?? 0).toBeGreaterThanOrEqual(1);

  // The trend (its text equivalent) lists that day, on the business calendar.
  const page = await session(browser, host.email);
  await page.goto(`${analytics(host)}?from=${day}&to=${day}`);
  const label = new Intl.DateTimeFormat('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${day}T00:00:00Z`));
  const trendTable = page.getByRole('table', { name: /^Net sales by day/ }).first();
  await expect(trendTable.getByRole('rowheader', { name: label })).toBeAttached();
  await expect(trendTable.getByRole('rowheader')).toHaveCount(1);
});

test('drill-ins carry the range; compare=week reaches every comparing request', async ({
  browser,
}) => {
  const host = s.host;
  const page = await session(browser, host.email);
  const from = istDay(-6);
  const to = istDay(0);
  await page.goto(`${analytics(host)}?from=${from}&to=${to}`);
  const strip = page.getByRole('region', { name: /^Sales, Last 7 days/ });
  await expect(strip).toBeVisible();
  const bills = strip.getByRole('link', { name: /See the bills/ });
  await expect(bills).toHaveAttribute(
    'href',
    new RegExp(`date=${from}\\.\\.${to}&status=completed`),
  );

  const seen: string[] = [];
  page.on('request', (r) => {
    if (/analytics\/(sales|trend)/.test(r.url())) seen.push(r.url());
  });
  await page.getByRole('radio', { name: 'vs same period last week' }).click();
  await expect(page).toHaveURL(/compare=week/);
  await expect(strip.getByText(/vs the same days last week/).first()).toBeVisible();
  await expect
    .poll(() => seen.filter((u) => u.includes('compare=week')).length)
    .toBeGreaterThanOrEqual(2);
});

test('STAFF and ACCOUNTANT: the forbidden state, and no analytics request', async ({ browser }) => {
  for (const who of [s.staff, s.accountant]) {
    const page = await session(browser, who.email);
    const calls: string[] = [];
    const watch = (r: Request) => {
      if (ANALYTICS_ROUTE.test(r.url()) && !/overview/.test(r.url())) calls.push(r.url());
    };
    page.on('request', watch);
    await page.goto(analytics(s.host));
    await expect(
      page.getByRole('heading', { name: /Analytics is for managers and owners/ }),
    ).toBeVisible();
    await page.waitForTimeout(1000);
    page.off('request', watch);
    expect(calls).toEqual([]);
    await expect(page.getByText('₹')).toHaveCount(0);
  }
});

test('features off and a young business: no cost figures, no heatmap yet', async ({ browser }) => {
  const page = await session(browser, minimal.email);
  await page.goto(analytics(minimal));
  await expect(page.getByRole('region', { name: /^Sales, Last 30 days/ })).toBeVisible();
  await expect(page.locator('[data-section="costs"]')).toHaveCount(0);
  await expect(page.getByText(/Profit|Cost of sales|Food cost|Wastage/)).toHaveCount(0);
  await expect(page.getByText(/needs two weeks of orders/)).toBeVisible();
  // POS only: no "sales by source" split to show.
  await expect(page.locator('[data-section="sources"]')).toHaveCount(0);
});
