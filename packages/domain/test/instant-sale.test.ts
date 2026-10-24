import { describe, expect, it } from 'vitest';
import {
  INSTANT_SALE_MAX_TENDERS,
  applyCommand,
  counterSaleRule,
  localOrderFromServer,
  offlineFieldsOf,
  rebaseOrder,
  settlesAtCreate,
  type OfflineCommand,
  type OfflineCommandKind,
  type OfflineOrdersState,
  type ReducerContext,
} from '../src';

// ORD-3: the instant sale (a counter order created, paid and closed at once).

describe('instant sale rules', () => {
  it('only the direct flow settles at create', () => {
    expect(settlesAtCreate('counter')).toBe(true);
    expect(settlesAtCreate('service')).toBe(true);
    for (const t of ['dine_in', 'takeaway', 'delivery', 'online', null, undefined, 'x']) {
      expect(settlesAtCreate(t)).toBe(false);
    }
  });

  it('counter is instant-only in food businesses and open elsewhere; unknown is the safe reading', () => {
    for (const t of ['restaurant', 'cafe', 'bar', 'food_truck', 'RESTAURANT']) {
      expect(counterSaleRule(t)).toBe('instant');
    }
    for (const t of ['retail', 'salon', 'spa', 'gym', 'clinic', 'other']) {
      expect(counterSaleRule(t)).toBe('open');
    }
    for (const t of [null, undefined, '', 'bakery']) expect(counterSaleRule(t)).toBe('instant');
  });

  it('offline.paymentIds: UUIDs, distinct, 1..max', () => {
    const id = (n: number) => `0192f3a1-7c00-7abc-8def-50000000000${n}`;
    expect(offlineFieldsOf({ offline: { paymentIds: [id(1).toUpperCase(), id(2)] } })).toEqual({
      paymentIds: [id(1), id(2)],
    });
    expect(offlineFieldsOf({ offline: { paymentIds: [] } })).toBeNull();
    expect(offlineFieldsOf({ offline: { paymentIds: [id(1), id(1)] } })).toBeNull();
    expect(offlineFieldsOf({ offline: { paymentIds: ['nope'] } })).toBeNull();
    const many = Array.from({ length: INSTANT_SALE_MAX_TENDERS + 1 }, (_, i) =>
      `0192f3a1-7c00-7abc-8def-5000000000${String(i).padStart(2, '0')}`,
    );
    expect(offlineFieldsOf({ offline: { paymentIds: many } })).toBeNull();
  });
});

