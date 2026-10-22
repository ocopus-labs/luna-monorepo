import { expect, test, type Page } from '@playwright/test';
import { routeFood, seatTable, storeOwner, tableAt, type StoreSeed } from './store-fixtures';
import { seedTablesScenario, sessions, tablesOwner, type TablesScenario } from './tables-fixtures';
import { expectNoA11yViolations, settle } from './support';

/**
 * Compliance PR-5: a one-line guest notice under every guest contact field
 * (QR checkout, online checkout, waitlist, reservation), linking to the guest
 * notice we host per restaurant; that page shows the owner's privacy contact;
 * and a storefront account needs the 18+ declaration before Google sign-in.
 */

const s = sessions();
let store: StoreSeed;
let tables: TablesScenario;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(300_000);
  store = await storeOwner(`gn-${Date.now()}`, 'Spice Route');
  await seatTable(store, tableAt(store).id);
  await store.host.call('PATCH', `/api/v1/business/${store.host.business.id}/settings`, {
    privacy: {
      contactEmail: 'privacy@spiceroute.example',
      noticeUrl: 'https://spiceroute.example/privacy',
    },
  });
  tables = await seedTablesScenario(await tablesOwner('gn-tables', 'Masala Junction'));
});
test.afterAll(() => s.close());

async function open(page: Page, url: string) {
  await page.goto(url);
  await page.waitForLoadState('networkidle');
}

function noticeLink(page: Page, surface: string) {
  return page.locator(`[data-guest-notice="${surface}"]`).getByRole('link').first();
}

test.describe('guest surfaces', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test.beforeEach(async ({ page }) => routeFood(page));

  test('QR checkout: the notice sits under the contact fields and links to the hosted page', async ({
    page,
  }) => {
    await open(page, `/order/${store.slug}/${tableAt(store).tableNumber}`);
    await page.getByRole('button', { name: 'Add Masala dosa' }).first().click();
    await page.getByRole('button', { name: /View cart/ }).click();
    await page
      .getByRole('dialog', { name: 'Your order' })
      .getByRole('button', { name: /Continue/ })
      .click();
    const notice = page.locator('[data-guest-notice="qr"]');
    await expect(notice).toHaveText(/Spice Route uses your name and phone to manage this order\./);
    await expect(noticeLink(page, 'qr')).toHaveAttribute('href', `/privacy/${store.slug}`);
    // The bill's loading skeleton is not this check's subject: let the quote land.
    await expect(page.locator('[aria-label="Working out your total"]')).toHaveCount(0);
    await expectNoA11yViolations(page);
  });

  test('online checkout: the notice is under the contact fields', async ({ page }) => {
    await open(page, `/order-online/${store.slug}`);
    await page.getByRole('button', { name: 'Add Masala chai' }).first().click();
    await page.getByRole('button', { name: /View cart/ }).click();
    await page
      .getByRole('dialog', { name: 'Your order' })
      .getByRole('button', { name: /Check out/ })
      .click();
    await expect(page.locator('[data-guest-notice="online"]')).toHaveText(
      /Spice Route uses your name and phone to manage this order\./,
    );
    await expect(noticeLink(page, 'online')).toHaveAttribute('href', `/privacy/${store.slug}`);
  });

  test('the hosted guest notice shows the restaurant as responsible and its privacy contact', async ({
    page,
  }) => {
    await open(page, `/privacy/${store.slug}`);
    await expect(page.getByRole('heading', { name: 'Privacy at Spice Route' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'privacy@spiceroute.example' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'read it' })).toHaveAttribute(
      'href',
      'https://spiceroute.example/privacy',
    );
    await expect(page.getByText('Data Protection Board of India')).toBeVisible();
    // i18n PR 4: the notice exists in all three launch languages now.
    await expect(page.getByText(/available in English, Hindi and Marathi/)).toBeVisible();
    await expectNoA11yViolations(page);
  });

  test('a storefront account needs "I am 18 or older" before Google sign-in', async ({ page }) => {
    await open(page, `/order-online/${store.slug}/account`);
    // CX3: the account says what it is for and opens sign-in in place.
    await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
    const google = page.getByRole('button', { name: 'Continue with Google' });
    await expect(google).toBeVisible();
    await expect(google).toBeDisabled();
    await page.getByText('I am 18 or older').click();
    await expect(google).toBeEnabled();
  });
});

test.describe('staff intake', () => {
  test('the waitlist form carries the staff-worded notice', async ({ browser }) => {
    const page = await s.page(browser, tables.host.email);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${tables.host.business.base}/tables/waitlist`);
    await settle(page);
    const notice = page.locator('[data-guest-notice="waitlist"]').first();
    await expect(notice).toHaveText(
      /Masala Junction uses the guest’s name and phone to manage their place in the queue\./,
    );
    await expect(notice.getByRole('link', { name: 'Guest notice' })).toHaveAttribute(
      'href',
      `/privacy/${tables.host.business.slug}`,
    );
  });

  test('the booking sheet carries the staff-worded notice', async ({ browser }) => {
    const page = await s.page(browser, tables.host.email);
    await page.goto(`${tables.host.business.base}/tables/reservations`);
    await settle(page);
    const sheet = page.getByRole('dialog', { name: 'New booking' });
    await expect(async () => {
      await page.getByRole('button', { name: 'New booking' }).first().click();
      await expect(sheet).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await expect(sheet.locator('[data-guest-notice="reservation"]')).toHaveText(
      /Masala Junction uses the guest’s name and phone to manage this booking\./,
    );
  });
});
