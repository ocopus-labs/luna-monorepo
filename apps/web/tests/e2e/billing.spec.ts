import { expect, test, type Page } from '@playwright/test';
import { createCafe, member, owner, type Owner } from './catalog-fixtures';
import { billingState, liveRow, stubBusinessBilling } from './billing-fixtures';
import { API_URL, expectNoA11yViolations, passConsent, settle, signIn } from './support';

// Platform-admin brief §17.2 and billing-razorpay phase B (web): per-business
// billing against the real local API with `BILLING_GATEWAY=fake`, the
// network-free Razorpay stand-in. Checkout opens the AutoPay dialog; the
// fake's test panel approves it and its HMAC-signed webhooks go through the
// API's real pipeline. Nothing calls Razorpay or Dodo. A new owner's first
// business starts the 14-day Pro trial; the second starts on Free. Plans need
// Razorpay plan ids (the plan sync).

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  await settle(page);
}

async function signedIn(page: Page, host: Owner) {
  await signIn(page, host.email);
  await passConsent(page);
}

const billingOf = (b: { base: string }) => `${b.base}/settings/billing`;
const summary = (page: Page) => page.getByRole('region', { name: 'Current plan' });
const plans = (page: Page) => page.getByRole('list', { name: 'Plans' });
const card = (page: Page, name: string) =>
  plans(page)
    .locator(':scope > li')
    .filter({ has: page.getByRole('heading', { name }) });

/** Approve AutoPay for a plan in the fake's test panel (BE-RZP-17). */
async function approveAutopay(page: Page, planName: string, button: string) {
  await card(page, planName).getByRole('button', { name: button }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('AutoPay, every month');
  await dialog.getByRole('button', { name: /^Approve ₹/ }).click();
  await dialog.getByRole('button', { name: 'Approve AutoPay' }).click();
  await page.waitForURL('**/dashboard/subscriptions/result?**');
}

/** Advance the fake Razorpay subscription (dev-only route). */
async function advance(businessId: string, to: 'start' | 'renewal' | 'halted') {
  const res = await fetch(`${API_URL}/api/v1/__test__/billing/advance`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ businessId, to }),
  });
  expect(res.status).toBe(200);
}

/** Wait until the fake gateway's webhook has landed on the live row. */
async function waitForRow(
  businessId: string,
  want: (r: Awaited<ReturnType<typeof liveRow>>) => boolean,
) {
  await expect.poll(async () => want(await liveRow(businessId)), { timeout: 20_000 }).toBe(true);
}

test('two businesses: trial on the first, Free with the reason on the second; upgrading one leaves the other', async ({
  page,
}) => {
  const host = await owner('bill-two', 'Bandra Social');
  const second = await createCafe(host.call, 'Powai Corner');
  await signedIn(page, host);

  // pa21: one row per business, each with its own plan.
  await open(page, '/dashboard/billing');
  // UI-4h: the shared DataTable (a header row, then one row per business).
  const rows = page
    .getByRole('table', { name: 'Your businesses' })
    .getByRole('row')
    .filter({ hasNot: page.getByRole('columnheader') });
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: 'Bandra Social' })).toContainText(/Trial · 1[34] days left/);
  await expect(rows.filter({ hasText: 'Powai Corner' })).toContainText('Free');
  await expect(page.getByTestId('trial-line')).toContainText('on Bandra Social, ends');
  await expect(page.locator('body')).not.toContainText(/NaN|Infinity|Total/);
  await expectNoA11yViolations(page);

  // pa22 for the second business: Free, and why there was no trial.
  await open(page, billingOf(second));
  await expect(summary(page)).toContainText('Free');
  await expect(summary(page)).toContainText(
    'You have already used your free trial on another business.',
  );

  // Upgrade the trial business: AutoPay approved now, first debit at the
  // trial end (D5); the result page says so instead of waiting.
  await open(page, billingOf(host.business));
  await expect(summary(page)).toContainText('Trial');
  await approveAutopay(page, 'Pro', 'Keep Pro');
  const url = new URL(page.url());
  expect(url.searchParams.get('business')).toBe(host.business.id);
  expect(url.searchParams.get('plan')).toBe('pro');
  await expect(page.getByRole('heading', { name: 'AutoPay approved' })).toBeVisible({
    timeout: 30_000,
  });
  await expectNoA11yViolations(page);
  // The trial end: Razorpay's first debit opens the paid row.
  await advance(host.business.id, 'start');
  await waitForRow(host.business.id, (r) => r?.slug === 'pro' && r.source === 'razorpay');

  // The other business stayed Free.
  expect((await liveRow(second.id))?.slug).toBe('free');
  await open(page, '/dashboard/billing');
  await expect(rows.filter({ hasText: 'Bandra Social' })).toContainText('Active');
  await expect(rows.filter({ hasText: 'Powai Corner' })).toContainText('Free');
});

