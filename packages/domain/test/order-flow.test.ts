// The API's own state machine, read as text so a drift fails CI.
import service from '../../../apps/api/src/modules/order/order.service.ts?raw';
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
  canMoveItem,
  canMoveOrder,
  deriveOrderStatus,
  deriveReadiness,
  isOpenSelfReport,
  lateByMinutes,
  nextItemStep,
  nextOrderVerb,
  previousItemStep,
  priorityWeight,
  statusLabel,
} from '../src';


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
  it('order transitions equal updateOrderStatus validTransitions', () => {
    const api = tableAfter('const validTransitions');
    expect(Object.keys(api).sort()).toEqual([...ORDER_STATUSES].sort());
    for (const s of ORDER_STATUSES) expect([...ORDER_TRANSITIONS[s]].sort()).toEqual(api[s]!.sort());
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
    expect(canMoveOrder('preparing', 'serving')).toBe(false);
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
