import { expect, test, type Browser, type Page } from '@playwright/test';
import { passConsent, signIn } from './support';
import { routeFood, tableAt } from './store-fixtures';
import { qrSimpleStore, type QrSimpleSeed } from './qr-simple-fixtures';

/**
 * Call staff from the table QR (restroiq-gaps-brief §2, WC-05), in the
 * browser against the real API: a guest scans the table QR and taps Call
 * staff › Call waiter; a STAFF member, elsewhere in the app, gets the call
 * as a card and taps On my way; the guest's strip turns to "Someone's on
 * the way" (the 5 s poll); staff tap Done on the floor and the strip goes.
 * A second tap of the same request is "Already asked", never a second call.
 */

test.describe.configure({ mode: 'serial' });

let seed: QrSimpleSeed;
let staffPage: Page;

async function guest(browser: Browser): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await routeFood(page);
  return page;
}

test.beforeAll(async ({ browser }) => {
  seed = await qrSimpleStore(`wc-e2e-${Date.now()}`);
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  staffPage = await context.newPage();
  await signIn(staffPage, seed.staff.email);
  await passConsent(staffPage);
});

test.afterAll(async () => {
  await staffPage?.context().close();
});

test('scan → call waiter → staff On my way → guest sees it → Done clears it', async ({ browser }) => {
  const table = tableAt(seed);
  // Staff sit on Orders; the call reaches them anywhere in the app.
  await staffPage.goto(`${seed.host.business.base}/orders`);
  await staffPage.waitForLoadState('networkidle');

  const page = await guest(browser);
  await page.goto(`/order/${seed.slug}/${table.tableNumber}`);
  await page.waitForLoadState('networkidle');

  await page.getByRole('button', { name: 'Call staff' }).click();
  const sheet = page.getByRole('dialog', { name: 'Call staff' });
  await expect(sheet.getByRole('button', { name: /Bring the bill/ })).toBeVisible();
  await expect(sheet.getByRole('button', { name: /Water/ })).toBeVisible();
  await sheet.getByRole('button', { name: /Call waiter/ }).click();

  // The sheet closes; the quiet strip says what was asked.
  await expect(sheet).toBeHidden();
  const strip = page.getByRole('region', { name: 'Your calls' });
  await expect(strip.getByText('Waiter called')).toBeVisible();
  await expect(strip.getByText('Staff have been told')).toBeVisible();

  // Asking again is not a second call.
  await page.getByRole('button', { name: /Call staff/ }).click();
  await sheet.getByRole('button', { name: /Call waiter/ }).click();
  await expect(sheet.getByText('Already asked. Staff have been told.')).toBeVisible();
  await page.keyboard.press('Escape');

  // Staff: one card for the table, with On my way.
  const card = staffPage.locator('[data-service-call]').filter({ hasText: 'Call waiter' });
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card).toHaveCount(1);
  await card.getByRole('button', { name: 'On my way' }).click();
  await expect(card).toBeHidden();

  // The guest's strip moves on within a poll.
  await expect(strip.getByText('Someone’s on the way')).toBeVisible({ timeout: 12_000 });

  // The floor: the table wears the call; its panel has Done.
  await staffPage.goto(`${seed.host.business.base}/tables/layout`);
  await staffPage.waitForLoadState('networkidle');
  const viewCards = staffPage.getByRole('radio', { name: /Cards/ });
  if (await viewCards.isVisible().catch(() => false)) await viewCards.click();
  const panel = staffPage.getByRole('region', { name: /^Calls from / });
  if (!(await panel.isVisible().catch(() => false))) {
    await staffPage
      .getByRole('button', { name: new RegExp(`Call waiter, .*on the way`) })
      .first()
      .click();
  }
  await expect(panel.getByText('You’re on the way')).toBeVisible();
  await panel.getByRole('button', { name: 'Done' }).click();
  await expect(panel).toBeHidden();

  // Done: the strip goes.
  await expect(strip).toBeHidden({ timeout: 12_000 });
  await page.context().close();
});
