import { expect, test, type Page } from '@playwright/test';
import { apiSession, owner } from './catalog-fixtures';
import { inventoryFixture, member, sellOnPos, type InventoryFixture } from './inventory-fixtures';
import {
  enterLines,
  getCount,
  logWaste,
  postCount,
  startCount,
} from './inventory-variance-fixtures';
import { allItems, orderStatus, orderTotal, payCash } from './orders-fixtures';
import { PASSWORD, expectNoA11yViolations, passConsent, settle } from './support';
import { proPlan } from './team-fixtures';

/**
 * Inventory phase B (inventory-brief §5.4–5.6, §9, §11.3): counts with the
 * tolerance band, blind STAFF entry, manager review and post, the variance
 * report, the wastage log, Settings → Inventory and refund restock.
 */
test.describe.configure({ mode: 'serial' });

let f: InventoryFixture;
let mgr: { email: string };
let staff: { email: string };
let acct: { email: string };
const biz = () => f.host.business.id;

test.beforeAll(async () => {
  test.setTimeout(400_000);
  f = await inventoryFixture('e2e-var', 'QA Variance Cafe');
  await proPlan(f.host);
  mgr = await member(f.host, 'e2e-var-mgr', 'manager');
  staff = await member(f.host, 'e2e-var-staff', 'staff');
  acct = await member(f.host, 'e2e-var-acct', 'accountant');
});

