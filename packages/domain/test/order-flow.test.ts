// The API's own state machine, read as text so a drift fails CI.
// CH-5: ITEM_STATUS_TRANSITIONS lives in the order module's config/.
// CH-5b: so does ORDER_STATUS_TRANSITIONS; status/status-guards.ts checks it.
import serviceSource from '../../../apps/api/src/modules/order/order.service.ts?raw';
import orderConfigSource from '../../../apps/api/src/modules/order/config/order.config.ts?raw';
import statusGuardsSource from '../../../apps/api/src/modules/order/status/status-guards.ts?raw';
import { describe, expect, it } from 'vitest';
import {
  ITEM_STATUS_META,
  ITEM_TRANSITIONS,
  ORDER_ITEM_STATUSES,
  ORDER_PAYMENT_STATUSES,
  ORDER_PAYMENT_STATUS_META,
  ORDER_STATUSES,
  ORDER_STATUS_META,
  ORDER_TRANSITIONS,
  ageBand,
  canAddItems,
  invoiceIssued,
  closeOutcome,
  closesOnSettle,
  hasBalanceDue,
  isClosedOrderStatus,
  TABLE_HOLDING_ORDER_STATUSES,
  canMoveItem,
  canMoveOrder,
  deriveOrderStatus,
  deriveReadiness,
  isKitchenLine,
  isOpenSelfReport,
  kitchenOverrideOf,
  requiresKitchenOf,
  resolveReadyToServe,
  lateByMinutes,
  nextItemStep,
  nextOrderVerb,
  previousItemStep,
  priorityWeight,
  statusLabel,
} from '../src';

const service = `${serviceSource}\n${orderConfigSource}\n${statusGuardsSource}`;


/** Parse the `{ key: ['a', 'b'], … }` literal that follows `marker` in the service source. */
function tableAfter(marker: string): Record<string, string[]> {
  const start = service.indexOf(marker);
  expect(start, `${marker} in order.service.ts`).toBeGreaterThan(-1);
  const body = service.slice(service.indexOf('{', start) + 1, service.indexOf('};', start));
  const out: Record<string, string[]> = {};
  for (const m of body.matchAll(/(\w+):\s*\[([^\]]*)\]/g)) {
    out[m[1]!] = [...m[2]!.matchAll(/'(\w+)'/g)].map((x) => x[1]!);
  }
  return out;
}

