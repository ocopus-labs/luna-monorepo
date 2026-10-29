import { expect, test, type Page } from '@playwright/test';
import {
  inventoryFixture,
  setFeature,
  setOnHand,
  type InventoryFixture,
} from './inventory-fixtures';
import {
  API_URL,
  BASE_URL,
  PASSWORD,
  expectNoA11yViolations,
  grantFeatures,
  settle,
} from './support';

/**
 * Optional: drive a second web server (E2E_WEB_URL) against the API that
 * trusts E2E_BASE_URL. Requests keep the trusted origin; unset, nothing
 * changes.
 */
const WEB_URL = process.env.E2E_WEB_URL ?? BASE_URL;
test.use({ baseURL: WEB_URL });

/**
 * Inventory phase A, the menu ↔ stock coupling in the browser (inventory-
 * brief §11.3), against the real API: the Recipe section with its server
 * food cost, sizes and add-ons, the catalog list's Food cost column and
 * recipe filter, POS stock tiles with the override confirm and live
 * restock, the storefront's sold-out-by-stock and stale-cart refusal, and
 * the feature-off states.
 */

// Serial mode is set by inventory.spec.ts, which imports these cases.

let f: InventoryFixture;
const biz = () => `/api/v1/business/${f.host.business.id}`;
const onHand = async (id: string) =>
  (await f.host.call<{ item: { stockBase: string } }>('GET', `${biz()}/inventory/${id}`)).item
    .stockBase;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  f = await inventoryFixture(`invc-${Date.now()}`, 'QA Stock Kitchen');
  await f.host.call('PUT', `${biz()}/online-ordering/settings`, {
    enabled: true,
    acceptsTakeaway: true,
    acceptsDelivery: false,
    minOrderAmount: 0,
    acceptedPaymentMethods: ['cash'],
    estimatedPrepTime: 20,
    authEnabled: false,
  });
});

async function trustedOrigin(page: Page) {
  if (WEB_URL === BASE_URL) return;
  await page.route('**/api/**', (route) =>
    route.continue({ headers: { ...route.request().headers(), origin: BASE_URL } }),
  );
}

test.beforeEach(async ({ page }) => {
  await trustedOrigin(page);
  await page.addInitScript(() => {
    window.print = () => {};
  });
});

let sessionCookies: { name: string; value: string; url: string }[] | null = null;

