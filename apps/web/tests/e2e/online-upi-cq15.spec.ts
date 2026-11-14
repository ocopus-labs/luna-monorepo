import { expect, test } from '@playwright/test';
import { owner, seedMenu, type Owner } from './catalog-fixtures';
import { expectNoA11yViolations, passConsent, signIn } from './support';

/**
 * CQ-15 (cafe A-5): a store with no payment gateway opens without unticking
 * "Pay online" (the default is cash only), the owner can offer "UPI on
 * pickup", the guest picks it at checkout, and staff see "UPI expected" and
 * settle it on the UPI QR for the exact amount. Real API over pos_test.
 */

test.describe.configure({ mode: 'serial' });

let host: Owner;
let orderId = '';

const biz = () => `/api/v1/business/${host.business.id}`;

test.beforeAll(async () => {
  host = await owner(`cq15-${Date.now()}`, 'Bean There');
  await seedMenu(host);
  // The business's own UPI ID, so the till can draw the payment QR. No
  // gateway keys: payments are not ready.
  await host.call('PUT', `${biz()}/qr/settings`, {
    enabled: true,
    vpa: 'beanthere@okhdfcbank',
    merchantName: 'Bean There',
  });
});

test('settings: no gateway, the store opens with cash and UPI on pickup (axe clean)', async ({ page }) => {
  await signIn(page, host.email);
  await passConsent(page);
  await page.goto(`${host.business.base}/settings/online-ordering`);
  await page.waitForLoadState('networkidle');

  await page.getByRole('switch', { name: 'Take online orders' }).click();
  const payments = page.locator('#payments');
  await expect(payments.getByText('UPI on pickup')).toBeVisible();
  // The default never trips the gateway check: Pay online is not ticked.
  await expect(payments.getByRole('checkbox').nth(0)).toBeChecked(); // Cash on pickup
  await expect(payments.getByRole('checkbox').nth(2)).not.toBeChecked(); // Pay online
  await payments.getByRole('checkbox').nth(1).click(); // UPI on pickup
  await expectNoA11yViolations(page);

  await page.getByTestId('settings-save').click();
  await expect(page.getByText('Settings saved')).toBeVisible();
  const saved = await host.call<{ settings: { enabled: boolean; acceptedPaymentMethods: string[] } }>(
    'GET',
    `${biz()}/online-ordering/settings`,
  );
  expect(saved.settings.enabled).toBe(true);
  expect(saved.settings.acceptedPaymentMethods).toEqual(['cash', 'upi']);
});

test('guest picks UPI at pickup; the till shows UPI expected and settles on the UPI QR', async ({
  browser,
  page,
}) => {
  const guestCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  const guest = await guestCtx.newPage();
  await guest.goto(`/order-online/${host.business.slug}`);
  await guest.waitForLoadState('networkidle');
  await guest.getByRole('button', { name: 'Add Masala papad' }).first().click();
  await guest.getByRole('link', { name: /View cart/ }).click();
  await guest.getByTestId('cart-checkout').click();
  await guest.getByLabel('Name').fill('Meera Iyer');
  await guest.getByLabel('Mobile number').fill('98765 43210');
  await expect(guest.getByRole('radio', { name: /Pay online/ })).toHaveCount(0);
  await guest.getByRole('radio', { name: /UPI at pickup/ }).click();
  await expectNoA11yViolations(guest);
  const placed = guest.waitForResponse(
    (r) => /\/order-online\/[^/]+\/checkout$/.test(r.url()) && r.request().method() === 'POST',
  );
  await guest.getByRole('button', { name: /Place order/ }).filter({ visible: true }).click();
  const body = (await (await placed).json()) as { orderId?: string; order?: { id: string } };
  orderId = body.orderId ?? body.order?.id ?? '';
  expect(orderId).not.toBe('');
  await expect(guest).toHaveURL(/\/order\/track\/[^/?]+\?placed=1/);
  await expect(guest.getByText('Pay at pickup')).toBeVisible();
  await guestCtx.close();

  await host.call('PATCH', `${biz()}/orders/${orderId}/status`, { status: 'active' });

  await signIn(page, host.email);
  await passConsent(page);
  await page.goto(`${host.business.base}/orders/${orderId}`);
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('UPI expected')).toBeVisible();
  await page.getByRole('button', { name: /^Take payment/ }).first().click();
  // Opens on UPI, the QR carrying the exact amount (Masala papad ₹70 + tax).
  const qr = page.getByRole('img', { name: /^UPI QR for ₹/ });
  await expect(qr).toBeVisible();
  const order = await host.call<{ order?: { balanceDue: string }; balanceDue?: string }>(
    'GET',
    `${biz()}/orders/${orderId}`,
  );
  const due = Number((order.order ?? order).balanceDue);
  expect(due).toBeGreaterThan(0);
  await expect(qr).toHaveAccessibleName(new RegExp(`₹${Math.floor(due)}`));
  await page.getByRole('button', { name: /^Received ₹/ }).click();
  await expect(page.getByText('Payment recorded')).toBeVisible();
  const after = await host.call<{ order?: { paymentStatus: string }; paymentStatus?: string }>(
    'GET',
    `${biz()}/orders/${orderId}`,
  );
  expect((after.order ?? after).paymentStatus).toBe('paid');
});
