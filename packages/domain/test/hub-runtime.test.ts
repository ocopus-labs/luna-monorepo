import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  HUB_HELD_CODE,
  applyCommand,
  createHubRuntime,
  hubApply,
  hubInvolvedOrders,
  hubOrderDto,
  isHubHeldAnswer,
  localOrderFromHub,
  offlineFieldsOf,
  reducerContextFrom,
  type OfflineCommand,
  type OfflineCommandKind,
  type OfflineOrdersState,
  type ReducerContext,
} from '../src';
// @ts-expect-error -- a plain .mjs build script without types
import { OUT, bundleHubRuntime } from '../scripts/build-hub-runtime.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(here, 'fixtures/hub-runtime-parity.json');

const MENU = {
  revision: 7,
  items: [
    { id: 'm-tea', name: 'Tea', price: 20, categoryId: 'c-hot', foodCost: 4, ingredients: ['leaf'] },
    { id: 'm-dosa', name: 'Dosa', price: 120, categoryId: 'c-food' },
    { id: 'm-water', name: 'Water', price: 15, requiresKitchen: false },
    {
      id: 'm-coffee',
      name: 'Coffee',
      price: 40,
      categoryId: 'c-hot',
      modifiers: { sizes: [{ id: 's-l', name: 'Large', price: 10 }] },
      commissionType: 'percentage',
      commissionValue: 5,
    },
  ],
  categories: [
    { id: 'c-hot', requiresKitchen: true },
    { id: 'c-food', requiresKitchen: true },
  ],
};
const KIT = { tax: { mode: 'flat' }, regimeDefaultRate: 5, flatRate: 5, serviceChargeRate: 10 };
const ctx = reducerContextFrom(MENU, KIT) as ReducerContext;

const id = (prefix: string, n: number) => `0192f3a1-7c00-7abc-8def-${prefix}${String(n).padStart(10, '0')}`;
const ORDER_A = id('a0', 1);
const ORDER_B = id('b0', 1);

let seq = 0;
function cmd(
  kind: OfflineCommandKind,
  payload: Record<string, unknown>,
  device = 'till-a',
): OfflineCommand {
  seq += 1;
  return {
    v: 1,
    id: id('c0', seq),
    businessId: 'biz-0001',
    deviceId: device,
    seq,
    prevHash: '',
    actorUserId: 'u-1',
    capturedAt: `2026-10-17T10:00:${String(seq).padStart(2, '0')}.000Z`,
    clock: { skewMs: 0, highWater: '2026-10-17T10:00:00.000Z' },
    grantId: 'g-1',
    menuRevision: 7,
    kind,
    dependsOn: [],
    payload,
    sig: 'x',
  };
}

/** A drill slice: two tills, rounds, a void twice, KDS bumps, a transfer, a merge. */
function scenario(): OfflineCommand[] {
  seq = 0;
  return [
    cmd('order.create', {
      orderType: 'dine_in',
      tableId: 't-1',
      tableNumber: '1',
      items: [
        { menuItemId: 'm-tea', name: 'Tea', quantity: 2, basePrice: 20 },
        { menuItemId: 'm-coffee', name: 'Coffee', quantity: 1, basePrice: 40, modifiers: { size: { id: 's-l' } } },
      ],
      offline: { orderId: ORDER_A, lineIds: [id('d0', 1), id('d0', 2)], localRef: 'A-0001', callLabel: 'H1' },
    }),
    cmd(
      'order.create',
      {
        orderType: 'dine_in',
        tableId: 't-2',
        tableNumber: '2',
        items: [{ menuItemId: 'm-dosa', name: 'Dosa', quantity: 1, basePrice: 120 }],
        offline: { orderId: ORDER_B, lineIds: [id('d0', 3)], localRef: 'B-0001', callLabel: 'H2' },
      },
      'till-b',
    ),
    cmd('order.addItems', {
      orderId: ORDER_A,
      items: [{ menuItemId: 'm-water', name: 'Water', quantity: 1, basePrice: 15 }],
      offline: { lineIds: [id('d0', 4)] },
    }),
    // The same void from both tills: the second is a no-op.
    cmd('order.voidItem', { orderId: ORDER_A, itemId: id('d0', 2), reason: 'customer_changed_mind' }),
    cmd('order.voidItem', { orderId: ORDER_A, itemId: id('d0', 2), reason: 'customer_changed_mind' }, 'till-b'),
    cmd('kds.itemStatus', { orderId: ORDER_A, itemIds: [id('d0', 1)], status: 'preparing' }, 'kds-1'),
    cmd('kds.itemStatus', { orderId: ORDER_A, itemIds: [id('d0', 1)], status: 'ready' }, 'kds-1'),
    cmd(
      'order.transfer',
      { orderId: ORDER_B, targetTableId: 't-3', targetTableNumber: '3', offline: { hub: 'hub-device-1' } },
      'till-b',
    ),
    cmd('order.merge', { orderId: ORDER_A, sourceOrderId: ORDER_B, offline: { hub: 'hub-device-1' } }),
    cmd('order.discount', { orderId: ORDER_A, type: 'percentage', value: 10 }),
    cmd('payment.record', { orderId: ORDER_A, amount: 50, method: 'cash', offline: { paymentId: id('e0', 1) } }),
  ];
}

