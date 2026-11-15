import { describe, expect, it } from 'vitest';
import {
  ORDER_PII_FIELDS,
  applyCommand,
  applyCommands,
  capturedUnitPrices,
  localOrderFromServer,
  priceOrder,
  rebaseOrder,
  type OfflineCommand,
  type OfflineCommandKind,
  type OfflineOrdersState,
  type ReducerContext,
} from '../src';

const ctx: ReducerContext = {
  menu: {
    revision: 3,
    items: [
      { id: 'm-tea', name: 'Tea', price: 20, categoryId: 'c-hot', isVegetarian: true },
      { id: 'm-dosa', name: 'Dosa', price: 120, categoryId: 'c-food', isAvailable: false },
      { id: 'm-water', name: 'Water', price: 15, requiresKitchen: false },
      {
        id: 'm-coffee',
        name: 'Coffee',
        price: 40,
        modifiers: { sizes: [{ id: 's-l', name: 'Large', price: 10 }] },
      },
    ],
    categories: [{ id: 'c-hot', requiresKitchen: true }],
  },
  tax: { mode: 'flat' },
  taxDefaults: { regimeDefaultRate: 5, flatRate: 5 },
  serviceChargeRate: 10,
};

let seq = 0;
const ORDER = '0192f3a1-7c00-7abc-8def-000000000001';
const L = (n: number) => `0192f3a1-7c00-7abc-8def-1000000000${String(n).padStart(2, '0')}`;
function cmd(kind: OfflineCommandKind, payload: Record<string, unknown>, extra: Partial<OfflineCommand> = {}): OfflineCommand {
  seq += 1;
  return {
    v: 1,
    id: `0192f3a1-7c00-7abc-8def-2000000000${String(seq).padStart(2, '0')}`,
    businessId: 'b-1',
    deviceId: 'd-1',
    seq,
    prevHash: '',
    actorUserId: 'u-1',
    capturedAt: `2026-10-15T10:00:${String(seq).padStart(2, '0')}.000Z`,
    clock: { skewMs: 0, highWater: '2026-10-15T10:00:00.000Z' },
    grantId: 'g-1',
    menuRevision: 3,
    kind,
    dependsOn: [],
    payload,
    sig: 'x',
    ...extra,
  };
}

const create = () =>
  cmd('order.create', {
    orderType: 'dine_in',
    tableNumber: '4',
    items: [
      { menuItemId: 'm-tea', name: 'Tea', quantity: 2, basePrice: 999 },
      { menuItemId: 'm-water', name: 'Water', quantity: 1, basePrice: 15 },
      { menuItemId: 'm-coffee', name: 'Coffee', quantity: 1, basePrice: 40, modifiers: { size: { id: 's-l' } } },
    ],
    offline: { orderId: ORDER, lineIds: [L(1), L(2), L(3)], localRef: 'A1-0001', callLabel: 'A1' },
  });

