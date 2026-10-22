import { describe, expect, it, vi } from 'vitest';
import {
  accountOrderFilter,
  createCustomerClient,
  fetchAccountOrders,
  fetchTrackedReceipt,
  parseReorderResult,
  parseStoreMenu,
  parseTrackedOrder,
  parseTrackedReceipt,
  receiptPath,
  reorder,
  reorderDiff,
  trackerWindow,
} from '../src';

/** CX4: order filters, the tracker as order detail, the reorder diff and the receipt. */

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

function client(body: unknown) {
  const fetchFn = vi.fn(async (_req: Request) => json(body));
  return { c: createCustomerClient({ baseUrl: 'http://api.test', fetch: fetchFn as unknown as typeof fetch }), fetchFn };
}

describe('account order filters', () => {
  it('reads only the known filters from a URL', () => {
    expect(accountOrderFilter('active')).toBe('active');
    expect(accountOrderFilter('completed')).toBe('completed');
    expect(accountOrderFilter('cancelled')).toBe('cancelled');
    expect(accountOrderFilter('refunded')).toBeNull();
    expect(accountOrderFilter(null)).toBeNull();
  });

  it('sends `status=` with the business filter', async () => {
    const { c, fetchFn } = client({ orders: [], nextCursor: null });
    await fetchAccountOrders(c, { slug: 'apla', status: 'cancelled', limit: 20 });
    const url = new URL((fetchFn.mock.calls[0][0] as Request).url);
    expect(Object.fromEntries(url.searchParams)).toEqual({ limit: '20', business: 'apla', status: 'cancelled' });
  });

  it('no status = the whole list', async () => {
    const { c, fetchFn } = client({ orders: [], nextCursor: null });
    await fetchAccountOrders(c, { status: null });
    const url = new URL((fetchFn.mock.calls[0][0] as Request).url);
    expect(url.searchParams.has('status')).toBe(false);
  });
});

describe('tracker as order detail', () => {
  it('parses the refund started and the delivery window', () => {
    const o = parseTrackedOrder({
      order: {
        id: 'o',
        status: 'cancelled',
        refund: { amount: 378, startedAt: '2026-10-21T10:00:00.000Z', completed: false },
        deliveryEta: { from: '2026-10-22T14:40:00.000Z', to: '2026-10-22T14:55:00.000Z' },
      },
    });
    expect(o.refund).toEqual({ amount: 378, startedAt: '2026-10-21T10:00:00.000Z', completed: false });
    expect(o.deliveryEta).toEqual({ from: '2026-10-22T14:40:00.000Z', to: '2026-10-22T14:55:00.000Z' });
  });

  it('an older API (or garbage) is null, never a zero refund', () => {
    const o = parseTrackedOrder({ order: { id: 'o', refund: { amount: 0, startedAt: 'x' }, deliveryEta: { from: 'x' } } });
    expect(o.refund).toBeNull();
    expect(o.deliveryEta).toBeNull();
  });

  it('says a window once with the shared am/pm', () => {
    expect(trackerWindow({ from: '2026-10-22T14:40:00.000Z', to: '2026-10-22T14:55:00.000Z' })).toBe('8:10–8:25 pm');
    expect(trackerWindow({ from: '2026-10-22T06:20:00.000Z', to: '2026-10-22T06:35:00.000Z' })).toBe('11:50 am–12:05 pm');
  });

  it('the receipt lives under the tracker', () => {
    expect(receiptPath('ab c')).toBe('/order/track/ab%20c/receipt');
  });
});

const MENU = parseStoreMenu({
  categories: [
    {
      id: 'c',
      name: 'Mains',
      items: [
        { id: 'm-paneer', name: 'Paneer tikka', price: 250, isAvailable: true },
        { id: 'm-chai', name: 'Masala chai', price: 60, isAvailable: true },
        { id: 'm-burger', name: 'Burger', price: 150, isAvailable: true },
        { id: 'm-off', name: 'Kulfi', price: 90, isAvailable: false },
      ],
    },
  ],
});

