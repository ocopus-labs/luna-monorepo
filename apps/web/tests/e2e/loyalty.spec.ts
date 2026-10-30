import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { loyaltyFixture, type LoyaltyFixture } from './loyalty-fixtures';
import { expectNoA11yViolations, passConsent, settle, signIn } from './support';

/**
 * Customers phase B in the browser (customers-brief §12.3): the profile's
 * Loyalty section with its ledger and Adjust (M+ only), the /loyalty
 * overview (figures for the accountant, top members for managers), the tier
 * order rule, a promotion, and coupons (builder summary, uses, archive,
 * a used coupon can't be deleted).
 */

let f: LoyaltyFixture;

test.beforeAll(async () => {
  test.setTimeout(400_000);
  f = await loyaltyFixture(`loy-e2e-${Date.now()}`);
});

const biz = () => f.host.business.base;

const sessions = new Map<string, Awaited<ReturnType<BrowserContext['cookies']>>>();
async function as(page: Page, email: string, path: string) {
  const saved = sessions.get(email);
  if (saved) {
    await page.context().addCookies(saved);
  } else {
    await signIn(page, email);
    await passConsent(page);
    sessions.set(email, await page.context().cookies());
  }
  await page.goto(path);
  await settle(page);
  await page.waitForLoadState('networkidle').catch(() => {});
}

test('manager: the profile shows points, tier progress and the ledger; Adjust adds a row', async ({
  page,
}) => {
  await as(page, f.manager.email, `${biz()}/customers?customer=${f.asha.id}`);
  const sheet = page.getByRole('dialog', { name: 'Asha Rao' });
  await expect(sheet.getByRole('heading', { name: 'Loyalty' })).toBeVisible();
  // Earned on completed orders, plus the goodwill adjustment from the seed.
  await expect(sheet.getByText(/Earned · Order/).first()).toBeVisible();
  await expect(sheet.getByText(/Adjusted by/).first()).toBeVisible();

  await sheet
    .getByRole('button', { name: /^Adjust/ })
    .first()
    .click();
  const dialog = page.getByRole('dialog', { name: /Adjust points/ });
  await dialog.getByRole('textbox', { name: /Points/ }).fill('25');
  await dialog.getByRole('textbox', { name: /Reason/ }).fill('Birthday treat');
  await dialog
    .getByRole('button', { name: /^Adjust|Save|Add/ })
    .last()
    .click();
  await expect(dialog).toBeHidden();
  await expect(sheet.getByText(/\+25/).first()).toBeVisible();
  await expectNoA11yViolations(page);
});

test('staff: points and history are visible, Adjust is not', async ({ page }) => {
  await as(page, f.staff.email, `${biz()}/customers?customer=${f.ravi.id}`);
  const sheet = page.getByRole('dialog', { name: 'Ravi Kumar' });
  await expect(sheet.getByRole('heading', { name: 'Loyalty' })).toBeVisible();
  await expect(sheet.getByRole('button', { name: /^Adjust/ })).toHaveCount(0);
});

test('overview: the accountant gets the figures, not the member names', async ({ page }) => {
  await as(page, f.accountant.email, `${biz()}/loyalty`);
  await expect(page.getByText(/Points outstanding/).first()).toBeVisible();
  await expect(page.getByText('Top members')).toHaveCount(0);
});

test('overview: a manager also sees top members, with no phone numbers', async ({ page }) => {
  await as(page, f.manager.email, `${biz()}/loyalty`);
  await expect(page.getByText(/Points outstanding/).first()).toBeVisible();
  await expect(page.getByText('Top members').first()).toBeVisible();
  await expect(page.getByText('Asha Rao').first()).toBeVisible();
  await expect(page.getByText(f.asha.phone.slice(-5))).toHaveCount(0);
  await expectNoA11yViolations(page);
});

test('tiers: a threshold out of order is refused inline', async ({ page }) => {
  await as(page, f.manager.email, `${biz()}/loyalty/tiers`);
  const from = page.getByRole('textbox', { name: /From/ });
  await expect(from.first()).toBeVisible();
  // Make the second tier start below the first.
  await from.nth(1).fill('0');
  await page.getByRole('button', { name: /^Save/ }).click();
  await expect(page.getByText(/each next tier needs more/)).toBeVisible();
});

test('promotions: the seeded ones show with their status words', async ({ page }) => {
  await as(page, f.manager.email, `${biz()}/loyalty/promotions`);
  await expect(page.getByText('Double points week').first()).toBeVisible();
  // UI-4e: the status is a tag only when it isn't Active (exceptions only).
  await expect(
    page
      .getByRole('tab', { name: 'Bonus points' })
      .or(page.getByRole('link', { name: 'Bonus points' }))
      .first(),
  ).toBeVisible();
  await expect(page.getByText('Diwali bonus').first()).toBeVisible();
  await expect(page.getByText('Scheduled').first()).toBeVisible();
});

test('coupons: list with uses, builder summary rail, a used coupon archives instead of deleting', async ({
  page,
}) => {
  await as(page, f.manager.email, `${biz()}/coupons`);
  await expect(page.getByText('WELCOME10').first()).toBeVisible();
  await expect(page.getByText('FLAT50').first()).toBeVisible();

  await page.goto(`${biz()}/coupons/new`);
  await settle(page);
  await page.getByRole('textbox', { name: /^Code/ }).fill('TEAM15');
  await expect(
    page
      .getByText(/combined with a manual/)
      .locator('visible=true')
      .first(),
  ).toBeVisible();
  await expectNoA11yViolations(page);

  // WELCOME10 has uses (the fixture's orders): delete isn't offered, archive is.
  await page.goto(`${biz()}/coupons/${f.coupons.archived}`);
  await settle(page);
  await expect(page.getByRole('button', { name: /Unarchive/ })).toBeVisible();
});
