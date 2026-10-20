import { expect, test } from '@playwright/test';
import {
  PASSWORD,
  createVerifiedUser,
  expectNoA11yViolations,
  enableTwoFactor,
  passConsent,
  readOtp,
  signIn,
  totp,
  uniqueEmail,
} from './support';

// PRD 01 §12 release criteria (staff-auth part).

test('register → verify by code → sign in → consent recorded, no interstitial', async ({
  page,
}) => {
  const email = uniqueEmail('register');
  await page.goto('/register');
  await page.waitForLoadState('networkidle');
  await expectNoA11yViolations(page);

  // Validation shows on submit and focuses the first invalid field.
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('Enter your name.')).toBeVisible();
  await expect(page.getByLabel('Your name')).toBeFocused();

  await page.getByLabel('Your name').fill('QA E2E Register');
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel(/^Password/).fill('x'.repeat(129));
  await page.getByLabel(/^Password/).blur();
  await expect(page.getByText('Use 128 characters or fewer.')).toBeVisible();
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel(/^Confirm password/).fill(PASSWORD);
  await page.getByRole('checkbox', { name: /I agree to the/ }).click();
  await page.getByRole('button', { name: 'Create account' }).click();

  await page.waitForURL('**/verify-email?**');
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await expectNoA11yViolations(page);
  const code = await readOtp(email);
  await page.getByLabel(/^Verification code/).pressSequentially(code);

  // Verifying signs the user in (no second password entry).
  // Consent from the sign-up form was posted at the first session (AUTH-FR-09).
  await page.waitForURL('**/dashboard');
  await expect(page.getByRole('heading', { name: 'Create your first business' })).toBeVisible();
});

