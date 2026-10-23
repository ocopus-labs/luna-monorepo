import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { member, setFeature, type Owner } from './catalog-fixtures';
import { restaurantOwner } from './orders-fixtures';
import { seedPosMenu, type PosMenuSeed } from './pos-fixtures';
import { sessions } from './tables-fixtures';
import { proPlan } from './team-fixtures';
import { expectNoA11yViolations, grantFeatures, settle } from './support';

/**
 * CX6: the delivery staff web (delivery-brief §3–§5, plan §6.2–§6.3).
 *
 * - Board: loading skeleton, error with retry, empty, live columns; assign →
 *   picked up → on the way → delivered, Mark failed with a reason, a ticket
 *   arriving live, the rider link (URL + expiry), Reassign;
 * - STAFF: no Assign, no fees, can move a delivery along and share the link,
 *   no driver/zone/band writes, no Settings › Delivery;
 * - ACCOUNTANT: forbidden, and the board is never requested;
 * - Drivers: add with phone validation, switch off;
 * - Zones: the coordinate-list editor, the client overlap warning and the
 *   server's refusal, a saved zone; Bands: save rings from the outlet pin;
 * - Settings › Online store › Delivery: the verified-phone switch defaults
 *   on and saves;
 * - axe, 375 / 768 / 800 (tablet portrait) / 1280, light and dark.
 *   Screenshots: CX6_SHOTS_DIR (optional).
 */

const SHOTS = process.env.CX6_SHOTS_DIR ?? '';

test.describe.configure({ mode: 'serial' });
const s = sessions();

// Bengaluru, Koramangala-ish. The outlet pin; zones and bands around it.
const OUTLET = { lat: 12.9352, lng: 77.6245 };
const ZONE_RING: [number, number][] = [
  [12.925, 77.615],
  [12.945, 77.615],
  [12.945, 77.635],
  [12.925, 77.635],
];

let host: Owner;
let menu: PosMenuSeed;
let staff: { email: string };
let accountant: { email: string };
let zoneId: string;

const api = (h: Owner) => `/api/v1/business/${h.business.id}`;
const board = (h: Owner) => `${h.business.base}/delivery/active`;
/** The board read only (the page URL ends the same way). */
const BOARD_API = /\/api\/v1\/business\/[^/]+\/delivery\/active/;

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

let orderSeq = 0;
async function deliveryOrder(h: Owner, name: string, at = { lat: 12.9361, lng: 77.6251 }) {
  orderSeq += 1;
  const r = await h.call<{ order: { id: string; orderNumber: string; dailyNumber?: number | null } }>(
    'POST',
    `${api(h)}/orders`,
    {
      orderType: 'delivery',
      idempotencyKey: `cx6-${crypto.randomUUID()}`,
      customerInfo: {
        name,
        phone: `+9198765${String(10000 + orderSeq).slice(-5)}`,
        address: { street: `${orderSeq} 80 Feet Road`, city: 'Bengaluru', state: 'KA', postalCode: '560034' },
      },
      deliveryLocation: at,
      items: [{ menuItemId: menu.chai, name: 'Masala chai', quantity: 2, basePrice: 40 }],
    },
  );
  return r.order;
}

async function driver(h: Owner, name: string, phone: string, vehicleType = 'scooter') {
  const r = await h.call<{ driver: { id: string } }>('POST', `${api(h)}/delivery/drivers`, { name, phone, vehicleType });
  return r.driver.id;
}

async function deliveryIdFor(h: Owner, orderId: string): Promise<string> {
  const r = await h.call<{ deliveries: { id: string; orderId: string }[] }>('GET', `${api(h)}/delivery/active`);
  return r.deliveries.find((d) => d.orderId === orderId)!.id;
}

