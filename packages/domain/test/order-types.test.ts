import { describe, expect, it } from 'vitest';
import {
  DIRECT_FLOW_ORDER_TYPES,
  DIRECT_ORDER_TRANSITIONS,
  ORDER_STATUSES,
  ORDER_TRANSITIONS,
  ORDER_TYPES,
  ORDER_TYPE_FULFILMENT,
  ORDER_TYPE_LABELS,
  applyCommand,
  canMoveOrder,
  closeOutcome,
  closesOnSettle,
  deriveOrderStatus,
  fulfilmentOf,
  nextOrderVerb,
  orderFlowOf,
  orderTransitionsFor,
  orderTypeDisplay,
  orderUsesKitchen,
  priceOrder,
  reportedOrderType,
  serviceChargeApplies,
  type OfflineCommand,
  type OfflineCommandKind,
  type OfflineOrdersState,
  type ReducerContext,
} from '../src';

// ORD-1: order types and their fulfilment profile.

const RESTAURANT_TYPES = ['dine_in', 'takeaway', 'delivery', 'online'] as const;

describe('ORDER_TYPES and the fulfilment profile', () => {
  it('adds counter and service after the four restaurant types', () => {
    expect([...ORDER_TYPES]).toEqual(['dine_in', 'takeaway', 'delivery', 'online', 'counter', 'service']);
    expect(Object.keys(ORDER_TYPE_FULFILMENT).sort()).toEqual([...ORDER_TYPES].sort());
    expect(Object.keys(ORDER_TYPE_LABELS).sort()).toEqual([...ORDER_TYPES].sort());
  });

  it('the profile table', () => {
    expect(ORDER_TYPE_FULFILMENT).toEqual({
      dine_in: { kitchen: 'kitchen', flow: 'kitchen', serviceCharge: true },
      takeaway: { kitchen: 'kitchen', flow: 'kitchen', serviceCharge: false },
      delivery: { kitchen: 'kitchen', flow: 'kitchen', serviceCharge: false },
      online: { kitchen: 'kitchen', flow: 'kitchen', serviceCharge: false },
      counter: { kitchen: 'none', flow: 'direct', serviceCharge: false },
      service: { kitchen: 'none', flow: 'direct', serviceCharge: true },
    });
    expect([...DIRECT_FLOW_ORDER_TYPES]).toEqual(['counter', 'service']);
  });

  it('restaurant types keep the kitchen and its flow', () => {
    for (const t of RESTAURANT_TYPES) {
      expect(orderUsesKitchen(t)).toBe(true);
      expect(orderFlowOf(t)).toBe('kitchen');
      expect(orderTransitionsFor(t)).toBe(ORDER_TRANSITIONS);
    }
  });

  it('counter and service have no kitchen and the direct flow', () => {
    for (const t of ['counter', 'service']) {
      expect(orderUsesKitchen(t)).toBe(false);
      expect(orderFlowOf(t)).toBe('direct');
      expect(orderTransitionsFor(t)).toBe(DIRECT_ORDER_TRANSITIONS);
    }
  });

  it('a missing or unknown type behaves as a restaurant order always did', () => {
    for (const t of [null, undefined, '', 'something_new']) {
      expect(fulfilmentOf(t)).toEqual({ kitchen: 'kitchen', flow: 'kitchen', serviceCharge: false });
      expect(serviceChargeApplies(t)).toBe(false);
    }
  });

  it('service keeps the service charge appointment checkouts had as dine-in; counter has none', () => {
    const lines = [{ id: 'a', name: 'Haircut', amount: 500, taxRate: 18 }];
    const as = (orderType: string) =>
      priceOrder({ lines, serviceChargeRate: 10, orderType, tax: { mode: 'flat' } });
    expect(as('service')).toEqual(as('dine_in'));
    expect(as('counter')).toEqual(as('takeaway'));
    expect(as('counter').serviceCharge).toBe(0);
  });
});

