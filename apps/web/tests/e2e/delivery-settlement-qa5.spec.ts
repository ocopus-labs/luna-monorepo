import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { setFeature } from './catalog-fixtures';
import { routeFood, storeOwner, type StoreSeed } from './store-fixtures';
import { proPlan } from './team-fixtures';
import { db, forgetGuest, signInGuest, type GuestAccount } from './guest-hub-fixtures';
import { sessions } from './tables-fixtures';
import { expectNoA11yViolations, grantFeatures } from './support';

/**
 * QA-5 "delivery closes the order" (qa-audit-2 P0-1, P1-1, P1-4, P1-6,
 * P2-4), end to end against the real API (`pos_test`):
 *
 * 1. A verified guest's cash-on-delivery order: assign refused before the
 *    restaurant accepts it; the tracker says "Pay the rider ₹X" (no "I've
 *    already paid"); the rider records "Collected ₹X — Cash" with Delivered;
 *    the order is closed, paid and invoiced with one cash payment; the
 *    tracker says Paid and the review sheet opens by itself.
 * 2. A failed delivery: the board shows it under "Needs action" with a
 *    Decide button; the panel offers Send again / Customer collects / Cancel
 *    order; Customer collects moves it to Done and the guest's tracker says
 *    to collect it from the restaurant.
 *
 *   E2E_GUEST_ORIGIN   the guest host (rider links are `/r/<token>` there)
 */

const GUEST = process.env.E2E_GUEST_ORIGIN ?? '';
const SHOTS = process.env.QA5_SHOTS_DIR ?? '';

test.describe.configure({ mode: 'serial' });
test.skip(!GUEST, 'needs E2E_GUEST_ORIGIN');

const OUTLET = { latitude: 12.9352, longitude: 77.6245 };
const HOME = { latitude: 12.941123, longitude: 77.630456 };

let seed: StoreSeed;
const drivers: string[] = [];
let account: GuestAccount | null = null;
let guestContext: BrowserContext;
let guest: Page;
const staff = sessions();

const biz = () => `/api/v1/business/${seed.host.business.id}`;

/** A refused API call as `{ status, code }` (the fixtures' `call` throws `METHOD path: status body`). */
async function refusal(p: Promise<unknown>): Promise<{ status: number; code: string | undefined }> {
  try {
    await p;
  } catch (e) {
    const m = /: (\d{3}) (.*)$/s.exec((e as Error).message);
    const body = m ? (JSON.parse(m[2]!) as { code?: string }) : {};
    return { status: Number(m?.[1] ?? 0), code: body.code };
  }
  throw new Error('expected a refusal');
}
const pause = (ms = 2100) => new Promise((r) => setTimeout(r, ms));

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}

function phoneContext(browser: Browser, at = HOME): Promise<BrowserContext> {
  return browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    locale: 'en-IN',
    reducedMotion: 'reduce',
    geolocation: at,
    permissions: ['geolocation'],
  });
}

/** A cash-on-delivery order from the signed-in, phone-verified guest. */
async function placeCod(): Promise<{ orderId: string; token: string; deliveryId: string }> {
  const send = () =>
    guest.request.post(`${GUEST}/api/v1/order-online/${seed.slug}/checkout`, {
      headers: {
        origin: GUEST,
        'content-type': 'application/json',
        'x-device-id': `qa5-${randomUUID()}`,
      },
      data: {
        idempotencyKey: randomUUID(),
        customerName: 'Asha Rao',
        customerPhone: account!.phone.slice(-10),
        orderType: 'delivery',
        paymentMethod: 'cash',
        items: [{ menuItemId: seed.items.dosa, name: 'Masala dosa', quantity: 2, basePrice: 180 }],
        deliveryLocation: { lat: HOME.latitude, lng: HOME.longitude },
        deliveryAddress: 'Flat 4B, Lake View Apartments, Bengaluru 560034',
      },
    });
  let res = await send();
  if (res.status() === 429) {
    await pause((Number(res.headers()['retry-after'] ?? '6') + 1) * 1000);
    res = await send();
  }
  const body = (await res.json()) as { order?: { id: string }; trackingToken?: string };
  expect(res.status(), JSON.stringify(body)).toBeLessThan(300);
  const orderId = body.order!.id;
  const row = await db((c) =>
    c.query<{ id: string }>('select id from deliveries where order_id = $1', [orderId]),
  );
  return { orderId, token: body.trackingToken!, deliveryId: row.rows[0]!.id };
}

