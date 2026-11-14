import { describe, expect, it } from 'vitest';
import {
  cartHash,
  createBody,
  emptyCart,
  parseKot,
  parseOrder,
  parsePosMenu,
  parsePosOrder,
  parseQuote,
  quoteBody,
  setContext,
  type PosCart,
} from '../src';

// AG-05: an app (Swiggy/Zomato) order on the till. The cart only says which
// app and its id; the server decides the tax, the price and the payment.

const menu = parsePosMenu(
  {
    menuVersion: 1,
    totalCategories: 1,
    totalItems: 1,
    totalModifierGroups: 0,
    categories: [
      { id: 'c', name: 'Mains', sortOrder: 0, isActive: true, createdAt: '', updatedAt: '' },
    ],
    modifierGroups: [],
    items: [
      {
        id: 'i-biryani',
        name: 'Biryani',
        price: 300,
        categoryId: 'c',
        isAvailable: true,
        sortOrder: 0,
        createdAt: '',
        updatedAt: '',
      },
    ],
  },
  'INR',
);

const withLine = (cart: PosCart): PosCart => ({
  ...cart,
  lines: [
    {
      lineId: 'l1',
      menuItemId: 'i-biryani',
      name: 'Biryani',
      quantity: 1,
      resolvedAt: 1,
      issue: null,
      sizeId: null,
      spiceLevelId: null,
      addOnIds: [],
      groups: {},
      removals: [],
      notes: '',
    },
  ],
});

const swiggy = { channel: 'swiggy' as const, externalOrderId: '#4521' };

describe('cart: an app order', () => {
  it('sends the source and app on the quote, and the app id on the create', () => {
    const cart = withLine(setContext(emptyCart('takeaway'), { app: swiggy }));
    expect(quoteBody(cart, menu)).toMatchObject({
      orderSource: 'aggregator',
      channel: 'swiggy',
      orderType: 'takeaway',
    });
    expect(quoteBody(cart, menu)).not.toHaveProperty('externalOrderId');
    expect(createBody(cart, menu, 'key-1')).toMatchObject({
      orderSource: 'aggregator',
      channel: 'swiggy',
      externalOrderId: '#4521',
      idempotencyKey: 'key-1',
    });
  });

  it('drops a table, customer, coupon and points, and never stays dine-in', () => {
    let cart = setContext(emptyCart('dine_in'), {
      tableId: 't-1',
      customerId: 'cus-1',
      couponCode: 'SAVE',
      pointsToRedeem: 100,
    });
    cart = setContext(cart, { app: swiggy });
    expect(cart).toMatchObject({
      orderType: 'delivery',
      tableId: null,
      customerId: null,
      couponCode: null,
      pointsToRedeem: null,
    });
  });

  it('choosing another order type leaves the app; a plain cart sends no source', () => {
    let cart = withLine(setContext(emptyCart('takeaway'), { app: swiggy }));
    cart = setContext(cart, { orderType: 'dine_in' });
    expect(cart.app).toBeNull();
    const body = quoteBody(cart, menu);
    expect(body).not.toHaveProperty('orderSource');
    expect(body).not.toHaveProperty('channel');
  });

  it('a new app or app id is a new cart hash (the quote must be refetched)', () => {
    const plain = withLine(emptyCart('delivery'));
    const app = setContext(plain, { app: swiggy });
    const other = setContext(plain, { app: { channel: 'zomato', externalOrderId: '#4521' } });
    expect(cartHash(app, 1)).not.toBe(cartHash(plain, 1));
    expect(cartHash(other, 1)).not.toBe(cartHash(app, 1));
    // An untouched cart keeps its hash (and its attempt key).
    expect(cartHash(plain, 1)).toBe(cartHash(withLine(emptyCart('delivery')), 1));
  });
});

describe('reading app orders back', () => {
  it('the quote says when GST is the operator’s', () => {
    const q = parseQuote({
      currency: 'INR',
      pricing: { subtotal: 300, taxAmount: 0, discountAmount: 0, total: 300, taxRate: 0 },
      lines: [],
      taxRegime: 'ecom_9_5',
      taxNote: 'Tax paid by Swiggy (9(5))',
    });
    expect(q).toMatchObject({ taxRegime: 'ecom_9_5', taxNote: 'Tax paid by Swiggy (9(5))' });
    expect(q.pricing.taxMinor).toBe(0n);
    // An older server: regular, no note.
    const old = parseQuote({
      currency: 'INR',
      pricing: { subtotal: 300, taxAmount: 15, discountAmount: 0, total: 315, taxRate: 5 },
      lines: [],
    });
    expect(old).toMatchObject({ taxRegime: 'regular', taxNote: null });
  });

  it('orders carry the app and its id; an unknown channel is ignored', () => {
    const order = parsePosOrder({
      id: 'o-1',
      orderNumber: 'ORD-1',
      currency: 'INR',
      balanceDue: '0.00',
      pricing: { total: 300 },
      items: [],
      orderSource: 'aggregator',
      channel: 'zomato',
      externalOrderId: '991',
      taxRegime: 'ecom_9_5',
    });
    expect(order).toMatchObject({
      channel: 'zomato',
      externalOrderId: '991',
      taxRegime: 'ecom_9_5',
      balanceDueMinor: 0n,
    });
    const view = parseOrder({ id: 'o-2', channel: 'ubereats', externalOrderId: 'x' });
    expect(view).toMatchObject({ channel: null, externalOrderId: null, taxRegime: 'regular' });
  });

  it('the KOT header names the app and its id', () => {
    const kot = parseKot({
      message: 'ok',
      kot: {
        orderNumber: 'ORD-1',
        orderType: 'delivery',
        orderSource: 'aggregator',
        channel: 'swiggy',
        externalOrderId: '4521',
        items: [],
        createdAt: '2026-10-12T10:00:00Z',
        printedAt: '2026-10-12T10:00:00Z',
        isReprint: false,
        round: 1,
      },
    });
    expect(kot.appHeader).toBe('SWIGGY #4521');
    const till = parseKot({
      message: 'ok',
      kot: {
        orderNumber: 'ORD-2',
        orderType: 'takeaway',
        items: [],
        createdAt: '2026-10-12T10:00:00Z',
        printedAt: '2026-10-12T10:00:00Z',
        isReprint: false,
        round: 1,
      },
    });
    expect(till.appHeader).toBeNull();
  });
});
