// TAX-1: a server order carries its rate-rule stamp (`taxContext.taxRules`).
// When a device or the LAN hub re-prices that order offline (a round added,
// a line voided, a discount), it must apply the same rules and date the
// server priced it with, or the provisional bill and the money collected
// against it come out short.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  applyCommand,
  createHubRuntime,
  hubApply,
  hubOrderDto,
  localOrderFromHub,
  localOrderFromServer,
  priceOrder,
  toPricingLines,
  withTaxRules,
  type LocalOrder,
  type OfflineCommand,
  type OfflineCommandKind,
  type ReducerContext,
  type ReducerPricingKit,
  type TaxContext,
} from '../src';
// @ts-expect-error -- a plain .mjs build script without types
import { OUT } from '../scripts/build-hub-runtime.mjs';

const GST: TaxContext = { mode: 'regime', regime: 'gst_india', regionCode: '27', placeOfSupply: '27' };
const STAMPED = withTaxRules(GST, '2026-10-24T05:00:00.000Z');
const MENU = {
  revision: 4,
  categories: [{ id: 'c-wear', name: 'Clothing', requiresKitchen: false }],
  items: [
    { id: 'm-blazer', name: 'Linen blazer', price: 2800, categoryId: 'c-wear', taxCode: '620333', customTaxRate: 5 },
    { id: 'm-tee', name: 'Cotton tee', price: 999, categoryId: 'c-wear', taxCode: '6109', customTaxRate: 5 },
  ],
};
const KIT: ReducerPricingKit = { tax: GST, regimeDefaultRate: 5, flatRate: 0 };
const ctx: ReducerContext = {
  menu: MENU as unknown as ReducerContext['menu'],
  tax: GST,
  taxDefaults: { regimeDefaultRate: 5, flatRate: 0 },
};

const ORDER = '0192f3a1-7c00-7abc-8def-0000000000a1';
const LINE = (n: number) => `0192f3a1-7c00-7abc-8def-1000000000${String(n).padStart(2, '0')}`;
let seq = 0;
function cmd(kind: OfflineCommandKind, payload: Record<string, unknown>): OfflineCommand {
  seq += 1;
  return {
    v: 1,
    id: `0192f3a1-7c00-7abc-8def-2000000000${String(seq).padStart(2, '0')}`,
    businessId: 'b-1',
    deviceId: 'd-1',
    seq,
    prevHash: '',
    actorUserId: 'u-1',
    capturedAt: '2026-10-24T08:00:00.000Z',
    clock: { skewMs: 0, highWater: '2026-10-24T08:00:00.000Z' },
    grantId: 'g-1',
    menuRevision: 4,
    kind,
    dependsOn: [],
    payload,
    sig: 'x',
  };
}

const blazer = {
  id: LINE(1),
  menuItemId: 'm-blazer',
  name: 'Linen blazer',
  quantity: 1,
  basePrice: 2800,
  totalPrice: 2800,
  status: 'ready',
  taxRate: 5,
  taxCode: '620333',
};
const tee = { ...blazer, id: LINE(2), menuItemId: 'm-tee', name: 'Cotton tee', basePrice: 999, totalPrice: 999, taxCode: '6109' };

/** A ₹2,800 blazer the server priced at 18% under its stamp. */
function serverOrder() {
  const pricing = priceOrder({ lines: toPricingLines([blazer]), tax: STAMPED });
  return {
    id: ORDER,
    orderNumber: 'ORD-9',
    orderType: 'takeaway',
    status: 'active',
    items: [blazer],
    pricing,
    paymentStatus: 'pending',
    balanceDue: pricing.total,
    amountPaid: 0,
    createdAt: '2026-10-24T05:00:00.000Z',
    updatedAt: '2026-10-24T05:00:00.000Z',
  };
}

/** What the server's re-price gives for these lines under the stamp. */
const serverReprice = (lines: Array<typeof blazer>, discount?: { type: 'percentage' | 'fixed'; value: number }) =>
  priceOrder({ lines: toPricingLines(lines), ...(discount && { discount }), tax: STAMPED });

const addTee = () =>
  cmd('order.addItems', {
    orderId: ORDER,
    items: [{ menuItemId: 'm-tee', name: 'Cotton tee', quantity: 1, basePrice: 999 }],
    offline: { lineIds: [LINE(2)], capturedUnitPrices: [999] },
  });

