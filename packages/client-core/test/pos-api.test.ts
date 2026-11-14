import { describe, expect, it } from 'vitest';
import {
  addToCart,
  choiceErrors,
  defaultChoices,
  emptyCart,
  flagLine,
  isPriceChange,
  lineErrorFrom,
  lineErrorMessage,
  parseKot,
  parsePosMenu,
  parseQuote,
  parseReceipt,
  toggleGroupOption,
  type PosCart,
} from '../src';

// The POS API batch (#52): option availability, server group bounds, quote
// lines, the per-order receipt, the KOT and `ORDER_ITEM_INVALID` mapping.

const group = (id: string, extra: Record<string, unknown>, options: { id: string; name: string; price: number; isAvailable?: boolean }[]) => ({
  id,
  sortOrder: 0,
  createdAt: '',
  updatedAt: '',
  options: options.map((o, i) => ({ ...o, sortOrder: i })),
  ...extra,
});

const menu = parsePosMenu(
  {
    menuVersion: 3,
    totalCategories: 1,
    totalItems: 2,
    totalModifierGroups: 2,
    categories: [{ id: 'c', name: 'Mains', sortOrder: 0, isActive: true, createdAt: '', updatedAt: '' }],
    modifierGroups: [
      group('g-chutney', { name: 'Chutneys', required: true, multiSelect: true, minSelections: 1, maxSelections: 2 }, [
        { id: 'o-mint', name: 'Mint', price: 0 },
        { id: 'o-garlic', name: 'Garlic', price: 15, isAvailable: false },
        { id: 'o-tamarind', name: 'Tamarind', price: 10 },
      ]),
      // Single-select, but with an explicit maximum of 2: the server allows 2.
      group('g-base', { name: 'Base', required: false, multiSelect: false, maxSelections: 2 }, [
        { id: 'b-rice', name: 'Rice', price: 0 },
        { id: 'b-millet', name: 'Millet', price: 0 },
      ]),
    ],
    items: [
      { id: 'i-dosa', name: 'Masala dosa', price: 120, categoryId: 'c', isAvailable: true, sortOrder: 0, modifierGroupIds: ['g-chutney', 'g-base'], createdAt: '', updatedAt: '' },
      { id: 'i-chai', name: 'Masala chai', price: 40, categoryId: 'c', isAvailable: true, sortOrder: 1, createdAt: '', updatedAt: '' },
    ],
  },
  'INR',
);
const dosa = menu.byId.get('i-dosa')!;
const chai = menu.byId.get('i-chai')!;

describe('option availability and group bounds', () => {
  it('an option switched off can be seen but not picked, and blocks a line that has it', () => {
    const chutneys = dosa.groups[0]!;
    expect(chutneys.options.find((o) => o.id === 'o-garlic')!.isAvailable).toBe(false);
    const c = defaultChoices(dosa);
    expect(toggleGroupOption(c, chutneys, 'o-garlic')).toBe(c);
    expect(choiceErrors(dosa, { ...c, groups: { 'g-chutney': ['o-garlic'] } })['group:g-chutney']).toMatch(
      /off right now/,
    );
  });

  it('applies group bounds exactly as the server does', () => {
    expect(dosa.groups[0]).toMatchObject({ min: 1, max: 2 });
    expect(dosa.groups[1]).toMatchObject({ id: 'g-base', min: 0, max: 2 });
  });
});

