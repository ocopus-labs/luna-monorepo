import { expect, test, type Page } from '@playwright/test';
import { owner, type Owner } from './catalog-fixtures';
import { API_URL, BASE_URL, PASSWORD, passConsent, settle } from './support';

// CQ-1 (QA R-1): an owner enters a full price per size (Half 230 / Full 380).
// The item is stored as base 230 with Half +0 and Full +150, the till's tile
// reads "from ₹230", and a Half line bills ₹230 (it once billed ₹530: the
// typed "-150" lost its minus). A typed minus stays visible and is refused.

test.describe.configure({ mode: 'serial', timeout: 180_000 });

let host: Owner;
let itemId: string;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  host = await owner('cq1-sizes', 'QA Sizes Kitchen');
  const base = `/api/v1/business/${host.business.id}/menu`;
  const { category } = await host.call<{ category: { id: string } }>('POST', `${base}/categories`, {
    name: 'Mains',
    requiresKitchen: true,
  });
  const { item } = await host.call<{ item: { id: string } }>('POST', `${base}/items`, {
    name: 'Butter chicken',
    price: 380,
    categoryId: category.id,
    isVegetarian: false,
  });
  itemId = item.id;
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.print = () => {};
  });
});

/** Console errors, Svelte warnings and page errors (a provoked 4xx is skipped). */
function watchConsole(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (m) => {
    const text = m.text();
    if (/Failed to load resource: the server responded with a status of 4\d\d/.test(text)) return;
    // Pre-existing, unrelated: the Icon {@html} SSR/client mismatch warning.
    if (text.includes('hydration_html_changed')) return;
    if (m.type() === 'error' || /\[svelte\]/.test(text)) problems.push(`${m.type()}: ${text}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  return problems;
}

/** Sign in through the API and hand the session cookie to the page (no form race). */
async function signedIn(page: Page, email: string) {
  const res = await fetch(`${API_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (!res.ok) throw new Error(`sign-in: ${res.status}`);
  const cookies = res.headers.getSetCookie().map((c) => {
    const [pair] = c.split(';');
    const at = pair!.indexOf('=');
    return { name: pair!.slice(0, at), value: pair!.slice(at + 1), url: BASE_URL };
  });
  await page.context().addCookies(cookies);
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await passConsent(page);
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  await settle(page);
}

/** Half and Full in "Price for each size" (on by default for food); a minus is kept. */
async function enterSizes(page: Page) {
  // Food businesses start in "Price for each size".
  await expect(page.getByRole('switch', { name: 'Price for each size' })).toBeChecked();
  await page.getByRole('button', { name: 'Add size' }).click();
  await page.getByLabel('Sizes 1 name').fill('Half');
  await page.getByRole('button', { name: 'Add size' }).click();
  await page.getByLabel('Sizes 2 name').fill('Full');

  // A minus is kept and called out, never silently dropped.
  await page.getByLabel('Sizes 1 price').fill('-150');
  await expect(page.getByLabel('Sizes 1 price')).toHaveValue('-150');
  await expect(page.getByText("Can't be below 0")).toBeVisible();

  await page.getByLabel('Sizes 1 price').fill('230');
  await page.getByLabel('Sizes 2 price').fill('380');
  // The item's price follows the cheapest size and is set from Sizes.
  await expect(page.getByLabel(/^Price(?! of| for)/)).toHaveValue('230.00');
  await expect(page.getByLabel(/^Price(?! of| for)/)).toBeDisabled();
}

/** The edit sent base 230 with Half +0 / Full +150, and the API kept it. */
async function expectStored(patches: Record<string, unknown>[]) {
  expect(patches).toHaveLength(1);
  expect(patches[0]).toMatchObject({
    price: 230,
    modifiers: {
      sizes: [
        expect.objectContaining({ name: 'Half', price: 0 }),
        expect.objectContaining({ name: 'Full', price: 150 }),
      ],
    },
  });
  const saved = await host.call<{
    item: { price: number; modifiers: { sizes: { name: string; price: number }[] } };
  }>('GET', `/api/v1/business/${host.business.id}/menu/items/${itemId}`);
  expect(saved.item.price).toBe(230);
  expect(saved.item.modifiers.sizes.map((s) => [s.name, s.price])).toEqual([
    ['Half', 0],
    ['Full', 150],
  ]);
}

/** The till: "from ₹230" on the tile, and a Half line at ₹230. */
async function sellHalf(page: Page) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, `${host.business.base}/pos`);
  await expect(page.getByRole('searchbox', { name: 'Search the menu' })).toBeVisible({
    timeout: 30_000,
  });
  const tile = page
    .locator('[data-tile-button]')
    .filter({ hasText: 'Butter chicken' })
    .filter({ visible: true })
    .first();
  await expect(tile).toBeVisible({ timeout: 60_000 });
  await expect(tile).toContainText('from');
  await expect(tile).toContainText('₹230');
  await tile.click();
  // Sizes only: the tile opens its inline chooser, Half picked first (the base).
  const chooser = page.getByRole('group', { name: 'Butter chicken: choose and add' });
  await expect(chooser.getByRole('radio', { name: 'Half' })).toBeChecked();
  await expect(chooser).toContainText('₹230.00 each');
  await chooser.getByRole('radio', { name: 'Full' }).click();
  await expect(chooser).toContainText('₹380.00 each');
  await chooser.getByRole('radio', { name: 'Half' }).click();
  await chooser.getByRole('button', { name: 'Add · ₹230.00' }).click();
  const line = page
    .getByRole('complementary', { name: 'Order' })
    .getByRole('listitem')
    .filter({ hasText: 'Butter chicken' });
  await expect(line).toContainText('Half');
  await expect(line).toContainText('₹230');
  await expect(line).not.toContainText('₹530');
}

test('Half 230 / Full 380: stored as base + extras, tile "from ₹230", Half line ₹230', async ({
  page,
}) => {
  const problems = watchConsole(page);
  await signedIn(page, host.email);
  await open(page, `${host.business.base}/menu/items/${itemId}/edit`);
  const patches: Record<string, unknown>[] = [];
  page.on('request', (r) => {
    if (r.method() === 'PATCH' && r.url().includes(itemId)) patches.push(r.postDataJSON());
  });

  await page
    .getByRole('button', { name: 'Add size' })
    .waitFor({ timeout: 30_000 })
    .catch(() => {
      throw new Error(`editor did not load: ${problems.join(' | ')}`);
    });
  await enterSizes(page);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForURL(/\/menu\/items\/[^/]+$/);

  await expectStored(patches);

  // Reopening shows the full prices again (round trip).
  await open(page, `${host.business.base}/menu/items/${itemId}/edit`);
  await page.getByRole('button', { name: 'Add size' }).waitFor({ timeout: 30_000 });
  await expect(page.getByLabel('Sizes 1 price')).toHaveValue('230.00');
  await expect(page.getByLabel('Sizes 2 price')).toHaveValue('380.00');

  await sellHalf(page);
  expect(problems).toEqual([]);
});

test('the API refuses sizes with none at the item price (MENU_SIZE_BASE_MISSING)', async () => {
  await expect(
    host.call('PATCH', `/api/v1/business/${host.business.id}/menu/items/${itemId}`, {
      modifiers: {
        sizes: [
          { name: 'Half', price: 150, sortOrder: 0 },
          { name: 'Full', price: 20, sortOrder: 1 },
        ],
      },
    }),
  ).rejects.toThrow(/MENU_SIZE_BASE_MISSING|One size must cost the item's price/);
});
