import { expect, test, type Page } from '@playwright/test';
import type { Owner } from './catalog-fixtures';
import { PASSWORD, expectNoA11yViolations, passConsent, settle } from './support';
import { teamMember, teamOwner, type TeamMemberFixture } from './team-fixtures';
import {
  closeDrawerApi,
  fin,
  openDrawer,
  sale,
  seedFinanceMenu,
  seedPendingGatewayRefund,
  splitSale,
  type FinanceMenu,
} from './finance-fixtures';

/**
 * Finance phase A (finance-brief §8.3): the drawer opens, takes a sale (and
 * the cash half of a split), and closes with a variance and its note; a
 * double open is one session and a 409; STAFF get their own shift and no
 * Payments entry; a pending gateway refund blocks every other refund; the
 * accountant reads everything and changes nothing.
 */
test.describe.configure({ mode: 'serial' });

let host: Owner;
let menu: FinanceMenu;
let priya: TeamMemberFixture;
let neha: TeamMemberFixture;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  host = await teamOwner('e2e-fin', 'Masala Junction', 'Asha Kulkarni');
  menu = await seedFinanceMenu(host);
  priya = await teamMember(host, 'e2e-fin-priya', 'staff', 'Priya Sharma');
  neha = await teamMember(host, 'e2e-fin-neha', 'accountant', 'Neha Gupta');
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

test('drawer: open, a sale and a split sale move the expected amount, close short with a note', async ({
  page,
}) => {
  await login(page, host.email);
  await page.goto(`${host.business.base}/cash-drawer`);
  await settle(page);
  // UI-4d: a drawer that was never opened is one first-run step, not a "Closed" figure.
  await expect(page.getByText('The drawer hasn’t been opened yet')).toBeVisible();

  await expect(async () => {
    await page.getByRole('button', { name: 'Open drawer' }).click();
    await expect(page.getByRole('dialog', { name: 'Open the drawer' })).toBeVisible({
      timeout: 2_000,
    });
  }).toPass({ timeout: 20_000 });
  await page.getByLabel(/Opening float/).fill('2000');
  await page.getByRole('dialog').getByRole('button', { name: 'Open drawer' }).click();
  await expect(page.getByRole('heading', { name: 'Reconciliation' })).toBeVisible();

  // A cash sale, and a split whose cash half is 60: the server's expected amount moves by both.
  const cash = await sale(host, menu.thali, 'Veg thali', 280, 'cash');
  await splitSale(host, menu.lassi, 'Sweet lassi', 90, 60);
  const expected = 2000 + cash.total + 60;
  await page.reload();
  await settle(page);
  const ledger = page.getByRole('table', { name: 'Reconciliation' });
  await expect(ledger.getByRole('row', { name: /Expected in drawer/ })).toContainText(
    inr(expected),
  );
  await expect(
    page.getByRole('table', { name: 'Movements' }).getByText('Split sale'),
  ).toBeVisible();

  // Close by notes and coins, ₹200 short: the note is required before confirming.
  await page.getByRole('button', { name: 'Close drawer' }).click();
  const sheet = page.getByRole('dialog', { name: 'Close drawer' });
  await expect(sheet).toBeVisible();
  const notes500 = Math.floor((expected - 200) / 500);
  await sheet.getByRole('textbox', { name: 'Number of ₹500 notes' }).fill(String(notes500));
  const rest = expected - 200 - notes500 * 500;
  await sheet
    .getByRole('textbox', { name: 'Number of ₹10 notes' })
    .fill(String(Math.floor(rest / 10)));
  const ones = rest - Math.floor(rest / 10) * 10;
  if (ones > 0) await sheet.getByRole('textbox', { name: 'Number of ₹1 coins' }).fill(String(ones));
  await expect(sheet.getByText(`Short ${inr(200)}`)).toBeVisible();
  await sheet.getByRole('button', { name: 'Close drawer' }).click();
  await expect(sheet.getByText(/needs a note/)).toBeVisible();
  await sheet.getByLabel(/Notes/).fill('Gave change from tips');
  await sheet.getByRole('button', { name: 'Close drawer' }).click();
  const confirm = page.getByRole('dialog', { name: 'Close the drawer?' });
  await expect(confirm.getByText(`Short ${inr(200)}`)).toBeVisible();
  await expectNoA11yViolations(page);
  await confirm.getByRole('button', { name: 'Close drawer' }).click();
  await expect(page.getByText('Drawer closed', { exact: true })).toBeVisible();
  await expect(
    page
      .getByRole('region', { name: 'Drawer history' })
      .getByText(`Short ${inr(200)}`)
      .first(),
  ).toBeVisible();
});