describe('applyCommand (offline projection)', () => {
  it('prices a create like the server: menu prices, options, service charge, tax', () => {
    const s = applyCommand({}, create(), ctx);
    const o = s[ORDER]!;
    expect(o.items.map((i) => [i.id, i.totalPrice, i.status])).toEqual([
      [L(1), 40, 'pending'],
      [L(2), 15, 'ready'],
      [L(3), 50, 'pending'],
    ]);
    // Submitted basePrice 999 is ignored: the device prices from its menu.
    expect(o.items[0]!.basePrice).toBe(20);
    expect(capturedUnitPrices(o.items)).toEqual([20, 15, 50]);
    const expected = priceOrder({
      lines: o.items.map((i) => ({ id: i.id, name: i.name, amount: i.totalPrice, taxRate: 5 })),
      serviceChargeRate: 10,
      tax: { mode: 'flat' },
    });
    expect(o.pricing.total).toBe(expected.total);
    expect(o.balanceDue).toBe(expected.total);
    expect(o.paymentStatus).toBe('pending');
    expect(o.localRef).toBe('A1-0001');
    expect(o.orderNumber).toBeNull();
    expect(o.localCommands).toHaveLength(1);
  });

  it('sells an item 86d since the menu was cached (the kitchen may have made it)', () => {
    const c = cmd('order.create', {
      orderType: 'takeaway',
      items: [{ menuItemId: 'm-dosa', name: 'Dosa', quantity: 1, basePrice: 120 }],
      offline: { orderId: ORDER, lineIds: [L(9)] },
    });
    expect(applyCommand({}, c, ctx)[ORDER]!.pricing.subtotal).toBe(120);
  });

  it('a line the cached menu cannot price leaves the state unchanged', () => {
    const c = cmd('order.create', {
      orderType: 'takeaway',
      items: [{ menuItemId: 'm-gone', name: 'Gone', quantity: 1, basePrice: 1 }],
      offline: { orderId: ORDER, lineIds: [L(9)] },
    });
    expect(applyCommand({}, c, ctx)).toEqual({});
  });

  it('rounds, voids, discounts and payments re-price and settle', () => {
    let s: OfflineOrdersState = applyCommand({}, create(), ctx);
    s = applyCommand(
      s,
      cmd('order.addItems', {
        orderId: ORDER,
        items: [{ menuItemId: 'm-tea', name: 'Tea', quantity: 1, basePrice: 20 }],
        offline: { lineIds: [L(4)] },
      }),
      ctx,
    );
    expect(s[ORDER]!.pricing.subtotal).toBe(125);
    s = applyCommand(s, cmd('order.voidItem', { orderId: ORDER, itemId: L(2), reason: 'wrong_item' }), ctx);
    expect(s[ORDER]!.pricing.subtotal).toBe(110);
    // A second void of the same line is the same end state.
    const again = applyCommand(s, cmd('order.voidItem', { orderId: ORDER, itemId: L(2), reason: 'x' }), ctx);
    expect(again[ORDER]!.pricing).toEqual(s[ORDER]!.pricing);
    s = applyCommand(s, cmd('order.discount', { orderId: ORDER, type: 'percentage', value: 10 }), ctx);
    expect(s[ORDER]!.pricing.discountAmount).toBe(11);
    const total = s[ORDER]!.pricing.total;
    s = applyCommand(s, cmd('payment.record', { orderId: ORDER, amount: 50, method: 'cash' }), ctx);
    expect(s[ORDER]!.paymentStatus).toBe('partial');
    expect(s[ORDER]!.balanceDue).toBeCloseTo(total - 50, 2);
    s = applyCommand(s, cmd('payment.record', { orderId: ORDER, amount: 10_000, method: 'cash' }), ctx);
    expect(s[ORDER]!.paymentStatus).toBe('paid');
    expect(s[ORDER]!.balanceDue).toBe(0);
  });

  it('KOT stamps kitchen lines only; KDS and status never go back', () => {
    let s = applyCommand({}, create(), ctx);
    s = applyCommand(s, cmd('order.kot', { orderId: ORDER, printedAt: '2026-10-15T10:05:00.000Z' }), ctx);
    expect(s[ORDER]!.items.map((i) => i.kotPrintedAt ?? null)).toEqual([
      '2026-10-15T10:05:00.000Z',
      null, // ready to serve: never queued
      '2026-10-15T10:05:00.000Z',
    ]);
    s = applyCommand(s, cmd('kds.itemStatus', { orderId: ORDER, itemIds: [L(1)], status: 'ready' }), ctx);
    s = applyCommand(s, cmd('kds.itemStatus', { orderId: ORDER, itemIds: [L(1)], status: 'preparing' }), ctx);
    expect(s[ORDER]!.items[0]!.status).toBe('ready');
    s = applyCommand(s, cmd('order.status', { orderId: ORDER, status: 'serving' }), ctx);
    s = applyCommand(s, cmd('order.status', { orderId: ORDER, status: 'preparing' }), ctx);
    expect(s[ORDER]!.status).toBe('serving');
    // QA P0-1: kitchen done with money due stays open; paying it closes it.
    s = applyCommand(s, cmd('order.status', { orderId: ORDER, status: 'completed' }), ctx);
    expect(s[ORDER]!.status).toBe('serving');
    s = applyCommand(
      s,
      cmd('payment.record', { orderId: ORDER, amount: s[ORDER]!.pricing.total, method: 'cash' }),
      ctx,
    );
    expect(s[ORDER]!.status).toBe('completed');
    s = applyCommand(s, cmd('order.status', { orderId: ORDER, status: 'cancelled' }), ctx);
    expect(s[ORDER]!.status).toBe('completed');
    // A round on a closed order has no effect (the server refuses it).
    const before = s[ORDER]!.items.length;
    s = applyCommand(
      s,
      cmd('order.addItems', {
        orderId: ORDER,
        items: [{ menuItemId: 'm-tea', name: 'Tea', quantity: 1 }],
        offline: { lineIds: [L(7)] },
      }),
      ctx,
    );
    expect(s[ORDER]!.items).toHaveLength(before);
  });

  describe('kitchen done vs closed (QA P0-1, P1-10, P2-4)', () => {
    it('a close with money due is kitchen done: every live line served, the order open', () => {
      let s = applyCommand({}, create(), ctx);
      s = applyCommand(s, cmd('order.status', { orderId: ORDER, status: 'completed' }), ctx);
      expect(s[ORDER]!.status).toBe('serving');
      expect(s[ORDER]!.items.every((i) => i.status === 'served')).toBe(true);
      // Already kitchen done and unpaid: a second close is refused (no-op).
      const again = applyCommand(s, cmd('order.status', { orderId: ORDER, status: 'completed' }), ctx);
      expect(again[ORDER]!.status).toBe('serving');
    });

    it('a manager closing unpaid closes it, serving only what was ready', () => {
      let s = applyCommand({}, create(), ctx);
      s = applyCommand(
        s,
        cmd('order.status', { orderId: ORDER, status: 'completed', closeUnpaid: true }),
        ctx,
      );
      expect(s[ORDER]!.status).toBe('completed');
      // Tea and coffee were never made; the water (ready to serve) was ready.
      expect(s[ORDER]!.items.map((i) => i.status)).toEqual(['pending', 'served', 'pending']);
    });

    it('a settled order closes on Complete; kitchen done on a paid order closes it', () => {
      let s = applyCommand({}, create(), ctx);
      s = applyCommand(
        s,
        cmd('payment.record', { orderId: ORDER, amount: s[ORDER]!.pricing.total, method: 'cash' }),
        ctx,
      );
      expect(s[ORDER]!.status).toBe('active');
      s = applyCommand(s, cmd('order.status', { orderId: ORDER, status: 'serving' }), ctx);
      expect(s[ORDER]!.status).toBe('completed');
    });

    it('a prepaid dine-in order at a table stays served at kitchen done until staff close it', () => {
      const seated = cmd('order.create', {
        ...(create().payload as Record<string, unknown>),
        tableId: '00000000-0000-4000-8000-0000000000a4',
      });
      let s = applyCommand({}, seated, ctx);
      expect(s[ORDER]!.tableId).toBeTruthy();
      s = applyCommand(
        s,
        cmd('payment.record', { orderId: ORDER, amount: s[ORDER]!.pricing.total, method: 'cash' }),
        ctx,
      );
      s = applyCommand(s, cmd('order.status', { orderId: ORDER, status: 'serving' }), ctx);
      // The party is still eating: served, open, the table held.
      expect(s[ORDER]!.status).toBe('serving');
      expect(s[ORDER]!.items.every((i) => i.status === 'served')).toBe(true);
      // Staff close it (settled, so no manager needed).
      s = applyCommand(s, cmd('order.status', { orderId: ORDER, status: 'completed' }), ctx);
      expect(s[ORDER]!.status).toBe('completed');
    });

    it('a dine-in order at a table paid after kitchen done closes on the payment', () => {
      const seated = cmd('order.create', {
        ...(create().payload as Record<string, unknown>),
        tableId: '00000000-0000-4000-8000-0000000000a4',
      });
      let s = applyCommand({}, seated, ctx);
      s = applyCommand(s, cmd('order.status', { orderId: ORDER, status: 'serving' }), ctx);
      expect(s[ORDER]!.status).toBe('serving');
      s = applyCommand(
        s,
        cmd('payment.record', { orderId: ORDER, amount: s[ORDER]!.pricing.total, method: 'cash' }),
        ctx,
      );
      expect(s[ORDER]!.status).toBe('completed');
    });

    it('a round on a kitchen-done order sends it back to the kitchen', () => {
      let s = applyCommand({}, create(), ctx);
      s = applyCommand(s, cmd('order.status', { orderId: ORDER, status: 'serving' }), ctx);
      expect(s[ORDER]!.status).toBe('serving');
      s = applyCommand(
        s,
        cmd('order.addItems', {
          orderId: ORDER,
          items: [{ menuItemId: 'm-tea', name: 'Tea', quantity: 1 }],
          offline: { lineIds: [L(8)] },
        }),
        ctx,
      );
      expect(s[ORDER]!.status).toBe('preparing');
      expect(s[ORDER]!.items.at(-1)!.status).toBe('pending');
    });
  });

  it('is pure: the input state is never mutated', () => {
    const s = applyCommand({}, create(), ctx);
    const frozen = JSON.parse(JSON.stringify(s));
    applyCommand(s, cmd('order.voidItem', { orderId: ORDER, itemId: L(1), reason: 'x' }), ctx);
    expect(s).toEqual(frozen);
  });

  it('commands on an unknown order and duplicate creates are no-ops', () => {
    const s = applyCommand({}, create(), ctx);
    expect(applyCommand(s, create(), ctx)).toBe(s);
    const other = cmd('payment.record', { orderId: '0192f3a1-7c00-7abc-8def-0000000000ff', amount: 5 });
    expect(applyCommand(s, other, ctx)).toBe(s);
  });

  it('a server copy keeps no PII, and pending commands rebase on top', () => {
    const server = {
      id: ORDER,
      orderNumber: 'ORD-1',
      dailyNumber: 7,
      orderType: 'dine_in',
      status: 'active',
      customerInfo: { name: 'Guest', phone: '9999999999' },
      deliveryAddress: { line1: 'x' },
      trackingToken: 'secret',
      customerPhone: '9999999999',
      customerEmail: 'g@example.in',
      auditTrail: [{ details: { phone: '9999999999' } }],
      payments: [{ gatewayPayload: {} }],
      items: [{ id: L(1), menuItemId: 'm-tea', name: 'Tea', quantity: 2, basePrice: 20, totalPrice: 40, status: 'pending', taxRate: 5 }],
      pricing: priceOrder({
        lines: [{ id: L(1), name: 'Tea', amount: 40, taxRate: 5 }],
        serviceChargeRate: 10,
        tax: { mode: 'flat' },
      }),
      paymentStatus: 'pending',
      balanceDue: 46.2,
    };
    const local = localOrderFromServer(server)!;
    for (const f of [...ORDER_PII_FIELDS, 'auditTrail', 'payments']) {
      expect(local).not.toHaveProperty(f);
    }
    expect(local.orderNumber).toBe('ORD-1');
    const pending = [
      cmd('order.addItems', {
        orderId: ORDER,
        items: [{ menuItemId: 'm-water', name: 'Water', quantity: 2 }],
        offline: { lineIds: [L(5)] },
      }),
    ];
    const rebased = rebaseOrder(local, pending, ctx)!;
    expect(rebased.items).toHaveLength(2);
    expect(rebased.pricing.subtotal).toBe(70);
    expect(rebased.orderNumber).toBe('ORD-1');
    expect(rebased.source).toBe('server');
  });

  it('folds a sequence (applyCommands = reduce)', () => {
    const cs = [create(), cmd('order.kot', { orderId: ORDER })];
    expect(applyCommands({}, cs, ctx)).toEqual(applyCommand(applyCommand({}, cs[0]!, ctx), cs[1]!, ctx));
  });
});

