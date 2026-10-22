import { expect, test } from '@playwright/test';
import { apiSession, member } from './catalog-fixtures';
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
let staff: { email: string };

test.beforeAll(async () => {
  test.setTimeout(240_000);
  scenario = await seedTablesScenario(await tablesOwner('tables-queue'));
  accountant = await member(scenario.host, 'tables-queue-acct', 'accountant');
  staff = await member(scenario.host, 'tables-queue-staff', 'staff');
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

test('STAFF read a waitlist guest’s phone as its last four digits, live too; the owner sees it and can call', async ({
  browser,
}) => {
  const biz = `/api/v1/business/${scenario.host.business.id}`;
  type E = { id: string; customerName: string; customerPhone: string | null; customerPhoneMasked: string };
  // The STAFF screen is open first, so the party below reaches it over the socket.
  const sp = await s.page(browser, staff.email);
  await sp.setViewportSize({ width: 1280, height: 900 });
  await sp.goto(queue(scenario));
  await settle(sp);
  await expect(sp.getByRole('status').filter({ hasText: 'Live' })).toBeVisible({ timeout: 15_000 });
  const added = await scenario.host.call<{ entry: E }>('POST', `${biz}/waitlist`, {
    customerName: 'Priya Masked',
    customerPhone: '+919876543210',
    partySize: 2,
  });
  // The owner's own echo keeps the number.
  expect(added.entry.customerPhone).toBe('+919876543210');

  // Live (socket, masked room): last four only, no Call.
  await expect(sp.getByText('Priya Masked')).toBeVisible({ timeout: 5_000 });
  const row = sp.getByRole('listitem').filter({ hasText: 'Priya Masked' });
  await expect(row.getByTestId('wait-phone')).toHaveText('· •••• 3210');
  await expect(sp.locator('body')).not.toContainText('9876543210');
  await row.getByRole('button', { name: /More for Priya Masked/ }).click();
  await expect(sp.getByRole('menuitem', { name: /^Call/ })).toHaveCount(0);
  await sp.keyboard.press('Escape');
  await expectNoA11yViolations(sp);

  // HTTP: the queue and an action's echo, as STAFF.
  const staffCall = await apiSession(staff.email);
  const list = await staffCall<{ queue: E[] }>('GET', `${biz}/waitlist/active`);
  const mine = list.queue.find((e) => e.id === added.entry.id)!;
  expect(mine).toMatchObject({ customerPhone: null, customerPhoneMasked: '•••• 3210' });
  expect(JSON.stringify(list)).not.toContain('9876543210');
  const notified = await staffCall<{ entry: E }>('PATCH', `${biz}/waitlist/${added.entry.id}/notify`);
  expect(notified.entry.customerPhone).toBeNull();
  expect(notified.entry.customerPhoneMasked).toBe('•••• 3210');

  // The owner: the full number and Call in the row's menu.
  const op = await s.page(browser, scenario.host.email);
  await op.setViewportSize({ width: 1280, height: 900 });
  await op.goto(queue(scenario));
  await settle(op);
  const orow = op.getByRole('listitem').filter({ hasText: 'Priya Masked' });
  await expect(orow.getByTestId('wait-phone')).toHaveText('· +919876543210');
  await orow.getByRole('button', { name: /More for Priya Masked/ }).click();
  await expect(op.getByRole('menuitem', { name: 'Call Priya Masked' })).toBeVisible();
  await op.keyboard.press('Escape');
});

test('/waitlist redirects to /tables/waitlist', async ({ browser }) => {
  const page = await s.page(browser, scenario.host.email);
  await page.goto(`${scenario.host.business.base}/waitlist`);
  await expect(page).toHaveURL(/\/tables\/waitlist$/);
});