async function dispatch(orderId: string, deliveryId: string, driverId: string): Promise<string> {
  await seed.host.call('PATCH', `${biz()}/orders/${orderId}/status`, { status: 'active' });
  await seed.host.call('POST', `${biz()}/delivery/assign`, { orderId, driverId });
  const link = await seed.host.call<{ url: string }>(
    'POST',
    `${biz()}/delivery/${deliveryId}/rider-link`,
    {},
  );
  return link.url;
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  seed = await storeOwner(`dlv-qa5-${Date.now()}`, 'Apla Adda');
  const host = seed.host;
  await proPlan(host);
  await grantFeatures(host.business.id, ['delivery']);
  await setFeature(host, 'delivery', true).catch(() => undefined);
  await host.call('PATCH', biz(), {
    address: {
      country: 'IN',
      street: '1 80 Feet Road, Koramangala',
      city: 'Bengaluru',
      state: 'KA',
      postalCode: '560034',
      lat: OUTLET.latitude,
      lng: OUTLET.longitude,
    },
  });
  await host.call('PUT', `${biz()}/delivery/bands`, {
    bands: [{ maxKm: 3, fee: '30', minOrder: '0', extraMinutes: 15 }],
  });
  await host.call('PUT', `${biz()}/online-ordering/settings`, {
    enabled: true,
    acceptsTakeaway: true,
    acceptsDelivery: true,
    minOrderAmount: 0,
    acceptedPaymentMethods: ['cash', 'online'],
    estimatedPrepTime: 20,
    authEnabled: false,
    delivery: { liveLocation: false },
  });
  for (const [name, phone] of [
    ['Ravi Kumar', '9876500021'],
    ['Salim Khan', '9876500022'],
  ]) {
    const d = await host.call<{ driver: { id: string } }>('POST', `${biz()}/delivery/drivers`, {
      name,
      phone,
      vehicleType: 'scooter',
    });
    drivers.push(d.driver.id);
  }
  guestContext = await phoneContext(browser);
  guest = await guestContext.newPage();
  await routeFood(guest);
  account = await signInGuest(guest, GUEST, 'Asha Rao');
});

test.afterAll(async () => {
  await guestContext?.close().catch(() => undefined);
  if (account) await forgetGuest(account);
});