describe('reorder diff', () => {
  const result = parseReorderResult({
    slug: 'apla',
    items: [
      { menuItemId: 'm-paneer', name: 'Paneer tikka', quantity: 2, basePrice: 250, unitPrice: 250, previousUnitPrice: 200, priceChanged: true },
      { menuItemId: 'm-chai', name: 'Masala chai', quantity: 3, basePrice: 60, unitPrice: 60, previousUnitPrice: 60 },
      { menuItemId: 'm-burger', name: 'Burger', quantity: 1, basePrice: 150, unitPrice: 150, previousUnitPrice: 190, optionsChanged: true },
      // The API thought it on sale; this page's menu says not.
      { menuItemId: 'm-off', name: 'Kulfi', quantity: 1, basePrice: 90, unitPrice: 90 },
    ],
    unavailable: [{ name: 'Lassi', reason: 'removed' }],
  });

  it('splits the order into cart lines, price changes, re-customise and unavailable', () => {
    const d = reorderDiff(result, MENU);
    expect(d.add.map((a) => a.line.menuItemId)).toEqual(['m-paneer', 'm-chai', 'm-burger']);
    expect(d.priceChanges).toEqual([{ menuItemId: 'm-paneer', name: 'Paneer tikka', quantity: 2, from: 200, to: 250 }]);
    expect(d.optionsChanged).toEqual([{ menuItemId: 'm-burger', name: 'Burger' }]);
    expect(d.unavailable).toEqual([
      { name: 'Lassi', reason: 'removed' },
      { name: 'Kulfi', reason: 'unavailable' },
    ]);
    expect(d.clean).toBe(false);
  });

  it('is clean when nothing changed', () => {
    const d = reorderDiff(
      parseReorderResult({
        items: [{ menuItemId: 'm-chai', name: 'Masala chai', quantity: 1, basePrice: 60, unitPrice: 60, previousUnitPrice: 60 }],
        unavailable: [],
      }),
      MENU,
    );
    expect(d.clean).toBe(true);
    expect(d.add).toHaveLength(1);
  });

  it('a price change flagged by the server but without a past price is not invented', () => {
    const d = reorderDiff(
      parseReorderResult({
        items: [{ menuItemId: 'm-chai', name: 'Masala chai', quantity: 1, basePrice: 60, unitPrice: 60, priceChanged: true }],
      }),
      MENU,
    );
    expect(d.priceChanges).toEqual([]);
  });

  it('parses an older API that sent plain names for unavailable', () => {
    const r = parseReorderResult({ items: [], unavailable: ['Lassi'] });
    expect(r.unavailable).toEqual([{ name: 'Lassi', reason: 'removed' }]);
  });

  it('calls the reorder endpoint and parses money as numbers', async () => {
    const { c, fetchFn } = client({
      slug: 'apla',
      items: [{ menuItemId: 'm-chai', name: 'Chai', quantity: '2', basePrice: '60', unitPrice: '60.00', previousUnitPrice: '55' }],
      unavailable: [],
    });
    const r = await reorder(c, 'o-1');
    expect(new URL((fetchFn.mock.calls[0][0] as Request).url).pathname).toBe(
      '/api/v1/customer-auth/me/orders/o-1/reorder',
    );
    expect(r.items[0]).toMatchObject({ quantity: 2, unitPrice: 60, previousUnitPrice: 55, priceChanged: false });
  });
});

describe('receipt', () => {
  const raw = {
    business: {
      name: 'Chai Point',
      slug: 'chai-point',
      logo: null,
      legalName: 'Chai Point LLP',
      gstin: '27AAPFU0939F1ZV',
      address: '12 MG Road, Pune',
      phone: '020 1234 5678',
      palette: 'graphite',
      timezone: 'Asia/Kolkata',
    },
    order: {
      orderNumber: 'ORD-AB12-9F21',
      callNumber: '41',
      orderType: 'takeaway',
      status: 'completed',
      paymentStatus: 'paid',
      tableNumber: null,
      currency: 'INR',
      createdAt: '2026-10-21T09:00:00.000Z',
      invoice: { number: 'INV2627/000123', invoicedAt: '2026-10-21T09:10:00.000Z', suppliedAt: null },
      taxRegime: 'regular',
    },
    lines: [
      {
        name: 'Paneer tikka',
        translations: { hi: { name: 'पनीर टिक्का' } },
        quantity: 2,
        unitPrice: 200,
        totalPrice: 400,
        modifiers: ['Full'],
        removals: ['Onion'],
      },
    ],
    pricing: {
      subtotal: 400,
      discountAmount: 40,
      pointsDiscount: 0,
      couponCode: 'WELCOME10',
      serviceCharge: 0,
      deliveryFee: 0,
      taxAmount: 18,
      taxLines: [
        { name: 'CGST', amount: 9 },
        { name: 'SGST', amount: 9 },
      ],
      taxNote: null,
      total: 378,
    },
    payments: [{ method: 'upi', amount: 378, refundedAmount: 0, paidAt: '2026-10-21T09:10:00.000Z' }],
    totals: { paid: 378, refunded: 0, netPaid: 378, tips: 0, balanceDue: 0 },
    refund: null,
    storefront: { theme: { mode: 'auto' }, languages: { offered: ['en', 'hi'], default: 'en' } },
  };

  it('parses every server figure as given (nothing summed)', () => {
    const r = parseTrackedReceipt(raw);
    expect(r.pricing.total).toBe(378);
    expect(r.pricing.taxLines).toEqual([
      { name: 'CGST', amount: 9 },
      { name: 'SGST', amount: 9 },
    ]);
    expect(r.lines[0]).toMatchObject({ options: ['Full'], removals: ['Onion'], translations: { hi: { name: 'पनीर टिक्का' } } });
    expect(r.order.invoice?.number).toBe('INV2627/000123');
    expect(r.payments[0]).toMatchObject({ method: 'upi', amount: 378, tipAmount: 0 });
    expect(r.storefront.languages.offered).toEqual(['en', 'hi']);
  });

  it('fetches by token from the public receipt route', async () => {
    const { c, fetchFn } = client(raw);
    const r = await fetchTrackedReceipt(c, 'tok-1');
    expect(new URL((fetchFn.mock.calls[0][0] as Request).url).pathname).toBe(
      '/api/v1/public/order/track/tok-1/receipt',
    );
    expect(r.business.gstin).toBe('27AAPFU0939F1ZV');
  });
});
