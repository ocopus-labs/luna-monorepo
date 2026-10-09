import { expect, test } from '@playwright/test';
import { apiSession } from './catalog-fixtures';
import { inventoryFixture, member, sellOnPos, type InventoryFixture } from './inventory-fixtures';
import {
  enterLines,
  getCount,
  logWaste,
  postCount,
  startCount,
} from './inventory-variance-fixtures';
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