async function viewports(page: Page, name: string, widths: [number, number][]) {
  for (const [w, hgt] of widths) {
    await page.setViewportSize({ width: w, height: hgt });
    await page.waitForTimeout(250);
    await expect(page.locator('body')).not.toHaveCSS('overflow-x', 'scroll');
    const scrollW = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollW, `no sideways scroll at ${w}px`).toBeLessThanOrEqual(w + 1);
    await shot(page, `${name}-${w}`);
  }
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  host = await restaurantOwner(`dlv-cx6-${Date.now()}`, 'Apla Delivery');
  await proPlan(host);
  await grantFeatures(host.business.id, ['delivery', 'team']);
  await setFeature(host, 'delivery', true).catch(() => undefined);
  // The outlet pin (Settings › General), which bands are measured from.
  await host.call('PATCH', api(host), {
    address: { country: 'IN', street: '1 Koramangala', city: 'Bengaluru', state: 'KA', postalCode: '560034', ...OUTLET },
  });
  menu = await seedPosMenu(host);
  const zone = await host.call<{ zone: { id: string } }>('POST', `${api(host)}/delivery/zones`, {
    name: 'Koramangala',
    polygon: ZONE_RING,
    deliveryFee: '40',
    minOrderAmount: '0',
    estimatedMinutes: 25,
  });
  zoneId = zone.zone.id;
  await host.call('PUT', `${api(host)}/delivery/bands`, {
    bands: [
      { maxKm: 3, fee: '30', minOrder: '0', extraMinutes: 10 },
      { maxKm: 6, fee: '60', minOrder: '200', extraMinutes: 20 },
    ],
  });
  await driver(host, 'Ravi Kumar', '9876500001', 'scooter');
  await driver(host, 'Meena Iyer', '9876500002', 'motorcycle');
  await deliveryOrder(host, 'Asha Rao');
  await deliveryOrder(host, 'Vikram Shah');
  staff = await member(host, `dlv-cx6-staff-${Date.now()}`, 'staff');
  accountant = await member(host, `dlv-cx6-acct-${Date.now()}`, 'accountant');
});
test.afterAll(() => s.close());

async function ownerPage(browser: Browser): Promise<Page> {
  const page = await s.page(browser, host.email);
  await page.setViewportSize({ width: 1280, height: 860 });
  return page;
}

