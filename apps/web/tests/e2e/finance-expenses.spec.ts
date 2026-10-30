import { expect, test, type Page } from '@playwright/test';
import type { Owner } from './catalog-fixtures';
import { PASSWORD, expectNoA11yViolations, passConsent, settle } from './support';
import { teamMember, teamOwner, type TeamMemberFixture } from './team-fixtures';
import {
  addExpense,
  enableExpenses,
  exp,
  istKey,
  seedCategories,
  type Categories,
} from './expense-fixtures';

/**
 * Finance phase B (finance-brief §8.3, D8 as amended): an owner's expense is
 * saved approved with no approval step; a staff expense waits for a manager
 * or owner; a manager's waits for an owner and the manager can't approve
 * their own; rejecting needs a reason; a monthly repeat is badged and
 * stopped; a past day is a link; the accountant reads and exports only; with
 * the feature off the page says so.
 */
test.describe.configure({ mode: 'serial' });

let host: Owner;
let cat: Categories;
let ravi: TeamMemberFixture;
let priya: TeamMemberFixture;
let neha: TeamMemberFixture;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  host = await teamOwner('e2e-exp', 'Masala Junction', 'Asha Kulkarni');
  await enableExpenses(host);
  cat = await seedCategories(host);
  ravi = await teamMember(host, 'e2e-exp-ravi', 'manager', 'Ravi Menon');
  priya = await teamMember(host, 'e2e-exp-priya', 'staff', 'Priya Sharma');
  neha = await teamMember(host, 'e2e-exp-neha', 'accountant', 'Neha Gupta');
});

async function login(page: Page, email: string) {
  test.setTimeout(300_000);
  for (let attempt = 0; ; attempt++) {
    await page.goto('/login');
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    const ok = await page
      .waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 15_000 })
      .then(() => true)
      .catch(() => false);
    if (ok) break;
    if (attempt >= 5) throw new Error(`Could not sign in as ${email}`);
    await page.waitForTimeout(20_000);
  }
  await passConsent(page);
}

const inr = (n: number) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(n);

