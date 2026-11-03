import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { customersFixture, type CustomersFixture } from './customers-fixtures';
import { expectNoA11yViolations, passConsent, settle, signIn } from './support';

/**
 * Customers phase A (customers-brief §12.3): STAFF see masked contact details
 * and no manager actions; a manager records consent, merges the duplicate
 * and erases a customer; the accountant sees the figures only; search finds
 * a customer by any form of the phone, and the term never reaches the URL
 * or browser storage.
 */

let f: CustomersFixture;

test.beforeAll(async () => {
  test.setTimeout(400_000);
  f = await customersFixture(`cus-e2e-${Date.now()}`);
});

const list = () => `${f.host.business.base}/customers`;
const local10 = (e164: string) => e164.slice(3);
/** How the UI groups an Indian number: `+91 98765 43210`. */
const shown = (e164: string) => `+91 ${e164.slice(3, 8)} ${e164.slice(8)}`;

/** One sign-in per user for the whole file (sign-in is rate limited). */
const sessions = new Map<string, Awaited<ReturnType<BrowserContext['cookies']>>>();
async function as(page: Page, email: string) {
  const saved = sessions.get(email);
  if (saved) {
    await page.context().addCookies(saved);
  } else {
    await signIn(page, email);
    await passConsent(page);
    sessions.set(email, await page.context().cookies());
  }
  await page.goto(list());
  await settle(page);
  await page.waitForLoadState('networkidle');
}

/** The customer book (the "Who comes back" charts carry their own data tables). */
const book = (page: Page) => page.getByRole('table', { name: 'Customers' });

/** Search, retrying the fill until the hydrated page has run the query. */
async function search(page: Page, term: string, expectText: string | RegExp) {
  const box = page.getByRole('searchbox', { name: /Search customers/ });
  await expect(async () => {
    await box.fill(term);
    await expect(page.getByText(expectText).first()).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 20_000 });
}

test('STAFF: masked list, full phone on an opened profile, no manager actions', async ({ page }) => {
  await as(page, f.staff.email);
  await expect(page.getByRole('heading', { name: 'Customers', level: 1 })).toBeVisible();
  await expect(page.getByText(/partly hidden in the list/)).toBeVisible();
  const table = book(page);
  await expect(table.getByText(shown(f.asha.phone))).toHaveCount(0);
  await expect(table.getByText('•••• 3210').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'More customer actions' })).toHaveCount(0);

  await table.getByRole('link', { name: /^Ravi Kumar/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Ravi Kumar' });
  await expect(sheet.getByText(shown(f.ravi.phone))).toBeVisible();
  await expect(sheet.getByRole('button', { name: /More for/ })).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'Record consent' })).toHaveCount(0);
  await expectNoA11yViolations(page);
});

test('search finds the same customer from any phone form; the term never reaches the URL or storage', async ({ page }) => {
  await as(page, f.manager.email);
  const box = page.getByRole('searchbox', { name: /Search customers/ });
  for (const form of [local10(f.ravi.phone), `0${local10(f.ravi.phone)}`, `+91 ${local10(f.ravi.phone).slice(0, 5)} ${local10(f.ravi.phone).slice(5)}`]) {
    await expect(async () => {
      await box.fill(form);
      await expect(book(page).locator('tbody tr')).toHaveCount(1, { timeout: 3_000 });
    }).toPass({ timeout: 20_000 });
    await expect(book(page).getByText('Ravi Kumar')).toBeVisible();
    expect(page.url()).not.toContain(local10(f.ravi.phone).slice(-6));
  }
  await search(page, local10(f.ravi.phone).slice(0, 6), /Phone and email need the full number/);
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  expect(stored).not.toContain(local10(f.ravi.phone).slice(-6));
  expect(stored).not.toContain('example.in');
});

test('manager records email consent and the history shows it', async ({ page }) => {
  await as(page, f.manager.email);
  await book(page).getByRole('link', { name: /^Meera Iyer/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Meera Iyer' });
  await sheet.getByRole('button', { name: 'Record consent' }).click();
  const dialog = page.getByRole('dialog', { name: 'Record email consent' });
  await expect(dialog.getByText(/would like to send you offers/)).toBeVisible();
  const save = dialog.getByRole('button', { name: 'Record consent' });
  await expect(save).toBeDisabled();
  await dialog.getByRole('checkbox').check();
  await save.click();
  await expect(sheet.getByText('Subscribed').first()).toBeVisible();
  await expect(sheet.getByRole('list', { name: 'Consent history' })).toContainText('Subscribed');
});

test('manager merges the duplicate: orders add up and the duplicate stops finding anyone', async ({ page }) => {
  await as(page, f.manager.email);
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  const queue = page.getByRole('dialog', { name: 'Possible duplicates' });
  await queue.getByRole('button', { name: 'Review merge' }).first().click();
  const merge = page.getByRole('dialog', { name: 'Merge with another customer' });
  await merge.getByRole('button', { name: 'Continue' }).click();
  await expect(merge.getByText('3 + 1 → 4')).toBeVisible();
  await merge.getByRole('button', { name: /^Merge into Asha Rao/ }).click();
  await expect(merge).toBeHidden();

  await search(page, f.ashaDup.phone, 'Nobody matches');
});

test('manager erases a customer: kept as "Erased customer", not findable by phone', async ({ page }) => {
  await as(page, f.manager.email);
  await book(page).getByRole('link', { name: /^Ravi Kumar/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Ravi Kumar' });
  await sheet.getByRole('button', { name: 'More for Ravi Kumar' }).click();
  await page.getByRole('menuitem', { name: 'Erase this customer' }).click();
  const erase = page.getByRole('dialog', { name: 'Erase Ravi Kumar?' });
  const go = erase.getByRole('button', { name: 'Erase personal data' });
  await expect(go).toBeDisabled();
  await erase.getByRole('textbox').fill('ravi kumar');
  await go.click();
  await expect(erase).toBeHidden();
  await page.keyboard.press('Escape');

  await search(page, f.ravi.phone, 'Nobody matches');
  await page.goto(`${list()}?status=erased`);
  await expect(book(page).getByText(/Erased customer/)).toBeVisible();
});

test('ACCOUNTANT sees the figures only', async ({ page }) => {
  await as(page, f.accountant.email);
  await expect(page.getByText('Customer details are limited to managers and staff')).toBeVisible();
  await expect(book(page)).toHaveCount(0);
});
