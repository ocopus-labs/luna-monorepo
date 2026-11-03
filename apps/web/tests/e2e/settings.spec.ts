import { expect, test, type Page } from '@playwright/test';
import { upgradeToPro } from './orders-fixtures';
import { sessions } from './tables-fixtures';
import { biz, configuredOwner, member, type Owner } from './settings-fixtures';
import { expectNoA11yViolations, settle } from './support';

// PRD 16 §12: every role sees exactly its sections and write controls, a
// failed load never offers Save, a concurrent save is a 409 conflict the user
// resolves by reloading, and turning a feature off removes it from the nav
// and its settings route.

test.describe.configure({ mode: 'serial' });
const s = sessions();
let host: Owner;
let manager: { email: string };
let staff: { email: string };
let accountant: { email: string };

test.beforeAll(async () => {
  test.setTimeout(300_000);
  host = await configuredOwner('settings-e2e', 'Masala Junction', ['loyalty', 'team']);
  // Three members exceed the free plan's team size (E2E_SUPER_ADMIN_* upgrades it).
  await upgradeToPro(host);
  manager = await member(host, 'settings-mgr', 'manager');
  staff = await member(host, 'settings-staff', 'staff');
  accountant = await member(host, 'settings-acc', 'accountant');
});
test.afterAll(() => s.close());

const url = (path = '') => `${host.business.base}/settings${path}`;

async function open(page: Page, path = '') {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(url(path));
  await settle(page);
}

const rail = (page: Page) => page.getByRole('navigation', { name: 'Settings' });