let bundle: ReturnType<typeof createHubRuntime>;
beforeAll(() => {
  const sandbox: Record<string, unknown> = {};
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(OUT as string, 'utf8'), sandbox);
  bundle = sandbox.LunaHub as ReturnType<typeof createHubRuntime>;
});

describe('TAX-1 offline re-price of a stamped server order', () => {
  it('the server priced the blazer at 18% (₹3,304)', () => {
    expect(serverOrder().pricing.total).toBe(3304);
  });

  it('localOrderFromServer keeps the stamp', () => {
    const local = localOrderFromServer(serverOrder())!;
    expect(local.pricing.taxContext.taxRules).toEqual(STAMPED.taxRules);
  });

  it('a malformed stamp is dropped (no rules), never trusted half-way', () => {
    for (const bad of [
      { set: 'in-gst', version: '1', supplyAt: '2026-10-24T05:00:00.000Z' },
      { set: 'in-gst', version: 1, supplyAt: 'yesterday' },
      { set: 7, version: 1, supplyAt: '2026-10-24T05:00:00.000Z' },
      'in-gst',
    ]) {
      const o = serverOrder();
      const local = localOrderFromServer({ ...o, pricing: { ...o.pricing, taxContext: { ...GST, taxRules: bad } } })!;
      expect(local.pricing.taxContext).toEqual(GST);
    }
  });

  it('the reducer: a round, a void and a discount charge what the server would', () => {
    const local = localOrderFromServer(serverOrder())!;
    let s = applyCommand({ [ORDER]: local }, addTee(), ctx);
    expect(s[ORDER]!.pricing.total).toBe(serverReprice([blazer, tee]).total);
    expect(s[ORDER]!.pricing.total).toBe(4352.96); // 3,304 + 999 + 2 × 24.98 (5%)

    s = applyCommand(s, cmd('order.discount', { orderId: ORDER, type: 'percentage', value: 15 }), ctx);
    const disc = serverReprice([blazer, tee], { type: 'percentage', value: 15 });
    expect(s[ORDER]!.pricing.total).toBe(disc.total);
    // 15% takes the blazer to ₹2,380: 5%.
    expect(s[ORDER]!.pricing.taxBreakdown!.items.map((i) => i.taxRate)).toEqual([5, 5]);

    s = applyCommand(s, cmd('order.voidItem', { orderId: ORDER, itemId: LINE(2), reason: 'wrong_item' }), ctx);
    expect(s[ORDER]!.pricing.total).toBe(serverReprice([blazer], { type: 'percentage', value: 15 }).total);
    expect(s[ORDER]!.pricing.taxContext.taxRules).toEqual(STAMPED.taxRules);
  });

  it('the hub (module and committed bundle) agrees, from its replica DTO', () => {
    const replica = { [ORDER]: hubOrderDto(localOrderFromServer(serverOrder())!) };
    const c = addTee();
    const viaModule = JSON.parse(JSON.stringify(hubApply(replica, c, ctx))) as { orders: Record<string, unknown> };
    bundle.setContext(JSON.stringify(MENU), JSON.stringify(KIT));
    const viaBundle = JSON.parse(bundle.apply(JSON.stringify(replica), JSON.stringify(c))) as {
      orders: Record<string, unknown>;
    };
    expect(viaBundle.orders[ORDER]).toEqual(viaModule.orders[ORDER]);
    const order = localOrderFromHub(viaModule.orders[ORDER]) as LocalOrder;
    expect(order.pricing.total).toBe(serverReprice([blazer, tee]).total);
  });

  it('the hub fallback (no context) keeps the stamp on a server order', () => {
    const replica = { [ORDER]: hubOrderDto(localOrderFromServer(serverOrder())!) };
    const out = hubApply(replica, addTee(), null).orders[ORDER];
    const order = localOrderFromHub(out) as LocalOrder;
    // The fallback rates the new line 0 (payload-priced); the blazer keeps 18%.
    expect(order.pricing.taxContext.taxRules).toEqual(STAMPED.taxRules);
    expect(order.pricing.taxAmount).toBe(504); // 18% of 2,800; the tee at 0
    expect(order.pricing.total).toBe(4303);
  });
});
