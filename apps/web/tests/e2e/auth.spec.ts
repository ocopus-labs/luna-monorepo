import { expect, test } from '@playwright/test';
import {
  PASSWORD,
  createVerifiedUser,
  expectNoA11yViolations,
  passConsent,
  readOtp,
  signIn,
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
  await page.getByLabel('Verification code').pressSequentially(code);

  await page.waitForURL('**/login?**verified=1**');
  await expect(page.getByText('Email verified. Sign in to continue.')).toBeVisible();
  await expect(page.getByLabel('Email')).toHaveValue(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();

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

test('an unverified account gets the code step with a code sent (AUTH-FR-05)', async ({ page }) => {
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
  await page.getByLabel('Verification code').pressSequentially(await readOtp(email));
  await expect(
    page.getByText('Email verified. Enter your password again to sign in.'),
  ).toBeVisible();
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
  await page.getByRole('button', { name: /account menu/ }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await page.waitForURL('**/login');
});

test('two-step verification: TOTP and backup code steps (Better Auth responses mocked)', async ({
  page,
}) => {
  // The local API can't enable 2FA yet (its Prisma schema lacks the columns
  // better-auth 1.7 writes), so this drives the UI against mocked responses.
  const user = {
    id: 'u-2fa',
    email: 'qa.e2e+2fa@example.test',
    name: 'QA 2FA',
    emailVerified: true,
  };
  await page.route('**/api/auth/sign-in/email', (route) =>
    route.fulfill({ json: { twoFactorRedirect: true } }),
  );
  let totpCalls = 0;
  await page.route('**/api/auth/two-factor/verify-totp', (route) => {
    totpCalls += 1;
    return totpCalls === 1
      ? route.fulfill({ status: 401, json: { code: 'INVALID_CODE', message: 'Invalid code' } })
      : route.fulfill({ json: { user } });
  });
  await page.route('**/api/auth/two-factor/verify-backup-code', (route) =>
    route.fulfill({
      status: 401,
      json: { code: 'INVALID_BACKUP_CODE', message: 'Invalid backup code' },
    }),
  );

  await page.goto('/login');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeFocused();
  await expectNoA11yViolations(page);

  // A wrong code clears the field and says why.
  await page.getByLabel('Authentication code').pressSequentially('111111');
  await expect(page.getByText(/Codes change every 30 seconds/)).toBeVisible();
  await expect(page.getByLabel('Authentication code')).toHaveValue('');

  // Backup code path, with its own message.
  await page.getByRole('button', { name: 'Use a backup code instead' }).click();
  await expect(page.getByRole('heading', { name: 'Use a backup code' })).toBeFocused();
  await page.getByLabel(/^Backup code/).fill('ABCD1234EF');
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText(/Each code works once/)).toBeVisible();

  // Back to the authenticator; the second code works and the page moves on.
  await page.getByRole('button', { name: 'Use your authenticator app instead' }).click();
  await page.getByLabel('Authentication code').pressSequentially('222222');
  // Signed in as far as the mock goes: the app heads for /dashboard, and the
  // real session check sends this fake user back to sign-in with returnTo.
  await page.waitForURL(/\/login\?returnTo=%2Fdashboard/);
});