test('a double open makes one session: the second is 409 DRAWER_ALREADY_OPEN and the page shows the open one', async ({
  page,
}) => {
  await login(page, host.email);
  await page.goto(`${host.business.base}/cash-drawer`);
  await settle(page);
  await expect(page.getByRole('button', { name: 'Open drawer' })).toBeVisible();

  // Someone opens it on another tablet while this page still says closed.
  await openDrawer(priya.call, host, 1500);
  await expect(openDrawer(host.call, host, 10)).rejects.toThrow(/409.*DRAWER_ALREADY_OPEN/);

  await page.getByRole('button', { name: 'Open drawer' }).click();
  await page.getByLabel(/Opening float/).fill('500');
  await page.getByRole('dialog').getByRole('button', { name: 'Open drawer' }).click();
  await expect(page.getByText('Someone already opened the drawer. Here it is.')).toBeVisible();
  await expect(page.getByText(/Open since .* by Priya Sharma/).first()).toBeVisible();
  await closeDrawerApi(host.call, host, 1500);
});

test('STAFF: no Payments nav entry, /payments is their own shift with one scoped request', async ({
  page,
}) => {
  await sale(host, menu.chai, 'Masala chai', 40, 'upi', { as: priya.call });
  await sale(host, menu.paneer, 'Paneer tikka', 260, 'card');
  await login(page, priya.email);
  const requests: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/payments')) requests.push(r.url());
  });
  await page.goto(`${host.business.base}/cash-drawer`);
  await settle(page);
  await expect(page.getByRole('navigation').getByRole('link', { name: 'Payments' })).toHaveCount(0);

  await page.goto(`${host.business.base}/payments`);
  await settle(page);
  await expect(page.getByRole('heading', { name: 'Your shift', level: 1 })).toBeVisible();
  const rows = page.getByRole('table', { name: 'Your payments' }).getByRole('row');
  await expect(rows).toHaveCount(2); // header + Priya's one UPI payment
  await expect(page.getByText('Net takings')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /^Export( payments|$)/ })).toHaveCount(0);
  const api = requests.filter((u) => u.includes('/api/v1/'));
  expect(api.some((u) => u.includes('/payments/summary'))).toBe(false);
  expect(
    api.filter((u) => /\/payments\?/.test(u)).every((u) => u.includes('scope=own_shift')),
  ).toBe(true);
});

test('a pending gateway refund blocks every refund on that payment', async ({ page }) => {
  const upi = await sale(host, menu.thali, 'Veg thali', 280, 'upi');
  await seedPendingGatewayRefund(host, upi.paymentId, 100, priya.userId);
  await expect(
    host.call('POST', `${fin(host)}/payments/${upi.paymentId}/refund`, {
      amount: 10,
      refundMethod: 'cash',
      // QA P2-13: UPI money back in cash needs a reason.
      reason: 'Guest asked for cash back',
      idempotencyKey: `e2e-${crypto.randomUUID()}`,
    }),
  ).rejects.toThrow(/409.*REFUND_IN_PROGRESS/);

  await login(page, host.email);
  await page.goto(`${host.business.base}/payments?payment=${upi.paymentId}`);
  await settle(page);
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('Pending at gateway')).toBeVisible();
  await expect(sheet.getByText(/Don’t refund this another way/)).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Refund pending' })).toBeDisabled();
  await expectNoA11yViolations(page);
});

test('accountant: full payments with export, no refund, drawer read-only', async ({ page }) => {
  // By card: the drawer was closed earlier, and cash now needs an open one (QA P0-3).
  const paid = await sale(host, menu.paneer, 'Paneer tikka', 260, 'card');
  await login(page, neha.email);
  await page.goto(`${host.business.base}/payments`);
  await settle(page);
  await expect(page.getByRole('heading', { name: 'Payments', level: 1 })).toBeVisible();
  // Finance in the nav: Payments and Cash drawer.
  await expect(page.getByRole('link', { name: 'Payments' }).first()).toBeAttached();
  await expect(page.getByRole('link', { name: 'Cash drawer' }).first()).toBeAttached();
  await expect(page.getByText('Net takings')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Export', exact: true })).toBeVisible();
  await expectNoA11yViolations(page);

  await page.goto(`${host.business.base}/payments?payment=${paid.paymentId}`);
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('Paneer tikka').or(sheet.getByText('Taken by'))).toBeVisible();
  await expect(sheet.getByRole('button', { name: /^Refund/ })).toHaveCount(0);

  await page.goto(`${host.business.base}/cash-drawer`);
  await settle(page);
  await expect(page.getByRole('heading', { name: 'Cash drawer', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: /(Open|Close) drawer/ })).toHaveCount(0);
});