test('wrong password shows the server message and clears the password', async ({ page }) => {
  const { email } = await createVerifiedUser('wrongpw');
  await page.goto('/login');
  await page.waitForLoadState('networkidle');
  await expectNoA11yViolations(page);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('not-the-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText(/invalid email or password/i);
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
});

test('an unverified account gets the code step and is signed in by the code (AUTH-FR-05)', async ({
  page,
}) => {
  const email = uniqueEmail('unverified');
  await fetch(`${process.env.E2E_API_URL ?? 'http://localhost:3000'}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
    },
    body: JSON.stringify({ name: 'QA E2E Unverified', email, password: PASSWORD }),
  });
  await page.goto('/login');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Verify your email' })).toBeFocused();
  await page.getByLabel(/^Verification code/).pressSequentially(await readOtp(email));
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
});

test('returnTo never leaves the site (FND-FR-22)', async ({ page }) => {
  const { email } = await createVerifiedUser('redirect');
  await page.goto('/login?returnTo=%2F%2Fevil.example');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(
    (url) => url.origin === new URL(page.url()).origin && !url.pathname.startsWith('/login'),
  );
  await passConsent(page);
  expect(new URL(page.url()).pathname).toBe('/dashboard');
});

test('reset by email code: neutral step 1, then a new password works (AUTH-FR-12)', async ({
  page,
}) => {
  // Unknown email: the same confirmation as a real one.
  await page.goto('/forgot-password');
  await page.waitForLoadState('networkidle');
  await expectNoA11yViolations(page);
  await page.getByLabel('Email').fill(uniqueEmail('nobody'));
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByRole('heading', { name: 'Set a new password' })).toBeVisible();
  await expect(page.getByText(/If an account exists for/)).toBeVisible();

  const { email } = await createVerifiedUser('reset');
  await page.goto('/forgot-password');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByText(/If an account exists for/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Send a new code in \d+ s/ })).toBeDisabled();
  await page.getByLabel(/^Code/).pressSequentially(await readOtp(email, 'forget-password'));
  await page.getByLabel(/^New password/).fill('qa-new-pass-2026');
  await page.getByLabel(/^Confirm new password/).fill('qa-new-pass-2026');
  await page.getByRole('button', { name: 'Update password' }).click();
  await page.waitForURL('**/login?reset=1**');
  await expect(page.getByText('Password updated. Sign in with your new password.')).toBeVisible();
  await page.getByLabel('Password', { exact: true }).fill('qa-new-pass-2026');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
});

test('legacy reset routes land on the code page (AUTH-FR-13)', async ({ page }) => {
  await page.goto('/forget-password');
  expect(new URL(page.url()).pathname).toBe('/forgot-password');
  await page.goto('/reset-password?token=abc');
  await expect(
    page.getByText('Reset links are no longer used. Request a code instead.'),
  ).toBeVisible();
  expect(page.url()).not.toContain('token');
});

test('session-expired notice and keyboard-only sign-in', async ({ page }) => {
  const { email } = await createVerifiedUser('keyboard');
  await page.goto('/login?reason=session-expired');
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('Your session expired. Sign in again to continue.')).toBeVisible();
  await page.getByLabel('Email').focus();
  await page.keyboard.type(email);
  await page.keyboard.press('Tab'); // Forgot password?
  await page.keyboard.press('Tab'); // Password
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press('Enter');
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
});

test('signed-in users are bounced from auth routes; sign-out returns to login', async ({
  page,
}) => {
  const { email } = await createVerifiedUser('bounce');
  await signIn(page, email);
  await passConsent(page);
  await page.goto('/register');
  expect(new URL(page.url()).pathname).toBe('/dashboard');
  await page.waitForLoadState('networkidle');
  const menu = page.getByRole('button', { name: /account menu/ });
  await expect(async () => {
    await menu.click();
    await expect(page.getByRole('menuitem', { name: 'Sign out' })).toBeVisible({ timeout: 1000 });
  }).toPass();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await page.waitForURL('**/login');
});

test('two-step verification: wrong code, backup code (single use), TOTP (AUTH-FR-02)', async ({
  page,
}) => {
  const { email } = await createVerifiedUser('twofactor');
  const { secret, backupCodes } = await enableTwoFactor(email);

  await page.goto('/login');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeFocused();
  await expectNoA11yViolations(page);

  // A wrong code clears the field and says why.
  const wrong = totp(secret) === '000000' ? '111111' : '000000';
  await page.getByLabel(/^Authentication code/).pressSequentially(wrong);
  await expect(page.getByText(/Codes change every 30 seconds/)).toBeVisible();
  await expect(page.getByLabel(/^Authentication code/)).toHaveValue('');

  // A backup code signs in once.
  await page.getByRole('button', { name: 'Use a backup code instead' }).click();
  await expect(page.getByRole('heading', { name: 'Use a backup code' })).toBeFocused();
  await page.getByLabel(/^Backup code/).fill(backupCodes[0]!);
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
  await passConsent(page);
  expect(new URL(page.url()).pathname).toBe('/dashboard');

  // Signed out, the same backup code no longer works; the authenticator does.
  // Leave the app first: with the cookies gone, the dashboard's own session
  // check redirects to /login, which raced (ERR_ABORTED) with this goto.
  await page.goto('about:blank');
  await page.context().clearCookies();
  await page.goto('/login');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Use a backup code instead' }).click();
  await page.getByLabel(/^Backup code/).fill(backupCodes[0]!);
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText(/Each code works once/)).toBeVisible();
  await page.getByRole('button', { name: 'Use your authenticator app instead' }).click();
  await page.getByLabel(/^Authentication code/).pressSequentially(totp(secret));
  await page.waitForURL((url) => new URL(url).pathname === '/dashboard');
});

test('old emailed verification links are handed to the API (AUTH-FR-11)', async ({ page }) => {
  let handedOff = '';
  await page.route('**/api/auth/verify-email?**', (route) => {
    handedOff = route.request().url();
    return route.fulfill({ status: 302, headers: { location: '/login?verified=1' } });
  });
  await page.goto('/verify-email?token=old-link-token');
  await page.waitForURL('**/login?verified=1');
  expect(handedOff).toContain('token=old-link-token');
  expect(new URL(handedOff).searchParams.get('callbackURL')).toContain('/login?verified=1');
});
