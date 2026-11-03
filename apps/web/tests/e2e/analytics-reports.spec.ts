import { readFile } from 'node:fs/promises';
import { expect, test, type Browser, type Page, type Request } from '@playwright/test';
// The money formatter alone: the package root also loads the native store's
// statements.json, which Node's ESM loader (Playwright) refuses without an
// import attribute the API's CommonJS typecheck can't parse.
import { formatMoney } from '@ocopus/client-core/format/money';
import type { Owner } from './catalog-fixtures';
import { restaurantOwner } from './orders-fixtures';
import { fin } from './finance-fixtures';
import { istDay, seedTradingDay, type AnalyticsScenario } from './analytics-fixtures';
import { expectNoA11yViolations, passConsent, settle, signIn } from './support';

/**
 * Reports, the builder and the exports (analytics-brief §13.2, an13–an18,
 * §11):
 *  - the hub's summary rows equal `analytics/report`, and the reconciliation
 *    line closes on server values;
 *  - the report CSV's first line names the period and timezone; the sales
 *    register downloads under business-day names, ACCOUNTANT included;
 *  - ACCOUNTANT gets the accountant hub (summary, GST, Exports) and no
 *    request for the rest; STAFF the forbidden state and no request;
 *  - the builder honours `paymentMethod`, refuses an injected filter value,
 *    and the 366/367-day boundary holds on every range route.
 */

test.describe.configure({ mode: 'serial' });

const sessions = new Map<string, Page>();
async function session(browser: Browser, email: string): Promise<Page> {
  let page = sessions.get(email);
  if (page) return page;
  const context = await browser.newContext({
    reducedMotion: 'reduce',
    timezoneId: 'Asia/Kolkata',
    acceptDownloads: true,
  });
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

const reports = (o: Owner) => `${o.business.base}/dashboard/reports`;
const builder = (o: Owner) => `${o.business.base}/dashboard/reports/builder`;
const ANALYTICS_ROUTE = /\/api\/v1\/business\/[^/]+\/analytics\//;

interface Hub {
  summary: { netSales: number; grossSales: number; refunds: number; bills: number };
  reconciliation: { itemSales: number; other: number; netSales: number };
  range: { from: string; to: string; timeZone: string };
  view: 'full' | 'summary';
  daily: unknown[] | null;
}

let s: AnalyticsScenario;

test.beforeAll(async () => {
  test.setTimeout(900_000);
  const host = await restaurantOwner('e2e-anc', 'Masala Junction');
  s = await seedTradingDay(host, { light: true });
});

test('owner: the summary equals analytics/report; the reconciliation closes', async ({
  browser,
}) => {
  const host = s.host;
  const page = await session(browser, host.email);
  const from = istDay(-29);
  const to = istDay(0);
  await page.goto(reports(host));
  const summary = page.locator('[data-summary]');
  await expect(summary).toBeVisible();
  const api = await host.call<Hub>('GET', `${fin(host)}/analytics/report?from=${from}&to=${to}`);
  expect(api.view).toBe('full');
  expect(api.summary.netSales).toBe(api.reconciliation.netSales);
  // UI-4h: net sales is the summary's lead (compact from ₹1L, exact for screen readers).
  await expect(summary).toContainText(formatMoney(api.summary.netSales, 'INR'));
  // The GST-order facts and the bridge (a waterfall ending in net sales) sit together.
  const bridge = page.locator('[data-reconciliation]');
  const fact = (label: string) =>
    bridge.locator('div', { has: page.getByText(label, { exact: true }) }).last();
  await expect(fact('Gross sales')).toContainText(formatMoney(api.summary.grossSales, 'INR'));
  // QA-F3 DSH-5: the bridge is labelled parts ending in Net sales (its text equivalent).
  await expect(bridge).toContainText(formatMoney(api.summary.netSales, 'INR'));
  expect(api.reconciliation.other).toBe(0);
  // The daily table is the chart's text equivalent, one row per day.
  await page.getByRole('radio', { name: 'Table' }).first().click();
  // UI-4h: header + one row per day (the totals are the summary's, not a table row).
  await expect(page.getByRole('table', { name: /^Daily sales/ }).getByRole('row')).toHaveCount(
    30 + 1,
  );
  await settle(page);
  await expectNoA11yViolations(page);
});

test('the report CSV names the period and timezone on its first line', async ({ browser }) => {
  const host = s.host;
  const page = await session(browser, host.email);
  const from = istDay(-6);
  const to = istDay(0);
  await page.goto(`${reports(host)}?from=${from}&to=${to}`);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Export', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(`sales-report-${from}-to-${to}.csv`);
  const text = await readFile((await download.path()) as string, 'utf8');
  const [first, header] = text.split('\n');
  expect(first).toBe(`Sales report,${from} to ${to},Asia/Kolkata`);
  expect(header).toBe('Section,Metric,Value,Currency');
  expect(text).toMatch(/^Summary,Net sales,-?\d+\.\d{2},INR$/m);
});

test('the sales register downloads under business-day names, every bill and credit note', async ({
  browser,
}) => {
  const host = s.host;
  const page = await session(browser, host.email);
  const from = istDay(-29);
  const to = istDay(0);
  await page.goto(reports(host));
  const sales = page.locator('[data-section="quick"] li', { hasText: 'Sales' }).first();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    sales.getByRole('link', { name: 'Download CSV' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(`sales-${from}-to-${to}.csv`);
  const text = await readFile((await download.path()) as string, 'utf8');
  const lines = text.trim().split('\n');
  expect(lines[0]).toBe(
    'Document,Invoice no,Credit note no,Date,Time,Order no,Source,Type,Status,Gross,Discount,Service charge,Tax,Refunded,Net,Currency,Customer',
  );
  expect(lines[0]).not.toMatch(/phone|email/i);
  const hub = await host.call<Hub>('GET', `${fin(host)}/analytics/report?from=${from}&to=${to}`);
  // Σ Net over the file is the period's net sales (BE-ANA-16).
  const net =
    lines
      .slice(1)
      .map((l) => l.split(','))
      .filter((c) => c[15] === 'INR')
      .reduce((a, c) => a + Math.round(Number(c[14]) * 100), 0) / 100;
  expect(net).toBe(hub.summary.netSales);
  expect(lines.some((l) => l.startsWith('Credit note,'))).toBe(true);
});

test('ACCOUNTANT: the accountant hub, the sales register, and no other request', async ({
  browser,
}) => {
  const page = await session(browser, s.accountant.email);
  const calls: string[] = [];
  const watch = (r: Request) => {
    if (ANALYTICS_ROUTE.test(r.url())) calls.push(new URL(r.url()).pathname);
  };
  page.on('request', watch);
  await page.goto(reports(s.host));
  await expect(page.locator('[data-summary]')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open GST' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open Exports' })).toBeVisible();
  for (const section of ['daily', 'items', 'methods', 'staff', 'quick', 'saved']) {
    await expect(page.locator(`[data-section="${section}"]`)).toHaveCount(0);
  }
  await page.waitForTimeout(1000);
  page.off('request', watch);
  expect([...new Set(calls)].every((p) => p.endsWith('/analytics/report'))).toBe(true);
  const api = await s.accountant.call<Hub>(
    'GET',
    `${fin(s.host)}/analytics/report?from=${istDay(-6)}&to=${istDay(0)}`,
  );
  expect(api.view).toBe('summary');
  expect(api.daily).toBeNull();
  // D9: the sales register is the accountant's too.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Download CSV' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(
    /^sales-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/,
  );
  // The builder is not.
  await page.goto(builder(s.host));
  await expect(
    page.getByRole('heading', { name: /report builder is for managers and owners/ }),
  ).toBeVisible();
});