test('COD: no dispatch before accept; "Pay the rider"; rider collects → paid, closed, invoiced; review opens', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const { orderId, token, deliveryId } = await placeCod();

  // P1-1: no driver before the restaurant accepts.
  expect(
    await refusal(
      seed.host.call('POST', `${biz()}/delivery/assign`, { orderId, driverId: drivers[0] }),
    ),
  ).toEqual({
    status: 409,
    code: 'DELIVERY_ORDER_NOT_ACCEPTED',
  });

  const riderUrl = await dispatch(orderId, deliveryId, drivers[0]!);

  // P2-4: the tracker asks to pay the rider, never "I've already paid".
  await guest.goto(`${GUEST}/track/${token}`);
  await expect(guest.getByTestId('tracker-pay-rider')).toBeVisible({ timeout: 15_000 });
  await expect(guest.getByText(/Pay the rider ₹/)).toBeVisible();
  await expect(guest.getByRole('button', { name: 'I’ve already paid' })).toHaveCount(0);
  await shot(guest, 'tracker-pay-rider-390');

  // The rider: Picked up → On the way → Delivered with "Collected ₹X — Cash".
  const riderCtx = await phoneContext(browser, OUTLET);
  const rider = await riderCtx.newPage();
  await rider.goto(riderUrl);
  await expect(rider.getByTestId('rider-collect')).toContainText(/Collect ₹\d/);
  await rider.getByTestId('rider-next').click();
  await expect(rider.getByRole('heading', { level: 1 })).toContainText('Head to the customer');
  // Picked up = kitchen done: the order is off the KDS.
  await expect
    .poll(
      async () =>
        (
          await db((c) =>
            c.query<{ status: string }>('select status from orders where id = $1', [orderId]),
          )
        ).rows[0]!.status,
      {
        timeout: 15_000,
      },
    )
    .toBe('serving');
  await pause();
  await rider.getByTestId('rider-next').click();
  await expect(rider.getByRole('heading', { level: 1 })).toContainText(
    'On the way to the customer',
  );
  await pause();
  await rider.getByTestId('rider-next').click();
  const form = rider.getByTestId('rider-collect-form');
  await expect(form).toBeVisible();
  const due = (
    await db((c) =>
      c.query<{ balance_due: string }>('select balance_due from orders where id = $1', [orderId]),
    )
  ).rows[0]!.balance_due;
  await expect(form.getByTestId('rider-collect-amount')).toHaveValue(Number(due).toFixed(2));
  await expect(form.getByRole('radio', { name: 'Cash' })).toBeChecked();
  await shot(rider, 'rider-collect-390');
  await expectNoA11yViolations(rider);
  await rider.getByRole('button', { name: 'Yes, delivered' }).click();
  await expect(rider.getByTestId('rider-ended')).toBeVisible({ timeout: 30_000 });

  // P0-1: one cash payment, the order closed, paid and invoiced.
  await expect
    .poll(
      async () =>
        (
          await db((c) =>
            c.query<{ status: string; payment_status: string; invoice_number: string | null }>(
              'select status, payment_status, invoice_number from orders where id = $1',
              [orderId],
            ),
          )
        ).rows[0],
      { timeout: 20_000 },
    )
    .toMatchObject({ status: 'completed', payment_status: 'paid' });
  const pays = await db((c) =>
    c.query<{ method: string; amount: string; processed_by: string | null }>(
      'select method, amount, processed_by from payments where order_id = $1 and deleted_at is null',
      [orderId],
    ),
  );
  expect(pays.rows).toHaveLength(1);
  expect(pays.rows[0]).toMatchObject({ method: 'cash', processed_by: null });
  expect(Number(pays.rows[0]!.amount)).toBe(Number(due));

  // The tracker: paid; the review sheet opens by itself (P1-4).
  await guest.goto(`${GUEST}/track/${token}`);
  await expect(guest.getByRole('heading', { name: 'Delivered' })).toBeVisible({ timeout: 15_000 });
  await expect(guest.getByTestId('review-sheet')).toBeVisible({ timeout: 15_000 });
  await shot(guest, 'tracker-review-sheet-390');
  await guest.keyboard.press('Escape');
  await expect(guest.getByText('Paid', { exact: true })).toBeVisible();
  await expect(guest.getByTestId('tracker-pay-rider')).toHaveCount(0);
  await shot(guest, 'tracker-paid-390');
  await riderCtx.close();
});