describe('transition tables match the API (CI diff)', () => {
  it('order transitions equal ORDER_STATUS_TRANSITIONS (updateOrderStatus)', () => {
    const api = tableAfter('const ORDER_STATUS_TRANSITIONS');
    expect(Object.keys(api).sort()).toEqual([...ORDER_STATUSES].sort());
    for (const s of ORDER_STATUSES) expect([...ORDER_TRANSITIONS[s]].sort()).toEqual(api[s]!.sort());
  });
  it('ORD-1: the API takes the direct table from this package for direct-flow types', () => {
    expect(service).toMatch(/orderFlowOf\(existing\.orderType\) === 'direct'\s*\?\s*DIRECT_ORDER_TRANSITIONS\[/);
  });
  it('item transitions equal ITEM_STATUS_TRANSITIONS', () => {
    const api = tableAfter('const ITEM_STATUS_TRANSITIONS');
    expect(Object.keys(api).sort()).toEqual([...ORDER_ITEM_STATUSES].sort());
    for (const s of ORDER_ITEM_STATUSES) expect([...ITEM_TRANSITIONS[s]].sort()).toEqual(api[s]!.sort());
  });
});

describe('canMoveOrder / canMoveItem', () => {
  it('offers Complete only where the table allows it', () => {
    expect(canMoveOrder('preparing', 'completed')).toBe(true);
    // Kitchen done (the KDS Complete) from any kitchen state (QA P0-1).
    expect(canMoveOrder('preparing', 'serving')).toBe(true);
    expect(canMoveOrder('active', 'serving')).toBe(true);
    expect(canMoveOrder('ready', 'completed')).toBe(true);
    expect(canMoveOrder('completed', 'ready')).toBe(false);
    expect(canMoveOrder('nonsense', 'ready')).toBe(false);
  });
  it('blocks item moves outside the kitchen statuses', () => {
    expect(canMoveItem('ready', 'served', 'ready')).toBe(true);
    expect(canMoveItem('ready', 'served', 'pending_approval')).toBe(false);
    expect(canMoveItem('ready', 'served', 'serving')).toBe(false);
    expect(canMoveItem('served', 'ready')).toBe(false);
    expect(canMoveItem('pending', 'served')).toBe(true);
  });
  it('steps items forward and back, always legally', () => {
    expect(nextItemStep('pending')).toBe('preparing');
    expect(nextItemStep('preparing')).toBe('ready');
    expect(nextItemStep('ready')).toBeNull();
    expect(previousItemStep('ready')).toBe('preparing');
    expect(previousItemStep('preparing')).toBe('pending');
    expect(previousItemStep('pending')).toBeNull();
    for (const s of ORDER_ITEM_STATUSES) {
      const n = nextItemStep(s);
      if (n) expect(canMoveItem(s, n)).toBe(true);
      const p = previousItemStep(s);
      if (p) expect(canMoveItem(s, p)).toBe(true);
    }
  });
});

describe('deriveReadiness', () => {
  it('ignores cancelled lines', () => {
    const r = deriveReadiness([{ status: 'cancelled' }, { status: 'ready' }, { status: 'served' }]);
    expect(r).toMatchObject({ total: 2, ready: 1, served: 1, allReady: true, allServed: false });
  });
  it('an order with only cancelled lines is never ready', () => {
    expect(deriveReadiness([{ status: 'cancelled' }]).allReady).toBe(false);
    expect(deriveReadiness([]).allReady).toBe(false);
  });
  it('mirrors the server deriveOrderStatus', () => {
    expect(deriveOrderStatus([{ status: 'preparing' }, { status: 'pending' }], 'active')).toBe('preparing');
    expect(deriveOrderStatus([{ status: 'ready' }, { status: 'cancelled' }], 'preparing')).toBe('ready');
    expect(deriveOrderStatus([{ status: 'served' }], 'ready')).toBe('serving');
    expect(deriveOrderStatus([{ status: 'pending' }], 'active')).toBeNull();
    expect(deriveOrderStatus([{ status: 'cancelled' }], 'active')).toBeNull();
  });
});

describe('ready to serve (no kitchen)', () => {
  it('the API derives order status through this package, so the two cannot drift', () => {
    expect(service).toMatch(/deriveOrderStatus as deriveStatusFromLines/);
    expect(service).toMatch(/return deriveStatusFromLines\(items, currentOrderStatus, orderType\)/);
  });
  it('resolves the item override, else the category, else needs prep', () => {
    expect(resolveReadyToServe({ requiresKitchen: false }, { requiresKitchen: true })).toBe(true);
    expect(resolveReadyToServe({ requiresKitchen: true }, { requiresKitchen: false })).toBe(false);
    expect(resolveReadyToServe({ requiresKitchen: null }, { requiresKitchen: false })).toBe(true);
    expect(resolveReadyToServe({}, { requiresKitchen: true })).toBe(false);
    expect(resolveReadyToServe({}, {})).toBe(false);
    expect(resolveReadyToServe(null, null)).toBe(false);
  });
  it('maps the tri-state override both ways', () => {
    expect(kitchenOverrideOf(undefined)).toBe('inherit');
    expect(kitchenOverrideOf(null)).toBe('inherit');
    expect(kitchenOverrideOf(false)).toBe('ready');
    expect(kitchenOverrideOf(true)).toBe('prep');
    for (const o of ['inherit', 'ready', 'prep'] as const) expect(kitchenOverrideOf(requiresKitchenOf(o))).toBe(o);
  });
  it('an order of only ready-to-serve lines is ready at once', () => {
    const items = [{ status: 'ready', readyToServe: true }, { status: 'ready', readyToServe: true }];
    expect(deriveOrderStatus(items, 'active')).toBe('ready');
    expect(deriveReadiness(items)).toMatchObject({ allReady: true, anyStarted: false, kitchen: 0 });
  });
  it('a mixed order waits only on its prep lines', () => {
    const rts = { status: 'ready', readyToServe: true };
    expect(deriveOrderStatus([{ status: 'pending' }, rts], 'active')).toBeNull();
    expect(deriveOrderStatus([{ status: 'pending' }, { status: 'served', readyToServe: true }], 'active')).toBeNull();
    expect(deriveOrderStatus([{ status: 'preparing' }, rts], 'active')).toBe('preparing');
    expect(deriveOrderStatus([{ status: 'ready' }, rts], 'preparing')).toBe('ready');
    // A legacy line created `ready` without the flag still counts as kitchen-started.
    expect(deriveOrderStatus([{ status: 'pending' }, { status: 'ready' }], 'active')).toBe('preparing');
    // The verb stays Start on a mixed order whose kitchen hasn't begun.
    expect(nextOrderVerb({ status: 'active', items: [{ status: 'pending' }, rts] })).toEqual({
      verb: 'start',
      to: 'preparing',
    });
  });
  it('a ready-to-serve line only moves to served', () => {
    expect(canMoveItem('ready', 'served', 'active', true)).toBe(true);
    expect(canMoveItem('ready', 'preparing', 'active', true)).toBe(false);
    expect(canMoveItem('ready', 'preparing', 'active', false)).toBe(true);
  });
  it('kitchen lines leave out ready-to-serve and cancelled lines', () => {
    expect(isKitchenLine({ status: 'pending' })).toBe(true);
    expect(isKitchenLine({ status: 'ready', readyToServe: true })).toBe(false);
    expect(isKitchenLine({ status: 'cancelled' })).toBe(false);
  });
  it('add-items is open on every accepted open order, cooking or not (QA P1-10)', () => {
    const rts = { status: 'ready', readyToServe: true };
    expect(canAddItems({ status: 'active', items: [{ status: 'preparing' }] })).toBe(true);
    expect(canAddItems({ status: 'ready', items: [rts] })).toBe(true);
    expect(invoiceIssued({ invoiceNumber: 'INV-1' })).toBe(true);
    expect(invoiceIssued({ invoicedAt: '2026-10-01', total: 250, paymentStatus: 'paid' })).toBe(true);
    // A zero-total order (only line voided, 100 % comp) is stamped but not invoiced.
    expect(invoiceIssued({ invoicedAt: '2026-10-01', total: 0, paymentStatus: 'paid' })).toBe(false);
    expect(invoiceIssued({ invoicedAt: '2026-10-01', total: 250, paymentStatus: 'pending' })).toBe(false);
    expect(invoiceIssued({})).toBe(false);
    // An issued invoice never changes (GST): no round on it, whatever the status.
    expect(canAddItems({ status: 'active', items: [], invoiced: true })).toBe(false);
    expect(canAddItems({ status: 'ready', items: [rts], invoiced: false })).toBe(true);
    expect(canAddItems({ status: 'serving', items: [{ status: 'served', readyToServe: true }] })).toBe(true);
    expect(canAddItems({ status: 'ready', items: [rts, { status: 'ready' }] })).toBe(true);
    expect(canAddItems({ status: 'preparing', items: [{ status: 'preparing' }] })).toBe(true);
    expect(canAddItems({ status: 'serving', items: [{ status: 'served' }] })).toBe(true);
    expect(canAddItems({ status: 'completed', items: [rts] })).toBe(false);
    expect(canAddItems({ status: 'cancelled', items: [rts] })).toBe(false);
    expect(canAddItems({ status: 'pending_approval', items: [rts] })).toBe(false);
  });
});

describe('kitchen done vs closed (QA P0-1)', () => {
  it('a close with money due means kitchen done until the kitchen is done', () => {
    expect(closeOutcome({ status: 'preparing', balanceDue: 120 })).toBe('kitchen_done');
    expect(closeOutcome({ status: 'ready', balanceDue: '120.00' })).toBe('kitchen_done');
    expect(closeOutcome({ status: 'serving', balanceDue: 120 })).toBe('unpaid');
    expect(closeOutcome({ status: 'serving', balanceDue: 120, closeUnpaid: true })).toBe('close');
    expect(closeOutcome({ status: 'serving', balanceDue: 0 })).toBe('close');
    expect(closeOutcome({ status: 'active', balanceDue: 0.004 })).toBe('close');
  });
  it('a settled kitchen-done order closes; a paid order still cooking does not', () => {
    expect(closesOnSettle({ status: 'serving', balanceDue: 0 })).toBe(true);
    // QA-5: a settled delivery order stays open while the rider has it.
    expect(
      closesOnSettle({ status: 'serving', balanceDue: 0, orderType: 'delivery', deliveryUnderWay: true }),
    ).toBe(false);
    expect(
      closesOnSettle({ status: 'serving', balanceDue: 0, orderType: 'delivery', deliveryUnderWay: false }),
    ).toBe(true);
    expect(closesOnSettle({ status: 'serving', balanceDue: 1 })).toBe(false);
    expect(closesOnSettle({ status: 'preparing', balanceDue: 0 })).toBe(false);
  });
  describe('a prepaid dine-in order at a table (QA-1 follow-up)', () => {
    const seated = { status: 'serving', balanceDue: 0, orderType: 'dine_in', tableId: 't-1' };
    it('stays open when it was paid before the kitchen was done', () => {
      expect(
        closesOnSettle({
          ...seated,
          settledAt: '2026-10-20T10:00:00Z',
          kitchenDoneAt: '2026-10-20T10:20:00Z',
        }),
      ).toBe(false);
      expect(closesOnSettle({ ...seated, paidAfterKitchenDone: false })).toBe(false);
      // Unknown order of events: the table is kept; staff close it.
      expect(closesOnSettle({ ...seated, kitchenDoneAt: '2026-10-20T10:20:00Z' })).toBe(false);
    });
    it('closes when it was paid at or after kitchen done, or the party left', () => {
      expect(
        closesOnSettle({
          ...seated,
          settledAt: '2026-10-20T10:30:00Z',
          kitchenDoneAt: '2026-10-20T10:20:00Z',
        }),
      ).toBe(true);
      expect(closesOnSettle({ ...seated, paidAfterKitchenDone: true })).toBe(true);
      expect(closesOnSettle({ ...seated, paidAfterKitchenDone: false, partyLeft: true })).toBe(true);
    });
    it('takeaway, online and dine-in without a table close as before', () => {
      for (const o of [
        { orderType: 'takeaway', tableId: null },
        { orderType: 'delivery', tableId: null },
        { orderType: 'dine_in', tableId: null },
      ]) {
        expect(closesOnSettle({ status: 'serving', balanceDue: 0, ...o, paidAfterKitchenDone: false })).toBe(true);
      }
    });
  });
  it('only open orders hold a table', () => {
    for (const s of ['pending_approval', 'active', 'preparing', 'ready', 'serving'])
      expect(TABLE_HOLDING_ORDER_STATUSES).toContain(s);
    for (const s of ['completed', 'cancelled', 'refunded']) {
      expect(TABLE_HOLDING_ORDER_STATUSES).not.toContain(s);
      expect(isClosedOrderStatus(s)).toBe(true);
    }
    expect(hasBalanceDue(null)).toBe(false);
    expect(hasBalanceDue('0.01')).toBe(true);
  });
});

describe('nextOrderVerb', () => {
  const v = (status: string, items: string[], orderType = 'takeaway') =>
    nextOrderVerb({ status, orderType, items: items.map((s) => ({ status: s })) });
  it('starts an untouched order', () => {
    expect(v('active', ['pending'])).toEqual({ verb: 'start', to: 'preparing' });
  });
  it('has no verb while cooking', () => {
    expect(v('preparing', ['preparing'])).toBeNull();
    expect(v('active', ['preparing', 'pending'])).toBeNull();
  });
  it('serves a ready dine-in order and completes a ready takeaway', () => {
    expect(v('ready', ['ready'], 'dine_in')).toEqual({ verb: 'serve', to: 'serving' });
    expect(v('ready', ['ready'])).toEqual({ verb: 'complete', to: 'completed' });
    expect(v('serving', ['served'], 'dine_in')).toEqual({ verb: 'complete', to: 'completed' });
  });
  it('never offers a verb on terminal or approval orders', () => {
    for (const s of ['completed', 'cancelled', 'refunded', 'pending_approval']) {
      expect(v(s, ['ready'])).toBeNull();
    }
  });
  it('completes any open order straight away without a kitchen display', () => {
    const nk = (status: string, items: string[], orderType = 'dine_in') =>
      nextOrderVerb({
        status,
        orderType,
        items: items.map((s) => ({ status: s })),
        kitchenDisplay: false,
      });
    for (const s of ['active', 'preparing', 'ready', 'serving']) {
      expect(nk(s, ['pending'])).toEqual({ verb: 'complete', to: 'completed' });
    }
    expect(nk('preparing', ['preparing', 'pending'], 'takeaway')).toEqual({
      verb: 'complete',
      to: 'completed',
    });
    for (const s of ['completed', 'cancelled', 'refunded', 'pending_approval']) {
      expect(nk(s, ['pending'])).toBeNull();
    }
  });
  it('every verb is a legal transition', () => {
    for (const s of ORDER_STATUSES)
      for (const items of [['pending'], ['preparing'], ['ready'], ['served']])
        for (const orderType of ['dine_in', 'takeaway'])
          for (const kitchenDisplay of [true, false]) {
            const next = nextOrderVerb({
              status: s,
              orderType,
              items: items.map((x) => ({ status: x })),
              kitchenDisplay,
            });
            if (next) expect(canMoveOrder(s, next.to)).toBe(true);
          }
  });
});

describe('time bands and lateness', () => {
  it('bands elapsed time at 10 and 15 minutes', () => {
    expect(ageBand(9 * 60_000)).toBe('normal');
    expect(ageBand(10 * 60_000)).toBe('warning');
    expect(ageBand(15 * 60_000)).toBe('critical');
  });
  it('is late only past the order target', () => {
    const now = Date.parse('2026-10-07T12:21:00Z');
    expect(lateByMinutes('2026-10-07T12:20:00Z', now)).toBe(1);
    expect(lateByMinutes('2026-10-07T12:30:00Z', now)).toBeNull();
    expect(lateByMinutes(null, now)).toBeNull();
  });
  it('weights priority', () => {
    expect(priorityWeight('urgent')).toBeGreaterThan(priorityWeight('high'));
    expect(priorityWeight(undefined)).toBe(1);
  });
});

describe('self-report and labels', () => {
  it('recognises an open self-report', () => {
    expect(isOpenSelfReport({ status: 'pending', idempotencyKey: 'self-report:o1' }, 'o1')).toBe(true);
    expect(isOpenSelfReport({ status: 'completed', idempotencyKey: 'self-report:o1' }, 'o1')).toBe(false);
    expect(isOpenSelfReport({ status: 'pending', idempotencyKey: 'abc' }, 'o1')).toBe(false);
  });
  it('labels every status value without snake_case', () => {
    for (const s of ORDER_STATUSES) expect(ORDER_STATUS_META[s].label).not.toMatch(/_/);
    for (const s of ORDER_ITEM_STATUSES) expect(ITEM_STATUS_META[s].label).not.toMatch(/_/);
    for (const s of ORDER_PAYMENT_STATUSES) expect(ORDER_PAYMENT_STATUS_META[s].label).not.toMatch(/_/);
    expect(statusLabel(ORDER_STATUS_META, 'something_new')).toBe('Something new');
  });
});
