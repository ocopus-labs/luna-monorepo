import { expect, test, type BrowserContext, type Download, type Page } from '@playwright/test';
import { apiSession } from './catalog-fixtures';
import { inventoryFixture, member, type InventoryFixture } from './inventory-fixtures';
import {
  createPo,
  getPo,
  poBase,
  receive,
  seedPrepRecipe,
  seedPurchasing,
} from './inventory-purchasing-fixtures';
import { API_URL, expectNoA11yViolations, passConsent, settle, signIn } from './support';
import { proPlan } from './team-fixtures';

/**
 * Inventory phase C (inventory-brief §5.7–5.8, §9.3 C and E, §11.3):
 * suppliers, purchase orders received against the tolerance band, prep
 * batches with a yield note, and the CSV export. API checks first (they pin
 * the money path), then the screens.
 */
test.describe.configure({ mode: 'serial', timeout: 240_000 });

let f: InventoryFixture;
let seeded: Awaited<ReturnType<typeof seedPurchasing>>;
let staff: { email: string };
let acct: { email: string };
let mgr: { email: string };
const biz = () => f.host.business.id;
const lineOf = (po: { lines: { inventoryItemId: string; id: string }[] }, itemId: string) =>
  po.lines.find((l) => l.inventoryItemId === itemId)!;
const stockOf = async (id: string) =>
  (
    await f.host.call<{ item: { stockBase: string; avgCostBase?: string } }>(
      'GET',
      `/api/v1/business/${biz()}/inventory/${id}`,
    )
  ).item;

test.beforeAll(async () => {
  test.setTimeout(400_000);
  f = await inventoryFixture('e2e-po', 'QA Purchasing Cafe');
  await proPlan(f.host);
  staff = await member(f.host, 'e2e-po-staff', 'staff');
  acct = await member(f.host, 'e2e-po-acct', 'accountant');
  mgr = await member(f.host, 'e2e-po-mgr', 'manager');
  seeded = await seedPurchasing(f.host, f.stock);
  await seedPrepRecipe(f.host, f.stock);
});

test('API: 9.85 kg of 10 kg is within tolerance and closes the line (§9.3 C)', async () => {
  const before = await stockOf(f.stock.paneer);
  const line = lineOf(seeded.sent, f.stock.paneer);
  const { purchaseOrder, receipt } = await receive(f.host.call, biz(), seeded.sent.id, [
    { purchaseOrderItemId: line.id, receivedQuantity: 9.85 },
  ]);
  const after = await stockOf(f.stock.paneer);
  expect(Number(after.stockBase) - Number(before.stockBase)).toBeCloseTo(9850, 3);
  expect(receipt?.lines[0]).toMatchObject({
    verdict: 'within',
    variancePct: '-1.50',
    value: '3743.00',
  });
  const l = lineOf(purchaseOrder, f.stock.paneer) as unknown as { closed: boolean };
  expect(l.closed).toBe(true);
  expect(purchaseOrder.status).toBe('partially_received');
});

test('API: short stays open, then closes short with a reason; STAFF can receive but not close short', async () => {
  const staffCall = await apiSession(staff.email);
  const line = lineOf(seeded.sent, f.stock.mozzarella);
  const first = await receive(staffCall, biz(), seeded.sent.id, [
    { purchaseOrderItemId: line.id, receivedQuantity: 4 },
  ]);
  expect(first.receipt?.lines[0]?.verdict).toBe('short_open');
  // STAFF see no prices (D19).
  expect(first.purchaseOrder.totalAmount).toBeNull();
  await expect(
    receive(staffCall, biz(), seeded.sent.id, [
      {
        purchaseOrderItemId: line.id,
        receivedQuantity: 0,
        closeShort: true,
        reasonCode: 'supplier_short',
      },
    ]),
  ).rejects.toThrow(/403|STOCK_ACTION_NOT_ALLOWED|manager/i);
  await expect(
    receive(f.host.call, biz(), seeded.sent.id, [
      { purchaseOrderItemId: line.id, receivedQuantity: 0, closeShort: true },
    ]),
  ).rejects.toThrow(/RECEIVE_REASON_REQUIRED|closed short/i);
  const closed = await receive(f.host.call, biz(), seeded.sent.id, [
    {
      purchaseOrderItemId: line.id,
      receivedQuantity: 0,
      closeShort: true,
      reasonCode: 'supplier_short',
    },
  ]);
  const l = lineOf(closed.purchaseOrder, f.stock.mozzarella) as unknown as {
    closedShort: boolean;
    closeReason: string;
  };
  expect(l).toMatchObject({ closedShort: true, closeReason: 'supplier_short' });
});

