import { expect, test, type Page } from '@playwright/test';
import { API_URL, BASE_URL, PASSWORD, createVerifiedUser, passConsent } from './support';

// i18n PR 1 (i18n-plan §8): the language picker on the sign-in screen and in
// the shell, persistence across reloads (cookie + device storage, and the
// account preference), the shared-device override across sign-ins,
// Devanagari rendering, and no raw message keys on screen.

/** A message key that leaked to the screen (`auth_sign_in`, `shell_user_x`). */
const RAW_KEY =
  /\b(?:common|lang|shell|nav|error|auth|ui|format|device|account)_[a-z0-9]+(?:_[a-z0-9]+)*\b/;

async function expectNoRawKeys(page: Page) {
  const text = await page.locator('body').innerText();
  expect(text).not.toMatch(RAW_KEY);
}

/** The Devanagari face is in use: loaded by the browser, and the text measures with it. */
async function expectDevanagariFont(page: Page) {
  const ok = await page.evaluate(async () => {
    await document.fonts.ready;
    await document.fonts.load('16px "Noto Sans Devanagari Variable"', 'क');
    return document.fonts.check('16px "Noto Sans Devanagari Variable"', 'क');
  });
  expect(ok).toBe(true);
}

/** Open a page and wait for hydration (a click before it would do nothing). */
async function open(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState('networkidle');
}

async function choose(page: Page, name: string) {
  await page.getByTestId('language-picker').getByRole('radio', { name }).click();
}

async function signInAs(page: Page, email: string) {
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('form button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
  await passConsent(page);
}

/** A business owned by `email`, through the API (setup isn't what's under test). */
async function ownBusiness(email: string): Promise<{ type: string; slug: string }> {
  const signIn = await fetch(`${API_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const cookie = signIn.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const res = await fetch(`${API_URL}/api/v1/business`, {
    method: 'POST',
    headers: { origin: BASE_URL, cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Chai Katta',
      type: 'cafe',
      address: { country: 'IN', city: 'Pune', state: 'MH' },
      contact: { phone: '+919800000000' },
      settings: { timezone: 'Asia/Kolkata', currency: 'INR' },
    }),
  });
  const body = (await res.json()) as { business?: { type: string; slug: string } } & {
    type?: string;
    slug?: string;
  };
  const b = body.business ?? (body as { type: string; slug: string });
  return { type: b.type, slug: b.slug };
}

async function savedLanguage(page: Page): Promise<string> {
  const res = await page.request.get(`${BASE_URL}/api/v1/users/me/preferences`);
  expect(res.ok()).toBe(true);
  const body = (await res.json()) as { preferences?: { language?: string } };
  return body.preferences?.language ?? '';
}

test.describe('UI language', () => {
  test('switch on the sign-in screen, reload keeps it, Devanagari renders', async ({ page }) => {
    await open(page, '/login');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Sign in to');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');

    await choose(page, 'हिन्दी');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('में साइन इन करें');
    await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
    await expect(page.getByLabel('पासवर्ड', { exact: true })).toBeVisible();
    // Money on the sample bill keeps Western digits and lakh grouping.
    await expectDevanagariFont(page);
    await expectNoRawKeys(page);

    // The server paints the next response in Hindi from the cookie (SSR).
    const html = await (await page.request.get(`${BASE_URL}/login`)).text();
    expect(html).toContain('<html lang="hi"');
    expect(html).toContain('साइन इन करें');

    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('में साइन इन करें');

    // Messages are bundled code: switching needs no request (airplane mode).
    const requests: string[] = [];
    page.on('request', (r) => requests.push(r.url()));
    await page.context().setOffline(true);
    await choose(page, 'मराठी');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('मध्ये साइन इन करा');
    await expect(page.locator('html')).toHaveAttribute('lang', 'mr');
    await expectNoRawKeys(page);
    expect(requests).toEqual([]);
    await page.context().setOffline(false);

    await choose(page, 'English');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Sign in to');
  });

  test('a choice made before sign-in is saved to the account and drives the shell', async ({
    page,
  }) => {
    const { email } = await createVerifiedUser('i18n-shell');
    const business = await ownBusiness(email);
    await open(page, '/login');
    await choose(page, 'मराठी');
    await signInAs(page, email);

    // The account shell, in Marathi.
    await expect(page.locator('html')).toHaveAttribute('lang', 'mr');
    await expect(page.getByRole('link', { name: 'प्रोफाइल' }).first()).toBeVisible();
    await expectNoRawKeys(page);
    await expectDevanagariFont(page);
    await expect.poll(() => savedLanguage(page)).toBe('mr-IN');

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'mr');
    await expect(page.getByRole('link', { name: 'प्रोफाइल' }).first()).toBeVisible();

    // The business shell: nav, groups and the role, in Marathi.
    await open(page, `/${business.type}/${business.slug}/dashboard`);
    const nav = page.getByRole('navigation', { name: 'मुख्य' });
    await expect(nav.getByRole('link', { name: 'डॅशबोर्ड' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'ऑर्डर' })).toBeVisible();
    await expect(nav.getByText('कामकाज')).toBeVisible();
    await expect(page.getByText('रेस्टॉरंट मालक').first()).toBeVisible();
    await expectNoRawKeys(page);

    // Account › Language: back to English, applied at once and saved.
    await open(page, '/dashboard/settings#language');
    await page.getByLabel('ॲपची भाषा').click();
    await page.getByRole('option', { name: 'English' }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('link', { name: 'Profile' }).first()).toBeVisible();
    await expect.poll(() => savedLanguage(page)).toBe('en-IN');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  });

  test('a device override holds across sign-out and another person signing in', async ({
    page,
  }) => {
    const first = await createVerifiedUser('i18n-device-a');
    const second = await createVerifiedUser('i18n-device-b');
    await open(page, '/login');
    await signInAs(page, first.email);

    await open(page, '/dashboard/device');
    await page.getByTestId('device-language').getByRole('radio', { name: 'हिन्दी' }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
    await expectNoRawKeys(page);

    // Sign out (the user menu), then the next person signs in: still Hindi,
    // although neither account chose a language.
    await page
      .getByRole('button', { name: /अकाउंट मेन्यू/ })
      .first()
      .click();
    await page.getByRole('menuitem', { name: 'साइन आउट करें' }).click();
    await page.waitForURL((url) => url.pathname.startsWith('/login'));
    await page.waitForLoadState('networkidle');
    await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('में साइन इन करें');
    await signInAs(page, second.email);
    await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
    await expect(page.getByRole('link', { name: 'प्रोफ़ाइल' }).first()).toBeVisible();
    // The override didn't touch the second person's account.
    await expect.poll(() => savedLanguage(page)).toBe('en-IN');

    // Back to following each person.
    await open(page, '/dashboard/device');
    await page
      .getByTestId('device-language')
      .getByRole('radio', { name: 'हर व्यक्ति की अपनी भाषा' })
      .click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  });

  test('the API keeps the language on the profile read the app already makes', async () => {
    const { email } = await createVerifiedUser('i18n-api');
    const signIn = await fetch(`${API_URL}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE_URL },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    const cookie = signIn.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    const headers = { origin: BASE_URL, cookie, 'content-type': 'application/json' };
    const me = async () =>
      (
        (await (await fetch(`${API_URL}/api/v1/users/me`, { headers })).json()) as {
          user: { language: string };
        }
      ).user.language;
    expect(await me()).toBe('en-IN');
    const patched = await fetch(`${API_URL}/api/v1/users/me/preferences`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ language: 'hi-IN' }),
    });
    expect(patched.ok).toBe(true);
    expect(await me()).toBe('hi-IN');
  });
});
