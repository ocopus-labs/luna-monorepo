import { describe, expect, it } from 'vitest';
import {
  BUSINESS_TYPE_CONFIGS,
  applyCommand,
  closesItselfWhenPaid,
  closesOnSettle,
  getDefaultFeatures,
  isReadyToServeCategoryName,
  kitchenDoneWith,
  reducerContextFrom,
  requiresKitchenByDefault,
  type OfflineCommand,
  type OfflineCommandKind,
  type OfflineOrdersState,
  type ReducerContext,
} from '../src';

// CQ-23 (PD-14/15/16, CE-4): the paid-order lifecycle and the café defaults.

const pending = { status: 'pending' };
const ready = { status: 'ready' };
const served = { status: 'served' };
const cancelled = { status: 'cancelled' };

describe('closesItselfWhenPaid (PD-14)', () => {
  it('takeaway, online and dine-in without a table close by themselves', () => {
    expect(closesItselfWhenPaid({ orderType: 'takeaway' })).toBe(true);
    expect(closesItselfWhenPaid({ orderType: 'online' })).toBe(true);
    expect(closesItselfWhenPaid({ orderType: 'dine_in', tableId: null })).toBe(true);
  });
  it('a table, a delivery or an unknown type never do', () => {
    expect(closesItselfWhenPaid({ orderType: 'dine_in', tableId: 't-1' })).toBe(false);
    expect(closesItselfWhenPaid({ orderType: 'delivery' })).toBe(false);
    expect(closesItselfWhenPaid({ orderType: null })).toBe(false);
  });
});

describe('kitchenDoneWith (PD-14)', () => {
  it('every live line ready or served, or the order ready/serving', () => {
    expect(kitchenDoneWith({ status: 'active', items: [ready, served, cancelled] })).toBe(true);
    expect(kitchenDoneWith({ status: 'active', items: [ready, pending] })).toBe(false);
    expect(kitchenDoneWith({ status: 'ready', items: [pending] })).toBe(true);
    expect(kitchenDoneWith({ status: 'serving' })).toBe(true);
  });
  it('an order with no live line, or no lines known, is not done', () => {
    expect(kitchenDoneWith({ status: 'active', items: [cancelled] })).toBe(false);
    expect(kitchenDoneWith({ status: 'preparing' })).toBe(false);
  });
});

describe('closesOnSettle: the paid takeaway (PD-14, #234 rule)', () => {
  const paid = { balanceDue: 0, orderType: 'takeaway', tableId: null } as const;

  it('closes once paid AND the kitchen is done', () => {
    expect(closesOnSettle({ ...paid, status: 'ready' })).toBe(true);
    expect(closesOnSettle({ ...paid, status: 'preparing', items: [ready, served] })).toBe(true);
    expect(closesOnSettle({ ...paid, status: 'serving' })).toBe(true);
  });
  it('waits for the kitchen while a line is still cooking', () => {
    expect(closesOnSettle({ ...paid, status: 'preparing', items: [ready, pending] })).toBe(false);
    expect(
      closesOnSettle({ ...paid, status: 'active', items: [pending], kitchenDisplay: true }),
    ).toBe(false);
    // Unknown kitchen screen = there is one: never closed early.
    expect(closesOnSettle({ ...paid, status: 'active', items: [pending] })).toBe(false);
  });
  it('with no kitchen screen, closes as soon as it is paid', () => {
    expect(
      closesOnSettle({ ...paid, status: 'active', items: [pending], kitchenDisplay: false }),
    ).toBe(true);
  });
  it('never closes with money due, whatever the kitchen did', () => {
    expect(closesOnSettle({ ...paid, balanceDue: 10, status: 'ready' })).toBe(false);
    expect(
      closesOnSettle({ ...paid, balanceDue: 10, status: 'active', kitchenDisplay: false }),
    ).toBe(false);
  });
  it('an already closed, cancelled or waiting order is never closed again', () => {
    for (const status of ['completed', 'cancelled', 'refunded', 'pending_approval']) {
      expect(closesOnSettle({ ...paid, status, kitchenDisplay: false })).toBe(false);
    }
  });
  it('a café "Eat here" (dine-in, no table) follows the same rule', () => {
    const eatHere = { balanceDue: 0, orderType: 'dine_in', tableId: null } as const;
    expect(closesOnSettle({ ...eatHere, status: 'active', kitchenDisplay: false })).toBe(true);
    expect(closesOnSettle({ ...eatHere, status: 'ready' })).toBe(true);
  });
  it('a table and a delivery keep their own rules (kitchen done = serving)', () => {
    const seated = { balanceDue: 0, orderType: 'dine_in', tableId: 't-1' } as const;
    expect(closesOnSettle({ ...seated, status: 'ready', kitchenDisplay: false })).toBe(false);
    expect(closesOnSettle({ ...seated, status: 'active', kitchenDisplay: false })).toBe(false);
    const delivery = { balanceDue: 0, orderType: 'delivery' } as const;
    expect(closesOnSettle({ ...delivery, status: 'ready', kitchenDisplay: false })).toBe(false);
  });
  it('a counter sale still closes on its payment (ORD-1)', () => {
    expect(closesOnSettle({ balanceDue: 0, orderType: 'counter', status: 'active' })).toBe(true);
  });
});