test('API: +11.7 % is refused; +4.2 % needs a reason; then the PO is received', async () => {
  const line = lineOf(seeded.sent, f.stock.milk);
  await expect(
    receive(f.host.call, biz(), seeded.sent.id, [
      { purchaseOrderItemId: line.id, receivedQuantity: 13.4 },
    ]),
  ).rejects.toThrow(/RECEIVE_OVER_TOLERANCE|Raise the PO quantity/i);
  await expect(
    receive(f.host.call, biz(), seeded.sent.id, [
      { purchaseOrderItemId: line.id, receivedQuantity: 12.5 },
    ]),
  ).rejects.toThrow(/RECEIVE_REASON_REQUIRED|more .* arrived/i);
  const ok = await receive(f.host.call, biz(), seeded.sent.id, [
    { purchaseOrderItemId: line.id, receivedQuantity: 12.5, reasonCode: 'pack_size' },
  ]);
  expect(ok.receipt?.lines[0]).toMatchObject({ verdict: 'over', variancePct: '4.17' });
  expect(ok.purchaseOrder.status).toBe('received');
  // A received PO takes no more.
  await expect(
    receive(f.host.call, biz(), seeded.sent.id, [
      { purchaseOrderItemId: line.id, receivedQuantity: 1 },
    ]),
  ).rejects.toThrow(/PO_NOT_RECEIVABLE|Nothing more/i);
});

test('API: a retried receive with its key adds nothing twice', async () => {
  const po = await createPo(f.host.call, biz(), {
    supplierId: seeded.farms.id,
    status: 'sent',
    items: [{ inventoryItemId: f.stock.paneer, quantity: 2, unit: 'kg', unitPrice: 380 }],
  });
  const before = await stockOf(f.stock.paneer);
  const body = {
    items: [{ purchaseOrderItemId: po.lines[0]!.id, receivedQuantity: 1 }],
    idempotencyKey: crypto.randomUUID(),
  };
  await f.host.call('POST', `${poBase(biz())}/${po.id}/receive`, body);
  const again = await f.host.call<{ idempotentReplay?: boolean }>(
    'POST',
    `${poBase(biz())}/${po.id}/receive`,
    body,
  );
  expect(again.idempotentReplay).toBe(true);
  const after = await stockOf(f.stock.paneer);
  expect(Number(after.stockBase) - Number(before.stockBase)).toBeCloseTo(1000, 3);
  expect((await getPo(f.host.call, biz(), po.id)).receipts).toHaveLength(1);
});

test('API: per-business PO numbers, send needs a supplier, a supplier on a PO can only be archived', async () => {
  expect(seeded.sent.orderNumber).toMatch(/^PO-\d{4}$/);
  expect(seeded.draft.number).toBe(seeded.sent.number + 1);
  const bare = await createPo(f.host.call, biz(), {
    items: [{ inventoryItemId: f.stock.onion, quantity: 5, unit: 'kg' }],
  });
  await expect(f.host.call('PATCH', `${poBase(biz())}/${bare.id}/send`, {})).rejects.toThrow(
    /PO_SUPPLIER_REQUIRED|supplier/i,
  );
  const sent = await f.host.call<{ purchaseOrder: { status: string } }>(
    'PATCH',
    `${poBase(biz())}/${bare.id}/send`,
    { supplierId: seeded.mill.id },
  );
  expect(sent.purchaseOrder.status).toBe('sent');
  await expect(
    f.host.call('DELETE', `/api/v1/business/${biz()}/suppliers/${seeded.farms.id}`),
  ).rejects.toThrow(/SUPPLIER_HAS_PURCHASE_ORDERS|Archive/i);
  await expect(
    f.host.call('POST', `/api/v1/business/${biz()}/suppliers`, { name: '  fresh   FARMS dairy ' }),
  ).rejects.toThrow(/SUPPLIER_NAME_TAKEN|already exists/i);
});

test('API: a prep batch 6 % short needs a note, then costs the real yield (§9.3 E)', async () => {
  const path = `/api/v1/business/${biz()}/inventory/${f.stock.gravy}/produce`;
  await expect(
    f.host.call('POST', path, { batches: 1, actualYield: 4.7, actualYieldUnit: 'l' }),
  ).rejects.toThrow(/PRODUCTION_NOTE_REQUIRED|note/i);
  const before = await stockOf(f.stock.gravy);
  const r = await f.host.call<{
    batch: { yieldVariancePct: string; outsideTolerance: boolean; ingredientsValue?: string };
  }>('POST', path, {
    batches: 1,
    actualYield: 4.7,
    actualYieldUnit: 'l',
    note: 'Reduced longer',
    idempotencyKey: crypto.randomUUID(),
  });
  expect(r.batch).toMatchObject({ yieldVariancePct: '-6.00', outsideTolerance: true });
  const after = await stockOf(f.stock.gravy);
  expect(Number(after.stockBase) - Number(before.stockBase)).toBeCloseTo(4700, 3);
});

