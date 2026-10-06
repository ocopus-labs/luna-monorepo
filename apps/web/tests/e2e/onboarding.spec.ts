import { expect, test, type Page } from '@playwright/test';
import { createVerifiedUser, expectNoA11yViolations, passConsent, settle, signIn } from './support';

// PRD 02 §12 release criteria (launch scope).

async function stepTitle(page: Page): Promise<string> {
  return ((await page.locator('#step-title').textContent()) ?? '').trim();
}

async function next(page: Page, from: string): Promise<void> {
  await page.getByRole('button', { name: /Save and continue/ }).click();
  await expect(page.locator('#step-title')).not.toHaveText(from, { timeout: 30_000 });
}

test('first business: empty dashboard → cafe setup with skip → resume elsewhere → launch', async ({
  page,
  browser,
}) => {
  const { email } = await createVerifiedUser('onboard');
  await signIn(page, email);
  await passConsent(page);
  await settle(page);

  // Empty state names the steps and has one action.
  await expect(page.getByRole('heading', { name: 'Create your first business' })).toBeVisible();
  await expectNoA11yViolations(page);
  await page.getByRole('link', { name: /Create a business/ }).click();
  await page.waitForURL('**/business/setup');
  await expectNoA11yViolations(page);

  // Launch types only (ONB-FR-05).
  const types = page
    .getByRole('radiogroup', { name: /^What kind of business is it\?/ })
    .getByRole('radio');
  await expect(types).toHaveCount(4);
  await expect(types.nth(0)).toContainText('Restaurant');
  await expect(types.nth(1)).toContainText('Cafe');
  await expect(types.nth(2)).toContainText('Bar');
  await expect(types.nth(3)).toContainText('Food Truck');

  // India-only fields: pincode rule, fixed country and currency.
  await page.getByLabel(/^Pincode/).fill('12345');
  await page.getByLabel(/^Pincode/).blur();
  await expect(page.getByText('Pincodes have 6 digits')).toBeVisible();
  await expect(page.getByLabel('Country')).toHaveValue('India');
  await expect(page.getByLabel('Currency')).toHaveValue(/INR/);
  await expect(page.getByLabel(/^Time zone/)).toHaveValue('Asia/Kolkata');

  await page.getByLabel(/^Business name/).fill(`QA E2E Cafe ${Date.now()}`);
  await types.nth(1).click();
  await page.getByLabel(/^City/).fill('Pune');
  await page.getByLabel(/^State or union territory/).click();
  await page.getByLabel(/^State or union territory/).pressSequentially('Mahar');
  await page.getByRole('option', { name: 'Maharashtra' }).click();
  await page.getByLabel(/^Pincode/).fill('411001');
  await page.getByRole('button', { name: /Create business/ }).click();
  await page.waitForURL('**/business/setup?resume=*');
  const resumeUrl = page.url();

  // Features come from the API; a cafe starts with Menu on (ONB-FR-09).
  await expect(page.locator('#step-title')).toHaveText('Choose what you’ll use');
  await expect(page.getByRole('checkbox', { name: 'Menu' })).toBeChecked();
  await expect(page.getByText('free extras used')).toContainText('of 2');
  await expectNoA11yViolations(page);
  await next(page, 'Choose what you’ll use');

  // Skip the menu: synced, shown as skipped (ONB-FR-24, -29).
  expect(await stepTitle(page)).toBe('Add your menu');
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await expect(page.locator('#step-title')).toHaveText('Payments and GST');
  const nav = page.getByRole('navigation', { name: 'Setup steps' }).first();
  await expect(nav.getByRole('listitem').nth(2)).toContainText('Skipped');

  // Payment and GST (ONB-FR-19..23).
  await expect(page.getByText('Charge GST on bills')).toBeVisible();
  await expect(page.getByLabel('Tax regime')).toHaveValue('India GST');
  await page.getByRole('switch', { name: /UPI QR/ }).click();
  await page.getByLabel(/^UPI ID/).fill('merchant upi');
  await page.getByLabel(/^UPI ID/).blur();
  await expect(page.getByText('Enter a UPI ID like')).toBeVisible();
  await page.getByLabel(/^UPI ID/).fill('merchant@upi');
  await expectNoA11yViolations(page);
  await next(page, 'Payments and GST');

  // All three sections really saved (they share the server's settings JSON).
  const businessId = new URL(resumeUrl).searchParams.get('resume');
  const tax = await (await page.request.get(`/api/v1/business/${businessId}/tax/settings`)).json();
  expect(tax.settings).toMatchObject({ enabled: true, regime: 'gst_india', defaultTaxRate: 5 });
  const upi = await (await page.request.get(`/api/v1/business/${businessId}/qr/settings`)).json();
  expect(upi.settings).toMatchObject({ enabled: true, vpa: 'merchant@upi' });

  // Review: menu skipped, readiness from data, launch never blocked.
  await expect(page.locator('#step-title')).toHaveText('Review and launch');
  await expect(page.getByText('Skipped. You can do it after launch.')).toBeVisible();
  await expect(page.getByText('No opening hours yet')).toBeVisible();
  await expectNoA11yViolations(page);

  // Resume card on the dashboard: N of M and the skipped step (ONB-FR-30).
  await page.goto('/dashboard');
  await settle(page);
  await expect(page.getByText('3 of 5 steps', { exact: true })).toBeVisible();
  await expect(page.getByText(/Skipped: Menu/)).toBeVisible();

  // Another browser opens at the same step (ONB-FR-26).
  const state = await page.context().storageState();
  const other = await browser.newContext({ storageState: state });
  const otherPage = await other.newPage();
  await otherPage.goto(resumeUrl);
  await expect(otherPage.locator('#step-title')).toHaveText('Review and launch');
  await other.close();

  // Launch (ONB-FR-28) opens the tenant app.
  await page.goto(resumeUrl);
  // Click only once the page has hydrated; a pre-hydration click is a no-op.
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Launch business' }).click();
  await page.waitForURL(/\/cafe\/[^/]+\/pos\/new-order\?tour=true/);
});