describe('server documents', () => {
  it('reads the quote lines in minor units', () => {
    const q = parseQuote({
      currency: 'INR',
      pricing: { subtotal: 300, taxAmount: 15, discountAmount: 0, total: 315, taxRate: 5 },
      lines: [
        { lineIndex: 0, menuItemId: 'i-dosa', name: 'Masala dosa', quantity: 2, basePrice: 120, modifierUnitPrice: 30, totalPrice: 300, taxRate: 5 },
      ],
    });
    expect(q.lines[0]).toMatchObject({ lineIndex: 0, unitMinor: 15000n, totalMinor: 30000n });
    expect(q.pricing.totalMinor).toBe(31500n);
  });

  it('reads the per-order receipt with its GST lines and cash change', () => {
    const r = parseReceipt({
      receipt: {
        business: { name: 'Chai Point', gstin: '29ABCDE1234F1Z5' },
        order: { id: 'o1', orderNumber: 'ORD-1', dailyNumber: 7, invoiceNumber: null, orderType: 'takeaway', status: 'active', paymentStatus: 'paid', tableNumber: null, staffName: 'Asha', currency: 'INR', createdAt: '2026-10-07T10:00:00.000Z' },
        lines: [{ name: 'Masala dosa', quantity: 1, unitPrice: 160, totalPrice: 160, modifiers: ['Large'], removals: ['onion'] }],
        discounts: [{ type: 'percentage', value: 10, amount: 16 }],
        pricing: { subtotal: 160, discountAmount: 16, pointsDiscount: 0, pointsRedeemed: 0, couponCode: null, serviceCharge: 0, deliveryFee: 0, taxAmount: 7.2, taxLines: [{ name: 'CGST', amount: 3.6 }, { name: 'SGST', amount: 3.6 }], total: 151.2 },
        payments: [{ id: 'p1', paymentNumber: 'P1', method: 'cash', status: 'completed', amount: 151.2, cashReceived: 200, change: 48.8, refundedAmount: 0, createdAt: '' }],
        totals: { paid: 151.2, refunded: 0, netPaid: 151.2, tips: 0, balanceDue: 0 },
      },
    });
    expect(r.business.gstin).toBe('29ABCDE1234F1Z5');
    expect(r.lines[0]!.details).toEqual(['Large', 'No onion']);
    expect(r.discounts).toEqual([{ label: 'Discount (10%)', amountMinor: 1600n }]);
    expect(r.taxLines).toEqual([
      { label: 'CGST', amountMinor: 360n },
      { label: 'SGST', amountMinor: 360n },
    ]);
    expect(r.totalMinor).toBe(15120n);
    expect(r.payments[0]).toMatchObject({ cashReceivedMinor: 20000n, changeMinor: 4880n });
  });

  it('prints the server KOT, never a cancelled line', () => {
    const k = parseKot({
      message: 'ok',
      kot: {
        orderNumber: 'ORD-1',
        orderType: 'dine_in',
        tableNumber: 'T1',
        createdAt: '',
        printedAt: 'p',
        reprintedAt: 'r',
        isReprint: true,
        round: 1,
        items: [
          { id: 'a', menuItemId: 'i', name: 'Dosa', quantity: 2, status: 'pending', modifiers: { size: { name: 'Large' }, specialInstructions: 'crisp' } },
          { id: 'b', menuItemId: 'j', name: 'Chai', quantity: 1, status: 'cancelled' },
        ],
      },
    });
    expect(k).toMatchObject({ isReprint: true, printedAt: 'r', tableNumber: 'T1' });
    expect(k.items).toEqual([{ name: 'Dosa', quantity: 2, details: ['Large'], note: 'crisp', categoryId: null, picks: ['Large'], removals: [] }]);
  });
});

describe('ORDER_ITEM_INVALID', () => {
  function cart(): PosCart {
    let c = emptyCart('takeaway');
    for (const item of [chai, chai]) {
      const r = addToCart(c, item, { ...defaultChoices(item), notes: c.lines.length ? 'hot' : '' }, 3, () => crypto.randomUUID());
      if (r.ok) c = r.cart;
    }
    return c;
  }

  it('maps details to the line and to words; prices that moved are not the cashier’s to fix', () => {
    const e = lineErrorFrom('ORDER_ITEM_INVALID', { reason: 'group_min_selections', lineIndex: 1, menuItemId: 'i-dosa', groupId: 'g-chutney' })!;
    expect(e).toMatchObject({ lineIndex: 1, groupId: 'g-chutney', optionId: null });
    expect(lineErrorMessage(e, 'Chutneys')).toBe('Choose more from Chutneys.');
    expect(lineErrorMessage({ ...e, reason: 'option_unavailable' })).toMatch(/off right now/);
    expect(isPriceChange({ ...e, reason: 'option_price_changed' })).toBe(true);
    expect(isPriceChange(e)).toBe(false);
    expect(lineErrorFrom('DISCOUNT_REQUIRES_MANAGER', {})).toBeNull();
  });

  it('flags exactly the line at lineIndex', () => {
    const c = cart();
    expect(c.lines).toHaveLength(2);
    expect(flagLine(c, 1, 'x').lines.map((l) => l.issue)).toEqual([null, 'x']);
    expect(flagLine(c, 9, 'x')).toBe(c);
  });
});