describe('display and reports', () => {
  it('words for every type, unknown values shown as they are', () => {
    expect(orderTypeDisplay('counter')).toBe('Counter');
    expect(orderTypeDisplay('service')).toBe('Service');
    expect(orderTypeDisplay('dine_in')).toBe('Dine-in');
    expect(orderTypeDisplay('later_type')).toBe('later_type');
    expect(orderTypeDisplay(null)).toBe('');
  });

  it('an appointment checkout filed as dine-in reports as service; nothing else moves', () => {
    expect(reportedOrderType({ orderType: 'dine_in', appointmentId: 'ap-1' })).toBe('service');
    expect(reportedOrderType({ orderType: 'dine_in', orderSource: 'appointment' })).toBe('service');
    expect(reportedOrderType({ orderType: 'service', orderSource: 'appointment' })).toBe('service');
    for (const t of [...RESTAURANT_TYPES, 'counter']) {
      expect(reportedOrderType({ orderType: t, orderSource: 'pos', appointmentId: null })).toBe(t);
    }
    expect(reportedOrderType({ orderType: 'dine_in', orderSource: 'customer_qr' })).toBe('dine_in');
    expect(reportedOrderType({ orderType: null })).toBeNull();
  });
});

describe('the direct flow (table tests)', () => {
  // Every (from, to) pair, both flows.
  const KITCHEN_EXPECTED: Record<string, string[]> = {
    pending_approval: ['active', 'cancelled'],
    active: ['preparing', 'serving', 'completed', 'cancelled'],
    preparing: ['ready', 'serving', 'completed', 'cancelled'],
    ready: ['serving', 'completed', 'cancelled'],
    serving: ['completed', 'cancelled'],
    completed: [],
    cancelled: [],
    refunded: [],
  };
  const DIRECT_EXPECTED: Record<string, string[]> = {
    pending_approval: ['active', 'cancelled'],
    active: ['completed', 'cancelled'],
    preparing: ['completed', 'cancelled'],
    ready: ['completed', 'cancelled'],
    serving: ['completed', 'cancelled'],
    completed: [],
    cancelled: [],
    refunded: [],
  };

  for (const [type, expected] of [
    ...RESTAURANT_TYPES.map((t) => [t, KITCHEN_EXPECTED] as const),
    [undefined, KITCHEN_EXPECTED] as const,
    ['counter', DIRECT_EXPECTED] as const,
    ['service', DIRECT_EXPECTED] as const,
  ]) {
    it(`canMoveOrder for ${type ?? '(no type)'}`, () => {
      for (const from of ORDER_STATUSES) {
        for (const to of ORDER_STATUSES) {
          expect(canMoveOrder(from, to, type), `${from} → ${to}`).toBe(expected[from]!.includes(to));
        }
      }
    });
  }

  it('a direct order never goes through preparing, ready or serving', () => {
    for (const s of ORDER_STATUSES) {
      for (const k of ['preparing', 'ready', 'serving']) {
        expect(DIRECT_ORDER_TRANSITIONS[s]).not.toContain(k);
      }
    }
  });

  it('deriveOrderStatus: never a kitchen state on a direct order', () => {
    const rts = { status: 'ready', readyToServe: true };
    expect(deriveOrderStatus([rts], 'active')).toBe('ready');
    expect(deriveOrderStatus([rts], 'active', 'service')).toBeNull();
    expect(deriveOrderStatus([{ status: 'served', readyToServe: true }], 'active', 'counter')).toBeNull();
    expect(deriveOrderStatus([{ status: 'preparing' }], 'active', 'dine_in')).toBe('preparing');
  });

  it('closeOutcome: money due on a direct order is unpaid (no kitchen-done step)', () => {
    expect(closeOutcome({ status: 'active', balanceDue: 100 })).toBe('kitchen_done');
    expect(closeOutcome({ status: 'active', balanceDue: 100, orderType: 'takeaway' })).toBe('kitchen_done');
    expect(closeOutcome({ status: 'active', balanceDue: 100, orderType: 'service' })).toBe('unpaid');
    expect(closeOutcome({ status: 'active', balanceDue: 100, orderType: 'counter', closeUnpaid: true })).toBe(
      'close',
    );
    expect(closeOutcome({ status: 'active', balanceDue: 0, orderType: 'service' })).toBe('close');
  });

  it('closesOnSettle: a paid direct order closes from active; restaurant rule unchanged', () => {
    expect(closesOnSettle({ status: 'active', balanceDue: 0, orderType: 'service' })).toBe(true);
    expect(closesOnSettle({ status: 'active', balanceDue: 0, orderType: 'counter' })).toBe(true);
    expect(closesOnSettle({ status: 'active', balanceDue: 1, orderType: 'service' })).toBe(false);
    expect(closesOnSettle({ status: 'completed', balanceDue: 0, orderType: 'service' })).toBe(false);
    expect(closesOnSettle({ status: 'pending_approval', balanceDue: 0, orderType: 'service' })).toBe(false);
    // Kitchen flow: only a kitchen-done order closes on its payment.
    expect(closesOnSettle({ status: 'active', balanceDue: 0, orderType: 'takeaway' })).toBe(false);
    expect(closesOnSettle({ status: 'serving', balanceDue: 0, orderType: 'takeaway' })).toBe(true);
  });

  it('nextOrderVerb: Complete on every open direct order', () => {
    const items = [{ status: 'ready', readyToServe: true }];
    for (const t of ['counter', 'service']) {
      expect(nextOrderVerb({ status: 'active', orderType: t, items })).toEqual({ verb: 'complete', to: 'completed' });
      expect(nextOrderVerb({ status: 'completed', orderType: t, items })).toBeNull();
    }
    // A restaurant order of only ready-to-serve lines: unchanged.
    expect(nextOrderVerb({ status: 'active', orderType: 'takeaway', items })).toEqual({
      verb: 'complete',
      to: 'completed',
    });
    expect(nextOrderVerb({ status: 'active', orderType: 'dine_in', items: [{ status: 'pending' }] })).toEqual({
      verb: 'start',
      to: 'preparing',
    });
  });
});

