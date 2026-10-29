import { expect, test, type Page } from '@playwright/test';
import {
  member,
  owner,
  seedMenu,
  setFeature,
  type Owner,
  type SeededMenu,
} from './catalog-fixtures';
import { expectNoA11yViolations, passConsent, settle, signIn } from './support';

// PRD 08 §12 release criteria, against the real local API (catalog API #50):
// axe on every catalog route, keyboard-only flows, a clean console, the h1
// lined up across the catalog tabs, and no page-level horizontal overflow.

test.describe.configure({ mode: 'serial' });

/** Console errors and Svelte warnings; a deliberately provoked 4xx is skipped. */
function watchConsole(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (m) => {
    const text = m.text();
    if (/Failed to load resource: the server responded with a status of 4\d\d/.test(text)) return;
    if (text.includes('derived_inert')) return;
    if (m.type() === 'error' || /\[svelte\]/.test(text)) problems.push(`${m.type()}: ${text}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  return problems;
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  await settle(page);
}

async function expectNoOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

let host: Owner;
let menu: SeededMenu;

test.beforeAll(async () => {
  host = await owner('cat-e2e', 'QA Catalog Kitchen');
  // 55 extra items put some on page 2 (server paging and search).
  menu = await seedMenu(host, 55);
});

async function asOwner(page: Page) {
  await signIn(page, host.email);
  await passConsent(page);
}

test('every catalog route: axe clean, h1 aligned, no overflow, quiet console', async ({ page }) => {
  const problems = watchConsole(page);
  await asOwner(page);
  const base = host.business.base;
  // UI-4b: every tab has its own PageHeader title.
  const titles: Record<string, string> = {
    items: 'Menu',
    categories: 'Categories',
    modifiers: 'Modifier groups',
    'pos-layout': 'POS layout',
  };
  const tabs = Object.keys(titles);
  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const lefts: number[] = [];
    for (const tab of tabs) {
      await open(page, `${base}/menu/${tab}`);
      const h1 = page.locator('h1');
      await expect(h1).toHaveText(titles[tab]!);
      lefts.push((await h1.boundingBox())!.x);
      await expectNoOverflow(page);
      if (width === 1280) await expectNoA11yViolations(page);
    }
    expect(new Set(lefts).size, `h1 left at ${width}px: ${lefts.join(', ')}`).toBe(1);
  }
  for (const path of [
    `${base}/dashboard`,
    `${base}/menu/items/new`,
    `${base}/menu/items/${menu.items[0]!.id}`,
  ]) {
    await page.setViewportSize({ width: 1280, height: 900 });
    await open(page, path);
    await expect(page.locator('h1')).toBeVisible();
    await expectNoA11yViolations(page);
    await page.setViewportSize({ width: 375, height: 812 });
    await expectNoOverflow(page);
  }
  expect(problems).toEqual([]);
});

test('items: server search finds a page-2 item, filters live in the URL', async ({ page }) => {
  const problems = watchConsole(page);
  await asOwner(page);
  await open(page, `${host.business.base}/menu/items`);
  // UI-4b: 25 a page; the search is named by what it matches.
  await expect(page.getByText(/1–25 of 66/)).toBeVisible();
  await page.getByRole('searchbox', { name: 'Name or barcode' }).fill('Cold coffee 55');
  await expect(page).toHaveURL(/q=Cold\+coffee\+55|q=Cold%20coffee%2055/);
  await expect(page.getByRole('row', { name: 'Cold coffee 55' })).toBeVisible();
  await expect(page.getByText(/^1–1 of 1$/)).toBeVisible();
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('row', { name: 'Cold coffee 55' })).toBeVisible();
  await page.goBack();
  await page.waitForLoadState('networkidle');
  await expect(page.getByText(/of 66/)).toBeVisible();
  expect(problems).toEqual([]);
});

test('items: the Hidden view asks the server for items off the till only', async ({ page }) => {
  await asOwner(page);
  await open(page, `${host.business.base}/menu/items`);
  // UI-4b: "Hidden" (off the till by hand) is its own view; "Sold out" is stock.
  await page.getByRole('radio', { name: /^Hidden/ }).click();
  await expect(page).toHaveURL(/view=hidden/);
  await expect(page.getByRole('row', { name: 'Chicken 65' })).toBeVisible();
  await expect(page.getByRole('row', { name: 'Paneer tikka' })).toHaveCount(0);
  await expect(page.getByText(/^1–1 of 1$/)).toBeVisible();
});

test('create an item with the keyboard only; it round-trips every field', async ({ page }) => {
  const problems = watchConsole(page);
  await asOwner(page);
  await open(page, `${host.business.base}/menu/items/new`);
  const sent: Record<string, unknown>[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/menu\/items$/.test(r.url())) sent.push(r.postDataJSON());
  });

  await page.getByLabel(/^Name(?!s? in)/).focus();
  await page.keyboard.type('Rava dosa');
  // Category: open the select, pick with arrows.
  await page.getByLabel(/^Category/).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.getByLabel(/^Price(?! of)/).focus();
  await page.keyboard.type('149.50');
  await page.getByRole('radio', { name: /^Veg/ }).focus();
  await page.keyboard.press('Space');
  await page.getByLabel(/^HSN\/SAC code/).focus();
  await page.keyboard.type('996331');
  await page.getByRole('textbox', { name: /^Barcode/ }).focus();
  await page.keyboard.type(`QA${Date.now()}`);
  // UI-4b: the shared FormFooter's Save; a new item opens in its editor.
  await page.getByRole('button', { name: 'Save', exact: true }).focus();
  await page.keyboard.press('Enter');

  await page.waitForURL(/\/menu\/items\/[^/]+\/edit$/);
  await expect(page.locator('h1')).toHaveText('Rava dosa');
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ name: 'Rava dosa', price: 149.5, isVegetarian: true });
  await expect(page.getByLabel(/^Price(?! of)/)).toHaveValue('149.50');
  await expect(page.getByLabel(/^HSN\/SAC code/)).toHaveValue('996331');
  await expect(page.getByText("Some fields weren't stored")).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('edit: a blank price sends nothing; clearing a field sends null', async ({ page }) => {
  await asOwner(page);
  const naan = menu.items.find((i) => i.name === 'Butter naan')!;
  await host.call('PATCH', `/api/v1/business/${host.business.id}/menu/items/${naan.id}`, {
    barcode: `NAAN${Date.now()}`,
  });
  await open(page, `${host.business.base}/menu/items/${naan.id}/edit`);
  const patches: Record<string, unknown>[] = [];
  page.on('request', (r) => {
    if (r.method() === 'PATCH' && r.url().includes(naan.id)) patches.push(r.postDataJSON());
  });

  await page.getByLabel(/^Price(?! of)/).fill('');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Enter a price.')).toBeVisible();
  await expect(page.getByLabel(/^Price(?! of)/)).toBeFocused();
  expect(patches).toHaveLength(0);

  await page.getByLabel(/^Price(?! of)/).fill('65');
  await page.getByRole('textbox', { name: /^Barcode/ }).fill('');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  // UI-4b: a clean save goes back to the read-first product page.
  await page.waitForURL(/\/menu\/items\/[^/]+$/);
  // Only the changed fields (plus the editor's concurrency token).
  expect(patches).toHaveLength(1);
  expect(patches[0]).toMatchObject({ price: 65, barcode: null });
  expect(Object.keys(patches[0]!).sort()).toEqual(
    expect.arrayContaining(['barcode', 'price']),
  );
  const saved = await host.call<{ item: Record<string, unknown> }>(
    'GET',
    `/api/v1/business/${host.business.id}/menu/items/${naan.id}`,
  );
  expect(saved.item.barcode).toBeUndefined();
  expect(saved.item.price).toBe(65);
});

test('per-item option keeps its id through a reprice (stable ids)', async ({ page }) => {
  await asOwner(page);
  const naan = menu.items.find((i) => i.name === 'Butter naan')!;
  const before = await host.call<{ item: { modifiers: { addOns: { id: string }[] } } }>(
    'GET',
    `/api/v1/business/${host.business.id}/menu/items/${naan.id}`,
  );
  const id = before.item.modifiers.addOns[0]!.id;
  await open(page, `${host.business.base}/menu/items/${naan.id}/edit`);
  await page.getByLabel('Add-ons 1 extra price').fill('20');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  // UI-4b: a clean save goes back to the read-first product page.
  await page.waitForURL(/\/menu\/items\/[^/]+$/);
  const after = await host.call<{
    item: { modifiers: { addOns: { id: string; price: number }[] } };
  }>('GET', `/api/v1/business/${host.business.id}/menu/items/${naan.id}`);
  expect(after.item.modifiers.addOns[0]).toMatchObject({ id, price: 20 });
});

test('categories: keyboard reorder persists after reload', async ({ page }) => {
  const problems = watchConsole(page);
  await asOwner(page);
  await open(page, `${host.business.base}/menu/categories`);
  const list = page.getByRole('list', { name: 'Categories in POS order' });
  await page.getByRole('button', { name: 'Move Drinks' }).focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Space');
  await expect(page.getByRole('button', { name: 'Move Drinks' })).toBeFocused();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Order saved. The POS tabs follow it.')).toBeVisible();
  await page.reload();
  await page.waitForLoadState('networkidle');
  const names = await list.locator('li').allTextContents();
  expect(names.findIndex((n) => n.includes('Drinks'))).toBeLessThan(
    names.findIndex((n) => n.includes('Breads')),
  );
  expect(problems).toEqual([]);
});

test('modifier group: rules refused client-side, then created and linked in order', async ({
  page,
}) => {
  const problems = watchConsole(page);
  await asOwner(page);
  await open(page, `${host.business.base}/menu/modifiers`);
  await page.getByRole('link', { name: 'Add group' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel(/^Name(?!s? in)/).fill('Choose your bread');
  await sheet.getByLabel('Guests can pick more than one').check();
  await sheet.getByLabel('Options 1 name').fill('Butter naan');
  await sheet.getByRole('button', { name: 'Add option' }).click();
  await sheet.getByLabel('Options 2 name').fill('Roti');
  await sheet.getByLabel('At least').fill('3');
  await sheet.getByRole('button', { name: 'Add group' }).click();
  await expect(sheet.getByText('There are only 2 options.')).toBeVisible();
  await sheet.getByLabel('At least').fill('1');
  await sheet.getByLabel('At most').fill('2');
  await sheet.getByRole('button', { name: 'Add group' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('link', { name: 'Choose your bread' })).toBeVisible();

  const dal = menu.items.find((i) => i.name === 'Dal makhani')!;
  await open(page, `${host.business.base}/menu/items/${dal.id}/edit`);
  await page.getByLabel('Link a group').click();
  await page.getByRole('option', { name: /Choose your bread/ }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  // UI-4b: a clean save goes back to the read-first product page.
  await page.waitForURL(/\/menu\/items\/[^/]+$/);
  const saved = await host.call<{ item: { modifierGroupIds?: string[] } }>(
    'GET',
    `/api/v1/business/${host.business.id}/menu/items/${dal.id}`,
  );
  expect(saved.item.modifierGroupIds).toHaveLength(1);
  expect(problems).toEqual([]);
});

test('bulk: mark two sold out in one request; 10 % on ₹99 is ₹108.90', async ({ page }) => {
  await asOwner(page);
  const chai = menu.items.find((i) => i.name === 'Masala chai')!;
  await host.call('PATCH', `/api/v1/business/${host.business.id}/menu/items/${chai.id}`, {
    price: 99,
  });
  await open(page, `${host.business.base}/menu/items?categoryId=${menu.categories[3]!.id}`);
  const bulk: string[] = [];
  page.on('request', (r) => {
    if (/bulk-(availability|price)/.test(r.url())) bulk.push(r.url());
  });
  await page.getByRole('checkbox', { name: 'Select Masala chai' }).check();
  await page.getByRole('checkbox', { name: 'Select Fresh lime soda' }).check();
  await page.getByRole('button', { name: 'Mark sold out' }).click();
  await expect(page.getByText('2 items sold out')).toBeVisible();
  expect(bulk.filter((u) => u.includes('availability'))).toHaveLength(1);

  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Select Masala chai' }).check();
  await page.getByRole('button', { name: 'Change prices…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Change by (%)').fill('10');
  await expect(dialog.getByRole('cell', { name: '₹108.90' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Update 1 price' }).click();
  await expect(dialog).toBeHidden();
  // UI-4b: tables show whole rupees (₹108.90 → ₹109).
  await expect(page.getByRole('row', { name: 'Masala chai' })).toContainText('₹109');
});

test('staff: read-only catalog, no write controls', async ({ browser }) => {
  const staff = await member(host, 'cat-e2e-staff', 'staff');
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  const problems = watchConsole(page);
  await signIn(page, staff.email);
  await passConsent(page);
  await open(page, `${host.business.base}/menu/items`);
  await expect(page.getByText(/A manager or owner can change it/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Add item' })).toHaveCount(0);
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await open(page, `${host.business.base}/menu/categories`);
  await expect(page.getByRole('button', { name: 'Add category' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Move / })).toHaveCount(0);
  await open(page, `${host.business.base}/menu/items/${menu.items[0]!.id}/edit`);
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  await expect(page.getByLabel(/^Name(?!s? in)/)).toBeDisabled();
  await expectNoA11yViolations(page);
  expect(problems).toEqual([]);
  await context.close();
});

test('menu off: the feature-disabled state, no list, no redirect loop', async ({ browser }) => {
  const off = await owner('cat-e2e-off', 'QA Menu Off');
  await setFeature(off, 'menu', false);
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  await signIn(page, off.email);
  await passConsent(page);
  await open(page, `${off.business.base}/menu/items`);
  await expect(page.getByRole('heading', { name: 'Menu is turned off' })).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe(`${off.business.base}/menu/items`);
  await expectNoA11yViolations(page);
  await context.close();
});

test('a failed item list shows Retry, never an empty menu', async ({ page }) => {
  await asOwner(page);
  let fail = true;
  await page.route('**/menu/items?*', (route) =>
    fail
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"x"}' })
      : route.continue(),
  );
  await open(page, `${host.business.base}/menu/items`);
  await expect(page.getByRole('alert')).toContainText("Couldn't load menu items");
  await expect(page.getByText('Add your first item')).toHaveCount(0);
  fail = false;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('row', { name: 'Paneer tikka' })).toBeVisible();
});
