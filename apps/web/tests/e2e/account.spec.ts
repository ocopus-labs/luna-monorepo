import { CONSENT_POLICY_VERSION } from '@ocopus/domain/browser';
import { expect, test, type Page } from '@playwright/test';
import {
  API_URL,
  PASSWORD,
  createVerifiedUser,
  expectNoA11yViolations,
  passConsent,
  settle,
  signIn,
  totp,
} from './support';

// PRD 01 §12 (account part): the account area against the real local API.
// Per-business billing has its own spec (billing.spec.ts).

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:5173';

/** A signed-in API session for setup calls (the UI path has its own tests). */
async function apiSession(email: string, password = PASSWORD) {
  const res = await fetch(`${API_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`sign-in: ${res.status}`);
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${API_URL}${path}`, {
      method,
      headers: {
        origin: BASE_URL,
        cookie,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
    return r.json().catch(() => null);
  };
  return { cookie, call };
}

async function consentFor(email: string) {
  const { call } = await apiSession(email);
  await call('POST', '/api/v1/users/consent', {
    consents: [
      { type: 'notice_ack', granted: true },
      { type: 'marketing', granted: false },
    ],
    version: CONSENT_POLICY_VERSION,
  });
}

async function ownBusiness(email: string, name: string): Promise<{ slug: string; type: string }> {
  const { call } = await apiSession(email);
  const created = (await call('POST', '/api/v1/business', {
    name,
    type: 'cafe',
    address: { country: 'IN', city: 'Bengaluru', state: 'KA' },
    contact: { phone: '+919800000000' },
    settings: { timezone: 'Asia/Kolkata', currency: 'INR' },
  })) as { business?: { slug: string; type: string }; slug?: string; type?: string };
  const b = created.business ?? (created as { slug: string; type: string });
  return { slug: b.slug, type: b.type };
}

async function signedInUser(page: Page, tag: string) {
  const user = await createVerifiedUser(tag);
  await consentFor(user.email);
  await signIn(page, user.email);
  await passConsent(page);
  return user;
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  await settle(page);
}

/**
 * Console errors and Svelte warnings during a test (the effect-loop
 * regression). Two kinds are expected and skipped: the browser's own line for
 * a 4xx the test provokes on purpose, and Svelte's `derived_inert`, which
 * Bits UI's PinInput (inside our OtpInput) triggers from a timer that fires
 * after the input unmounts (upstream; harmless).
 */
function watchConsole(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (m) => {
    const text = m.text();
    if (/Failed to load resource: the server responded with a status of 4\d\d/.test(text)) return;
    if (text.includes('derived_inert')) return;
    if (m.type() === 'error' || /\[svelte\]/.test(text)) problems.push(`${m.type()}: ${text}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  return problems;
}

test('every account route renders without axe violations', async ({ page }) => {
  await signedInUser(page, 'acct-axe');
  for (const path of [
    '/dashboard',
    '/dashboard/settings',
    '/dashboard/security',
    '/dashboard/notifications',
    '/dashboard/privacy',
    '/dashboard/billing',
  ]) {
    await open(page, path);
    await expect(page.locator('h1')).toBeVisible();
    await expectNoA11yViolations(page);
  }
});

test('profile: rename shows in the menu without reload; region settings persist', async ({
  page,
}) => {
  const problems = watchConsole(page);
  await signedInUser(page, 'acct-profile');
  await open(page, '/dashboard/settings');
  await expect(page.getByText('Verified')).toBeVisible();

  const name = page.getByLabel(/^Full name/);
  await name.fill('');
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(page.getByText('Enter your name.')).toBeVisible();
  await expect(name).toBeFocused();
  await name.fill('Asha Rao QA');
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(page.getByText('Name saved')).toBeVisible();
  await expect(
    page.getByRole('button', { name: /Asha Rao QA, account menu/ }).first(),
  ).toBeVisible();

  // Region (BE-36): 24-hour, ISO dates; they survive a reload.
  await page.getByLabel('Time format').click();
  await page.getByRole('option', { name: /24-hour/ }).click();
  await page.getByLabel('Date format').click();
  await page.getByRole('option', { name: /YYYY-MM-DD/ }).click();
  await page.getByRole('button', { name: 'Save region settings' }).click();
  await expect(page.getByText('Dates in your account now use these settings.')).toBeVisible();
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(page.getByLabel('Time format')).toContainText('24-hour');
  await expect(page.getByLabel('Date format')).toContainText('YYYY-MM-DD');
  // Photo control is live (BE-CAT-02): a file over 5 MB is refused before upload.
  await page.locator('input[type="file"]').setInputFiles({
    name: 'big.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.alloc(6 * 1024 * 1024),
  });
  await expect(page.getByText('Choose an image of 5 MB or less.')).toBeVisible();
  await expectNoA11yViolations(page);
  expect(problems).toEqual([]);
});

test('business → profile navigation keeps the console clean (effect-loop regression)', async ({
  page,
}) => {
  const problems = watchConsole(page);
  const user = await createVerifiedUser('acct-nav');
  await consentFor(user.email);
  const biz = await ownBusiness(user.email, 'QA Nav Cafe');
  await signIn(page, user.email);
  await passConsent(page);
  await open(page, `/${biz.type}/${biz.slug}/dashboard`);
  await page
    .getByRole('button', { name: /account menu/ })
    .first()
    .click();
  await page.getByRole('menuitem', { name: 'Account settings' }).click();
  await page.waitForURL('**/dashboard/settings');
  await page.waitForLoadState('networkidle');
  // Edit, save, leave and come back: no loop, and the saved value shows.
  await page.getByLabel('Time format').click();
  await page.getByRole('option', { name: /24-hour/ }).click();
  await page.getByRole('button', { name: 'Save region settings' }).click();
  await expect(page.getByText('Dates in your account now use these settings.')).toBeVisible();
  await page.getByRole('link', { name: 'Security' }).first().click();
  await page.waitForURL('**/dashboard/security');
  await page.getByRole('link', { name: 'Profile' }).first().click();
  await page.waitForURL('**/dashboard/settings');
  await page.waitForLoadState('networkidle');
  await expect(page.getByLabel('Time format')).toContainText('24-hour');
  // A refetch on focus must not wipe an unsaved edit.
  await page.getByLabel('Date format').click();
  await page.getByRole('option', { name: /MM\/DD\/YYYY/ }).click();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForTimeout(500);
  await expect(page.getByLabel('Date format')).toContainText('MM/DD/YYYY');
  expect(problems).toEqual([]);
});

test('security: 2FA on with backup codes, new codes, then off (keyboard only)', async ({
  page,
}) => {
  const problems = watchConsole(page);
  const user = await signedInUser(page, 'acct-2fa');
  await open(page, '/dashboard/security');
  await expect(page.getByText('Not set up')).toBeVisible();

  // Turn on: own password prompt, never the change-password form (AUTH-FR-17).
  await page.getByRole('button', { name: 'Turn on' }).focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Step 1 of 3')).toBeVisible();
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press('Enter');
  await expect(dialog.getByText('Step 2 of 3')).toBeVisible();
  await expect(
    dialog.getByRole('img', { name: 'QR code for your authenticator app' }),
  ).toBeVisible();
  await expectNoA11yViolations(page);
  const secret = ((await dialog.getByTestId('totp-secret').textContent()) ?? '').replace(/\s/g, '');
  await dialog.getByLabel(/6-digit code/).pressSequentially(totp(secret));
  await expect(dialog.getByText('Step 3 of 3')).toBeVisible();
  const codes = await dialog
    .getByRole('list', { name: 'Backup codes' })
    .locator('li')
    .allTextContents();
  expect(codes).toHaveLength(10);
  // Finishing needs "I've saved these"; Escape can't skip it.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog.getByText('Confirm you have saved the codes first.')).toBeVisible();
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toBeHidden();
  // AUTH-FR-20: the state comes from a fresh session read.
  await expect(page.getByText('Authenticator app', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('Authenticator app', { exact: true })).toBeVisible();

  // New backup codes: the old ones stop working.
  await page.getByRole('button', { name: 'New backup codes' }).click();
  await dialog.getByRole('textbox', { name: /^Password/ }).fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByText('Your old codes stopped working just now.')).toBeVisible();
  const fresh = await dialog
    .getByRole('list', { name: 'Backup codes' })
    .locator('li')
    .allTextContents();
  expect(fresh).not.toEqual(codes);
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Done' }).click();

  // Turn off with a wrong password first, then the right one.
  await page.getByRole('button', { name: 'Turn off' }).click();
  await dialog.getByRole('textbox', { name: /^Password/ }).fill('not-my-password');
  await dialog.getByRole('button', { name: 'Turn off' }).click();
  await expect(dialog.getByText("That password isn't right.")).toBeVisible();
  await dialog.getByRole('textbox', { name: /^Password/ }).fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Turn off' }).click();
  await expect(page.getByText('Not set up')).toBeVisible();
  expect(user.email).toContain('@example.test');
  expect(problems).toEqual([]);
});

test('security: the current device is marked; another device can be signed out', async ({
  page,
}) => {
  const user = await signedInUser(page, 'acct-sessions');
  await apiSession(user.email); // a second device
  await open(page, '/dashboard/security');
  const list = page.getByRole('list', { name: 'Signed-in devices' });
  const rows = list.locator(':scope > li');
  await expect(rows.first()).toContainText('This device');
  const before = await rows.count();
  expect(before).toBeGreaterThan(1);
  // Revoke one other device (confirm first), then all the rest.
  await list
    .getByRole('button', { name: /^Sign out .+/ })
    .first()
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Sign out device' }).click();
  await expect(rows).toHaveCount(before - 1);
  if (before - 1 > 1) {
    await page.getByRole('button', { name: 'Sign out of all other devices' }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /^Sign out \d+ devices?$/ })
      .click();
  }
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('This device');
  await expect(page.getByText('Only this device is signed in.')).toBeVisible();
  await expectNoA11yViolations(page);
});

test('privacy: deletion is blocked while you own a business', async ({ page }) => {
  const user = await createVerifiedUser('acct-block');
  await consentFor(user.email);
  await ownBusiness(user.email, 'QA Block Cafe');
  await signIn(page, user.email);
  await passConsent(page);
  await open(page, '/dashboard/privacy');
  await expect(page.getByRole('heading', { name: 'Transfer or delete these first' })).toBeVisible();
  await expect(page.getByText('QA Block Cafe')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Transfer ownership' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete account' })).toBeDisabled();
  await expectNoA11yViolations(page);
});

test('privacy: request deletion, see it pending everywhere, cancel it', async ({ page }) => {
  const calls: string[] = [];
  page.on('request', (r) => calls.push(r.url()));
  await signedInUser(page, 'acct-delete');
  await open(page, '/dashboard/privacy');
  await page.getByRole('button', { name: 'Delete account…' }).click();
  const dialog = page.getByRole('dialog');
  // Cancel is focused first (PRD 18 §8).
  await expect(dialog.getByRole('button', { name: 'Keep my account' })).toBeFocused();
  await dialog.getByLabel('Type DELETE to confirm').fill('delete');
  await dialog.getByRole('button', { name: 'Delete account' }).click();
  await expect(dialog.getByText('Type DELETE in capital letters to confirm.')).toBeVisible();
  await dialog.getByLabel('Type DELETE to confirm').fill('DELETE');
  await dialog.getByRole('button', { name: 'Delete account' }).click();
  await expect(page.getByText(/Deletion scheduled for/)).toBeVisible();
  // The banner shows in the other shells (BE-12 date from the server).
  await open(page, '/dashboard');
  await expect(page.getByRole('region', { name: 'Account deletion' })).toContainText(
    'Your account will be deleted on',
  );
  await expectNoA11yViolations(page);
  await page
    .getByRole('region', { name: 'Account deletion' })
    .getByRole('button', { name: 'Cancel deletion' })
    .click();
  await expect(page.getByRole('region', { name: 'Account deletion' })).toBeHidden();
  expect(calls.some((u) => u.includes('/api/auth/delete-user'))).toBe(false);
});

test('notifications: sub-alerts follow the master switch; marketing writes consent', async ({
  page,
}) => {
  await signedInUser(page, 'acct-notify');
  await open(page, '/dashboard/notifications');
  const master = page.getByRole('switch', { name: 'Email notifications' });
  await expect(master).toBeChecked();
  await expect(page.getByRole('switch', { name: 'Payment alerts' })).toBeEnabled();
  await master.click();
  await expect(page.getByRole('switch', { name: 'Payment alerts' })).toBeDisabled();
  await master.click();
  await page.getByRole('switch', { name: 'Payment alerts' }).click();
  await page.getByRole('switch', { name: 'Product news and offers' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Notification settings saved')).toBeVisible();
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('switch', { name: 'Payment alerts' })).not.toBeChecked();
  await expect(page.getByRole('switch', { name: 'Product news and offers' })).toBeChecked();
  // The consent record moved too (AUTH-FR-35).
  await open(page, '/dashboard/privacy');
  await expect(page.getByRole('switch', { name: 'Marketing email' })).toBeChecked();
  await expectNoA11yViolations(page);
});

test('notifications: a failed load blocks Save (AUTH-FR-32)', async ({ page }) => {
  await signedInUser(page, 'acct-notify-fail');
  await page.route('**/api/v1/users/me/preferences', (route) =>
    route.fulfill({ status: 500, body: '{"message":"boom"}', contentType: 'application/json' }),
  );
  await open(page, '/dashboard/notifications');
  await expect(page.getByText('Couldn’t load your notification settings')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
});

// Billing is per business now: tests/e2e/billing.spec.ts.

test('mobile: bottom nav has three slots and More; More lists every page', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await signedInUser(page, 'acct-mobile');
  await open(page, '/dashboard/security');
  const nav = page.getByRole('navigation', { name: 'Account' }).last();
  await expect(nav.getByRole('link')).toHaveCount(3);
  await nav.getByRole('button', { name: 'More' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('link', { name: 'Privacy and data' })).toBeVisible();
  await expectNoA11yViolations(page);
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(nav.getByRole('button', { name: 'More' })).toBeFocused();
});

test('account tabs share one column: the title never moves between tabs', async ({ page }) => {
  await signedInUser(page, 'acct-align');
  for (const width of [768, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const lefts: Record<string, number> = {};
    for (const path of [
      '/dashboard',
      '/dashboard/settings',
      '/dashboard/security',
      '/dashboard/notifications',
      '/dashboard/privacy',
      '/dashboard/billing',
    ]) {
      await open(page, path);
      // Click through like a user (client-side navigation), then measure.
      lefts[path] = await page
        .locator('main h1')
        .first()
        .evaluate((h) => Math.round(h.getBoundingClientRect().left));
    }
    expect(new Set(Object.values(lefts)).size, JSON.stringify({ width, lefts })).toBe(1);
  }
  // Client-side tab switches too, at 1280.
  await page.setViewportSize({ width: 1280, height: 900 });
  await open(page, '/dashboard');
  const start = await page
    .locator('main h1')
    .first()
    .evaluate((h) => h.getBoundingClientRect().left);
  for (const title of [
    'Profile',
    'Security',
    'Notifications',
    'Privacy and data',
    'Plan and billing',
  ]) {
    await page.getByRole('link', { name: title }).first().click();
    const heading = page.getByRole('heading', { level: 1, name: title });
    await expect(heading).toBeVisible();
    const left = await heading.evaluate((h) => h.getBoundingClientRect().left);
    expect(Math.round(left), title).toBe(Math.round(start));
  }
});

test('setup wizard: a short step at lg never scrolls the page (overflow regression)', async ({
  page,
}) => {
  const user = await createVerifiedUser('acct-overflow');
  await consentFor(user.email);
  await signIn(page, user.email);
  await passConsent(page);
  for (const [width, height] of [
    [1280, 700],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    await open(page, '/business/setup');
    await expect(page.getByRole('heading', { name: 'Tell us about your business' })).toBeVisible();
    const { scrollHeight, innerHeight } = await page.evaluate(() => ({
      scrollHeight: document.scrollingElement!.scrollHeight,
      innerHeight: window.innerHeight,
    }));
    expect(scrollHeight).toBeLessThanOrEqual(innerHeight);
  }
});
