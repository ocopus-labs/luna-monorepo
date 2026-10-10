import { expect, test, type Page } from '@playwright/test';
import { createCafe, member, owner, type Owner } from './catalog-fixtures';
import { billingState, liveRow, stubBusinessBilling } from './billing-fixtures';
import { expectNoA11yViolations, passConsent, settle, signIn } from './support';

// Platform-admin brief §17.2 (phase A, web): per-business billing against
// the real local API with `BILLING_GATEWAY=fake`. Checkout and plan changes
// go through the API's real webhook handler a moment later; nothing calls
// Dodo. A new owner's first business starts the 14-day Pro trial; the
// second starts on Free.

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
  const rows = page.getByRole('list', { name: 'Your businesses' }).locator(':scope > li');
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

  // Upgrade the trial business: checkout, the fake webhook, the result page.
  await open(page, billingOf(host.business));
  await expect(summary(page)).toContainText('Trial');
  await card(page, 'Pro').getByRole('button', { name: 'Keep Pro' }).click();
  await page.waitForURL('**/dashboard/subscriptions/result?**');
  const url = new URL(page.url());
  expect(url.searchParams.get('business')).toBe(host.business.id);
  expect(url.searchParams.get('plan')).toBe('pro');
  await expect(page.getByRole('heading', { name: 'Bandra Social is on Pro' })).toBeVisible({
    timeout: 30_000,
  });
  await expectNoA11yViolations(page);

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

test('cancel at period end, the scheduled state, then resume', async ({ page }) => {
  const host = await owner('bill-cancel', 'Colaba Cafe');
  await signedIn(page, host);
  await open(page, billingOf(host.business));
  await card(page, 'Pro').getByRole('button', { name: 'Keep Pro' }).click();
  await expect(page.getByRole('heading', { name: 'Colaba Cafe is on Pro' })).toBeVisible({
    timeout: 30_000,
  });

  await open(page, billingOf(host.business));
  await expect(summary(page)).toContainText('Renews on');
  await summary(page).getByRole('button', { name: 'Cancel plan' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Keep the plan' })).toBeFocused();
  await expect(dialog).toContainText('Features Free doesn’t include become read-only');
  await expectNoA11yViolations(page);
  await dialog.getByRole('button', { name: 'Cancel at period end' }).click();
  await expect(summary(page)).toContainText(/Cancels \d+ \w+ \d{4}/);
  await expect(summary(page)).toContainText('Ends on');
  await waitForRow(host.business.id, (r) => r?.cancel === true);
  // The Free card shows when the move happens.
  await expect(card(page, 'Free')).toContainText(/Moves to Free on/);

  await summary(page).getByRole('button', { name: 'Keep Pro' }).click();
  await expect(summary(page)).toContainText('Renews on');
  await waitForRow(host.business.id, (r) => r?.cancel === false);
});

test('a downgrade is scheduled for the next billing date, then kept', async ({ page }) => {
  const host = await owner('bill-down', 'Worli Brew');
  await signedIn(page, host);
  await open(page, billingOf(host.business));
  await card(page, 'Enterprise').getByRole('button', { name: 'Choose Enterprise' }).click();
  await expect(page.getByRole('heading', { name: 'Worli Brew is on Enterprise' })).toBeVisible({
    timeout: 30_000,
  });

  await open(page, billingOf(host.business));
  await card(page, 'Pro').getByRole('button', { name: 'Switch to Pro' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Enterprise stays until');
  await dialog.getByRole('button', { name: 'Switch to Pro' }).click();
  await expect(summary(page)).toContainText(/Changes to Pro on/);
  await expect(card(page, 'Pro')).toContainText(/Changes to Pro on/);
  await expectNoA11yViolations(page);

  await summary(page).getByRole('button', { name: 'Keep Enterprise' }).click();
  await expect(summary(page)).not.toContainText('Changes to Pro');
  await expect(summary(page)).toContainText('Renews on');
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