/** Run the scenario like the hub does: one replica of DTOs, involved orders in, changed out. */
function runLikeTheHub(
  apply: (orders: Record<string, unknown>, c: OfflineCommand) => { orders: Record<string, unknown> },
): Array<Record<string, unknown>> {
  const replica: Record<string, unknown> = {};
  const steps: Array<Record<string, unknown>> = [];
  for (const c of scenario()) {
    const involved: Record<string, unknown> = {};
    for (const o of hubInvolvedOrders(c)) if (replica[o]) involved[o] = replica[o];
    const out = apply(involved, c);
    Object.assign(replica, out.orders);
    steps.push(out.orders);
  }
  return steps;
}

describe('reducer: transfer and merge under the hub (LAN-02)', () => {
  it('a transfer moves an open order; a merge folds the unpaid source into the target', () => {
    let s: OfflineOrdersState = {};
    for (const c of scenario().slice(0, 9)) s = applyCommand(s, c, ctx);
    const a = s[ORDER_A]!;
    const b = s[ORDER_B]!;
    expect(b.status).toBe('cancelled');
    expect(b.mergedIntoOrderId).toBe(ORDER_A);
    expect(b.tableId).toBe('t-3');
    expect(a.items.map((i) => i.id)).toEqual([id('d0', 1), id('d0', 2), id('d0', 4), id('d0', 3)]);
    expect(a.items.find((i) => i.id === id('d0', 2))!.status).toBe('cancelled');
    expect(a.items.find((i) => i.id === id('d0', 1))!.status).toBe('ready');
    // Tea 40 + water 15 + dosa 120 = 175 (coffee voided), +10 % service.
    expect(a.pricing.subtotal).toBe(175);
  });

  it('a merge of a paid source, a closed order or a missing source is a no-op', () => {
    let s: OfflineOrdersState = {};
    const [ca, cb] = scenario();
    s = applyCommand(applyCommand(s, ca!, ctx), cb!, ctx);
    const pay = cmd('payment.record', { orderId: ORDER_B, amount: 10, method: 'cash', offline: { paymentId: id('e0', 9) } });
    const paid = applyCommand(s, pay, ctx);
    const m = cmd('order.merge', { orderId: ORDER_A, sourceOrderId: ORDER_B });
    const after = applyCommand(paid, m, ctx);
    expect(after[ORDER_B]!.status).toBe('active');
    expect(after[ORDER_A]!.items).toHaveLength(2);
    const missing = cmd('order.merge', { orderId: ORDER_A, sourceOrderId: id('f0', 1) });
    expect(applyCommand(s, missing, ctx)[ORDER_A]!.items).toHaveLength(2);
  });

  it('the hub id is an offline field (validated)', () => {
    expect(offlineFieldsOf({ offline: { hub: 'hub-device-1' } })).toEqual({ hub: 'hub-device-1' });
    expect(offlineFieldsOf({ offline: { hub: 'bad id!' } })).toBeNull();
  });
});

