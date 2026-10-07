import { expect, test } from '@playwright/test';
import { member } from './catalog-fixtures';
import { seedTablesScenario, sessions, tablesOwner, type TablesScenario } from './tables-fixtures';
import { expectNoA11yViolations, settle } from './support';

// PRD 05 §12 for the waitlist: live across two devices, poll when the
// socket is blocked (and never "Live"), seat to a table starts an empty
// session, notify has no SMS copy, undo on remove, ACCOUNTANT forbidden with
// no request, and axe.

test.describe.configure({ mode: 'serial' });
const s = sessions();
let scenario: TablesScenario;
let accountant: { email: string };

test.beforeAll(async () => {
  test.setTimeout(240_000);
  scenario = await seedTablesScenario(await tablesOwner('tables-queue'));
  accountant = await member(scenario.host, 'tables-queue-acct', 'accountant');
});
test.afterAll(() => s.close());

const queue = (sc: TablesScenario) => `${sc.host.business.base}/tables/waitlist`;

test('the queue shows waited time, the quote and the notified party; no SMS anywhere', async ({ browser }) => {
  const page = await s.page(browser, scenario.host.email);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(queue(scenario));
  await settle(page);
  await expect(page.getByText('Kapoor family')).toBeVisible();
  await expect(page.getByText(/Waiting \d+ min/).first()).toBeVisible();
  await expect(page.getByText(/Notified \d+ min ago/)).toBeVisible();
  await expect(page.getByText(/SMS/i)).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Live' })).toBeVisible({ timeout: 15_000 });
  await expectNoA11yViolations(page);
});

test('a party added on another device appears live; notify says tell them in person', async ({ browser }) => {
  const page = await s.page(browser, scenario.host.email);
  await page.goto(queue(scenario));
  await scenario.host.call('POST', `/api/v1/business/${scenario.host.business.id}/waitlist`, { customerName: 'Live Guest', partySize: 2 });
  await expect(page.getByText('Live Guest')).toBeVisible({ timeout: 5_000 });
  const row = page.getByRole('listitem').filter({ hasText: 'Live Guest' });
  await row.getByRole('button', { name: 'Notify' }).click();
  await expect(page.getByText('Marked as notified — tell the guest in person.')).toBeVisible();
  await expect(page.getByText(/SMS/i)).toHaveCount(0);
});

test('with the socket blocked the queue still updates by poll and is not "Live"', async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.route('**/socket.io/**', (r) => r.abort());
  const signedIn = await s.page(browser, scenario.host.email);
  await context.addCookies(await signedIn.context().cookies());
  await page.goto(queue(scenario));
  await expect(page.getByRole('status').filter({ hasText: /Live updates unavailable|Reconnecting|Offline|Connecting/ })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('status').filter({ hasText: /^Live$/ })).toHaveCount(0);
  await scenario.host.call('POST', `/api/v1/business/${scenario.host.business.id}/waitlist`, { customerName: 'Polled Guest', partySize: 2 });
  await expect(page.getByText('Polled Guest')).toBeVisible({ timeout: 20_000 });
  await context.close();
});

test('seat to a table: the table is seated with an empty session', async ({ browser }) => {
  const page = await s.page(browser, scenario.host.email);
  await page.goto(queue(scenario));
  const row = page.getByRole('listitem').filter({ hasText: 'Ravi' });
  await row.getByRole('button', { name: 'Seat', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: /Seat Ravi/ });
  await sheet.getByRole('button', { name: /^T1,/ }).click();
  await sheet.getByRole('button', { name: /^Seat at T1/ }).click();
  await expect(page.getByText('Ravi seated at T1')).toBeVisible({ timeout: 15_000 });
  const t = await scenario.host.call<{ table?: { status: string; currentSession?: { orderId?: string } }; status?: string; currentSession?: { orderId?: string } }>(
    'GET',
    `/api/v1/business/${scenario.host.business.id}/tables/${scenario.tables.T1}`,
  );
  const table = t.table ?? t;
  expect(table.status).toBe('occupied');
  expect(table.currentSession?.orderId ?? null).toBeNull();
});

test('remove waits 5 s and Undo keeps the party', async ({ browser }) => {
  const page = await s.page(browser, scenario.host.email);
  await page.goto(queue(scenario));
  let sent = false;
  page.on('request', (r) => {
    if (r.url().endsWith(`/waitlist/${scenario.waitlist.kapoor}/cancel`)) sent = true;
  });
  const row = page.getByRole('listitem').filter({ hasText: 'Kapoor family' });
  await row.getByRole('button', { name: /More for Kapoor/ }).click();
  await page.getByRole('menuitem', { name: 'Remove from the list' }).click();
  await expect(page.getByText('Kapoor family', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByText('Kapoor family', { exact: true })).toBeVisible();
  await page.waitForTimeout(5_500);
  expect(sent).toBe(false);
});

test('ACCOUNTANT: no Waitlist tab and a forbidden state with no request', async ({ browser }) => {
  const page = await s.page(browser, accountant.email);
  let requested = false;
  page.on('request', (r) => {
    if (r.url().includes('/waitlist/active')) requested = true;
  });
  await page.goto(`${scenario.host.business.base}/tables/layout`);
  await expect(page.getByRole('link', { name: /^Waitlist/ })).toHaveCount(0);
  await page.goto(queue(scenario));
  await expect(page.getByText("You can't open the waitlist")).toBeVisible();
  expect(requested).toBe(false);
});

test('/waitlist redirects to /tables/waitlist', async ({ browser }) => {
  const page = await s.page(browser, scenario.host.email);
  await page.goto(`${scenario.host.business.base}/waitlist`);
  await expect(page).toHaveURL(/\/tables\/waitlist$/);
});