async function signInOwner(page: Page) {
  // Sign in through the API once and hand each browser the session cookie:
  // a UI sign-in per test trips Better Auth's per-IP limit, and a second web
  // server's origin isn't the API's trusted one anyway.
  if (!sessionCookies) {
    for (let attempt = 0; attempt < 8 && !sessionCookies; attempt++) {
      const res = await fetch(`${API_URL}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: BASE_URL },
        body: JSON.stringify({ email: f.host.email, password: PASSWORD }),
      });
      if (res.status === 429) {
        await new Promise((r) => setTimeout(r, 10_000));
        continue;
      }
      sessionCookies = res.headers.getSetCookie().map((c) => {
        const [pair] = c.split(';');
        const i = pair!.indexOf('=');
        return { name: pair!.slice(0, i), value: pair!.slice(i + 1), url: WEB_URL };
      });
    }
  }
  const cookies = sessionCookies ?? [];
  await page.context().addCookies(cookies);
}

async function openItem(page: Page, id: string) {
  // UI-4b: the product page is read-first; the recipe is edited at /edit.
  await page.goto(`${f.host.business.base}/menu/items/${id}/edit`);
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { name: 'Recipe' })).toBeVisible();
}

async function addIngredient(page: Page, list: string, search: string, name: RegExp) {
  const box = page.getByLabel(`Add an ingredient to ${list}`);
  await box.click();
  await box.pressSequentially(search, { delay: 40 });
  await page.getByRole('option', { name }).first().click();
}

async function openTill(page: Page) {
  await page.goto(`${f.host.business.base}/pos`);
  await page.waitForLoadState('networkidle');
  await settle(page);
  const order = page.getByRole('complementary', { name: 'Order' });
  await order.getByRole('button', { name: /^Order type/ }).click();
  await page.getByRole('menuitem', { name: 'Takeaway' }).click();
}

const place = (page: Page) =>
  page
    .getByRole('complementary', { name: 'Order' })
    .getByRole('button', { name: /^Charge/ })
    .first()
    .click();

const save = (page: Page) => page.getByRole('button', { name: 'Save', exact: true }).click();

test('recipe: 120 g of a kg-stocked paneer costs ₹45.60, from the server', async ({ page }) => {
  const { item } = await f.host.call<{ item: { id: string } }>('POST', `${biz()}/menu/items`, {
    name: 'Paneer pakoda',
    price: 199,
    categoryId: f.menu.mains,
  });
  await signInOwner(page);
  await openItem(page, item.id);
  await expect(page.getByText(/No recipe\. Sales of this item won't use stock/)).toBeVisible();
  await addIngredient(page, 'Recipe of Paneer pakoda', 'Pan', /^Paneer/);
  const row = page.getByRole('list', { name: 'Recipe of Paneer pakoda' }).getByRole('listitem');
  await row.getByLabel('Quantity of Paneer').fill('120');
  await expect(page.getByText(/unsaved change/)).toBeVisible();
  await save(page);
  await expect(page.getByText(/Food cost ₹45\.60/)).toBeVisible();
  await expect(page.getByText(/Margin ₹153\.40/)).toBeVisible();
  const saved = await f.host.call<{ base: { lines: { qtyBase: string }[] } }>(
    'GET',
    `${biz()}/menu/items/${item.id}/recipe`,
  );
  expect(saved.base.lines[0]!.qtyBase).toBe('120.000');
  await expectNoA11yViolations(page);
});

test('recipe: a volume unit on a weight ingredient is refused on its row', async ({ page }) => {
  await signInOwner(page);
  await openItem(page, f.menu.salad);
  const row = page
    .getByRole('list', { name: 'Recipe of Kachumber salad' })
    .getByRole('listitem')
    .first();
  await expect(row).toContainText('Onion');
  // The yield shows in words, with the gross from the server.
  await expect(row).toContainText('90 % usable · 111 g from stock');
  await row.getByLabel('Unit for Onion').click();
  // Only the family's units are offered: a weight item never shows ml.
  await expect(page.getByRole('option', { name: 'ml' })).toHaveCount(0);
  await page.keyboard.press('Escape');
});

test('recipe: Large scales ×1.5 and Extra cheese adds 20 g; changes save', async ({ page }) => {
  await signInOwner(page);
  await openItem(page, f.menu.pizza);
  const sizes = page.getByRole('list', { name: 'Recipe by size' });
  await expect(sizes.getByRole('radio', { name: 'Scale' }).nth(1)).toBeChecked();
  await expect(sizes.getByLabel('Scale Large by')).toHaveValue('1.5');
  const addOns = page.getByRole('list', { name: 'Recipe by add-on' });
  await expect(addOns).toContainText('Mozzarella');
  await sizes.getByLabel('Scale Large by').fill('2');
  await save(page);
  await expect(page.getByText(/Margherita saved/)).toBeVisible();
  const r = await f.host.call<{ options: { optionId: string; scaleFactor: string | null }[] }>(
    'GET',
    `${biz()}/menu/items/${f.menu.pizza}/recipe`,
  );
  expect(r.options.find((o) => o.optionId === f.menu.pizzaLarge)?.scaleFactor).toBe('2.000');
  // Put it back for the rest of the suite (UI-4b: a clean save returns to
  // the product page, so open the editor again).
  await page.waitForURL(/\/menu\/items\/[^/]+$/);
  await openItem(page, f.menu.pizza);
  await sizes.getByLabel('Scale Large by').fill('1.5');
  await save(page);
  await page.waitForURL(/\/menu\/items\/[^/]+$/);
});

test('catalog list: Food cost column and the No recipe filter', async ({ page }) => {
  await signInOwner(page);
  await page.goto(`${f.host.business.base}/menu/items`);
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('columnheader', { name: 'Food cost' })).toBeVisible();
  const tikka = page.getByRole('row').filter({ hasText: 'Paneer Tikka' });
  // UI-4b: tables show whole rupees; the % is the sub-line.
  await expect(tikka).toContainText('₹46');
  await expect(tikka).toContainText('15.3 %');
  await page.getByRole('button', { name: 'Recipe' }).click();
  await page.getByRole('option', { name: 'No recipe' }).click();
  await expect(page).toHaveURL(/recipe=none/);
  await expect(page.getByRole('row').filter({ hasText: 'Mineral water' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Paneer Tikka' })).toHaveCount(0);
});

test('POS: an order moves stock by the recipe’s grams', async ({ page }) => {
  const before = await onHand(f.stock.paneer);
  await signInOwner(page);
  await openTill(page);
  await page
    .locator('[data-tile-button]')
    .filter({ hasText: 'Paneer Tikka' })
    .filter({ visible: true })
    .first()
    .click();
  const created = page.waitForResponse(
    (r) => r.request().method() === 'POST' && /\/orders$/.test(new URL(r.url()).pathname),
  );
  await place(page);
  expect((await created).status()).toBe(201);
  const after = await onHand(f.stock.paneer);
  // 120 g of paneer per Tikka, exactly.
  expect(Math.round((Number(before) - Number(after)) * 1000)).toBe(120_000);
});

test('POS: stock says out → "Out · stock", confirm sells, restock clears it live', async ({
  page,
}) => {
  await setOnHand(f.host, f.stock.paneer, 100, 'g');
  await signInOwner(page);
  await openTill(page);
  const tile = page
    .locator('[data-tile-button]')
    .filter({ hasText: 'Paneer Tikka' })
    .filter({ visible: true })
    .first();
  await expect(
    page.locator('[data-tile]').filter({ hasText: 'Paneer Tikka' }).first(),
  ).toContainText('Out · stock');
  await tile.click();
  const confirm = page.getByRole('dialog', { name: 'Sell it anyway?' });
  await expect(confirm).toContainText('Stock says Paneer Tikka is out');
  await expectNoA11yViolations(page);
  await confirm.getByRole('button', { name: 'Sell anyway' }).click();
  const created = page.waitForResponse(
    (r) => r.request().method() === 'POST' && /\/orders$/.test(new URL(r.url()).pathname),
  );
  await place(page);
  const res = await created;
  expect(res.status()).toBe(201);
  expect(res.request().postDataJSON().items[0].stockOverride).toBe(true);
  expect(await onHand(f.stock.paneer)).toBe('-20.000');

  // Back at the menu, still out (−20 g); a delivery arrives and the tile
  // comes back without a reload (socket).
  await page.goto(`${f.host.business.base}/pos`);
  await page.waitForLoadState('networkidle');
  await expect(
    page.locator('[data-tile]').filter({ hasText: 'Paneer Tikka' }).first(),
  ).toContainText('Out · stock');
  await page.waitForTimeout(1000);
  await setOnHand(f.host, f.stock.paneer, 3, 'kg');
  await expect(
    page.locator('[data-tile]').filter({ hasText: 'Paneer Tikka' }).first(),
  ).not.toContainText('Out · stock', { timeout: 15_000 });
});

test('a manual sold-out survives a restock', async () => {
  await f.host.call('POST', `${biz()}/menu/items/${f.menu.tikka}/toggle-availability`);
  await setOnHand(f.host, f.stock.paneer, 4, 'kg');
  const { item } = await f.host.call<{ item: { isAvailable: boolean } }>(
    'GET',
    `${biz()}/menu/items/${f.menu.tikka}`,
  );
  expect(item.isAvailable).toBe(false);
  await f.host.call('POST', `${biz()}/menu/items/${f.menu.tikka}/toggle-availability`);
});

test('online: out by stock shows Sold out, and a stale cart gets the sold-out message', async ({
  browser,
}) => {
  const context = await browser.newContext({
    baseURL: WEB_URL,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  await trustedOrigin(page);
  await setOnHand(f.host, f.stock.coke, 48, 'piece');
  await page.goto(`/order-online/${f.host.business.slug}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Add Coke (can)' }).first().click();
  await expect(page.getByRole('link', { name: /View cart · 1 item/ })).toBeVisible();
  // The cans run out while the cart is open (the full-page cart on a phone, CX4).
  await setOnHand(f.host, f.stock.coke, 0, 'piece');
  await page.getByRole('link', { name: /View cart · 1 item/ }).click();
  const cart = page.getByRole('main');
  await expect(cart).toContainText(/Coke \(can\) just sold out/);
  await page.goto(`/order-online/${f.host.business.slug}`);
  await page.waitForLoadState('networkidle');
  // Shown as sold out (the manual sold-out treatment), not offered.
  await expect(page.getByText('Sold out', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add Coke (can)' })).toHaveCount(0);
  await setOnHand(f.host, f.stock.coke, 48, 'piece');
  await context.close();
});

test('feature off: no Recipe section, no Food cost column, no recipe filter', async ({ page }) => {
  await setFeature(f.host, 'inventory', false);
  try {
    await signInOwner(page);
    await page.goto(`${f.host.business.base}/menu/items/${f.menu.tikka}/edit`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('heading', { name: 'Basics' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Recipe' })).toHaveCount(0);
    await page.goto(`${f.host.business.base}/menu/items`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('columnheader', { name: 'Food cost' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Recipe', exact: true })).toHaveCount(0);
  } finally {
    // Back on past the free plan's slots (test-only).
    await grantFeatures(f.host.business.id, ['inventory']);
  }
});