test.describe('role gates', () => {
  test('owner: every section in the rail, identity editable, essentials counted', async ({
    browser,
  }) => {
    const page = await s.page(browser, host.email);
    await open(page);
    for (const label of [
      'General',
      'Appearance',
      'Opening hours',
      'Payment gateways',
      'Tax and charges',
      'Features',
      'API keys',
    ]) {
      await expect(rail(page).getByRole('link', { name: new RegExp(`^${label}`) })).toBeVisible();
    }
    await expect(page.getByRole('textbox', { name: 'Business name' })).toBeEditable();
    await expect(page.getByTestId('launch-essentials')).toContainText(/\d of \d launch essentials/);
    await expectNoA11yViolations(page);
  });

  test('manager: identity read-only with the owner notice, defaults editable, no appearance', async ({
    browser,
  }) => {
    const page = await s.page(browser, manager.email);
    await open(page);
    await expect(page.getByRole('textbox', { name: 'Business name' })).toHaveCount(0);
    await expect(page.getByTestId('read-only-note').first()).toHaveText(
      /Only owners can change this/,
    );
    await expect(page.getByRole('combobox', { name: 'Time zone' })).toBeVisible();
    await expect(rail(page).getByRole('link', { name: /^Appearance/ })).toHaveCount(0);

    // An owner-only URL renders the forbidden state, not a form.
    await open(page, '/appearance');
    await expect(page.getByRole('heading', { name: /You can't open appearance/ })).toBeVisible();
    await expect(page.locator('[data-settings-gate="restricted"]')).toBeVisible();
    await expect(page.getByTestId('settings-save')).toHaveCount(0);
  });

  test('staff and accountants: no Settings in the nav and no settings forms', async ({
    browser,
  }) => {
    for (const who of [staff, accountant]) {
      const page = await s.page(browser, who.email);
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`${host.business.base}/dashboard`);
      await settle(page);
      await expect(page.getByRole('link', { name: 'Settings', exact: true })).toHaveCount(0);
      await page.goto(url());
      await settle(page);
      await expect(
        page.getByRole('heading', { name: 'Settings are for owners and managers' }),
      ).toBeVisible();
      await expect(page.getByRole('textbox')).toHaveCount(0);
    }
  });

  test('no settings save returns 403 for a manager', async ({ browser }) => {
    const page = await s.page(browser, manager.email);
    const forbidden: string[] = [];
    page.on('response', (r) => {
      if (r.status() === 403 && r.url().includes('/api/v1/business/')) forbidden.push(r.url());
    });
    await open(page, '/hours');
    await page.getByRole('switch', { name: /Sunday/ }).click();
    await page.getByTestId('settings-save').click();
    await expect(page.getByText('Settings saved')).toBeVisible();
    expect(forbidden).toEqual([]);
  });
});

test.describe('a failed load blocks save', () => {
  test('online store: a 500 shows the error and no form', async ({ browser }) => {
    const page = await s.page(browser, host.email);
    await page.route('**/online-ordering/settings', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ status: 500, body: JSON.stringify({ message: 'Boom' }) })
        : route.continue(),
    );
    await open(page, '/online-ordering');
    await expect(page.getByRole('heading', { name: /^Couldn't load/ })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole('switch')).toHaveCount(0);
    await expect(page.getByTestId('settings-save')).toHaveCount(0);
    await page.unroute('**/online-ordering/settings');
  });

  test('general: a failed business load never renders defaults to save', async ({ browser }) => {
    const page = await s.page(browser, host.email);
    await page.route(`**/api/v1/business/${host.business.id}`, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ status: 500, body: JSON.stringify({ message: 'Boom' }) })
        : route.continue(),
    );
    await open(page);
    await expect(page.getByRole('heading', { name: /^Couldn't load/ })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole('textbox', { name: 'Business name' })).toHaveCount(0);
    await expect(page.getByTestId('settings-save')).toHaveCount(0);
    await page.unroute(`**/api/v1/business/${host.business.id}`);
  });
});

test('a concurrent save is a 409 conflict that keeps the edits until Reload', async ({
  browser,
}) => {
  const page = await s.page(browser, host.email);
  await open(page, '/hours');
  await page.getByRole('switch', { name: /Monday/ }).click();

  // Someone else saves the hours in between (a versioned write, BE-SET-02).
  await host.call('PATCH', `${biz(host)}/settings`, {
    businessHours: { Monday: { open: '10:00', close: '22:00', isClosed: false } },
  });

  await page.getByTestId('settings-save').click();
  await expect(page.getByRole('alert').filter({ hasText: 'Updated elsewhere' })).toBeVisible();
  await expect(page.getByTestId('settings-save')).toBeDisabled();
  await page.getByRole('button', { name: /^Reload opening hours/ }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Updated elsewhere' })).toHaveCount(0);
  // The shared FormFooter stays, with Save off until something changes again.
  await expect(page.getByTestId('settings-save')).toBeDisabled();
});

test('unsaved edits ask before leaving, and Stay keeps them', async ({ browser }) => {
  const page = await s.page(browser, host.email);
  await open(page, '/hours');
  await page.getByRole('switch', { name: /Tuesday/ }).click();
  await rail(page)
    .getByRole('link', { name: /^General/ })
    .click();
  const dialog = page.getByRole('alertdialog', { name: 'Leave without saving?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Stay on this page' }).click();
  await expect(page).toHaveURL(/\/settings\/hours$/);
  await expect(page.getByTestId('settings-save')).toBeEnabled();
  await page.getByRole('button', { name: 'Discard' }).click();
});

test('turning a feature off hides its nav entry and its settings route', async ({ browser }) => {
  const page = await s.page(browser, host.email);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${host.business.base}/dashboard`);
  await settle(page);
  const main = page.getByRole('navigation', { name: 'Main' });
  await expect(main.getByRole('link', { name: 'Loyalty', exact: true })).toBeVisible();

  await open(page, '/features');
  await page.getByRole('switch', { name: /^Loyalty/ }).click();
  const confirm = page.getByRole('alertdialog');
  await confirm.getByRole('button', { name: /Turn off/ }).click();
  await expect(page.getByRole('switch', { name: /^Loyalty/ })).not.toBeChecked({ timeout: 15_000 });

  // The nav and the rail update without a reload (SET-FR-55).
  await expect(main.getByRole('link', { name: 'Loyalty', exact: true })).toHaveCount(0);
  await expect(rail(page).getByRole('link', { name: /^Loyalty/ })).toHaveCount(0);

  await open(page, '/loyalty');
  await expect(page.getByRole('heading', { name: /Loyalty is turned off/ })).toBeVisible();
});