async function openAdd(page: Page) {
  await expect(async () => {
    await page.getByRole('button', { name: 'Add expense' }).first().click();
    await expect(page.getByRole('dialog', { name: 'Add expense' })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  return page.getByRole('dialog', { name: 'Add expense' });
}

test('owner: an expense they add is approved straight away, with no approval step', async ({
  page,
}) => {
  await login(page, host.email);
  await page.goto(`${host.business.base}/expenses`);
  await settle(page);
  const sheet = await openAdd(page);
  await expect(
    sheet.getByText('Saved as approved: an owner’s expenses don’t need approval.'),
  ).toBeVisible();
  await expectNoA11yViolations(page);
  await sheet.getByLabel('Title').fill('Deep-clean of the kitchen');
  await sheet.getByLabel('Amount').fill('4500');
  await sheet.getByRole('button', { name: 'Add expense' }).click();

  const detail = page.getByRole('dialog').filter({ hasText: 'Deep-clean of the kitchen' });
  await expect(detail.getByText(inr(4500))).toBeVisible();
  await expect(detail.getByText('Approved', { exact: true }).first()).toBeVisible();
  await expect(detail.getByText('Approved when added')).toBeVisible();
  await expect(detail.getByText(/Waiting for/)).toHaveCount(0);
  // Owners mark paid.
  await detail.getByRole('button', { name: 'Mark paid' }).click();
  await expect(detail.getByText('Marked paid')).toBeVisible();
});

test('staff add on a past day; the filter and the day survive a reload; a manager approves', async ({
  page,
}) => {
  const day = istKey(-3);
  await login(page, priya.email);
  await page.goto(`${host.business.base}/expenses?date=${day}`);
  await settle(page);
  const sheet = await openAdd(page);
  await expect(sheet.getByText('A manager or owner approves it.')).toBeVisible();
  await expect(sheet.getByLabel('Date')).toHaveValue(day);
  await sheet.getByLabel('Title').fill('Vegetables from the market');
  await sheet.getByLabel('Amount').fill('2340');
  await sheet.getByRole('button', { name: 'Add expense' }).click();
  await expect(page.getByRole('dialog').getByText('Waiting for a manager or owner')).toBeVisible();
  await page.keyboard.press('Escape');

  // UI-4c: the status filter is a segmented control (radios) on the shared table.
  await page
    .getByRole('radio', { name: /Pending/ })
    .first()
    .click();
  await expect(page).toHaveURL(
    new RegExp(`date=${day}.*status=pending|status=pending.*date=${day}`),
  );
  await page.reload();
  await settle(page);
  await expect(
    page.getByRole('table').getByRole('link', { name: 'Vegetables from the market' }),
  ).toBeVisible();
  // STAFF have no approvals tab.
  await expect(page.getByRole('link', { name: /Approvals/ })).toHaveCount(0);

  await page.context().clearCookies();
  await login(page, ravi.email);
  await page.goto(`${host.business.base}/expenses/approvals`);
  await settle(page);
  const row = page.getByRole('row').filter({ hasText: 'Vegetables from the market' });
  await row.getByRole('button', { name: 'Approve' }).click();
  await expect(row).toHaveCount(0);
});

test('a manager’s expense waits for an owner; the manager can’t approve their own', async ({
  page,
  request,
}) => {
  const own = await addExpense(ravi.call, host, {
    title: 'Staff lunch, double shift',
    amount: 640,
    categoryId: cat.staff,
    expenseDate: istKey(),
  });
  await login(page, ravi.email);
  await page.goto(`${host.business.base}/expenses/approvals`);
  await settle(page);
  const row = page.getByRole('row').filter({ hasText: 'Staff lunch, double shift' });
  await expect(row.getByText('Yours')).toBeVisible();
  await expect(row.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await expectNoA11yViolations(page);

  // A forced call is refused by the server.
  const forced = await page.evaluate(
    async ([path]: [string]) => {
      const r = await fetch(path, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      return { status: r.status, body: await r.json() };
    },
    [`${exp(host)}/${own.id}/approve`] as [string],
  );
  expect(forced.status).toBe(403);
  expect(['EXPENSE_APPROVER_REQUIRED', 'EXPENSE_SELF_APPROVAL']).toContain(forced.body.code);
  void request;

  await page.goto(`${host.business.base}/expenses?expense=${own.id}`);
  await expect(page.getByRole('dialog').getByText('Waiting for an owner')).toBeVisible();

  // The owner approves it from the queue.
  await page.context().clearCookies();
  await login(page, host.email);
  await page.goto(`${host.business.base}/expenses/approvals`);
  await settle(page);
  await page
    .getByRole('row')
    .filter({ hasText: 'Staff lunch, double shift' })
    .getByRole('button', { name: 'Approve' })
    .click();
  await expect(page.getByRole('row').filter({ hasText: 'Staff lunch, double shift' })).toHaveCount(
    0,
  );
});

test('reject needs a reason, and the reason is in the timeline', async ({ page }) => {
  const e = await addExpense(priya.call, host, {
    title: 'Kitchen tap repair',
    amount: 1200,
    categoryId: cat.repairs,
    expenseDate: istKey(),
  });
  await login(page, ravi.email);
  await page.goto(`${host.business.base}/expenses?expense=${e.id}`);
  const sheet = page.getByRole('dialog').filter({ hasText: 'Kitchen tap repair' });
  await sheet.getByRole('button', { name: 'Reject' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByRole('button', { name: 'Reject' })).toBeDisabled();
  await dialog.getByLabel('Reason').fill('Already paid from petty cash');
  await dialog.getByRole('button', { name: 'Reject' }).click();
  await expect(page.getByText('Rejected: Already paid from petty cash')).toBeVisible();
});

test('a monthly repeat is badged and can be stopped', async ({ page }) => {
  await login(page, host.email);
  await page.goto(`${host.business.base}/expenses`);
  await settle(page);
  const sheet = await openAdd(page);
  await sheet.getByLabel('Title').fill('Shop rent');
  await sheet.getByLabel('Amount').fill('45000');
  await sheet.getByRole('switch', { name: 'Repeat this expense' }).click();
  await sheet.getByRole('button', { name: 'Add expense' }).click();
  const detail = page.getByRole('dialog').filter({ hasText: 'Shop rent' });
  await expect(detail.getByText('Repeats monthly')).toBeVisible();
  await detail.getByRole('button', { name: 'Stop repeating' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Stop repeating' }).click();
  await expect(detail.getByText('Repeats monthly')).toHaveCount(0);
});

test('accountant reads and exports, and adds nothing', async ({ page }) => {
  await login(page, neha.email);
  await page.goto(`${host.business.base}/expenses/month`);
  await settle(page);
  await expect(page.getByRole('heading', { name: 'By category' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add expense' })).toHaveCount(0);
  // UI-4c: Export sits in the page's overflow menu and downloads the server's file.
  const exported = page.waitForEvent('download', { timeout: 60_000 });
  // A click before hydration does nothing; try until the menu opens.
  await expect(async () => {
    await page.getByRole('button', { name: 'More expense actions' }).click();
    await expect(page.getByRole('menuitem', { name: 'Export CSV' })).toBeVisible({
      timeout: 2_000,
    });
  }).toPass({ timeout: 20_000 });
  await page.getByRole('menuitem', { name: 'Export CSV' }).click();
  const href = (await exported).url();
  expect(href).toContain('/expenses/export?');
  expect(href).toContain('status=approved%2Cpaid');
});

test('with Expenses off the page says so', async ({ page }) => {
  const quiet = await teamOwner('e2e-exp-off', 'Chai Point', 'Meera Iyer');
  await login(page, quiet.email);
  await page.goto(`${quiet.business.base}/expenses`);
  await settle(page);
  await expect(page.getByRole('heading', { name: 'Expenses are turned off' })).toBeVisible();
});
