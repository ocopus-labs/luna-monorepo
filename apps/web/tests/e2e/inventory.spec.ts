import { expect, test, type Page } from '@playwright/test';
import { owner, type Owner } from './catalog-fixtures';
import {
  inventoryFixture,
  member,
  sellOnPos,
  setOnHand,
  type InventoryFixture,
} from './inventory-fixtures';
import { PASSWORD, expectNoA11yViolations, passConsent, settle } from './support';
import { proPlan } from './team-fixtures';

/**
 * Inventory phase A, the stock screens (inventory-brief §5.1, §11.3): the
 * list with Low / Out / Count needed, search and filters, the item sheet
 * (units, Used in, movements with the order link), add with a cost (manager),
 * waste with a reason and the below-zero refusal (staff), adjust (manager),
 * the role shapes (STAFF no costs or Adjust; ACCOUNTANT costs, no moves),
 * the old /inventory/stock path, Settings → Inventory and the feature-off
 * state.
 */
test.describe.configure({ mode: 'serial' });

let f: InventoryFixture;
let mgr: { email: string };
let staff: { email: string };
let acct: { email: string };

test.beforeAll(async () => {
  test.setTimeout(400_000);
  f = await inventoryFixture('e2e-inv', 'QA Stock Room');
  // The free plan seats two members; this suite needs three.
  await proPlan(f.host);
  mgr = await member(f.host, 'e2e-inv-mgr', 'manager');
  staff = await member(f.host, 'e2e-inv-staff', 'staff');
  acct = await member(f.host, 'e2e-inv-acct', 'accountant');
  // Low: mozzarella under its 2 kg par. Out: milk at zero.
  await setOnHand(f.host, f.stock.mozzarella, 1.5, 'kg');
  await setOnHand(f.host, f.stock.milk, 0, 'l');
  // Count needed: 45 Paneer Tikka from 4.78 kg (120 g each) → −620 g.
  await sellOnPos(f.host, [
    {
      menuItemId: f.menu.tikka,
      name: 'Paneer Tikka',
      quantity: 45,
      basePrice: 299,
      stockOverride: true,
    },
  ]);
});

async function login(page: Page, email: string) {
  test.setTimeout(300_000);
  for (let attempt = 0; ; attempt++) {
    await page.goto('/login');
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    const ok = await page
      .waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 15_000 })
      .then(() => true)
      .catch(() => false);
    if (ok) break;
    if (attempt >= 5) throw new Error(`Could not sign in as ${email}`);
    await page.waitForTimeout(20_000);
  }
  await passConsent(page);
}

const table = (page: Page) => page.getByRole('table', { name: 'Stock items' });
const rowOf = (page: Page, name: string) => table(page).getByRole('row').filter({ hasText: name });

async function openList(page: Page, query = '') {
  await page.goto(`${f.host.business.base}/inventory${query}`);
  await settle(page);
  await expect(table(page)).toBeVisible();
}

async function openItem(page: Page, name: string) {
  // UI-4b: the row's name is its link (DataTable rowHref) to `?item=`.
  await rowOf(page, name).getByRole('link', { name }).first().click();
  const sheet = page.getByRole('dialog', { name: name });
  await expect(sheet).toBeVisible();
  return sheet;
}

test('owner: the list shows Low, Out and Count needed in words, with the strip and filters', async ({
  page,
}) => {
  await login(page, f.host.email);
  await openList(page);
  await expect(page.getByRole('heading', { name: 'Inventory', level: 1 })).toBeVisible();
  await expect(page.getByText('Stock value', { exact: true })).toBeVisible();
  await expect(rowOf(page, 'Paneer')).toContainText('−620 g');
  await expect(rowOf(page, 'Paneer')).toContainText('Count needed');
  await expect(rowOf(page, 'Mozzarella')).toContainText('Low');
  await expect(rowOf(page, 'Milk')).toContainText('Out');
  await expect(rowOf(page, 'Salt')).toContainText('Not tracked');
  await expect(page.getByRole('columnheader', { name: 'Value' })).toBeVisible();
  await expectNoA11yViolations(page);

  // UI-4b: the status filter is a segmented control (radios) on the table.
  await page.getByRole('radio', { name: /^Count needed/ }).click();
  await expect(page).toHaveURL(/status=count_needed/);
  await expect(table(page).getByRole('row')).toHaveCount(2);
  await expect(rowOf(page, 'Paneer')).toBeVisible();

  await page.getByRole('radio', { name: /^Low/ }).click();
  await expect(rowOf(page, 'Mozzarella')).toBeVisible();
  await expect(rowOf(page, 'Flour')).toHaveCount(0);

  await page.getByRole('radio', { name: /^All/ }).click();
  await page.getByRole('searchbox', { name: /^Search name/ }).fill('flour');
  await expect(page).toHaveURL(/q=flour/);
  await expect(table(page).getByRole('row')).toHaveCount(2);

  await openList(page, '?kind=retail');
  await expect(rowOf(page, 'Coke 300 ml can')).toBeVisible();
  await expect(rowOf(page, 'Paneer')).toHaveCount(0);
});