// ── Offline reducer parity ──────────────────────────────────────────────

const ctx: ReducerContext = {
  menu: {
    revision: 1,
    items: [
      { id: 'm-tea', name: 'Tea', price: 20, categoryId: 'c-hot' },
      { id: 'm-cake', name: 'Cake', price: 60, requiresKitchen: false },
    ],
    categories: [{ id: 'c-hot', requiresKitchen: true }],
  },
  tax: { mode: 'flat' },
  taxDefaults: { regimeDefaultRate: 0, flatRate: 0 },
};

const ORDER = '0192f3a1-7c00-7abc-8def-0000000000c3';
const L1 = '0192f3a1-7c00-7abc-8def-1000000000c1';
const L2 = '0192f3a1-7c00-7abc-8def-1000000000c2';
let seq = 0;
function cmd(kind: OfflineCommandKind, payload: Record<string, unknown>): OfflineCommand {
  seq += 1;
  return {
    v: 1,
    id: `0192f3a1-7c00-7abc-8def-3000000000${String(seq).padStart(2, '0')}`,
    businessId: 'b-1',
    deviceId: 'd-1',
    seq,
    prevHash: '',
    actorUserId: 'u-1',
    capturedAt: `2026-11-17T10:00:${String(seq).padStart(2, '0')}.000Z`,
    clock: { skewMs: 0, highWater: '2026-11-17T10:00:00.000Z' },
    grantId: 'g-1',
    menuRevision: 1,
    kind,
    dependsOn: [],
    payload,
    sig: 'x',
  };
}

function paidTakeaway(c: ReducerContext, orderType = 'takeaway'): OfflineOrdersState {
  let s = applyCommand(
    {},
    cmd('order.create', {
      orderType,
      items: [
        { menuItemId: 'm-tea', name: 'Tea', quantity: 1, basePrice: 20 },
        { menuItemId: 'm-cake', name: 'Cake', quantity: 1, basePrice: 60 },
      ],
      offline: { orderId: ORDER, lineIds: [L1, L2] },
    }),
    c,
  );
  s = applyCommand(
    s,
    cmd('payment.record', { orderId: ORDER, amount: s[ORDER]!.pricing.total, method: 'cash' }),
    c,
  );
  return s;
}

