import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import { API_URL, passConsent, signIn } from '../e2e/support';
import { routeFood, tableAt } from '../e2e/store-fixtures';
import {
  moveOrder,
  orderOf,
  payAtCounter,
  qrSimpleStore,
  trackedOrderId,
  type QrSimpleSeed,
} from '../e2e/qr-simple-fixtures';

/**
 * Design-review screenshots of the simplified table-QR flow
 * (qr-ordering-simple-brief, docs/frontend/design/screens/qr-simple): the
 * guest's menu, details, sent, accepted with the pay section, the UPI QR,
 * paid and rejected, and the staff card (queue, reject with spam); 375 and
 * 1280, light and dark. Writes only into its own folder. Run this file
 * alone, by its path (a bare filter matches the whole absolute path):
 *
 *   E2E_BASE_URL=http://localhost:5185 E2E_API_URL=http://localhost:3012 \
 *     pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts \
 *     tests/screens/qr-simple.shots.ts
 */

const DIR = fileURLToPath(new URL('../../../../docs/frontend/design/screens/qr-simple/', import.meta.url));
const SIZES = [
  [375, 812],
  [1280, 800],
] as const;
const THEMES = ['light', 'dark'] as const;

async function guestPage(browser: Browser, width: number, height: number, theme: 'light' | 'dark') {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    colorScheme: theme,
    reducedMotion: 'reduce',
    ...(width < 768 && { isMobile: true, hasTouch: true }),
  });
  const page = await context.newPage();
  await routeFood(page);
  return page;
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(500);
}

/** One shot per size and theme of a guest page; `act` runs after load. */
async function shootGuest(
  browser: Browser,
  name: string,
  url: string,
  act?: (page: Page) => Promise<void>,
): Promise<void> {
  for (const [width, height] of SIZES) {
    for (const theme of THEMES) {
      const page = await guestPage(browser, width, height, theme);
      await page.goto(url);
      await settle(page);
      await act?.(page);
      await settle(page);
      await page.screenshot({ path: `${DIR}${name}-${width}-${theme}.png` });
      await page.context().close();
    }
  }
}

async function addChai(page: Page) {
  await page.getByRole('button', { name: 'Add Masala chai' }).first().click();
  await page.getByRole('button', { name: 'Add Paneer tikka' }).first().click();
}

/** Places a QR order from the table in a throwaway guest page; returns the tracking token. */
async function place(browser: Browser, seed: QrSimpleSeed, name: string, phone: string): Promise<string> {
  const page = await guestPage(browser, 390, 844, 'light');
  await page.goto(`/order/${seed.slug}/${tableAt(seed).tableNumber}`);
  await settle(page);
  await addChai(page);
  await page.goto(`/order/${seed.slug}/${tableAt(seed).tableNumber}/checkout`);
  await settle(page);
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Mobile number').fill(phone);
  await page.waitForTimeout(5_500); // the place route allows one try per 5 s
  await page.getByRole('button', { name: /Send order to the restaurant/ }).click();
  await page.waitForURL(/\/order\/track\//);
  const token = decodeURIComponent(new URL(page.url()).pathname.split('/').pop() ?? '');
  await page.context().close();
  return token;
}

test('table-QR simple flow screens', async ({ browser }) => {
  test.setTimeout(1_800_000);
  mkdirSync(DIR, { recursive: true });
  for (const f of readdirSync(DIR)) if (f.endsWith('.png')) rmSync(`${DIR}${f}`);

  const seed = await qrSimpleStore(`shots-qr-simple-${Date.now()}`, 'Apla Kitchen');
  const menu = `/order/${seed.slug}/${tableAt(seed).tableNumber}`;

  // G1 menu, G3 details.
  await shootGuest(browser, 'g1-menu', menu, addChai);
  await shootGuest(browser, 'g3-details', menu, async (page) => {
    await addChai(page);
    // The cart is kept per table, so the details page opens with it.
    await page.goto(`${menu}/checkout`);
    await settle(page);
    await page.getByLabel('Name').fill('Meera');
    await page.getByLabel('Mobile number').fill('9876500071');
  });

  // G5 sent → staff card → accepted with the pay section (G6) → UPI QR → paid.
  const token = await place(browser, seed, 'Meera', '9876500071');
  const track = `/order/track/${token}`;
  await shootGuest(browser, 'g5-sent', `${track}?placed=1`);

  const staffContext = await browser.newContext({ reducedMotion: 'reduce', deviceScaleFactor: 2 });
  const staff = await staffContext.newPage();
  await signIn(staff, seed.staff.email);
  await passConsent(staff);
  // A platform announcement on the shared dev DB isn't part of this flow.
  await staff.goto(`${seed.host.business.base}/orders/pending-approval`);
  await settle(staff);
  const dismiss = staff.getByRole('button', { name: /Dismiss (announcement|maintenance notice)/ });
  while (await dismiss.first().isVisible().catch(() => false)) {
    await dismiss.first().click();
    await staff.waitForTimeout(300);
  }
  const queue = `${seed.host.business.base}/orders/pending-approval`;
  for (const [width, height] of SIZES) {
    for (const theme of THEMES) {
      await staff.setViewportSize({ width, height });
      await staff.emulateMedia({ colorScheme: theme });
      await staff.goto(queue);
      await settle(staff);
      await staff.getByRole('main').getByRole('listitem').filter({ hasText: 'Meera' }).waitFor();
      await staff.screenshot({ path: `${DIR}s1-staff-card-${width}-${theme}.png` });
      await staff.getByRole('main').getByRole('listitem').filter({ hasText: 'Meera' }).getByRole('button', { name: 'Reject' }).click();
      const dialog = staff.getByRole('alertdialog');
      await dialog.getByLabel('This is spam: block this phone and device for 30 days').check();
      await settle(staff);
      await staff.screenshot({ path: `${DIR}s2-reject-spam-${width}-${theme}.png` });
      await dialog.getByRole('button', { name: 'Keep order' }).click();
    }
  }

  const orderId = await trackedOrderId(API_URL, token);
  await staff.getByRole('main').getByRole('listitem').filter({ hasText: 'Meera' }).getByRole('button', { name: 'Accept' }).click();
  await staff.getByText(/^Accepted /).waitFor();

  await shootGuest(browser, 'g6-accepted-pay', track);
  await shootGuest(browser, 'g6-upi-qr', track, async (page) => {
    await page.getByRole('button', { name: /by UPI/ }).click();
    await page.getByRole('img', { name: /UPI QR code for/ }).waitFor();
  });

  await moveOrder(seed.staff.call, seed, orderId, 'preparing');
  await payAtCounter(seed.staff.call, seed, orderId, (await orderOf(seed.host.call, seed, orderId)).total);
  await shootGuest(browser, 'g7-paid', track);

  // A rejected order, as the guest sees it.
  const rejected = await place(browser, seed, 'Kabir', '9876500072');
  await staff.goto(queue);
  await settle(staff);
  const row = staff.getByRole('main').getByRole('listitem').filter({ hasText: 'Kabir' });
  await row.getByRole('button', { name: 'Reject' }).click();
  await staff.getByRole('alertdialog').getByRole('button', { name: 'Reject order' }).click();
  await staff.getByText(/^Rejected /).waitFor();
  await shootGuest(browser, 'g8-rejected', `/order/track/${rejected}`);

  await staffContext.close();
});
