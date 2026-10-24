import { test } from '@playwright/test';
import type { Owner } from '../e2e/catalog-fixtures';
import {
  expect,
  goldenOwner,
  openPage,
  seedCatalog,
  serverOrder,
  signInAs,
  watchConsole,
} from './golden-fixtures';

// E2E-1 salon golden flow over the real API and a production web build:
// book an appointment → work it → check out (the order is priced from the
// catalog at checkout, not from the booking) → take cash in the web app →
// the order is paid on the server.
//
// The web app has no appointment screens yet (appointments are a deferred
// nav item, FND-FR-114), so the booking and checkout go through the real
// appointment API, as the salon front desk's client will; the bill is paid
// on the order's own page. When the appointment screens ship, move steps 1–2
// into the browser.

test.describe.configure({ mode: 'serial' });

let host: Owner;
let services: Record<string, string>;

/** Tomorrow in Asia/Kolkata, YYYY-MM-DD (bookings can't be in the past). */
function tomorrowIst(): string {
  const t = new Date(Date.now() + 24 * 3600_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(t);
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  host = await goldenOwner('golden-salon', 'salon', 'QA Golden Salon');
  services = await seedCatalog(host, { name: 'Hair' }, [
    { name: 'Haircut', price: 500, durationMinutes: 30 },
    { name: 'Beard trim', price: 199, durationMinutes: 15 },
  ]);
});

test('salon: book, check out, take cash, the order is paid', async ({ page }) => {
  test.setTimeout(180_000);
  const problems = watchConsole(page);
  const biz = `/api/v1/business/${host.business.id}`;

  // 1. Book: a haircut and a beard trim.
  const booked = await host.call<{ id: string; status: string; appointment?: { id: string } }>(
    'POST',
    `${biz}/appointments`,
    {
      date: tomorrowIst(),
      startTime: '11:00',
      services: [{ menuItemId: services['Haircut'] }, { menuItemId: services['Beard trim'] }],
    },
  );
  const appointmentId = booked.appointment?.id ?? booked.id;
  expect(appointmentId).toBeTruthy();

  // The haircut's price goes up after booking: checkout charges the catalog.
  await host.call('PATCH', `${biz}/menu/items/${services['Haircut']}`, { price: 550 });

  // 2. Work it, then check out → an order.
  for (const status of ['checked_in', 'in_progress', 'completed']) {
    await host.call('PATCH', `${biz}/appointments/${appointmentId}/status`, { status });
  }
  const checkout = await host.call<{ order?: { id: string }; orderId?: string }>(
    'POST',
    `${biz}/appointments/${appointmentId}/checkout`,
  );
  const orderId = checkout.order?.id ?? checkout.orderId ?? '';
  expect(orderId).toBeTruthy();
  const before = await serverOrder(host, orderId);
  expect(before.paymentStatus).not.toBe('paid');
  expect(before.items.map((i) => i.name).sort()).toEqual(['Beard trim', 'Haircut']);
  // Priced from the catalog at checkout (550 + 199, before tax).
  expect(before.pricing.total).toBeGreaterThanOrEqual(749);

  // 3. Pay in the web app: the order's page, cash.
  await page.addInitScript(() => {
    window.print = () => {};
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAs(page, host.email);
  await openPage(page, host, `/orders/${orderId}?pay=1`);
  const payment = page.getByRole('region', { name: 'Take payment' });
  await expect(payment).toBeVisible({ timeout: 20_000 });
  await payment.getByRole('button', { name: /^Record .* cash/ }).click();
  // The order page drops the payment panel and says Paid in full.
  await expect(payment).toBeHidden({ timeout: 20_000 });
  await expect(
    page.getByRole('region', { name: 'Payments' }).getByText('Paid in full'),
  ).toBeVisible();

  // 4. The server agrees: paid in full, in cash, at the checkout total.
  const after = await serverOrder(host, orderId);
  expect(after.paymentStatus).toBe('paid');
  expect(Math.round(after.pricing.total * 100)).toBe(Math.round(before.pricing.total * 100));
  expect(after.payments?.map((p) => p.method)).toEqual(['cash']);
  const appointment = await host.call<{ status: string; orderId?: string | null }>(
    'GET',
    `${biz}/appointments/${appointmentId}`,
  );
  expect(appointment.orderId ?? orderId).toBe(orderId);

  expect(problems).toEqual([]);
});