describe('offline reducer: order.create with settle', () => {
  const ctx: ReducerContext = {
    menu: {
      revision: 1,
      items: [
        { id: 'm-cola', name: 'Cola', price: 40, categoryId: 'c-cold' },
        { id: 'm-chips', name: 'Chips', price: 25, categoryId: 'c-cold' },
      ],
      categories: [{ id: 'c-cold', requiresKitchen: true }],
    },
    tax: { mode: 'flat' },
    taxDefaults: { regimeDefaultRate: 5, flatRate: 5 },
    serviceChargeRate: 10,
  };
  const ORDER = '0192f3a1-7c00-7abc-8def-0000000000b1';
  const L1 = '0192f3a1-7c00-7abc-8def-1000000000b1';
  const L2 = '0192f3a1-7c00-7abc-8def-1000000000b2';
  const P1 = '0192f3a1-7c00-7abc-8def-2000000000b1';
  const P2 = '0192f3a1-7c00-7abc-8def-2000000000b2';
  let seq = 0;
  function cmd(kind: OfflineCommandKind, payload: Record<string, unknown>): OfflineCommand {
    seq += 1;
    return {
      v: 1,
      id: `0192f3a1-7c00-7abc-8def-4000000000${String(seq).padStart(2, '0')}`,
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
  // 40 + 2×25 = 90, 5 % tax = 4.50 → 94.50.
  const items = [
    { menuItemId: 'm-cola', name: 'Cola', quantity: 1, basePrice: 40 },
    { menuItemId: 'm-chips', name: 'Chips', quantity: 2, basePrice: 25 },
  ];
  const sale = (
    orderType: string,
    payments: Array<Record<string, unknown>>,
    paymentIds: string[] | null = payments.map((_, i) => [P1, P2][i]!),
  ) =>
    cmd('order.create', {
      orderType,
      items,
      settle: { payments },
      offline: { orderId: ORDER, lineIds: [L1, L2], ...(paymentIds && { paymentIds }) },
    });

  it('one cash tender: paid in full, closed, lines served, the payment id counted', () => {
    const o = applyCommand({}, sale('counter', [{ method: 'cash', amount: 94.5, cashReceived: 100 }]), ctx)[
      ORDER
    ]!;
    expect(o.pricing.total).toBe(94.5);
    expect(o.amountPaid).toBe(94.5);
    expect(o.balanceDue).toBe(0);
    expect(o.paymentStatus).toBe('paid');
    expect(o.status).toBe('completed');
    expect(o.paymentIds).toEqual([P1]);
    expect(o.items.map((i) => i.status)).toEqual(['served', 'served']);
  });

  it('split tenders add up; each id once', () => {
    const o = applyCommand(
      {},
      sale('counter', [
        { method: 'cash', amount: 50 },
        { method: 'upi', amount: 44.5 },
      ]),
      ctx,
    )[ORDER]!;
    expect(o.paymentIds).toEqual([P1, P2]);
    expect(o.amountPaid).toBe(94.5);
    expect(o.status).toBe('completed');
  });

  it('short of the bill (the device priced from an older menu): part paid, stays open', () => {
    const o = applyCommand({}, sale('counter', [{ method: 'cash', amount: 90 }]), ctx)[ORDER]!;
    expect(o.paymentStatus).toBe('partial');
    expect(o.balanceDue).toBe(4.5);
    expect(o.status).toBe('active');
  });

  it('more cash than the bill is still all counted (never refused offline)', () => {
    const o = applyCommand({}, sale('counter', [{ method: 'cash', amount: 100 }]), ctx)[ORDER]!;
    expect(o.amountPaid).toBe(100);
    expect(o.balanceDue).toBe(0);
    expect(o.status).toBe('completed');
  });

  it('a kitchen-flow type with settle stays a plain create (the server refuses it)', () => {
    const o = applyCommand({}, sale('takeaway', [{ method: 'cash', amount: 94.5 }]), ctx)[ORDER]!;
    expect(o.amountPaid).toBe(0);
    expect(o.status).toBe('active');
    expect(o.items.map((i) => i.status)).toEqual(['pending', 'pending']);
  });

  it('without paymentIds the command id keys each tender (still once each)', () => {
    const c = sale('counter', [{ method: 'cash', amount: 94.5 }], null);
    const o = applyCommand({}, c, ctx)[ORDER]!;
    expect(o.paymentIds).toEqual([`${c.id}:0`]);
  });

  it('rebase over the server copy that holds the payments never counts them twice', () => {
    const c = sale('counter', [{ method: 'cash', amount: 94.5 }]);
    const server = localOrderFromServer({
      id: ORDER,
      orderNumber: 'ORD-1',
      orderType: 'counter',
      status: 'completed',
      paymentStatus: 'paid',
      balanceDue: 0,
      pricing: { subtotal: 90, discountAmount: 0, serviceCharge: 0, taxRate: 5, taxAmount: 4.5, total: 94.5 },
      items: [
        { id: L1, menuItemId: 'm-cola', name: 'Cola', quantity: 1, basePrice: 40, totalPrice: 40, status: 'served' },
        { id: L2, menuItemId: 'm-chips', name: 'Chips', quantity: 2, basePrice: 25, totalPrice: 50, status: 'served' },
      ],
      payments: [{ id: P1 }],
    })!;
    const o = rebaseOrder(server, [c], ctx)!;
    expect(o.amountPaid).toBe(94.5);
    expect(o.paymentIds).toEqual([P1]);
    expect(o.status).toBe('completed');
  });

  it('the same create twice is a no-op', () => {
    const c = sale('counter', [{ method: 'cash', amount: 94.5 }]);
    const s1: OfflineOrdersState = applyCommand({}, c, ctx);
    expect(applyCommand(s1, c, ctx)).toBe(s1);
  });
});