test('owner: the item sheet has units, Used in and the sale with its order', async ({ page }) => {
  await login(page, f.host.email);
  await openList(page);
  const sheet = await openItem(page, 'Paneer');
  await expect(sheet.getByText('Block = 1 kg')).toBeVisible();
  await expect(sheet.getByRole('link', { name: /Paneer Tikka/ })).toHaveAttribute(
    'href',
    new RegExp(`/menu/items/${f.menu.tikka}`),
  );
  await expect(sheet.getByRole('link', { name: /Sale · Order/ })).toBeVisible();
  await expect(
    sheet.getByText('Sales used more than the last count. Count it to correct.'),
  ).toBeVisible();
  await expectNoA11yViolations(page);
});

test('manager: add stock with a cost updates the average; adjust records the difference', async ({
  page,
}) => {
  await login(page, mgr.email);
  await openList(page);
  let sheet = await openItem(page, 'Mozzarella');
  await expect(sheet.getByText('₹520.00 / kg').first()).toBeVisible();
  await sheet.getByRole('button', { name: 'Add stock' }).click();
  const add = page.getByRole('dialog', { name: 'Add stock' });
  await add.getByRole('textbox', { name: /^Quantity/ }).fill('1.5');
  await add.getByLabel(/Cost per/).fill('600');
  await expect(add.getByRole('status')).toContainText('1.5 kg → 3 kg');
  await expectNoA11yViolations(page);
  await add.getByRole('button', { name: 'Add stock' }).click();
  await expect(add).toBeHidden();
  sheet = page.getByRole('dialog', { name: 'Mozzarella' });
  await expect(sheet.getByText('3 kg', { exact: true })).toBeVisible();
  // (1.5 kg × ₹520 + 1.5 kg × ₹600) ÷ 3 kg = ₹560.
  await expect(sheet.getByText('₹560.00 / kg')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(page).not.toHaveURL(/item=/);

  sheet = await openItem(page, 'Flour (maida)');
  await sheet.getByRole('button', { name: 'Adjust' }).click();
  const adj = page.getByRole('dialog', { name: 'Adjust on hand' });
  await adj.getByRole('textbox', { name: /^Set on hand to/ }).fill('40');
  await expect(adj.getByRole('status')).toContainText('This records −10 kg as an adjustment');
  await adj.getByRole('button', { name: 'Save' }).click();
  await expect(adj.getByText('Pick a reason.')).toBeVisible();
  await adj.getByRole('button', { name: /^Reason/ }).click();
  await page.getByRole('option', { name: 'Count correction' }).click();
  await adj.getByRole('button', { name: 'Save' }).click();
  await expect(adj).toBeHidden();
  await expect(
    page.getByRole('dialog', { name: 'Flour (maida)' }).getByText('40 kg', { exact: true }),
  ).toBeVisible();
});

test('staff: no costs and no Adjust; waste needs a reason and is refused below zero', async ({
  page,
}) => {
  await login(page, staff.email);
  await openList(page);
  await expect(page.getByRole('columnheader', { name: 'Value' })).toHaveCount(0);
  await expect(page.getByText('Stock value', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add item' })).toHaveCount(0);
  const sheet = await openItem(page, 'Mozzarella');
  await expect(sheet.getByRole('button', { name: 'Adjust' })).toHaveCount(0);
  await expect(sheet.getByText('Average cost')).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Log waste' }).click();
  const waste = page.getByRole('dialog', { name: 'Log waste' });
  await waste.getByRole('textbox', { name: /^Thrown away/ }).fill('0.5');
  await waste.getByRole('button', { name: 'Log waste' }).click();
  await expect(waste.getByText('Pick a reason.')).toBeVisible();
  await waste.getByRole('button', { name: /^Reason/ }).click();
  await page.getByRole('option', { name: 'Spoiled' }).click();
  await waste.getByRole('button', { name: 'Log waste' }).click();
  await expect(waste).toBeHidden();
  await expect(
    page.getByRole('dialog', { name: 'Mozzarella' }).getByText('2.5 kg', { exact: true }),
  ).toBeVisible();

  await page
    .getByRole('dialog', { name: 'Mozzarella' })
    .getByRole('button', { name: 'Log waste' })
    .click();
  await waste.getByRole('textbox', { name: /^Thrown away/ }).fill('9');
  await waste.getByRole('button', { name: /^Reason/ }).click();
  await page.getByRole('option', { name: 'Expired' }).click();
  await waste.getByRole('button', { name: 'Log waste' }).click();
  await expect(
    waste.getByText('Only 2.5 kg on hand. Count it first if the shelf has more.'),
  ).toBeVisible();
});

test('accountant: reads with costs, moves nothing', async ({ page }) => {
  await login(page, acct.email);
  await openList(page);
  await expect(page.getByRole('columnheader', { name: 'Value' })).toBeVisible();
  const sheet = await openItem(page, 'Paneer');
  await expect(sheet.getByText('Average cost')).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Add stock' })).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'Log waste' })).toHaveCount(0);
});

test('owner: a new item with a pack unit; a family change on stocked paneer is refused', async ({
  page,
}) => {
  await login(page, f.host.email);
  await openList(page);
  await page.getByRole('button', { name: 'Add item' }).first().click();
  const form = page.getByRole('dialog', { name: 'New stock item' });
  await form.getByRole('textbox', { name: /^Name/ }).first().fill('Basmati rice');
  await form.getByRole('button', { name: 'Add a unit' }).click();
  await form.getByPlaceholder('Bag').fill('Sack');
  await form.getByLabel('Holds').fill('25');
  await form.getByLabel('Opening stock').fill('2');
  await form.getByLabel('Counted in').click();
  await page.getByRole('option', { name: 'Sack' }).click();
  await form.getByRole('button', { name: 'Add item' }).click();
  const sheet = page.getByRole('dialog', { name: 'Basmati rice' });
  await expect(sheet.getByText('50 kg', { exact: true })).toBeVisible();
  await expect(sheet.getByText('Sack = 25 kg')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(page).not.toHaveURL(/item=/);

  const paneer = await openItem(page, 'Paneer');
  await paneer.getByRole('button', { name: 'Edit' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit Paneer' });
  await edit.getByLabel('Unit', { exact: true }).click();
  await page.getByRole('option', { name: /^L/ }).click();
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(edit.getByText(/can't switch to volume/)).toBeVisible();
});

test('the old /inventory/stock path is a permanent redirect', async ({ page }) => {
  await login(page, f.host.email);
  const res = await page.request.get(`${f.host.business.base}/inventory/stock?status=low_stock`, {
    maxRedirects: 0,
  });
  expect(res.status()).toBe(308);
  expect(res.headers().location).toMatch(/\/inventory\?status=low_stock$/);
});

test('owner: Settings → Inventory saves the switches and keeps them', async ({ page }) => {
  await login(page, f.host.email);
  await page.goto(`${f.host.business.base}/settings/inventory`);
  await settle(page);
  await expect(page.getByRole('heading', { name: 'Inventory', level: 1 })).toBeVisible();
  await page.getByRole('switch', { name: 'Deduct stock from sales' }).click();
  await page.getByLabel('Table QR').click();
  await page.getByRole('option', { name: 'Keep selling' }).click();
  await page.getByRole('button', { name: /^Save/ }).click();
  await expect(page.getByText('Settings saved').first()).toBeVisible();
  await page.reload();
  await expect(page.getByRole('switch', { name: 'Deduct stock from sales' })).not.toBeChecked();
  await expect(page.getByLabel('Table QR')).toContainText('Keep selling');
  await expectNoA11yViolations(page);
  // Back on for the rest of the run.
  await f.host.call('PUT', `/api/v1/business/${f.host.business.id}/inventory/settings`, {
    deductFromSales: true,
    availability: { qr: 'block' },
  });
});

test('with the feature off the page says so', async ({ page }) => {
  const plain: Owner = await owner('e2e-inv-off', 'QA No Stock Cafe');
  await login(page, plain.email);
  await page.goto(`${plain.business.base}/inventory`);
  await settle(page);
  await expect(page.getByRole('heading', { name: 'Inventory is turned off' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open Features' })).toBeVisible();
});

// The menu ↔ stock coupling cases (catalog recipes, POS, storefront) run in
// this file too, after the stock screens: one inventory spec, two seeds.
import './inventory-coupling.cases';