describe('re-price on a server copy keeps what the server priced with', () => {
  it('points, a coupon percentage and the order’s own service charge survive a round', () => {
    const base = localOrderFromServer({
      id: ORDER,
      orderType: 'dine_in',
      status: 'active',
      items: [{ id: L(1), menuItemId: 'm-tea', name: 'Tea', quantity: 5, basePrice: 20, totalPrice: 100, status: 'pending', taxRate: 5 }],
      pricing: priceOrder({
        lines: [{ id: L(1), name: 'Tea', amount: 100, taxRate: 5 }],
        discount: { type: 'percentage', value: 10 },
        pointsValue: 15,
        serviceChargeRate: 7,
        tax: { mode: 'flat' },
      }),
      balanceDue: 0,
      payments: [],
    })!;
    const round = cmd('order.addItems', {
      orderId: ORDER,
      items: [{ menuItemId: 'm-tea', name: 'Tea', quantity: 5 }],
      offline: { lineIds: [L(2)] },
    });
    const next = rebaseOrder(base, [round], ctx)!;
    const expected = priceOrder({
      lines: [
        { id: L(1), name: 'Tea', amount: 100, taxRate: 5 },
        { id: L(2), name: 'Tea', amount: 100, taxRate: 5 },
      ],
      discount: { type: 'percentage', value: 10 },
      pointsValue: 15,
      serviceChargeRate: 7,
      tax: { mode: 'flat' },
    });
    expect(next.pricing.total).toBe(expected.total);
    expect(next.pricing.pointsDiscount).toBe(15);
  });

  it('applying the same command twice is a no-op (payments especially)', () => {
    const s = applyCommand({}, create(), ctx);
    const pay = cmd('payment.record', {
      orderId: ORDER,
      amount: 10,
      offline: { paymentId: '0192f3a1-7c00-7abc-8def-3000000000aa' },
    });
    const once = applyCommand(s, pay, ctx);
    expect(applyCommand(once, pay, ctx)).toBe(once);
    expect(applyCommands(s, [pay, pay], ctx)[ORDER]!.amountPaid).toBe(10);
  });
});