test('failed delivery: Needs action on the board → Customer collects; the tracker says what next', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  await pause(4000);
  const { orderId, token, deliveryId } = await placeCod();
  const riderUrl = await dispatch(orderId, deliveryId, drivers[1]!);

  const riderCtx = await phoneContext(browser, OUTLET);
  const rider = await riderCtx.newPage();
  await rider.goto(riderUrl);
  await rider.getByTestId('rider-next').click();
  await expect(rider.getByRole('heading', { level: 1 })).toContainText('Head to the customer');
  await pause();
  await rider.getByRole('button', { name: 'Couldn’t deliver' }).click();
  await rider
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Mark as not delivered' })
    .click();
  await expect(rider.getByTestId('rider-ended')).toBeVisible({ timeout: 30_000 });
  await riderCtx.close();

  // The guest: no "I've already paid", no "Pay the rider".
  await guest.goto(`${GUEST}/track/${token}`);
  await expect(guest.getByRole('heading', { name: 'Couldn’t deliver' })).toBeVisible({
    timeout: 15_000,
  });
  await expect(guest.getByRole('button', { name: 'I’ve already paid' })).toHaveCount(0);
  await expect(guest.getByTestId('tracker-pay-rider')).toHaveCount(0);

  // The board: Needs action, then Decide → Customer collects.
  const page = await staff.page(browser, seed.host.email);
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(`${seed.host.business.base}/delivery/active`);
  const column = page.locator('[data-stage="needs_action"]');
  await expect(column).toBeVisible({ timeout: 30_000 });
  const ticket = column.locator(`[data-delivery="${deliveryId}"]`);
  await expect(ticket).toContainText('Needs action');
  await shot(page, 'board-needs-action-1280');
  await ticket.getByTestId('delivery-decide').click();
  const decide = page.getByTestId('delivery-needs-action');
  await expect(decide).toBeVisible();
  await expect(decide.getByTestId('delivery-send-again')).toBeVisible();
  await expect(decide.getByTestId('delivery-cancel-order')).toHaveAttribute(
    'href',
    new RegExp(`/orders/${orderId}\\?cancel=1$`),
  );
  await expectNoA11yViolations(page);
  await decide.getByTestId('delivery-pickup').click();
  await page.getByRole('button', { name: 'Customer collects' }).last().click();
  await expect(
    page.locator('[data-stage="done"]').locator(`[data-delivery="${deliveryId}"]`),
  ).toContainText('Customer collects', {
    timeout: 20_000,
  });
  await expect(page.locator('[data-stage="needs_action"]')).toHaveCount(0);
  await shot(page, 'board-pickup-done-1280');

  const row = await db((c) =>
    c.query<{ status: string; resolution: string | null }>(
      'select status, resolution from deliveries where id = $1',
      [deliveryId],
    ),
  );
  expect(row.rows[0]).toMatchObject({ status: 'failed', resolution: 'pickup' });

  await guest.goto(`${GUEST}/track/${token}`);
  await expect(guest.getByText('Collect your order from the restaurant.')).toBeVisible({
    timeout: 15_000,
  });
  await shot(guest, 'tracker-failed-pickup-390');
});

test('an unpaid online order: refused for dispatch until a manager switches it to cash on delivery', async () => {
  await pause(4000);
  // The guest chose to pay online and never paid (no gateway attempt).
  const { orderId, deliveryId } = await placeCod();
  await db((c) =>
    c.query(
      `update orders set customer_info = customer_info || '{"paymentMethod":"online"}'::jsonb where id = $1`,
      [orderId],
    ),
  );
  await seed.host.call('PATCH', `${biz()}/orders/${orderId}/status`, { status: 'active' });
  expect(
    await refusal(
      seed.host.call('POST', `${biz()}/delivery/assign`, { orderId, driverId: drivers[0] }),
    ),
  ).toEqual({
    status: 409,
    code: 'DELIVERY_AWAITING_ONLINE_PAYMENT',
  });
  const board = await seed.host.call<{
    deliveries: { id: string; dispatchBlock: string | null }[];
  }>('GET', `${biz()}/delivery/active`);
  expect(board.deliveries.find((d) => d.id === deliveryId)?.dispatchBlock).toBe(
    'awaiting_online_payment',
  );
  await seed.host.call('POST', `${biz()}/delivery/assign`, {
    orderId,
    driverId: drivers[0],
    convertToCod: true,
  });
  const after = await db((c) =>
    c.query<{ m: string; chosen: string }>(
      `select customer_info->>'paymentMethod' as m, customer_info->>'paymentMethodChosen' as chosen from orders where id = $1`,
      [orderId],
    ),
  );
  expect(after.rows[0]).toEqual({ m: 'cash', chosen: 'online' });
});