test('API: export is for managers and the accountant, with display-unit columns', async () => {
  const acctCall = await fetch(`${API_URL}/api/v1/business/${biz()}/inventory/export`, {
    headers: { cookie: await cookieOf(acct.email) },
  });
  expect(acctCall.status).toBe(200);
  const csv = await acctCall.text();
  expect(csv.split('\n')[0]).toContain('On hand (display unit)');
  expect(csv).toContain('Paneer');
  const staffCall = await fetch(`${API_URL}/api/v1/business/${biz()}/inventory/export`, {
    headers: { cookie: await cookieOf(staff.email) },
  });
  expect(staffCall.status).toBe(403);
});

/** A session cookie for raw fetches (CSV is not JSON). */
async function cookieOf(email: string): Promise<string> {
  let res: Response;
  // Better Auth limits sign-ins per IP; wait the window out like apiSession.
  for (let attempt = 0; ; attempt++) {
    res = await fetch(`${API_URL}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:5173' },
      body: JSON.stringify({ email, password: 'qa-e2e-pass-2026' }),
    });
    if (res.status !== 429 || attempt >= 6) break;
    await new Promise((r) => setTimeout(r, 10_000));
  }
  if (!res.ok) throw new Error(`sign-in: ${res.status}`);
  return (res.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
}

// ── Screens ─────────────────────────────────────────────────────────────

const inv = () => `${f.host.business.base}/inventory`;

/** Signed-in sessions, one sign-in per user (Better Auth rate-limits sign-ins per IP). */
const sessions = new Map<string, Awaited<ReturnType<BrowserContext['storageState']>>>();

async function login(page: Page, email: string) {
  const saved = sessions.get(email);
  if (saved) {
    await page.context().addCookies(saved.cookies);
    return;
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await signIn(page, email);
      break;
    } catch (error) {
      if (attempt >= 8) throw error;
      await page.waitForTimeout(20_000);
    }
  }
  await passConsent(page);
  sessions.set(email, await page.context().storageState());
}

async function pickCombo(page: Page, placeholder: string, text: string, option: RegExp) {
  // Bits' combobox opens on typing, not on a programmatic fill.
  await page.getByPlaceholder(placeholder).click();
  await page.keyboard.type(text, { delay: 40 });
  await page.getByRole('option', { name: option }).first().click();
}

/** A sent PO for one line, made through the API. */
async function sentPo(itemId: string, quantity: number, unit: string, unitPrice: number) {
  return createPo(f.host.call, biz(), {
    supplierId: seeded.farms.id,
    status: 'sent',
    items: [{ inventoryItemId: itemId, quantity, unit, unitPrice }],
  });
}

async function openReceive(page: Page, poId: string) {
  await page.goto(`${inv()}/purchase-orders/${poId}`);
  await settle(page);
  const sheet = page.getByRole('dialog', { name: /^Receive PO-/ });
  await expect(async () => {
    await page.getByRole('button', { name: 'Receive delivery' }).first().click();
    await expect(sheet).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  return sheet;
}

test('UI: a manager adds a supplier (GSTIN checked), then raises and sends a PO', async ({
  page,
}) => {
  await login(page, mgr.email);
  await page.goto(`${inv()}/suppliers`);
  await settle(page);
  const d = page.getByRole('dialog', { name: 'New supplier' });
  // A click before hydration does nothing; try until the dialog opens.
  await expect(async () => {
    await page.getByRole('button', { name: 'Add supplier' }).first().click();
    await expect(d).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await d.getByLabel('Name').fill('Green Valley Vegetables');
  await d.getByLabel('GSTIN').fill('27aapfu0939f1z');
  await d.getByRole('button', { name: 'Add supplier' }).click();
  await expect(d.getByText('Enter a valid 15-character GSTIN.')).toBeVisible();
  await d.getByLabel('GSTIN').fill('27AAPFU0939F1ZV');
  await d.getByRole('button', { name: 'Add supplier' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByText('Green Valley Vegetables').first()).toBeVisible();

  await page.goto(`${inv()}/purchase-orders/new`);
  await settle(page);
  await pickCombo(page, 'Search suppliers', 'Green', /Green Valley Vegetables/);
  await pickCombo(page, 'Search stock items to add', 'Onion', /Onion/);
  await page.getByLabel('Quantity of Onion').fill('20');
  await page.getByRole('button', { name: /Save & send/ }).click();
  const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog')).first();
  await confirm.waitFor();
  await confirm.getByRole('button', { name: 'Save & send' }).click();
  await expect(page).toHaveURL(/\/purchase-orders\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1, name: /^PO-\d{4}$/ })).toBeVisible();
  await expect(page.getByText('Sent', { exact: true }).first()).toBeVisible();
  await expectNoA11yViolations(page);
});

test('UI: receive 9.85 of 10 kg: within tolerance, the line closes', async ({ page }) => {
  const po = await sentPo(f.stock.paneer, 10, 'kg', 380);
  await login(page, mgr.email);
  const sheet = await openReceive(page, po.id);
  await sheet.getByLabel('Arrived (kg)').fill('9.85');
  await expect(sheet.getByText(/within tolerance · line will close/)).toBeVisible();
  await expect(sheet.getByText('−1.5 %')).toBeVisible();
  await expectNoA11yViolations(page);
  await sheet.getByRole('button', { name: 'Receive', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText(/received in full/).first()).toBeVisible();
  expect((await getPo(f.host.call, biz(), po.id)).status).toBe('received');
});

test('UI: 9.7 kg is short (keep open or close short); 11.2 kg is refused', async ({ page }) => {
  const po = await sentPo(f.stock.paneer, 10, 'kg', 380);
  await login(page, mgr.email);
  const sheet = await openReceive(page, po.id);
  const qty = sheet.getByLabel('Arrived (kg)');
  await qty.fill('9.7');
  await expect(sheet.getByText('−3.0 % short')).toBeVisible();
  await expect(sheet.getByRole('radio', { name: 'Keep open for the rest' })).toBeChecked();
  await sheet.getByRole('radio', { name: 'Close short' }).click();
  await expect(sheet.getByRole('button', { name: /^Reason/ })).toBeVisible();
  await qty.fill('11.2');
  await expect(sheet.getByText(/Raise the PO quantity first/)).toBeVisible();
  await sheet.getByRole('button', { name: 'Receive', exact: true }).click();
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Receive', exact: true })).toBeDisabled();
  expect((await getPo(f.host.call, biz(), po.id)).receipts).toHaveLength(0);
});

test('UI: STAFF see no prices on a PO and can not close a line short', async ({ page }) => {
  const po = await sentPo(f.stock.mozzarella, 5, 'kg', 520);
  await login(page, staff.email);
  await page.goto(`${inv()}/purchase-orders/${po.id}`);
  await settle(page);
  await expect(page.getByRole('heading', { level: 1, name: po.orderNumber })).toBeVisible();
  await expect(page.getByText('₹520')).toHaveCount(0);
  await expect(page.getByRole('columnheader', { name: /Price/ })).toHaveCount(0);
  const sheet = await openReceive(page, po.id);
  await sheet.getByLabel('Arrived (kg)').fill('4');
  await expect(sheet.getByText(/short/).first()).toBeVisible();
  await expect(sheet.getByRole('radio', { name: 'Close short' })).toHaveCount(0);
  await expect(sheet.getByText('A manager can close it short.')).toBeVisible();
  await expect(sheet.getByLabel(/^Price per/)).toHaveCount(0);
});

test('UI: a prep batch 6 % short asks for a note, then is made', async ({ page }) => {
  await login(page, mgr.email);
  await page.goto(`${inv()}/prep`);
  await settle(page);
  const d = page.getByRole('dialog', { name: 'Produce Makhani gravy' });
  await expect(async () => {
    // UI-4b: Produce is in the row's menu.
    await page.getByRole('button', { name: 'Actions for Makhani gravy' }).click();
    await page.getByRole('menuitem', { name: 'Produce' }).click();
    await expect(d).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await d.getByText('Takes from stock').waitFor();
  await d.getByLabel('Actual yield').fill('4.7');
  await expect(d.getByText(/Outside ±5 %/)).toBeVisible();
  await d.getByRole('button', { name: 'Produce' }).click();
  await expect(d).toBeVisible();
  await d.getByLabel(/^Note/).fill('Reduced longer');
  await d.getByRole('button', { name: 'Produce' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByText(/Made 4\.7 L Makhani gravy/)).toBeVisible();
});

test('UI: the accountant exports stock as CSV', async ({ page }) => {
  await login(page, acct.email);
  await page.goto(inv());
  await settle(page);
  // A click before hydration does nothing; click until the file comes.
  let file: Download | null = null;
  for (let i = 0; i < 10 && !file; i++) {
    const next = page.waitForEvent('download', { timeout: 3_000 }).catch(() => null);
    await page.getByRole('button', { name: 'Export' }).first().click();
    file = await next;
  }
  if (!file) throw new Error('no download');
  expect(file.suggestedFilename()).toMatch(/^inventory-\d{4}-\d{2}-\d{2}\.csv$/);
});
