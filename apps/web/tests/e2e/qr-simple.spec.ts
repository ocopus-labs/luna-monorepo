import { expect, test, type Browser, type Page } from '@playwright/test';
import { API_URL, passConsent, signIn } from './support';
import { routeFood, tableAt } from './store-fixtures';
import {
  moveOrder,
  orderOf,
  payAtCounter,
  qrSimpleStore,
  trackedOrderId,
  type QrSimpleSeed,
} from './qr-simple-fixtures';

/**
 * The simplified table-QR flow (qr-ordering-simple-brief, WEB-QR-06), in the
 * browser against the real API: a guest orders from the table and lands on
 * the tracker (no pay step), a STAFF member accepts it (BE-QR-04), the
 * tracker says Accepted and offers Pay by UPI and the counter (pay section
 * from Accepted, §8 item 2), staff take the payment at the end, and the
 * tracker reads Paid. Then a reject marked as spam blocks that device.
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

async function placeFromTable(page: Page, name: string, phone: string): Promise<string> {
  await page.goto(`/order/${seed.slug}/${tableAt(seed).tableNumber}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Add Masala chai' }).first().click();
  await page.getByRole('button', { name: /View cart/ }).click();
  await page.getByRole('dialog', { name: 'Your order' }).getByRole('button', { name: /Continue/ }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Mobile number').fill(phone);
  await expect(page.getByText('You’ll pay at the end.')).toBeVisible();
  await page.getByRole('button', { name: /Send order to the restaurant/ }).click();
  await expect(page).toHaveURL(/\/order\/track\/[^/?]+\?placed=1/);
  return decodeURIComponent(new URL(page.url()).pathname.split('/').pop() ?? '');
}

test.beforeAll(async ({ browser }) => {
  seed = await qrSimpleStore(`qr-simple-${Date.now()}`);
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  staffPage = await context.newPage();
  await signIn(staffPage, seed.staff.email);
  await passConsent(staffPage);
});

test.afterAll(async () => {
  await staffPage?.context().close();
});

test('guest places, STAFF accepts, the tracker offers UPI and the counter, staff take payment at the end', async ({
  browser,
}) => {
  const page = await guest(browser);
  const token = await placeFromTable(page, 'Meera', '9876500061');

  // Sent: waiting for staff, nothing to pay yet.
  await expect(page.getByRole('heading', { name: 'Sent to the restaurant' })).toBeVisible();
  await expect(page.getByText('Waiting for staff to accept it. This usually takes a minute.')).toBeVisible();
  await expect(page.getByText('Nothing to pay yet. You’ll pay at the end.')).toBeVisible();
  await expect(page.getByRole('button', { name: /by UPI/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /already paid/ })).toHaveCount(0);

  // A STAFF member accepts it from the approval queue.
  const orderId = await trackedOrderId(API_URL, token);
  const { total } = await orderOf(seed.host.call, seed, orderId);
  await staffPage.goto(`${seed.host.business.base}/orders/pending-approval`);
  await staffPage.waitForLoadState('networkidle');
  const row = staffPage.getByRole('main').getByRole('listitem').filter({ hasText: 'Meera' });
  await expect(row).toBeVisible({ timeout: 17_000 });
  // No payment label on a table-QR card: unpaid is normal.
  await expect(row.getByText('Unpaid')).toHaveCount(0);
  await row.getByRole('button', { name: 'Accept' }).click();
  await expect(staffPage.getByText(/^Accepted /)).toBeVisible();
  expect((await orderOf(seed.host.call, seed, orderId)).status).toBe('active');

  // The tracker: Accepted, and the pay section is open.
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { name: 'Accepted' })).toBeVisible();
  await expect(page.getByText('The kitchen has it.')).toBeVisible();
  await expect(page.getByText('Pay at the end', { exact: true })).toBeVisible();
  const upi = page.getByRole('button', { name: /by UPI/ });
  await expect(upi).toBeVisible();
  await expect(page.getByText('Or pay at the counter when you leave.')).toBeVisible();
  await upi.click();
  await expect(page.getByRole('img', { name: /UPI QR code for/ })).toBeVisible();
  await expect(page.getByText(/The restaurant will mark it paid/)).toBeVisible();

  // The kitchen serves it; staff take the payment at the end (the counter).
  await moveOrder(seed.staff.call, seed, orderId, 'preparing');
  await payAtCounter(seed.staff.call, seed, orderId, total);
  expect((await orderOf(seed.host.call, seed, orderId)).paymentStatus).toBe('paid');

  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { name: 'Preparing your order' })).toBeVisible();
  await expect(page.getByText('Paid', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /by UPI/ })).toHaveCount(0);

  await moveOrder(seed.staff.call, seed, orderId, 'completed');
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { name: 'Enjoy your meal' })).toBeVisible();
  await page.context().close();
});

test('STAFF rejects as spam: the guest is told, and that phone can’t order again', async ({ browser }) => {
  const page = await guest(browser);
  await placeFromTable(page, 'Prank', '9876500062');
  await expect(page.getByRole('heading', { name: 'Sent to the restaurant' })).toBeVisible();

  await staffPage.goto(`${seed.host.business.base}/orders/pending-approval`);
  await staffPage.waitForLoadState('networkidle');
  const row = staffPage.getByRole('main').getByRole('listitem').filter({ hasText: 'Prank' });
  await expect(row).toBeVisible({ timeout: 17_000 });
  await row.getByRole('button', { name: 'Reject' }).click();
  const dialog = staffPage.getByRole('alertdialog');
  await dialog.getByLabel('This is spam: block this phone and device for 30 days').check();
  await dialog.getByRole('button', { name: 'Reject order' }).click();
  await expect(staffPage.getByText(/^Rejected /)).toBeVisible();

  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { name: 'The restaurant couldn’t take this order' })).toBeVisible();
  await expect(page.getByText('Nothing was charged. Please ask the staff.')).toBeVisible();

  // The same phone (and device) is blocked for 30 days (BE-OO-29).
  await page.goto(`/order/${seed.slug}/${tableAt(seed).tableNumber}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Add Masala chai' }).first().click();
  await page.getByRole('button', { name: /View cart/ }).click();
  await page.getByRole('dialog', { name: 'Your order' }).getByRole('button', { name: /Continue/ }).click();
  await page.getByLabel('Name').fill('Prank');
  await page.getByLabel('Mobile number').fill('9876500062');
  // The place route allows one try per 5 s per IP; wait it out so the
  // answer is the block, not the throttle.
  await page.waitForTimeout(6_000);
  await page.getByRole('button', { name: /Send order to the restaurant/ }).click();
  await expect(page.getByText('Ordering is unavailable').filter({ visible: true })).toBeVisible();
  await page.context().close();
});