test('at the plan limit the upgrade state replaces the form (ONB-FR-02)', async ({ page }) => {
  const { email } = await createVerifiedUser('limit');
  await signIn(page, email);
  await passConsent(page);
  // Free plan: one business. Create it, then ask for another.
  await page.goto('/business/setup');
  await page.getByLabel(/^Business name/).fill(`QA E2E Truck ${Date.now()}`);
  await page.getByRole('radio', { name: /Food Truck/ }).click();
  await page.getByLabel(/^City/).fill('Kochi');
  await page.getByLabel(/^State or union territory/).click();
  await page.getByLabel(/^State or union territory/).pressSequentially('Kera');
  await page.getByRole('option', { name: 'Kerala' }).click();
  await page.getByLabel(/^Pincode/).fill('682001');
  await page.getByRole('button', { name: /Create business/ }).click();
  await page.waitForURL('**/business/setup?resume=*');

  await page.goto('/business/setup');
  await expect(
    page.getByRole('heading', { name: "You've reached your plan's business limit" }),
  ).toBeVisible();
  await expect(page.getByLabel(/^Business name/)).toHaveCount(0);
  await expectNoA11yViolations(page);
});

test('a draft belongs to its user (ONB-FR-25)', async ({ page }) => {
  const a = await createVerifiedUser('drafta');
  await signIn(page, a.email);
  await passConsent(page);
  await page.goto('/business/setup');
  await page.getByLabel(/^Business name/).fill('QA Draft Of User A');
  await page.getByLabel(/^City/).fill('Delhi');
  await page.getByLabel(/^City/).blur();
  await page.getByRole('button', { name: /Sign out/ }).click();
  await page.waitForURL('**/login');

  const b = await createVerifiedUser('draftb');
  await signIn(page, b.email);
  await passConsent(page);
  await page.goto('/business/setup');
  await expect(page.getByLabel(/^Business name/)).toHaveValue('');
  await expect(page.getByLabel('City')).toHaveValue('');
});