test('API: a blind STAFF count, a within line absorbed, an outside line needs a reason', async () => {
  const staffCall = await apiSession(staff.email);
  // Sell 10 Paneer Tikka (1,200 g), then count 3,550 g of the 3,580 g left.
  await sellOnPos(f.host, [
    { menuItemId: f.menu.tikka, name: 'Paneer Tikka', quantity: 10, basePrice: 299 },
  ]);
  await logWaste(f.host.call, biz(), f.stock.onion, 200, 'g');
  const count = await startCount(f.host.call, biz(), {
    type: 'spot',
    scope: { itemIds: [f.stock.paneer, f.stock.coke, f.stock.onion] },
  });
  expect(count.blind).toBe(true);
  expect(count.lines).toHaveLength(3);

  // STAFF see no expected and no cost on a blind count (D13, D19).
  const blind = await getCount(staffCall, biz(), count.id);
  expect(blind.canSeeExpected).toBe(false);
  expect(blind.lines[0]!.expectedBase).toBeUndefined();
  expect(blind.lines[0]!.unitCostBase).toBeUndefined();

  const saved = await enterLines(staffCall, biz(), count.id, [
    { inventoryItemId: f.stock.paneer, entry: [{ unit: 'kg', qty: 3.55 }] },
    {
      inventoryItemId: f.stock.coke,
      entry: [
        { unit: 'Case', qty: 1 },
        { unit: 'piece', qty: 22 },
      ],
    },
  ]);
  expect(saved.countedCount).toBe(2);
  expect(saved.lines.find((l) => l.inventoryItemId === f.stock.coke)?.countedBase).toBe('46.000');
  expect(saved.lines[0]!.expectedBase).toBeUndefined();

  const mgrCall = await apiSession(mgr.email);
  const review = await getCount(mgrCall, biz(), count.id);
  const paneer = review.lines.find((l) => l.inventoryItemId === f.stock.paneer)!;
  // 4,780 − 1,200 = 3,580 expected; −30 g against a 50 g band: within.
  expect(paneer.expectedBase).toBe('3580.000');
  expect(paneer.varianceBase).toBe('-30.000');
  expect(paneer.bandBase).toBe('50.000');
  expect(paneer.withinTolerance).toBe(true);
  const coke = review.lines.find((l) => l.inventoryItemId === f.stock.coke)!;
  // 48 cans expected, 46 counted: −2 pc, band 0, outside, −₹56.00.
  expect(coke.varianceBase).toBe('-2.000');
  expect(coke.withinTolerance).toBe(false);
  expect(coke.varianceValue).toBe('-56.00');
  // The manager didn't enter it: they may post.
  expect(review.canPost).toBe(true);

  // No reason on the outside line → 422, nothing posted.
  await expect(postCount(mgrCall, biz(), count.id)).rejects.toThrow(/COUNT_LINE_REASON_REQUIRED/);
  const key = `post-${Date.now()}`;
  const posted = await postCount(
    mgrCall,
    biz(),
    count.id,
    [{ inventoryItemId: f.stock.coke, reasonCode: 'not_logged_waste' }],
    key,
  );
  expect(posted.status).toBe('posted');
  expect(posted.outsideCount).toBe(1);
  expect(posted.varianceValue).toBe('-67.40');
  // The onion wasn't counted: left out, never zero (D20).
  const onion = posted.lines.find((l) => l.inventoryItemId === f.stock.onion)!;
  expect(onion.countedBase).toBeNull();
  // A retry with the same key is the same post.
  const again = await mgrCall<{ idempotentReplay?: boolean }>(
    'POST',
    `/api/v1/business/${biz()}/inventory/counts/${count.id}/post`,
    { reasons: [], idempotencyKey: key },
  );
  expect(again.idempotentReplay).toBe(true);

  const item = await f.host.call<{ item: { stockBase: string } }>(
    'GET',
    `/api/v1/business/${biz()}/inventory/${f.stock.paneer}`,
  );
  expect(item.item.stockBase).toBe('3550.000');

  // The accountant reads the variance report; STAFF can't.
  const acctCall = await apiSession(acct.email);
  const today = new Date().toISOString().slice(0, 10);
  const report = await acctCall<{
    figures: { varianceValue: string; theoreticalCost: string; wasteValue: string };
  }>('GET', `/api/v1/business/${biz()}/inventory/variance?from=${today}&to=${today}`);
  expect(report.figures.varianceValue).toBe('-67.40');
  await expect(staffCall('GET', `/api/v1/business/${biz()}/inventory/variance`)).rejects.toThrow(
    /403/,
  );

  // Wastage: STAFF see the log without ₹.
  const waste = await staffCall<{ rows: { value?: string }[]; totalValue?: string }>(
    'GET',
    `/api/v1/business/${biz()}/inventory/wastage`,
  );
  expect(waste.rows.length).toBeGreaterThan(0);
  expect(waste.rows[0]!.value).toBeUndefined();
  expect(waste.totalValue).toBeUndefined();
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

const itemStock = async (id: string) =>
  (
    await f.host.call<{ item: { stockBase: string } }>(
      'GET',
      `/api/v1/business/${biz()}/inventory/${id}`,
    )
  ).item.stockBase;

let uiCount: { id: string; number: number };

test('STAFF: a blind count on a tablet, saved as you go, submitted with lines left uncounted', async ({
  page,
}) => {
  uiCount = await startCount(f.host.call, biz(), {
    type: 'spot',
    scope: { itemIds: [f.stock.coke, f.stock.flour, f.stock.milk] },
  });
  await page.setViewportSize({ width: 768, height: 1024 });
  await login(page, staff.email);
  await page.goto(`${f.host.business.base}/inventory/counts/${uiCount.id}`);
  await settle(page);
  await expect(page.getByRole('heading', { name: `Count ${uiCount.number}` })).toBeVisible();
  await expect(page.getByText(/This is a blind count/)).toBeVisible();
  await expect(page.getByText(/expected \d/i)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Review' })).toHaveCount(0);

  // Coke: 1 case + 21 pc = 45 pc (one short of the 46 the records hold).
  const coke = page.getByRole('listitem').filter({ hasText: 'Coke 300 ml can' });
  await coke.getByRole('textbox').nth(0).fill('21');
  await coke.getByRole('button', { name: /Add a unit/ }).click();
  await coke.getByRole('button', { name: /^Unit for Coke 300 ml can/ }).nth(1).click();
  await page.getByRole('option', { name: 'Case' }).click();
  await coke.getByRole('textbox').nth(1).fill('1');
  await coke.getByRole('textbox').nth(1).blur();
  await expect(coke.getByText('= 45 pc')).toBeVisible();
  await expect(coke.getByText('Saved')).toBeVisible();
  const flour = page.getByRole('listitem').filter({ hasText: 'Flour (maida)' });
  await flour.getByRole('textbox').first().fill('50');
  await flour.getByRole('textbox').first().blur();
  await expect(flour.getByText('Saved')).toBeVisible();
  await expect(page.getByText('2 of 3')).toBeVisible();
  await expectNoA11yViolations(page);

  await page.getByRole('button', { name: 'Submit count' }).click();
  const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog'));
  await expect(confirm.getByText(/1 item not counted/)).toBeVisible();
  await confirm.getByRole('button', { name: 'Submit anyway' }).click();
  await expect(page.getByText(/A manager reviews and posts it/)).toBeVisible();
});

test('MANAGER: review shows the band, an outside line needs a reason, post sets stock to what was counted', async ({
  page,
}) => {
  await login(page, mgr.email);
  await page.goto(`${f.host.business.base}/inventory/counts/${uiCount.id}?step=review`);
  await settle(page);
  await expect(page.getByRole('heading', { name: /Outside tolerance/ })).toBeVisible();
  const coke = page.locator('[data-line]').filter({ hasText: 'Coke 300 ml can' });
  await expect(coke.getByText('Outside tolerance')).toBeVisible();
  await expect(coke).toContainText('−1 pc');
  await expect(coke).toContainText('−₹28.00');
  // Uncounted milk is left out, never zero.
  await expect(page.getByText(/Left out of the post, not set to zero/)).toContainText('Milk');
  await expectNoA11yViolations(page);

  await page.getByRole('button', { name: 'Post count' }).click();
  await expect(page.getByText(/still needs? a reason/)).toBeVisible();
  await coke.getByRole('button', { name: /Reason/ }).click();
  await page.getByRole('option', { name: 'Not logged as waste' }).click();
  const before = await itemStock(f.stock.milk);
  await page.getByRole('button', { name: 'Post count' }).click();
  await page.getByRole('button', { name: 'Post count' }).last().click();
  await expect(page.getByText(/posted it/)).toBeVisible();
  expect(await itemStock(f.stock.coke)).toBe('45.000');
  expect(await itemStock(f.stock.flour)).toBe('50000.000');
  expect(await itemStock(f.stock.milk)).toBe(before);
});

test('MANAGER: can’t approve a count where they alone entered every out-of-band line', async ({
  page,
}) => {
  const mgrCall = await apiSession(mgr.email);
  const c = await startCount(f.host.call, biz(), {
    type: 'spot',
    scope: { itemIds: [f.stock.coke] },
  });
  await enterLines(mgrCall, biz(), c.id, [
    { inventoryItemId: f.stock.coke, entry: [{ unit: 'piece', qty: 40 }] },
  ]);
  await login(page, mgr.email);
  await page.goto(`${f.host.business.base}/inventory/counts/${c.id}?step=review`);
  await settle(page);
  await expect(page.getByRole('button', { name: 'Post count' })).toBeDisabled();
  await expect(page.getByText('so another manager or the owner posts this one')).toBeVisible();
  // The owner may.
  const posted = await postCount(f.host.call, biz(), c.id, [
    { inventoryItemId: f.stock.coke, reasonCode: 'theft_suspected' },
  ]);
  expect(posted.status).toBe('posted');
});

test('ACCOUNTANT reads the variance report; the counts list has no Start count', async ({
  page,
}) => {
  await login(page, acct.email);
  await page.goto(`${f.host.business.base}/inventory/variance`);
  await settle(page);
  await expect(page.getByText('Theoretical cost').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'By category' })).toBeVisible();
  // UI-4b: a summary figure; the list section shows only when some sales lack a recipe.
  await expect(page.getByText('Sales without a recipe').first()).toBeVisible();
  await expectNoA11yViolations(page);
  await page.goto(`${f.host.business.base}/inventory/counts`);
  await settle(page);
  await expect(page.getByRole('table', { name: 'Stock counts' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start count' })).toHaveCount(0);
});

test('STAFF logs waste from the wastage log and sees no ₹', async ({ page }) => {
  await login(page, staff.email);
  await page.goto(`${f.host.business.base}/inventory/wastage`);
  await settle(page);
  const pick = page.getByRole('dialog', { name: 'Log waste' });
  await expect(async () => {
    await page.getByRole('button', { name: 'Log waste' }).first().click();
    await expect(pick).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 20_000 });
  await pick.getByRole('button', { name: 'Show options' }).click();
  await page.getByRole('option', { name: /Mozzarella/ }).click();
  await pick.getByRole('button', { name: 'Next' }).click();
  const d = page.getByRole('dialog', { name: 'Log waste' });
  await d.getByRole('textbox', { name: /^Thrown away/ }).fill('0.05');
  await d.getByRole('button', { name: /^Reason/ }).click();
  await page.getByRole('option', { name: 'Burnt / remade' }).click();
  await d.getByRole('button', { name: 'Log waste' }).click();
  await expect(page.getByRole('table', { name: /Waste logged/ })).toContainText('Mozzarella');
  await expect(page.getByRole('columnheader', { name: '₹' })).toHaveCount(0);
  await expectNoA11yViolations(page);
});

test('OWNER: Settings → Inventory saves a tolerance band', async ({ page }) => {
  await login(page, f.host.email);
  await page.goto(`${f.host.business.base}/settings/inventory`);
  await settle(page);
  await page.getByRole('textbox', { name: 'Dairy: % of usage' }).fill('2.5');
  await page.getByRole('button', { name: /^Save/ }).click();
  await expect
    .poll(async () => {
      const s = await f.host.call<{ tolerances: Record<string, { pct: number } | undefined> }>(
        'GET',
        `/api/v1/business/${biz()}/inventory/settings`,
      );
      return s.tolerances.dairy?.pct ?? null;
    })
    .toBe(2.5);
  const s = await f.host.call<{ tolerances: Record<string, unknown> }>(
    'GET',
    `/api/v1/business/${biz()}/inventory/settings`,
  );
  expect(s.tolerances.meat).toBeUndefined();
});

test('OWNER: a refund puts cans back with Return to stock (ticked for retail)', async ({
  page,
}) => {
  const order = await sellOnPos(f.host, [
    { menuItemId: f.menu.cokeItem, name: 'Coke (can)', quantity: 3, basePrice: 60 },
  ]);
  await allItems(f.host, order as never, 'ready');
  await payCash(f.host, order.id, await orderTotal(f.host, order.id));
  await orderStatus(f.host, order.id, 'completed');
  const before = Number(await itemStock(f.stock.coke));

  await login(page, f.host.email);
  await page.goto(`${f.host.business.base}/orders/${order.id}`);
  await settle(page);
  await page.getByText('Paid in full').waitFor();
  await page.getByRole('button', { name: /^More for the Cash payment/ }).click();
  await page.getByRole('menuitem', { name: 'Refund' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Return to stock')).toBeVisible();
  await expect(dialog.getByRole('checkbox').first()).toBeChecked();
  await dialog.getByRole('button', { name: 'Review refund' }).click();
  await expect(dialog.getByText('3 × Coke (can)')).toBeVisible();
  await dialog.getByRole('button', { name: /^Refund ₹/ }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => Number(await itemStock(f.stock.coke))).toBe(before + 3);
});

test('feature off: Counts reads “Inventory is turned off”', async ({ page }) => {
  const off = await owner('e2e-var-off', 'QA No Stock');
  await login(page, off.email);
  await page.goto(`${off.business.base}/inventory/counts`);
  await settle(page);
  await expect(page.getByText(/Inventory is turned off|isn’t on|turned off/).first()).toBeVisible();
});
