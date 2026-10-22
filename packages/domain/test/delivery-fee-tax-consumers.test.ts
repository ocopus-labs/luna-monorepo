import { describe, expect, it } from 'vitest';
import {
  DELIVERY_FEE_TAX_LINE_ID,
  computeSplitShare,
  localOrderFromServer,
  priceOrder,
  rebaseOrder,
  type OfflineCommand,
  type ReducerContext,
  type SplitOrderInput,
} from '../src';

/**
 * CX5 (plan §4.13): the taxed delivery fee survives every consumer of the
 * stored pricing: an offline device's re-price (as the server's re-price
 * does) and a split by items (the fee's GST travels with the fee).
 */

const GST = { mode: 'regime' as const, regime: 'gst_india' as const, regionCode: 'MH', placeOfSupply: 'MH' };

describe('offline re-price keeps the fee GST', () => {
  const ctx: ReducerContext = {
    menu: { revision: 1, items: [{ id: 'm-thali', name: 'Thali', price: 60, categoryId: 'c' }], categories: [] },
    tax: { mode: 'flat' },
    taxDefaults: { regimeDefaultRate: 5, flatRate: 5 },
  };
  const ORDER = '0192f3a1-7c00-7abc-8def-000000000099';
  const LINE = '0192f3a1-7c00-7abc-8def-100000000099';
  const NEW = '0192f3a1-7c00-7abc-8def-100000000098';
  const server = {
    id: ORDER,
    orderType: 'delivery',
    status: 'active',
    items: [{ id: LINE, menuItemId: 'm-thali', name: 'Thali', quantity: 1, basePrice: 100, totalPrice: 100, status: 'pending', taxRate: 5 }],
    pricing: priceOrder({
      lines: [{ id: LINE, name: 'Thali', amount: 100, taxRate: 5 }],
      deliveryFee: 40,
      deliveryFeeTaxed: true,
      tax: { mode: 'flat' },
    }),
    balanceDue: 147,
    payments: [],
  };
  const addItem: OfflineCommand = {
    v: 1,
    id: '0192f3a1-7c00-7abc-8def-200000000099',
    businessId: 'b-1',
    deviceId: 'd-1',
    seq: 1,
    prevHash: '',
    actorUserId: 'u-1',
    capturedAt: '2026-10-22T10:00:00.000Z',
    clock: { skewMs: 0, highWater: '2026-10-22T10:00:00.000Z' },
    grantId: 'g-1',
    menuRevision: 1,
    kind: 'order.addItems',
    dependsOn: [],
    payload: { orderId: ORDER, items: [{ menuItemId: 'm-thali', name: 'Thali', quantity: 1 }], offline: { lineIds: [NEW] } },
    sig: 'x',
  };

  it('a server copy keeps deliveryFeeTaxed', () => {
    const local = localOrderFromServer(server)!;
    expect(local.pricing.deliveryFeeTaxed).toBe(true);
    expect(local.pricing.deliveryFeeTax).toBe(2);
  });

  it('adding a line offline prices like the server: 160 + 8 + 40 + 2', () => {
    const local = localOrderFromServer(server)!;
    const rebased = rebaseOrder(local, [addItem], ctx)!;
    const serverReprice = priceOrder({
      lines: [
        { id: LINE, name: 'Thali', amount: 100, taxRate: 5 },
        { id: NEW, name: 'Thali', amount: 60, taxRate: 5 },
      ],
      deliveryFee: 40,
      deliveryFeeTaxed: true,
      tax: { mode: 'flat' },
    });
    expect(rebased.pricing.total).toBe(serverReprice.total);
    expect(rebased.pricing.total).toBe(210);
    expect(rebased.pricing.deliveryFeeTax).toBe(2);
  });
});

describe('split by items carries the fee GST with the fee', () => {
  const LINES = [
    { id: 'l1', name: 'Biryani', quantity: 1, totalPrice: 300, taxRate: 5 },
    { id: 'l2', name: 'Raita', quantity: 1, totalPrice: 100, taxRate: 5 },
  ];
  const pricing = priceOrder({
    lines: LINES.map((l) => ({ id: l.id, name: l.name, amount: l.totalPrice, taxRate: l.taxRate })),
    deliveryFee: 40,
    deliveryFeeTaxed: true,
    tax: GST,
  });
  const order = {
    lines: LINES.map((l) => ({ ...l, status: 'pending' })),
    pricing,
    balanceDue: pricing.total,
  } satisfies SplitOrderInput;

  it('the first part (half the items) gets half the fee and half its GST', () => {
    const fee = pricing.taxBreakdown!.items.find((i) => i.itemId === DELIVERY_FEE_TAX_LINE_ID)!;
    expect(fee.totalTax).toBe(2);
    const r = computeSplitShare(order, [], { mode: 'items', lines: [{ lineId: 'l2', quantity: 1 }] });
    if (!r.ok) throw new Error('expected a share');
    // l2 is 100 of 400: a quarter of the fee (10) and of its GST (0.50).
    expect(r.share.deliveryFee).toBe(10);
    const l2 = pricing.taxBreakdown!.items.find((i) => i.itemId === 'l2')!;
    const lineTax = l2.components.reduce((s, c) => s + c.amount, 0);
    const shareTax = r.share.taxLines.reduce((s, t) => s + t.amount, 0);
    expect(Math.round((shareTax - lineTax) * 100) / 100).toBe(0.5);
  });
});