describe('offline reducer accepts the new types', () => {
  const ctx: ReducerContext = {
    menu: {
      revision: 1,
      items: [
        { id: 'm-cut', name: 'Haircut', price: 500, categoryId: 'c-hair' },
        { id: 'm-tea', name: 'Tea', price: 20, categoryId: 'c-hot' },
      ],
      categories: [
        { id: 'c-hair', requiresKitchen: true },
        { id: 'c-hot', requiresKitchen: true },
      ],
    },
    tax: { mode: 'flat' },
    taxDefaults: { regimeDefaultRate: 5, flatRate: 5 },
    serviceChargeRate: 10,
  };
  const ORDER = '0192f3a1-7c00-7abc-8def-0000000000a1';
  const L1 = '0192f3a1-7c00-7abc-8def-1000000000a1';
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
      capturedAt: `2026-10-24T10:00:${String(seq).padStart(2, '0')}.000Z`,
      clock: { skewMs: 0, highWater: '2026-10-24T10:00:00.000Z' },
      grantId: 'g-1',
      menuRevision: 1,
      kind,
      dependsOn: [],
      payload,
      sig: 'x',
    };
  }
  const create = (orderType: string) =>
    cmd('order.create', {
      orderType,
      items: [{ menuItemId: 'm-cut', name: 'Haircut', quantity: 1, basePrice: 500 }],
      offline: { orderId: ORDER, lineIds: [L1] },
    });

  for (const t of ['counter', 'service']) {
    it(`${t}: lines skip the kitchen, the order stays active, no kitchen move applies`, () => {
      let s: OfflineOrdersState = applyCommand({}, create(t), ctx);
      const o = s[ORDER]!;
      expect(o.orderType).toBe(t);
      expect(o.status).toBe('active');
      expect(o.items.map((i) => [i.status, i.readyToServe])).toEqual([['ready', true]]);
      // A KOT stamps nothing: nothing goes to the kitchen.
      s = applyCommand(s, cmd('order.kot', { orderId: ORDER }), ctx);
      expect(s[ORDER]!.items[0]!.kotPrintedAt).toBeUndefined();
      // The server refuses kitchen states on a direct order; so does the reducer.
      s = applyCommand(s, cmd('order.status', { orderId: ORDER, status: 'serving' }), ctx);
      expect(s[ORDER]!.status).toBe('active');
      // A close with money due is refused (no kitchen-done fallback).
      s = applyCommand(s, cmd('order.status', { orderId: ORDER, status: 'completed' }), ctx);
      expect(s[ORDER]!.status).toBe('active');
      // Paid in full: it closes, its line served.
      s = applyCommand(
        s,
        cmd('payment.record', { orderId: ORDER, amount: s[ORDER]!.balanceDue, method: 'cash' }),
        ctx,
      );
      expect(s[ORDER]!.status).toBe('completed');
    });
  }

  it('service is priced with the service charge, counter without', () => {
    const service = applyCommand({}, create('service'), ctx)[ORDER]!;
    const counter = applyCommand({}, create('counter'), ctx)[ORDER]!;
    expect(service.pricing.serviceCharge).toBe(50);
    expect(counter.pricing.serviceCharge).toBe(0);
  });

  it('a restaurant create is unchanged: kitchen lines pending', () => {
    const o = applyCommand({}, create('takeaway'), ctx)[ORDER]!;
    expect(o.items.map((i) => [i.status, i.readyToServe])).toEqual([['pending', undefined]]);
  });
});