describe('hub runtime', () => {
  it('serialises the tills: arrival order, a second void is a no-op, DTOs round-trip', () => {
    const steps = runLikeTheHub((orders, c) => hubApply(orders, c, ctx));
    // The second void (step 5) changes nothing.
    expect(steps[4]).toEqual({});
    // The merge changes both orders.
    expect(Object.keys(steps[8]!).sort()).toEqual([ORDER_A, ORDER_B].sort());
    const final = localOrderFromHub(steps[10]![ORDER_A])!;
    expect(final.amountPaid).toBe(50);
    expect(final.paymentIds).toEqual([id('e0', 1)]);
    expect(final.localRef).toBe('A-0001');
    expect(final.callLabel).toBe('H1');
    // Applying the payment again (a till re-offering it) changes nothing.
    const again = hubApply({ [ORDER_A]: steps[10]![ORDER_A] }, scenario()[10]!, ctx);
    expect(again.orders).toEqual({});
  });

  it('without a menu the kitchen still gets the order (payload names and prices)', () => {
    const c = scenario()[0]!;
    const out = hubApply({}, c, null);
    expect(out.created).toEqual([ORDER_A]);
    const o = localOrderFromHub(out.orders[ORDER_A])!;
    expect(o.items.map((i) => [i.name, i.quantity, i.status])).toEqual([
      ['Tea', 2, 'pending'],
      ['Coffee', 1, 'pending'],
    ]);
    // An estimate is never "paid".
    expect(o.paymentStatus).toBe('pending');
    // The price is what the till captured (item + options), not a zero.
    const captured = cmd('order.create', {
      orderType: 'takeaway',
      items: [
        { menuItemId: 'm-coffee', name: 'Coffee', quantity: 2, basePrice: 40, modifiers: { size: { id: 's-l' } } },
      ],
      offline: { orderId: id('a0', 8), lineIds: [id('d0', 8)], capturedUnitPrices: [50] },
    });
    const est = localOrderFromHub(hubApply({}, captured, null).orders[id('a0', 8)])!;
    expect(est.items[0]!.totalPrice).toBe(100);
    expect(est.pricing.subtotal).toBe(100);
    expect(est.balanceDue).toBe(100);
    expect(est.paymentStatus).toBe('pending');
    // An item the menu doesn't know also falls back.
    const unknown = cmd('order.create', {
      orderType: 'takeaway',
      items: [{ menuItemId: 'm-new', name: 'Special', quantity: 1, basePrice: 99 }],
      offline: { orderId: id('a0', 9), lineIds: [id('d0', 9)] },
    });
    expect(localOrderFromHub(hubApply({}, unknown, ctx).orders[id('a0', 9)])!.items[0]!.name).toBe('Special');
  });

  it('serves the STAFF menu: no cost, no commission', () => {
    const rt = createHubRuntime();
    const projected = JSON.parse(rt.projectMenu(JSON.stringify(MENU))) as typeof MENU;
    expect(projected.items[0]).not.toHaveProperty('foodCost');
    expect(projected.items[0]).not.toHaveProperty('ingredients');
    expect(projected.items[3]).not.toHaveProperty('commissionValue');
    expect(rt.setContext(JSON.stringify(MENU), JSON.stringify(KIT))).toBe(7);
    expect(rt.setContext('', '')).toBe(-1);
  });

  it('the DTO never carries more than the local order allows', () => {
    const s = applyCommand({}, scenario()[0]!, ctx);
    const dto = hubOrderDto(s[ORDER_A]!);
    expect(dto).not.toHaveProperty('customer');
    expect(dto).not.toHaveProperty('customerInfo');
    expect(dto).toHaveProperty('offlineRef', 'A-0001');
  });

  it('the held answer must cover exactly the commands sent', () => {
    const ans = {
      hub: { authority: 'hub', hubDeviceId: 'h', queued: 2 },
      results: [
        { id: 'A', outcome: 'held' },
        { id: 'b', outcome: 'held' },
      ],
    };
    expect(isHubHeldAnswer(ans, ['a', 'B'])).toBe(true);
    expect(isHubHeldAnswer(ans, ['a'])).toBe(false);
    expect(isHubHeldAnswer({ ...ans, hub: { authority: 'cloud' } }, ['a', 'b'])).toBe(false);
    expect(HUB_HELD_CODE).toBe('HUB_HELD');
  });
});

describe('the QuickJS bundle', () => {
  it('is fresh (run `pnpm --filter @ocopus/domain hub-runtime:build`)', async () => {
    const fresh = (await bundleHubRuntime()) as string;
    const committed = readFileSync(OUT as string, 'utf8').replace(/\r\n/g, '\n');
    expect(committed === fresh).toBe(true);
  }, 30_000);

  it('runs as a plain script and answers exactly like the module', () => {
    const sandbox: Record<string, unknown> = {};
    vm.createContext(sandbox);
    vm.runInContext(readFileSync(OUT as string, 'utf8'), sandbox);
    const rt = sandbox.LunaHub as ReturnType<typeof createHubRuntime>;
    rt.setContext(JSON.stringify(MENU), JSON.stringify(KIT));
    const viaBundle = runLikeTheHub((orders, c) =>
      JSON.parse(rt.apply(JSON.stringify(orders), JSON.stringify(c))) as { orders: Record<string, unknown> },
    );
    const viaModule = runLikeTheHub((orders, c) => hubApply(orders, c, ctx));
    expect(JSON.parse(JSON.stringify(viaBundle))).toEqual(JSON.parse(JSON.stringify(viaModule)));
  });

  it('matches the parity fixture the Rust hub replays (UPDATE_HUB_FIXTURE=1 rewrites it)', () => {
    const steps = runLikeTheHub((orders, c) => hubApply(orders, c, ctx));
    // FND-0a: the `pricingParity` key is owned by pricing-parity.test.ts; keep it, last.
    const existing = existsSync(FIXTURE)
      ? (JSON.parse(readFileSync(FIXTURE, 'utf8')) as { pricingParity?: unknown })
      : {};
    const fixture = {
      $comment:
        'LAN-02 parity: the Rust hub runs these commands through the embedded runtime and must get these orders (generated by packages/domain/test/hub-runtime.test.ts).',
      menu: MENU,
      kit: KIT,
      commands: scenario(),
      steps,
      ...(existing.pricingParity !== undefined && { pricingParity: existing.pricingParity }),
    };
    const text = `${JSON.stringify(fixture, null, 2)}\n`;
    if (process.env.UPDATE_HUB_FIXTURE === '1' || !existsSync(FIXTURE)) writeFileSync(FIXTURE, text);
    expect(readFileSync(FIXTURE, 'utf8').replace(/\r\n/g, '\n')).toBe(text);
  });
});