describe('offline reducer parity (PD-14)', () => {
  it('with a kitchen screen, a paid takeaway waits, then closes when its last line is ready', () => {
    let s = paidTakeaway({ ...ctx, kitchenDisplay: true });
    expect(s[ORDER]!.paymentStatus).toBe('paid');
    expect(s[ORDER]!.status).toBe('active');
    s = applyCommand(
      s,
      cmd('kds.itemStatus', { orderId: ORDER, itemIds: [L1], status: 'ready' }),
      { ...ctx, kitchenDisplay: true },
    );
    expect(s[ORDER]!.status).toBe('completed');
    // A close serves what was ready (both lines: the cake was ready to serve).
    expect(s[ORDER]!.items.map((i) => i.status)).toEqual(['served', 'served']);
  });

  it('an older kit (no kitchenDisplay) waits for the kitchen too', () => {
    const s = paidTakeaway(ctx);
    expect(s[ORDER]!.status).toBe('active');
  });

  it('with no kitchen screen, a paid takeaway closes as it is paid', () => {
    const s = paidTakeaway({ ...ctx, kitchenDisplay: false });
    expect(s[ORDER]!.status).toBe('completed');
    // The tea the kitchen never marked stays as it was (QA P2-4).
    expect(s[ORDER]!.items.map((i) => i.status)).toEqual(['pending', 'served']);
  });

  it('a kitchen bump never closes an unpaid takeaway', () => {
    let s = applyCommand(
      {},
      cmd('order.create', {
        orderType: 'takeaway',
        items: [{ menuItemId: 'm-tea', name: 'Tea', quantity: 1, basePrice: 20 }],
        offline: { orderId: ORDER, lineIds: [L1] },
      }),
      ctx,
    );
    s = applyCommand(s, cmd('kds.itemStatus', { orderId: ORDER, itemIds: [L1], status: 'ready' }), ctx);
    expect(s[ORDER]!.status).toBe('active');
  });

  it('a paid table order is not closed by a payment before the kitchen is done', () => {
    let s = applyCommand(
      {},
      cmd('order.create', {
        orderType: 'dine_in',
        tableId: 't-1',
        tableNumber: '4',
        items: [{ menuItemId: 'm-tea', name: 'Tea', quantity: 1, basePrice: 20 }],
        offline: { orderId: ORDER, lineIds: [L1] },
      }),
      { ...ctx, kitchenDisplay: false },
    );
    s = applyCommand(
      s,
      cmd('payment.record', { orderId: ORDER, amount: s[ORDER]!.pricing.total, method: 'cash' }),
      { ...ctx, kitchenDisplay: false },
    );
    expect(s[ORDER]!.status).toBe('active');
  });

  it('the hub context carries the kit kitchenDisplay', () => {
    const menu = { revision: 1, items: [], categories: [] };
    expect(reducerContextFrom(menu, { kitchenDisplay: false })?.kitchenDisplay).toBe(false);
    expect(reducerContextFrom(menu, { kitchenDisplay: true })?.kitchenDisplay).toBe(true);
    expect(reducerContextFrom(menu, {})).not.toHaveProperty('kitchenDisplay');
  });
});

describe('café bakery categories skip the kitchen (CE-4)', () => {
  it('a café bakery or dessert category starts ready to serve', () => {
    expect(requiresKitchenByDefault('cafe', 'Bakery and desserts')).toBe(false);
    expect(requiresKitchenByDefault('cafe', 'Cakes')).toBe(false);
    expect(requiresKitchenByDefault('cafe', 'बेकरी और मिठाई')).toBe(false);
  });
  it('other café categories, and other food types, still go to the kitchen', () => {
    expect(requiresKitchenByDefault('cafe', 'Hot drinks')).toBe(true);
    expect(requiresKitchenByDefault('cafe', 'Pancakes')).toBe(true);
    expect(requiresKitchenByDefault('cafe')).toBe(true);
    expect(requiresKitchenByDefault('restaurant', 'Desserts')).toBe(true);
    expect(requiresKitchenByDefault('retail', 'Bakery')).toBe(false);
  });
  it('matches whole words only', () => {
    expect(isReadyToServeCategoryName('Cheesecakes')).toBe(false);
    expect(isReadyToServeCategoryName('Cookies & muffins')).toBe(true);
  });
});

describe('café default features (PD-16)', () => {
  it('a new café starts with the kitchen screen, loyalty and expenses on', () => {
    expect(getDefaultFeatures('cafe')).toEqual(
      expect.arrayContaining(['kds', 'loyalty', 'expenses']),
    );
  });
  it('every default is one a café may switch on (still plan-gated)', () => {
    const cfg = BUSINESS_TYPE_CONFIGS.cafe!;
    for (const slug of ['kds', 'loyalty', 'expenses']) {
      expect(cfg.availableFeatures).toContain(slug);
    }
  });
});
