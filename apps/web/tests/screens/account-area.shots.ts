import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Page } from '@playwright/test';
import { API_URL, PASSWORD, createVerifiedUser, passConsent, settle, signIn } from '../e2e/support';
import { stubBilling, subscription } from '../e2e/billing-fixtures';

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const OUT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/account-area/', import.meta.url),
);
const WIDTHS = [375, 768, 1280] as const;
const THEMES = ['light', 'dark'] as const;

async function api(email: string) {
  const res = await fetch(`${API_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return (method: string, path: string, body?: unknown) =>
    fetch(`${API_URL}${path}`, {
      method,
      headers: {
        origin: BASE_URL,
        cookie,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
}

async function user(tag: string, opts: { business?: string; deletion?: boolean } = {}) {
  const u = await createVerifiedUser(tag);
  const call = await api(u.email);
  await call('POST', '/api/v1/users/consent', {
    consents: [
      { type: 'essential', granted: true },
      { type: 'data_processing', granted: true },
      { type: 'analytics', granted: true },
      { type: 'marketing', granted: false },
    ],
    version: '1.0',
  });
  if (opts.business) {
    await call('POST', '/api/v1/business', {
      name: opts.business,
      type: 'cafe',
      address: { country: 'IN', city: 'Bengaluru', state: 'KA' },
      contact: { phone: '+919800000000' },
      settings: { timezone: 'Asia/Kolkata', currency: 'INR' },
    });
  }
  if (opts.deletion) await call('DELETE', '/api/v1/users/me');
  return u;
}

interface State {
  name: string;
  path: string;
  only?: readonly number[];
  setup?: (page: Page) => Promise<unknown>;
  act?: (page: Page) => Promise<void>;
}

const FAKE_URI =
  'otpauth://totp/Ocopus:asha%40example.in?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Ocopus';
const FAKE_CODES = Array.from(
  { length: 10 },
  (_, i) => `K${i}Q7M-${(48211 + i * 7919).toString(36).toUpperCase().padStart(5, 'X')}`,
);

async function stub2fa(page: Page, on = false) {
  await page.route('**/api/auth/two-factor/enable', (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ totpURI: FAKE_URI, backupCodes: FAKE_CODES }),
    }),
  );
  await page.route('**/api/auth/two-factor/verify-totp', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: '{"token":"x","user":{}}' }),
  );
  if (on) {
    await page.route('**/api/auth/get-session?disableCookieCache=true', async (r) => {
      const res = await r.fetch();
      const json = await res.json();
      json.user.twoFactorEnabled = true;
      await r.fulfill({ response: res, body: JSON.stringify(json) });
    });
  }
}

async function shoot(page: Page, states: State[]) {
  mkdirSync(OUT, { recursive: true });
  const only = process.env.SHOTS?.split(',').filter(Boolean);
  for (const state of states) {
    if (only && !only.some((prefix) => state.name.startsWith(prefix))) continue;
    for (const width of state.only ?? WIDTHS) {
      for (const theme of THEMES) {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await state.setup?.(page);
        await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
        await page.emulateMedia({ colorScheme: theme });
        await page.goto(state.path);
        // Polling pages (the result page) may never go idle; don't wait forever.
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
        await settle(page);
        await state.act?.(page);
        await page.waitForTimeout(350);
        const fullPage = !(await page
          .getByRole('dialog')
          .isVisible()
          .catch(() => false));
        await page.screenshot({
          path: `${OUT}${state.name}-${width}-${theme}.png`,
          fullPage,
        });
      }
    }
  }
}

const click = (name: string | RegExp) => async (page: Page) => {
  await page.getByRole('button', { name }).first().click();
};

test('account area screens', async ({ page }) => {
  const main = await user('shots-main');
  await signIn(page, main.email);
  await passConsent(page);
  await shoot(page, [
    { name: '01-businesses-empty', path: '/dashboard' },
    { name: '02-profile', path: '/dashboard/settings' },
    {
      name: '03-profile-name-error',
      path: '/dashboard/settings',
      act: async (p) => {
        await p.getByLabel(/^Full name/).fill('');
        await p.getByRole('button', { name: 'Save name' }).click();
      },
    },
    { name: '04-security', path: '/dashboard/security' },
    {
      name: '05-security-change-password',
      path: '/dashboard/security',
      act: click('Change password'),
    },
    {
      name: '06-2fa-password',
      path: '/dashboard/security',
      setup: (p) => stub2fa(p),
      act: click('Turn on'),
    },
    {
      name: '07-2fa-scan',
      path: '/dashboard/security',
      setup: (p) => stub2fa(p),
      act: async (p) => {
        await click('Turn on')(p);
        await p
          .getByRole('dialog')
          .getByRole('textbox', { name: /^Password/ })
          .fill(PASSWORD);
        await p.getByRole('dialog').getByRole('button', { name: 'Continue' }).click();
        await p.getByRole('dialog').getByText('Step 2 of 3').waitFor();
      },
    },
    {
      name: '08-2fa-backup-codes',
      path: '/dashboard/security',
      setup: (p) => stub2fa(p),
      act: async (p) => {
        await click('Turn on')(p);
        const d = p.getByRole('dialog');
        await d.getByRole('textbox', { name: /^Password/ }).fill(PASSWORD);
        await d.getByRole('button', { name: 'Continue' }).click();
        await d.getByLabel(/6-digit code/).pressSequentially('123456');
        await d.getByText('Step 3 of 3').waitFor();
      },
    },
    { name: '09-security-2fa-on', path: '/dashboard/security', setup: (p) => stub2fa(p, true) },
    {
      name: '10-security-revoke-device',
      path: '/dashboard/security',
      act: async (p) => {
        await p
          .getByRole('list', { name: 'Signed-in devices' })
          .getByRole('button', { name: /^Sign out .+/ })
          .first()
          .click();
      },
    },
    { name: '11-notifications', path: '/dashboard/notifications' },
    {
      name: '12-notifications-email-off',
      path: '/dashboard/notifications',
      act: async (p) => {
        await p.getByRole('switch', { name: 'Email notifications' }).click();
      },
    },
    {
      name: '13-notifications-load-error',
      path: '/dashboard/notifications',
      setup: (p) =>
        p.route('**/api/v1/users/me/preferences', (r) =>
          r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"x"}' }),
        ),
    },
    { name: '14-privacy', path: '/dashboard/privacy' },
    {
      name: '15-privacy-delete-confirm',
      path: '/dashboard/privacy',
      act: click('Delete account…'),
    },
    { name: '16-billing-free', path: '/dashboard/billing' },
    {
      name: '17-billing-loading',
      path: '/dashboard/billing',
      setup: (p) => p.route('**/api/v1/subscription/**', () => new Promise(() => {})),
    },
    {
      name: '18-billing-pro',
      path: '/dashboard/billing',
      setup: (p) => stubBilling(p, () => subscription('pro')),
    },
    {
      name: '19-billing-cancel-confirm',
      path: '/dashboard/billing',
      setup: (p) => stubBilling(p, () => subscription('pro')),
      act: click('Cancel plan'),
    },
    {
      name: '20-billing-cancel-scheduled',
      path: '/dashboard/billing',
      setup: (p) => stubBilling(p, () => subscription('pro', { cancelAtPeriodEnd: true })),
    },
    {
      name: '21-billing-past-due',
      path: '/dashboard/billing',
      setup: (p) => stubBilling(p, () => subscription('pro', { status: 'past_due' })),
    },
  ]);
});

test('account area screens: results and mobile', async ({ page }) => {
  const u = await user('shots-result');
  await signIn(page, u.email);
  await passConsent(page);
  await shoot(page, [
    {
      name: '22-result-confirming',
      path: '/dashboard/subscriptions/result?from=checkout',
      setup: (p) => stubBilling(p, () => subscription('free')),
    },
    {
      name: '23-result-confirmed',
      path: '/dashboard/subscriptions/result?from=checkout',
      setup: (p) => stubBilling(p, () => subscription('pro')),
    },
    {
      name: '24-result-payment-failed',
      path: '/dashboard/subscriptions/result?from=checkout&status=failed',
    },
    {
      name: '25-result-cancelled',
      path: '/dashboard/subscriptions/result?from=checkout&status=cancelled',
    },
    {
      name: '26-mobile-more',
      path: '/dashboard/security',
      only: [375],
      act: async (p) => {
        await p
          .getByRole('navigation', { name: 'Account' })
          .last()
          .getByRole('button', { name: 'More' })
          .click();
      },
    },
  ]);
});

test('account area screens: owner and pending deletion', async ({ page }) => {
  const owner = await user('shots-owner', { business: 'QA Shots Cafe' });
  await signIn(page, owner.email);
  await passConsent(page);
  await shoot(page, [
    { name: '27-businesses', path: '/dashboard' },
    { name: '28-privacy-deletion-blocked', path: '/dashboard/privacy' },
  ]);
  await page.context().clearCookies();
  const leaving = await user('shots-leaving', { deletion: true });
  await signIn(page, leaving.email);
  await passConsent(page);
  await shoot(page, [
    { name: '29-deletion-banner', path: '/dashboard/settings' },
    { name: '30-privacy-deletion-pending', path: '/dashboard/privacy' },
  ]);
});