test('STAFF: the forbidden state and no analytics request', async ({ browser }) => {
  const page = await session(browser, s.staff.email);
  const calls: string[] = [];
  page.on('request', (r) => {
    if (ANALYTICS_ROUTE.test(r.url()) && !/overview/.test(r.url())) calls.push(r.url());
  });
  await page.goto(reports(s.host));
  await expect(
    page.getByRole('heading', { name: /Reports are for managers, owners and accountants/ }),
  ).toBeVisible();
  await page.waitForTimeout(1000);
  expect(calls).toEqual([]);
  await expect(page.getByText('₹')).toHaveCount(0);
});

test('builder: paymentMethod=card is card only; an injected value is refused', async ({
  browser,
}) => {
  const host = s.host;
  const from = istDay(-29);
  const to = istDay(0);
  const q = (filters: Record<string, string>) => ({
    dimensions: ['paymentMethod'],
    metrics: ['grossSales', 'netSales'],
    filters: { from, to, ...filters },
  });
  const all = await host.call<{
    result: { rows: { keys: string[]; metrics: Record<string, number> }[] };
  }>('POST', `${fin(host)}/analytics/reports/query`, q({}));
  const card = await host.call<{
    result: {
      rows: { keys: string[]; metrics: Record<string, number> }[];
      totals: Record<string, number>;
    };
  }>('POST', `${fin(host)}/analytics/reports/query`, q({ paymentMethod: 'card' }));
  expect(card.result.rows.map((r) => r.keys[0])).toEqual(['card']);
  const cardAll = all.result.rows.find((r) => r.keys[0] === 'card');
  expect(card.result.totals.grossSales).toBe(cardAll?.metrics.grossSales ?? 0);
  await expect(
    host.call('POST', `${fin(host)}/analytics/reports/query`, q({ staffId: "x' OR '1'='1" })),
  ).rejects.toThrow(/: 400 .*not a staff id/);

  // The same through the page: rows by payment method, card only.
  const page = await session(browser, host.email);
  await page.goto(builder(host));
  await page.getByRole('button', { name: /^Group by/ }).click();
  await page.getByRole('option', { name: 'Payment method' }).click();
  await page.getByRole('button', { name: /^Payment method/ }).click();
  await page.getByRole('option', { name: 'Card' }).click();
  await page.getByRole('button', { name: 'Run' }).click();
  const table = page.getByRole('table', { name: 'Report result' });
  await expect(table).toBeVisible();
  // Header + the card row (the server's totals are a footnote since UI-4h).
  await expect(table.getByRole('row')).toHaveCount(2);
  await expect(table.getByRole('cell', { name: 'Card', exact: true })).toBeVisible();
  await settle(page);
  await expectNoA11yViolations(page);
});

test('366 days is accepted, 367 is a 400 on the report, the builder and the register', async () => {
  const host = s.host;
  const to = istDay(0);
  const shift = (days: number) =>
    new Date(Date.parse(`${to}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
  const ok = shift(365);
  const tooLong = shift(366);
  await expect(
    host.call('GET', `${fin(host)}/analytics/report?from=${ok}&to=${to}`),
  ).resolves.toBeTruthy();
  for (const call of [
    () => host.call('GET', `${fin(host)}/analytics/report?from=${tooLong}&to=${to}`),
    () =>
      host.call('POST', `${fin(host)}/analytics/reports/query`, {
        dimensions: ['date'],
        metrics: ['netSales'],
        filters: { from: tooLong, to },
      }),
    () => host.call('GET', `${fin(host)}/orders/export?from=${tooLong}&to=${to}`),
  ]) {
    await expect(call()).rejects.toThrow(/400.*FINANCE_RANGE_INVALID/);
  }
});