test('pa25: the launch step says Pro free for 14 days, or Starts on Free with the reason', async ({
  page,
}) => {
  const host = await owner('bill-launch', 'Andheri Kitchen');
  const second = await createCafe(host.call, 'Juhu Kitchen');
  const toLaunch = (id: string) =>
    host.call('PATCH', `/api/v1/business/${id}/onboarding`, {
      currentStepId: 'launch',
      furthestStepId: 'launch',
      skippedStepIds: ['catalog', 'tables', 'payment'],
    });
  await toLaunch(host.business.id);
  await toLaunch(second.id);
  await signedIn(page, host);

  await open(page, `/business/setup?resume=${host.business.id}`);
  await expect(page.locator('#step-title')).toHaveText('Review and launch');
  await expect(page.getByTestId('launch-plan')).toContainText(
    /Pro free for 1[34] days, then Free unless you choose a plan/,
  );
  await expectNoA11yViolations(page);

  await open(page, `/business/setup?resume=${second.id}`);
  await expect(page.getByTestId('launch-plan')).toContainText('Starts on Free');
  await expect(page.getByTestId('launch-plan')).toContainText(
    'You have already used your free trial on another business.',
  );
});

test('Free to Growth on AutoPay: confirmed, invoiced, and changes go through support', async ({
  page,
}) => {
  const host = await owner('bill-autopay', 'Colaba Cafe');
  const second = await createCafe(host.call, 'Colaba Cafe Two');
  await signedIn(page, host);
  await open(page, billingOf(second));
  const monthly = page.getByRole('radio', { name: 'Monthly' });
  if (await monthly.count()) await monthly.click();
  await approveAutopay(page, 'Growth', 'Choose Growth');
  await expect(page.getByRole('heading', { name: 'Colaba Cafe Two is on Growth' })).toBeVisible({
    timeout: 30_000,
  });
  await waitForRow(second.id, (r) => r?.slug === 'growth' && r.source === 'razorpay');

  await open(page, billingOf(second));
  await expect(summary(page)).toContainText('Next debit');
  await expect(summary(page)).toContainText('AutoPay');
  // Cancel and switch for AutoPay plans are phase C (BE-RZP-11/12).
  await expect(summary(page).getByRole('button', { name: 'Cancel plan' })).toHaveCount(0);
  await expect(page.getByText('To change or cancel this AutoPay plan')).toBeVisible();
  await expect(card(page, 'Pro').getByRole('button')).toBeDisabled();
  await expectNoA11yViolations(page);
});

test('a declined AutoPay changes nothing', async ({ page }) => {
  const host = await owner('bill-decline', 'Worli Brew');
  const second = await createCafe(host.call, 'Worli Brew Two');
  await signedIn(page, host);
  await open(page, billingOf(second));
  const monthly = page.getByRole('radio', { name: 'Monthly' });
  if (await monthly.count()) await monthly.click();
  await card(page, 'Growth').getByRole('button', { name: 'Choose Growth' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /^Approve ₹/ }).click();
  await dialog.getByRole('button', { name: 'Decline' }).click();
  await expect(dialog).toContainText('AutoPay wasn’t approved');
  await expectNoA11yViolations(page);
  expect((await liveRow(second.id))?.slug).toBe('free');
});

test('a manager sees the plan read-only, with who to ask', async ({ page }) => {
  const host = await owner('bill-mgr', 'Bandstand Bakes');
  const mgr = await member(host, 'bill-mgr-m', 'manager');
  await signIn(page, mgr.email);
  await passConsent(page);
  await open(page, billingOf(host.business));
  await expect(summary(page)).toContainText('Trial');
  await expect(summary(page)).toContainText(/Ask .+ to change the plan/);
  await expect(page.getByRole('list', { name: 'Plans' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Invoices' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Billing details' })).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Usage' })).toBeVisible();
  await expectNoA11yViolations(page);
});

test('past due blocks plan changes and offers the payment method update (stubbed)', async ({
  page,
}) => {
  const host = await owner('bill-pastdue', 'Matunga Mess');
  await signedIn(page, host);
  await stubBusinessBilling(page, host.business.id, {
    subscription: () => billingState(host.business.id, 'past-due'),
  });
  await open(page, billingOf(host.business));
  await expect(page.getByText('The last payment didn’t go through')).toBeVisible();
  await expect(summary(page)).toContainText('Payment failed');
  await expect(summary(page).getByRole('button', { name: /Update payment method/ })).toBeVisible();
  await expect(
    card(page, 'Enterprise').getByRole('button', { name: 'Upgrade to Enterprise' }),
  ).toBeDisabled();
  await expect(
    page.getByText('Update the payment method before changing plans.').first(),
  ).toBeVisible();
  await expectNoA11yViolations(page);
});

test('a cancelled checkout says so and names the business', async ({ page }) => {
  const host = await owner('bill-abandon', 'Dadar Dosa');
  await signedIn(page, host);
  await open(
    page,
    `/dashboard/subscriptions/result?business=${host.business.id}&plan=pro&from=checkout&status=cancelled`,
  );
  await expect(page.getByRole('heading', { name: 'Checkout cancelled' })).toBeVisible();
  await expect(page.getByText('Dadar Dosa is on the same plan')).toBeVisible();
  await expectNoA11yViolations(page);
});

test('the old billing paths land on the list', async ({ page }) => {
  const host = await owner('bill-redirect', 'Sion Sweets');
  await signedIn(page, host);
  for (const path of [
    '/dashboard/billing/usage',
    '/dashboard/billing/invoices',
    '/dashboard/subscriptions',
  ]) {
    const res = await page.request.get(path, { maxRedirects: 0 });
    expect(res.status(), path).toBe(308);
    expect(res.headers().location).toBe('/dashboard/billing');
  }
});