describe('QA P0-4: offline service charge by order type', () => {
  it('a dine-in order takes the kit rate; a takeaway order prices with none', () => {
    const dine = applyCommand({}, create(), ctx)[ORDER]!;
    expect(dine.pricing.serviceCharge).toBeGreaterThan(0);
    expect(dine.pricing.serviceChargeRate).toBe(10);
    const away = applyCommand(
      {},
      cmd('order.create', {
        orderType: 'takeaway',
        items: [{ menuItemId: 'm-tea', name: 'Tea', quantity: 2, basePrice: 20 }],
        offline: { orderId: ORDER, lineIds: [L(1)] },
      }),
      ctx,
    )[ORDER]!;
    expect(away.pricing.serviceCharge).toBe(0);
    expect(away.pricing.serviceChargeRate).toBeUndefined();
    // 40 + 5 % flat tax, no charge.
    expect(away.pricing.total).toBe(42);
  });
});

describe('CQ-8: order.voidItem with a quantity (1 of 4 after the KOT)', () => {
  const PART = '0192f3a1-7c00-7abc-8def-3000000000a1';
  const fourTea = () => {
    let s = applyCommand(
      {},
      cmd('order.create', {
        orderType: 'dine_in',
        items: [
          { menuItemId: 'm-tea', name: 'Tea', quantity: 4, basePrice: 20 },
          { menuItemId: 'm-water', name: 'Water', quantity: 1, basePrice: 15 },
        ],
        offline: { orderId: ORDER, lineIds: [L(1), L(2)] },
      }),
      ctx,
    );
    s = applyCommand(s, cmd('order.kot', { orderId: ORDER }), ctx);
    return s;
  };
  const voidPart = (payload: Record<string, unknown>) =>
    cmd('order.voidItem', { orderId: ORDER, itemId: L(1), reason: 'customer_changed_mind', ...payload });

  it('splits the line: 3 kept on its id, 1 cancelled on the device-minted id, KOT stamp and round copied', () => {
    const s = applyCommand(fourTea(), voidPart({ quantity: 1, cancelledLineId: PART }), ctx);
    const o = s[ORDER]!;
    expect(o.items.map((i) => [i.id, i.quantity, i.totalPrice, i.status])).toEqual([
      [L(1), 3, 60, 'pending'],
      [PART, 1, 20, 'cancelled'],
      [L(2), 1, 15, 'ready'],
    ]);
    expect(o.items[1]).toMatchObject({ splitFrom: L(1), kotPrintedAt: o.items[0]!.kotPrintedAt, kotRound: 1 });
    // The bill is a fresh bill of 3 tea + water: service charge and tax on the rest.
    const want = priceOrder({
      lines: [
        { id: L(1), name: 'Tea', amount: 60, taxRate: 5 },
        { id: L(2), name: 'Water', amount: 15, taxRate: 5 },
      ],
      serviceChargeRate: 10,
      orderType: 'dine_in',
      tax: { mode: 'flat' },
    });
    expect(o.pricing.total).toBe(want.total);
    expect(o.pricing.taxAmount).toBe(want.taxAmount);
    expect(o.balanceDue).toBe(want.total);
  });

  it('the same void again (same cancelled line id) is the same end state', () => {
    const once = applyCommand(fourTea(), voidPart({ quantity: 1, cancelledLineId: PART }), ctx);
    const twice = applyCommand(once, voidPart({ quantity: 1, cancelledLineId: PART }), ctx);
    expect(twice[ORDER]!.items).toEqual(once[ORDER]!.items);
    expect(twice[ORDER]!.pricing).toEqual(once[ORDER]!.pricing);
  });

  it('the whole quantity is a whole-line void; a partial with no part id or past the line changes nothing (the server refuses it)', () => {
    const base = fourTea();
    const whole = applyCommand(base, voidPart({ quantity: 4, cancelledLineId: PART }), ctx)[ORDER]!;
    expect(whole.items.map((i) => [i.id, i.status])).toEqual([
      [L(1), 'cancelled'],
      [L(2), 'ready'],
    ]);
    for (const p of [{ quantity: 1 }, { quantity: 5, cancelledLineId: PART }, { quantity: 0, cancelledLineId: PART }]) {
      expect(applyCommand(base, voidPart(p), ctx)[ORDER]!.items).toEqual(base[ORDER]!.items);
    }
  });
});

describe('CQ-20: lines carry the veg mark as sold', () => {
  it('a marked dish stamps isVegetarian; an unmarked one stays as before', () => {
    const state = applyCommand({} as OfflineOrdersState, create(), ctx);
    const items = state[ORDER]!.items;
    expect(items.find((i) => i.menuItemId === 'm-tea')).toMatchObject({ isVegetarian: true });
    expect(items.find((i) => i.menuItemId === 'm-water')).not.toHaveProperty('isVegetarian');
  });

  it('a server copy keeps the mark (and drops a non-boolean)', () => {
    const local = localOrderFromServer({
      id: ORDER,
      pricing: { subtotal: 25, total: 25 },
      items: [
        { id: L(1), menuItemId: 'm-tea', name: 'Tea', quantity: 1, basePrice: 20, totalPrice: 20, status: 'pending', isVegetarian: false },
        { id: L(2), menuItemId: 'm-x', name: 'X', quantity: 1, basePrice: 5, totalPrice: 5, status: 'pending', isVegetarian: 'yes' },
      ],
    } as never);
    expect(local?.items[0]).toMatchObject({ isVegetarian: false });
    expect(local?.items[1]).not.toHaveProperty('isVegetarian');
  });
});