test('loading mirrors the columns, then live tickets with fees; axe clean', async ({ browser }) => {
  const page = await ownerPage(browser);
  let release: () => void = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route(BOARD_API, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(board(host));
  await expect(page.locator('[aria-busy="true"]').first()).toBeVisible();
  await shot(page, 'board-loading-1280');
  release();
  await page.unroute(BOARD_API);
  await settle(page);
  const pending = page.locator('section[data-stage="pending"]');
  await expect(pending.getByTestId('delivery-ticket')).toHaveCount(2);
  await expect(pending.getByText('Asha Rao')).toBeVisible();
  await expect(pending.getByText('₹40.00').first()).toBeVisible();
  await expect(pending.getByRole('button', { name: 'Assign' }).first()).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Live' })).toBeVisible({ timeout: 20_000 });
  await expectNoA11yViolations(page);
});

test('a board read that fails shows the error with Retry', async ({ browser }) => {
  const page = await ownerPage(browser);
  await page.route(BOARD_API, (route) => route.fulfill({ status: 500, body: '{"message":"boom"}' }));
  await page.goto(board(host));
  await expect(page.getByText("Couldn't load the board")).toBeVisible({ timeout: 30_000 });
  await shot(page, 'board-error-1280');
  await page.unroute(BOARD_API);
  await page.getByRole('button', { name: /Retry|Try again/ }).first().click();
  await expect(page.locator('section[data-stage="pending"]').getByTestId('delivery-ticket')).toHaveCount(2);
});

test('assign → picked up → on the way → delivered; the rider link shows its expiry', async ({ browser }) => {
  const page = await ownerPage(browser);
  await page.goto(board(host));
  await settle(page);
  const ticket = page.getByTestId('delivery-ticket').filter({ hasText: 'Asha Rao' });
  await ticket.getByRole('button', { name: 'Assign' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Ravi Kumar')).toBeVisible();
  await expect(dialog.getByText(/phone ending 0001/)).toBeVisible();
  await shot(page, 'assign-dialog-1280');
  await expectNoA11yViolations(page);
  await dialog.getByRole('radio', { name: /Ravi Kumar/ }).click();
  await dialog.getByRole('button', { name: 'Assign' }).click();
  await expect(page.getByText(/Ravi Kumar has #/)).toBeVisible();

  const assigned = page.locator('section[data-stage="assigned"]').getByTestId('delivery-ticket').filter({ hasText: 'Asha Rao' });
  await expect(assigned).toBeVisible();
  await expect(assigned.getByText('Ravi Kumar')).toBeVisible();

  // Details panel (docked at 1280) with the rider link.
  await assigned.getByRole('button', { name: /Delivery #.*Asha Rao/ }).click();
  const panel = page.getByTestId('delivery-panel');
  await expect(panel.getByText('To collect at the door')).toBeVisible();
  await expect(panel.getByRole('link', { name: /Open in Maps/ })).toHaveAttribute('href', /query=12\.9361,77\.6251/);
  await panel.getByRole('button', { name: 'Make rider link' }).click();
  await expect(panel.getByTestId('rider-link-url')).toContainText('/r/');
  await expect(panel.getByText(/Works until \d/)).toBeVisible();
  await expect(panel.getByRole('link', { name: /WhatsApp/ })).toHaveAttribute('href', /^https:\/\/wa\.me\/919876500001\?text=/);
  await shot(page, 'panel-rider-link-1280');
  await expectNoA11yViolations(page);

  await assigned.getByRole('button', { name: 'Picked up' }).click();
  const picked = page.locator('section[data-stage="picked_up"]').getByTestId('delivery-ticket').filter({ hasText: 'Asha Rao' });
  await expect(picked).toBeVisible();
  await picked.getByRole('button', { name: 'On the way' }).click();
  const onWay = page.locator('section[data-stage="in_transit"]').getByTestId('delivery-ticket').filter({ hasText: 'Asha Rao' });
  await expect(onWay).toBeVisible();
  await onWay.getByRole('button', { name: 'Delivered' }).click();
  await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name: 'Delivered' }).click();
  const done = page.locator('section[data-stage="done"]').getByTestId('delivery-ticket').filter({ hasText: 'Asha Rao' });
  await expect(done).toBeVisible();
  await expect(done.getByText('Delivered')).toBeVisible();
});

test('a new delivery arrives live; Mark failed takes a reason', async ({ browser }) => {
  const page = await ownerPage(browser);
  await page.goto(board(host));
  await settle(page);
  await expect(page.getByRole('status').filter({ hasText: 'Live' })).toBeVisible({ timeout: 20_000 });
  const order = await deliveryOrder(host, 'Live Order Guest');
  const live = page.getByTestId('delivery-ticket').filter({ hasText: 'Live Order Guest' });
  await expect(live).toBeVisible({ timeout: 10_000 });
  // Assigned on another device: the ticket moves columns live too.
  const free = await host.call<{ drivers: { id: string }[] }>('GET', `${api(host)}/delivery/drivers?status=available`);
  await host.call('POST', `${api(host)}/delivery/assign`, { orderId: order.id, driverId: free.drivers[0]!.id });
  await expect(page.locator('section[data-stage="assigned"]').getByText('Live Order Guest')).toBeVisible({ timeout: 10_000 });

  await live.getByRole('button', { name: /Delivery #.*Live Order Guest/ }).click();
  await page.getByTestId('delivery-panel').getByRole('button', { name: 'Mark failed' }).click();
  const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog'));
  await confirm.getByLabel('Reason (optional)').fill('No one at the door');
  await shot(page, 'fail-confirm-1280');
  await confirm.getByRole('button', { name: 'Mark failed' }).click();
  // QA-5: a failed delivery waits for staff's decision under "Needs action" (not Done).
  const waiting = page
    .locator('section[data-stage="needs_action"]')
    .getByTestId('delivery-ticket')
    .filter({ hasText: 'Live Order Guest' });
  await expect(waiting).toBeVisible();
  await expect(waiting).toContainText('Needs action');
});

test('reassign gives an assigned delivery to another free driver', async ({ browser }) => {
  const order = await deliveryOrder(host, 'Reassign Guest');
  const id = await deliveryIdFor(host, order.id);
  const drivers = await host.call<{ drivers: { id: string; name: string; status: string }[] }>('GET', `${api(host)}/delivery/drivers`);
  const free = drivers.drivers.filter((d) => d.status === 'available');
  await host.call('POST', `${api(host)}/delivery/assign`, { orderId: order.id, driverId: free[0]!.id });
  const page = await ownerPage(browser);
  await page.goto(board(host));
  await settle(page);
  const t = page.getByTestId('delivery-ticket').filter({ hasText: 'Reassign Guest' });
  await t.getByRole('button', { name: /Delivery #.*Reassign Guest/ }).click();
  await page.getByTestId('delivery-panel').getByRole('button', { name: 'Reassign' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(free[1]!.name)).toBeVisible();
  await dialog.getByRole('button', { name: 'Reassign' }).click();
  await expect(page.getByText(new RegExp(`${free[1]!.name} has #`))).toBeVisible();
  void id;
});

test('board at 375 / 768 / 800 / 1280, light and dark', async ({ browser }) => {
  const page = await ownerPage(browser);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(board(host));
    await settle(page);
    await expect(page.getByTestId('delivery-ticket').first()).toBeVisible();
    await viewports(page, `board-${scheme}`, [
      [375, 812],
      [768, 1024],
      [800, 1280],
      [1280, 860],
    ]);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.getByRole('radio', { name: /Done/ }).click();
    await expect(page.getByTestId('delivery-ticket').first()).toBeVisible();
    await page.getByTestId('delivery-ticket').first().getByRole('button').first().click();
    await expect(page.getByTestId('delivery-panel')).toBeVisible();
    await shot(page, `panel-sheet-${scheme}-375`);
    await expectNoA11yViolations(page);
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1280, height: 860 });
    await expectNoA11yViolations(page);
  }
  await page.emulateMedia({ colorScheme: 'light' });
});

test('STAFF: no Assign, no fees, can move along and share the rider link; no writes elsewhere', async ({ browser }) => {
  const order = await deliveryOrder(host, 'Staff Guest');
  const drivers = await host.call<{ drivers: { id: string; status: string }[] }>('GET', `${api(host)}/delivery/drivers?status=available`);
  await host.call('POST', `${api(host)}/delivery/assign`, { orderId: order.id, driverId: drivers.drivers[0]!.id });

  const page = await s.page(browser, staff.email);
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(board(host));
  await settle(page);
  await expect(page.getByTestId('delivery-ticket').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Assign', exact: true })).toHaveCount(0);
  await expect(page.locator('[data-testid="delivery-ticket"]').getByText(/₹\d/)).toHaveCount(0);
  const t = page.getByTestId('delivery-ticket').filter({ hasText: 'Staff Guest' });
  await t.getByRole('button', { name: /Delivery #.*Staff Guest/ }).click();
  const panel = page.getByTestId('delivery-panel');
  await expect(panel.getByText('Delivery fee')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Reassign' })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Make rider link' }).click();
  await expect(panel.getByTestId('rider-link-url')).toContainText('/r/');
  await shot(page, 'board-staff-1280');
  await t.getByRole('button', { name: 'Picked up' }).click();
  await expect(page.locator('section[data-stage="picked_up"]').getByText('Staff Guest')).toBeVisible();

  await page.goto(`${host.business.base}/delivery/drivers`);
  await expect(page.getByTestId('driver-rows')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add driver' })).toHaveCount(0);
  await expect(page.getByRole('switch')).toHaveCount(1); // only "Show inactive"
  await page.goto(`${host.business.base}/delivery/zones`);
  await expect(page.getByTestId('zone-rows')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add zone' })).toHaveCount(0);
  await page.goto(`${host.business.base}/delivery/zones?view=bands`);
  await expect(page.getByTestId('band-rows')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save bands' })).toHaveCount(0);
  await page.goto(`${host.business.base}/settings`);
  await expect(page.locator('a[href$="/settings/delivery"]')).toHaveCount(0);
  await expectNoA11yViolations(page);
});

test('ACCOUNTANT is forbidden and the board is never requested', async ({ browser }) => {
  const page = await s.page(browser, accountant.email);
  const asked: string[] = [];
  page.on('request', (r) => {
    if (/\/api\/v1\/business\/[^/]+\/delivery\//.test(r.url())) asked.push(r.url());
  });
  await page.goto(board(host));
  await expect(page.getByText("Delivery isn't available to you")).toBeVisible();
  await shot(page, 'board-accountant');
  expect(asked).toEqual([]);
  await expectNoA11yViolations(page);
});

test('drivers: add with phone validation, then switch one off', async ({ browser }) => {
  const page = await ownerPage(browser);
  await page.goto(`${host.business.base}/delivery/drivers`);
  await settle(page);
  await expect(page.getByTestId('driver-rows').getByText('Ravi Kumar').first()).toBeVisible();
  await page.getByRole('button', { name: 'Add driver' }).first().click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Name').fill('Salim Khan');
  await sheet.getByLabel('Mobile number').fill('12345');
  await sheet.getByRole('button', { name: 'Add driver' }).click();
  await expect(sheet.getByText('Enter a 10-digit mobile number.')).toBeVisible();
  await sheet.getByLabel('Mobile number').fill('98765 00003');
  await shot(page, 'driver-sheet-1280');
  await expectNoA11yViolations(page);
  await sheet.getByRole('button', { name: 'Add driver' }).click();
  const row = page.locator('[data-driver]').filter({ hasText: 'Salim Khan' });
  await expect(row).toBeVisible();
  await expect(row.getByText('+91 98765 00003')).toBeVisible();
  await row.getByRole('switch').click();
  await expect(page.getByText('Salim Khan switched off')).toBeVisible();
  await expect(row).toHaveCount(0); // inactive rows hide until "Show inactive"
  await viewports(page, 'drivers', [
    [375, 812],
    [800, 1280],
    [1280, 860],
  ]);
});

test('zones: the coordinate editor warns on overlap, the server refuses it, a clean zone saves', async ({ browser }) => {
  const page = await ownerPage(browser);
  await page.goto(`${host.business.base}/delivery/zones`);
  await settle(page);
  await expect(page.getByTestId('zone-rows').getByText('Koramangala').first()).toBeVisible();
  await page.getByRole('button', { name: 'Add zone' }).click();
  const panel = page.getByTestId('zone-panel');
  await panel.getByLabel('Zone name').fill('Overlapper');
  await panel.getByLabel('Delivery fee').fill('50');
  const ring: [number, number][] = [
    [12.94, 77.63],
    [12.95, 77.63],
    [12.95, 77.64],
  ];
  for (let i = 0; i < ring.length; i++) {
    await panel.getByRole('button', { name: 'Add point' }).click();
    await panel.getByLabel(`Point ${i + 1} latitude`).fill(String(ring[i]![0]));
    await panel.getByLabel(`Point ${i + 1} latitude`).press('Tab');
    await panel.getByLabel(`Point ${i + 1} longitude`).fill(String(ring[i]![1]));
    await panel.getByLabel(`Point ${i + 1} longitude`).press('Tab');
  }
  await expect(panel.getByText(/Overlaps Koramangala/)).toBeVisible();
  await panel.getByRole('button', { name: 'Save zone' }).click();
  await expect(panel.getByRole('alert')).toBeVisible();
  await shot(page, 'zone-overlap-1280');

  // Move it clear of Koramangala and save.
  const clear: [number, number][] = [
    [12.96, 77.64],
    [12.97, 77.64],
    [12.97, 77.65],
  ];
  for (let i = 0; i < clear.length; i++) {
    await panel.getByLabel(`Point ${i + 1} latitude`).fill(String(clear[i]![0]));
    await panel.getByLabel(`Point ${i + 1} latitude`).press('Tab');
    await panel.getByLabel(`Point ${i + 1} longitude`).fill(String(clear[i]![1]));
    await panel.getByLabel(`Point ${i + 1} longitude`).press('Tab');
  }
  await panel.getByLabel('Zone name').fill('Indiranagar');
  await panel.getByRole('button', { name: 'Save zone' }).click();
  await expect(page.getByText('Indiranagar saved')).toBeVisible();
  await expect(page.getByTestId('zone-rows').getByText('Indiranagar').first()).toBeVisible();
  await expectNoA11yViolations(page);

  // Test a point: the server prices the pin (the map centre sits on a zone).
  await page.getByRole('switch', { name: /Test a point/ }).click();
  const map = page.getByRole('application', { name: 'Delivery zones map' });
  const box = (await map.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByTestId('test-point-result')).toBeVisible();
  await shot(page, 'zones-test-point-1280');

  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.reload();
    await expect(page.getByTestId('zone-rows')).toBeVisible();
    await viewports(page, `zones-${scheme}`, [
      [375, 812],
      [800, 1280],
      [1280, 860],
    ]);
    await expectNoA11yViolations(page);
  }
  await page.emulateMedia({ colorScheme: 'light' });
  void zoneId;
});

test('bands: rings from the outlet pin, save a third band', async ({ browser }) => {
  const page = await ownerPage(browser);
  await page.goto(`${host.business.base}/delivery/zones?view=bands`);
  await settle(page);
  const rows = page.getByTestId('band-rows');
  await expect(rows.getByText('Band 2')).toBeVisible();
  await page.getByRole('button', { name: 'Add band' }).click();
  await expect(rows.getByText('Band 3')).toBeVisible();
  await page.getByRole('button', { name: 'Save bands' }).click();
  await expect(page.getByText('Distance bands saved')).toBeVisible();
  const saved = await host.call<{ bands: { maxKm: number }[] }>('GET', `${api(host)}/delivery/bands`);
  expect(saved.bands.map((b) => b.maxKm)).toEqual([3, 6, 8]);
  await expectNoA11yViolations(page);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.reload();
    await expect(rows.getByText('Band 3')).toBeVisible();
    await viewports(page, `bands-${scheme}`, [
      [375, 812],
      [1280, 860],
    ]);
  }
  await page.emulateMedia({ colorScheme: 'light' });
});

test('Settings › Online store › Delivery: verified phone for COD defaults on and saves', async ({ browser }) => {
  const page = await ownerPage(browser);
  await page.goto(`${host.business.base}/settings/delivery`);
  await settle(page);
  const row = page.getByTestId('cod-verified-phone');
  await expect(row.getByRole('switch')).toBeChecked();
  await page.getByRole('switch', { name: /Take delivery orders/ }).click();
  await row.getByRole('switch').click();
  await page.getByLabel('Free delivery above').fill('499');
  await shot(page, 'settings-delivery-1280');
  await expectNoA11yViolations(page);
  await page.getByRole('button', { name: /^Save/ }).first().click();
  await expect.poll(async () => {
    const r = await host.call<{ settings: { acceptsDelivery: boolean; delivery: { codNeedsVerifiedPhone: boolean; freeAbove: number | null } } }>(
      'GET',
      `${api(host)}/online-ordering/settings`,
    );
    return [r.settings.acceptsDelivery, r.settings.delivery.codNeedsVerifiedPhone, r.settings.delivery.freeAbove];
  }).toEqual([true, false, 499]);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.reload();
    await viewports(page, `settings-delivery-${scheme}`, [
      [375, 812],
      [1280, 860],
    ]);
    await expectNoA11yViolations(page);
  }
  await page.emulateMedia({ colorScheme: 'light' });
});

test('a business with delivery and no orders shows the empty board; feature off shows the gate', async ({ browser }) => {
  const other = await restaurantOwner(`dlv-cx6-empty-${Date.now()}`, 'Quiet Kitchen');
  await proPlan(other);
  await grantFeatures(other.business.id, ['delivery']);
  const page = await s.page(browser, other.email);
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(board(other));
  await settle(page);
  await expect(page.getByText('No active deliveries')).toBeVisible();
  await shot(page, 'board-empty-1280');
  await expectNoA11yViolations(page);
  await page.goto(`${other.business.base}/delivery/drivers`);
  await expect(page.getByText('No drivers yet')).toBeVisible();
  await page.goto(`${other.business.base}/delivery/zones`);
  await expect(page.getByText('No delivery zones yet')).toBeVisible();
  await page.goto(`${other.business.base}/delivery/zones?view=bands`);
  await expect(page.getByText('Your outlet has no map pin')).toBeVisible();

  await setFeature(other, 'delivery', false).catch(() => undefined);
  await page.goto(board(other));
  await expect(page.getByText(/Delivery is off|Delivery isn't on your plan/)).toBeVisible();
  await shot(page, 'board-feature-off');
});
