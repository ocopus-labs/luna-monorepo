import { expect, test } from '@playwright/test';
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
import { API_URL } from './support';
import { proPlan } from './team-fixtures';

/**
 * Inventory phase C (inventory-brief §5.7–5.8, §9.3 C and E, §11.3):
 * suppliers, purchase orders received against the tolerance band, prep
 * batches with a yield note, and the CSV export. API checks first (they pin
 * the money path), then the screens.
 */
test.describe.configure({ mode: 'serial' });

let f: InventoryFixture;
let seeded: Awaited<ReturnType<typeof seedPurchasing>>;
let staff: { email: string };
let acct: { email: string };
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
  expect(receipt?.lines[0]).toMatchObject({ verdict: 'within', variancePct: '-1.50', value: '3743.00' });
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
      { purchaseOrderItemId: line.id, receivedQuantity: 0, closeShort: true, reasonCode: 'supplier_short' },
    ]),
  ).rejects.toThrow(/403|STOCK_ACTION_NOT_ALLOWED|manager/i);
  await expect(
    receive(f.host.call, biz(), seeded.sent.id, [
      { purchaseOrderItemId: line.id, receivedQuantity: 0, closeShort: true },
    ]),
  ).rejects.toThrow(/RECEIVE_REASON_REQUIRED|closed short/i);
  const closed = await receive(f.host.call, biz(), seeded.sent.id, [
    { purchaseOrderItemId: line.id, receivedQuantity: 0, closeShort: true, reasonCode: 'supplier_short' },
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
  await expect(
    f.host.call('PATCH', `${poBase(biz())}/${bare.id}/send`, {}),
  ).rejects.toThrow(/PO_SUPPLIER_REQUIRED|supplier/i);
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
  const res = await fetch(`${API_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://localhost:5173' },
    body: JSON.stringify({ email, password: 'qa-e2e-pass-2026' }),
  });
  return (res.headers.getSetCookie?.() ?? [])
    .map((c) => c.split(';')[0])
    .join('; ');
}
