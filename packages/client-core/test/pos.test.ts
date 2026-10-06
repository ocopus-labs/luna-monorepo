import { describe, expect, it } from 'vitest';
import {
  addToCart,
  buildOrderItems,
  cartHash,
  cartQuantity,
  changeDue,
  choiceErrors,
  createBody,
  defaultChoices,
  emptyCart,
  flagLinesFromMessage,
  formatMoney,
  fromMinorUnits,
  groupRuleText,
  holdSale,
  lineView,
  minorFromApi,
  needsChoices,
  outcomeUnknown,
  parsePosMenu,
  parsePosOrder,
  parsePricing,
  paymentBody,
  posTabs,
  quickCashAmounts,
  quoteBody,
  readHeldSales,
  readOpenCart,
  removeLine,
  resolveCart,
  searchPosItems,
  setContext,
  setLineQuantity,
  splitBody,
  splitEvenly,
  splitProblems,
  takeHeldSale,
  tendersFromSettings,
  toggleGroupOption,
  unitMenuPriceMinor,
  writeOpenCart,
  ApiError,
  type LineChoices,
  type PosCart,
  type PosMenu,
  type StorageAreas,
} from '../src';

// A menu shaped like `GET …/menu` (MenuResponseDto): an item with sizes,
// spice levels, its own add-on and a linked "Chutneys" group (pick 1–2).
const rawMenu = {
  menuVersion: 7,
  totalCategories: 2,
  totalItems: 4,
  totalModifierGroups: 1,
  categories: [
    { id: 'c-mains', name: 'Mains', sortOrder: 0, isActive: true, requiresKitchen: true, createdAt: '', updatedAt: '' },
    { id: 'c-drinks', name: 'Drinks', sortOrder: 1, isActive: true, requiresKitchen: false, createdAt: '', updatedAt: '' },
  ],
  modifierGroups: [
    {
      id: 'g-chutney',
      name: 'Chutneys',
      required: true,
      multiSelect: true,
      minSelections: 1,
      maxSelections: 2,
      sortOrder: 0,
      options: [
        { id: 'o-mint', name: 'Mint', price: 0, sortOrder: 0 },
        { id: 'o-tamarind', name: 'Tamarind', price: 10, sortOrder: 1 },
        { id: 'o-garlic', name: 'Garlic', price: 15.5, sortOrder: 2 },
      ],
      createdAt: '',
      updatedAt: '',
    },
  ],
  items: [
    {
      id: 'i-dosa',
      name: 'Masala dosa',
      price: 120,
      categoryId: 'c-mains',
      isAvailable: true,
      sortOrder: 0,
      modifierGroupIds: ['g-chutney'],
      modifiers: {
        sizes: [
          { id: 's-reg', name: 'Regular', price: 0, sortOrder: 0, isDefault: true },
          { id: 's-large', name: 'Large', price: 40, sortOrder: 1 },
        ],
        spiceLevels: [{ id: 'sp-hot', name: 'Hot', price: 0, sortOrder: 0 }],
        addOns: [{ id: 'a-ghee', name: 'Ghee roast', price: 25, sortOrder: 0 }],
        removals: ['onion'],
      },
      createdAt: '',
      updatedAt: '',
    },
    { id: 'i-chai', name: 'Masala chai', price: 40, categoryId: 'c-drinks', isAvailable: true, sortOrder: 0, createdAt: '', updatedAt: '' },
    { id: 'i-soda', name: 'Lime soda', price: 90.5, categoryId: 'c-drinks', isAvailable: true, sortOrder: 1, barcode: '8901234', createdAt: '', updatedAt: '' },
    { id: 'i-off', name: 'Filter coffee', price: 50, categoryId: 'c-drinks', isAvailable: false, sortOrder: 2, createdAt: '', updatedAt: '' },
  ],
};

const menu = parsePosMenu(rawMenu, 'INR');
let seq = 0;
const id = () => `line-${++seq}`;

function dosaChoices(patch: Partial<LineChoices> = {}): LineChoices {
  const base = defaultChoices(menu.byId.get('i-dosa')!);
  return { ...base, groups: { 'g-chutney': ['o-mint'] }, ...patch };
}

function cartWith(...adds: [string, LineChoices?, number?][]): PosCart {
  let cart = emptyCart('takeaway');
  for (const [itemId, choices, qty] of adds) {
    const item = menu.byId.get(itemId)!;
    const r = addToCart(cart, item, choices ?? defaultChoices(item), menu.version, id, qty);
    if (!r.ok) throw new Error(r.reason);
    cart = r.cart;
  }
  return cart;
}

describe('parsePosMenu', () => {
  it('reads money as exact minor units and keeps the category kitchen flag', () => {
    expect(menu.byId.get('i-soda')!.priceMinor).toBe(9050n);
    expect(menu.byId.get('i-chai')!.requiresKitchen).toBe(false);
    expect(menu.byId.get('i-dosa')!.groups[0]).toMatchObject({ id: 'g-chutney', min: 1, max: 2 });
    expect(menu.optionPrices.get('o-garlic')).toBe(1550n);
    expect(minorFromApi(123456.5, 'INR')).toBe(12345650n);
    expect(minorFromApi(1500, 'JPY')).toBe(1500n);
    expect(minorFromApi('9.99', 'EUR')).toBe(999n);
  });

  it('builds All + categories when there is no saved layout, and searches the whole menu', () => {
    const tabs = posTabs(menu, ['i-chai', 'gone']);
    expect(tabs.map((t) => t.key)).toEqual(['all', 'favorites', 'category:c-mains', 'category:c-drinks']);
    expect(tabs[1]!.itemIds).toEqual(['i-chai']);
    expect(searchPosItems(menu, 'masala').map((i) => i.id)).toEqual(['i-dosa', 'i-chai']);
    expect(searchPosItems(menu, '8901234').map((i) => i.id)).toEqual(['i-soda']);
    expect(needsChoices(menu.byId.get('i-chai')!)).toBe(false);
    expect(needsChoices(menu.byId.get('i-dosa')!)).toBe(true);
  });

  it('follows a saved POS layout', () => {
    const withLayout = parsePosMenu(
      { ...rawMenu, posLayout: { tabs: [{ id: 't1', type: 'category', referenceId: 'c-drinks', sortOrder: 0 }, { id: 't2', type: 'category', referenceId: 'deleted', sortOrder: 1 }] } },
      'INR',
    );
    expect(posTabs(withLayout, []).map((t) => t.label)).toEqual(['All', 'Drinks']);
  });
});

describe('modifier rules', () => {
  const dosa = menu.byId.get('i-dosa')!;
  const group = dosa.groups[0]!;

  it('enforces the required group and the size, before a line is added', () => {
    const empty = defaultChoices(dosa);
    expect(empty.sizeId).toBe('s-reg');
    expect(choiceErrors(dosa, empty)).toEqual({ 'group:g-chutney': 'Choose 1 from Chutneys' });
    expect(addToCart(emptyCart('takeaway'), dosa, empty, 7, id)).toEqual({ ok: false, reason: 'invalid' });
    expect(choiceErrors(dosa, { ...empty, sizeId: null, groups: { 'g-chutney': ['o-mint'] } })).toEqual({ size: 'Choose a size' });
  });

  it('caps a multi-pick group at its maximum and keeps menu order', () => {
    let c = defaultChoices(dosa);
    c = toggleGroupOption(c, group, 'o-garlic');
    c = toggleGroupOption(c, group, 'o-mint');
    expect(c.groups['g-chutney']).toEqual(['o-mint', 'o-garlic']);
    expect(toggleGroupOption(c, group, 'o-tamarind')).toBe(c);
    expect(groupRuleText(group)).toBe('Pick 1–2');
    expect(groupRuleText({ min: 1, max: 1 })).toBe('Pick 1');
    expect(groupRuleText({ min: 0, max: 3 })).toBe('Up to 3');
  });

  it('prices a unit from the menu for the line label only', () => {
    const c = dosaChoices({ sizeId: 's-large', addOnIds: ['a-ghee'], groups: { 'g-chutney': ['o-tamarind', 'o-garlic'] } });
    expect(unitMenuPriceMinor(dosa, c)).toBe(12000n + 4000n + 2500n + 1000n + 1550n);
  });
});

describe('cart', () => {
  it('merges identical lines and keeps different picks apart (POS-FR-12)', () => {
    const cart = cartWith(['i-chai'], ['i-chai'], ['i-dosa', dosaChoices()], ['i-dosa', dosaChoices({ notes: 'crisp' })]);
    expect(cart.lines).toHaveLength(3);
    expect(cart.lines[0]!.quantity).toBe(2);
    expect(cartQuantity(cart)).toBe(4);
  });

  it('refuses a sold-out item and quantity 0 removes the line', () => {
    expect(addToCart(emptyCart('takeaway'), menu.byId.get('i-off')!, defaultChoices(menu.byId.get('i-off')!), 7, id)).toEqual({ ok: false, reason: 'unavailable' });
    const cart = cartWith(['i-chai']);
    expect(setLineQuantity(cart, cart.lines[0]!.lineId, 0).lines).toHaveLength(0);
    expect(removeLine(cart, cart.lines[0]!.lineId).lines).toHaveLength(0);
  });

  it('drops the table when leaving dine-in', () => {
    const cart = setContext(setContext(emptyCart('dine_in'), { tableId: 't-1' }), { orderType: 'takeaway' });
    expect(cart.tableId).toBeNull();
  });

  it('builds request items with real menu ids only (POS-FR-10)', () => {
    const cart = cartWith(
      ['i-dosa', dosaChoices({ sizeId: 's-large', spiceLevelId: 'sp-hot', addOnIds: ['a-ghee'], groups: { 'g-chutney': ['o-mint', 'o-garlic'] }, removals: ['onion'], notes: ' less oil ' })],
      ['i-soda', undefined, 3],
    );
    const items = buildOrderItems(cart, menu);
    expect(items[0]).toEqual({
      menuItemId: 'i-dosa',
      name: 'Masala dosa',
      quantity: 1,
      basePrice: 120,
      modifiers: {
        size: { id: 's-large', name: 'Large', price: 40 },
        spiceLevel: { id: 'sp-hot', name: 'Hot', price: 0 },
        addOns: [
          { id: 'a-ghee', name: 'Ghee roast', price: 25 },
          { id: 'o-mint', name: 'Mint', price: 0 },
          { id: 'o-garlic', name: 'Garlic', price: 15.5 },
        ],
        removals: ['onion'],
        specialInstructions: 'less oil',
      },
    });
    expect(items[1]).toEqual({ menuItemId: 'i-soda', name: 'Lime soda', quantity: 3, basePrice: 90.5 });
    // Every emitted option id exists on the menu, with the menu's price.
    for (const item of items) {
      for (const o of [item.modifiers?.size, item.modifiers?.spiceLevel, ...(item.modifiers?.addOns ?? [])]) {
        if (!o) continue;
        expect(menu.optionPrices.has(o.id)).toBe(true);
        expect(fromMinorUnits(menu.optionPrices.get(o.id)!, 'INR')).toBe(o.price.toFixed(2));
      }
    }
  });

  it('puts discount, customer, table and the attempt key on the bodies', () => {
    let cart = cartWith(['i-chai']);
    cart = setContext(cart, { orderType: 'dine_in' });
    cart = setContext(cart, { tableId: 't-4', customerId: 'cus-1', discount: { type: 'percentage', value: '10' } });
    expect(quoteBody(cart, menu)).toMatchObject({ orderType: 'dine_in', customerId: 'cus-1', discount: { type: 'percentage', value: 10 } });
    expect(quoteBody(cart, menu)).not.toHaveProperty('tableId');
    expect(createBody(cart, menu, 'pos-key-123', { tableNumber: 'T4', managerApprovalToken: 'tok' })).toMatchObject({
      idempotencyKey: 'pos-key-123',
      tableId: 't-4',
      tableNumber: 'T4',
      managerApprovalToken: 'tok',
    });
    const zero = setContext(cart, { discount: { type: 'fixed', value: '0' } });
    expect(quoteBody(zero, menu)).not.toHaveProperty('discount');
  });

  it('hashes what changes the price, not line ids', () => {
    const a = cartWith(['i-chai']);
    const b = cartWith(['i-chai']);
    expect(cartHash(a, 7)).toBe(cartHash(b, 7));
    expect(cartHash(a, 7)).not.toBe(cartHash(setLineQuantity(a, a.lines[0]!.lineId, 2), 7));
    expect(cartHash(a, 7)).not.toBe(cartHash(a, 8));
  });

  it('shows menu amounts per line', () => {
    const cart = cartWith(['i-soda', undefined, 2]);
    expect(lineView(cart.lines[0]!, menu).menuAmountMinor).toBe(18100n);
  });
});

describe('resolveCart (POS-FR-11)', () => {
  it('reports price changes, flags a gone option and removes a gone item', () => {
    const cart = cartWith(['i-dosa', dosaChoices({ addOnIds: ['a-ghee'] })], ['i-chai'], ['i-soda']);
    const next = parsePosMenu(
      {
        ...rawMenu,
        menuVersion: 8,
        items: rawMenu.items
          .filter((i) => i.id !== 'i-soda')
          .map((i) =>
            i.id === 'i-dosa'
              ? { ...i, modifiers: { ...i.modifiers, addOns: [] } }
              : i.id === 'i-chai'
                ? { ...i, price: 45 }
                : i,
          ),
      },
      'INR',
    );
    const { cart: resolved, outcomes } = resolveCart(cart, next, menu);
    expect(outcomes).toEqual([
      { kind: 'choose-again', lineId: cart.lines[0]!.lineId, name: 'Masala dosa' },
      { kind: 'price-changed', lineId: cart.lines[1]!.lineId, name: 'Masala chai', fromMinor: 4000n, toMinor: 4500n },
      { kind: 'removed', name: 'Lime soda', reason: 'gone' },
    ]);
    expect(resolved.lines).toHaveLength(2);
    expect(resolved.lines[0]!.issue).toMatch(/Choose again/);
    expect(() => buildOrderItems(resolved, next)).toThrow(/need attention/);
  });

  it('flags the line a contract 400 names', () => {
    const cart = cartWith(['i-chai'], ['i-soda']);
    const flagged = flagLinesFromMessage(cart, 'Price mismatch for "Lime soda": submitted 90, actual 95');
    expect(flagged.lines.map((l) => !!l.issue)).toEqual([false, true]);
  });
});

describe('pricing and orders', () => {
  it('shows the server GST lines, never a computed tax', () => {
    const p = parsePricing(
      { subtotal: 1000, discountAmount: 100, serviceCharge: 45, taxAmount: 47.25, total: 992.25, taxBreakdown: { regime: 'gst', componentTotals: { CGST: 23.625, SGST: 23.625 }, totalTax: 47.25 } },
      'INR',
    );
    expect(p.totalMinor).toBe(99225n);
    expect(p.taxLines.map((l) => l.label)).toEqual(['CGST', 'SGST']);
    expect(parsePricing({ subtotal: 100, taxAmount: 5, total: 105, discountAmount: 0 }, 'INR').taxLines).toEqual([{ label: 'GST', amountMinor: 500n }]);
    expect(formatMoney(fromMinorUnits(minorFromApi(123456.5, 'INR'), 'INR'), 'INR')).toBe('₹1,23,456.50');
  });

  it('parses an order with its balance and payments', () => {
    const order = parsePosOrder({
      order: {
        id: 'o1', orderNumber: 'ORD-12', orderType: 'takeaway', status: 'active', paymentStatus: 'partial', currency: 'INR',
        balanceDue: '80.00', pricing: { subtotal: 200, taxAmount: 10, discountAmount: 0, total: 210 },
        items: [{ name: 'Masala chai', quantity: 2, totalPrice: 80, modifiers: { size: { name: 'Large' }, removals: ['sugar'] } }],
        payments: [{ id: 'p1', paymentNumber: 'PAY-1', method: 'cash', amount: '130.00', status: 'completed', createdAt: '' }],
      },
    });
    expect(order.balanceDueMinor).toBe(8000n);
    expect(order.lines[0]!.options).toEqual(['Large', 'No sugar']);
    expect(order.payments[0]!.amountMinor).toBe(13000n);
  });

  it('treats network, timeout and 5xx as unknown outcomes; other 4xx as definitive', () => {
    expect(outcomeUnknown(new TypeError('fetch failed'))).toBe(true);
    expect(outcomeUnknown(new ApiError({ status: 503, message: 'down' }))).toBe(true);
    expect(outcomeUnknown(new ApiError({ status: 400, message: 'bad' }))).toBe(false);
  });
});

describe('tenders (minor units)', () => {
  it('offers the configured tenders, digital as wallet', () => {
    expect(tendersFromSettings(['cash', 'upi'])).toEqual(['cash', 'upi']);
    expect(tendersFromSettings(['digital', 'card', 'stripe'])).toEqual(['wallet', 'card']);
    expect(tendersFromSettings(null)).toEqual(['cash', 'card', 'upi']);
  });

  it('works out change and quick cash amounts', () => {
    expect(changeDue(50000n, 23000n)).toBe(27000n);
    expect(changeDue(20000n, 23000n)).toBeNull();
    expect(quickCashAmounts(23050n, 'INR')).toEqual([23050n, 24000n, 25000n, 30000n, 50000n]);
    expect(quickCashAmounts(50000n, 'INR')).toEqual([50000n, 200000n]);
    expect(quickCashAmounts(980n, 'JPY')).toEqual([980n, 1000n, 2000n]);
  });

  it('splits evenly with the remainder last, in INR, JPY and EUR', () => {
    expect(splitEvenly(10000n, 3)).toEqual([3333n, 3333n, 3334n]);
    expect(splitEvenly(1000n, 3)).toEqual([333n, 333n, 334n]);
    expect(splitEvenly(1n, 3)).toEqual([1n]);
    const rows = splitEvenly(10000n, 3).map((amountMinor) => ({ method: 'cash' as const, amountMinor, cashReceivedMinor: null, reference: '' }));
    expect(splitProblems(rows, 10000n)).toEqual([]);
    expect(splitProblems(rows.slice(0, 2), 10000n)).toEqual([{ kind: 'sum', differenceMinor: 3334n }]);
    expect(splitProblems([{ method: 'card', amountMinor: 10000n, cashReceivedMinor: null, reference: '' }], 10000n)).toEqual([
      { kind: 'too-few' },
      { kind: 'row', index: 0, message: 'Enter the card slip reference' },
    ]);
  });

  it('builds payment bodies with the reference, tip and cash received (POS-FR-38)', () => {
    expect(
      paymentBody({ orderId: 'o1', method: 'cash', amountMinor: 23000n, cashReceivedMinor: 50000n, tipMinor: 0n, idempotencyKey: 'k1' }, 'INR'),
    ).toEqual({ orderId: 'o1', method: 'cash', amount: 230, cashReceived: 500, idempotencyKey: 'k1' });
    expect(paymentBody({ orderId: 'o1', method: 'card', amountMinor: 9999n, reference: ' 4411 ', tipMinor: 2000n, idempotencyKey: 'k2' }, 'INR')).toEqual({
      orderId: 'o1', method: 'card', amount: 99.99, transactionReference: '4411', tipAmount: 20, idempotencyKey: 'k2',
    });
    expect(splitBody('o1', [{ method: 'cash', amountMinor: 3333n, cashReceivedMinor: 5000n }, { method: 'upi', amountMinor: 6667n, reference: 'UTR9' }], 'k3', 'INR')).toEqual({
      orderId: 'o1',
      idempotencyKey: 'k3',
      payments: [
        { method: 'cash', amount: 33.33, cashReceived: 50 },
        { method: 'upi', amount: 66.67, transactionReference: 'UTR9' },
      ],
    });
  });
});

describe('open and held sales (storage registry, no PII)', () => {
  function memoryAreas(): StorageAreas {
    const make = () => {
      const m = new Map<string, string>();
      return {
        get length() { return m.size; },
        key: (i: number) => [...m.keys()][i] ?? null,
        getItem: (k: string) => m.get(k) ?? null,
        setItem: (k: string, v: string) => void m.set(k, v),
        removeItem: (k: string) => void m.delete(k),
        clear: () => m.clear(),
      } as Storage;
    };
    return { local: make(), session: make() };
  }

  it('keeps the open sale per user and business', () => {
    const areas = memoryAreas();
    const cart = setContext(cartWith(['i-chai']), { customerId: 'cus-1' });
    writeOpenCart(areas, 'u1', 'b1', cart);
    expect(readOpenCart(areas, 'u1', 'b1')).toEqual(cart);
    expect(readOpenCart(areas, 'u1', 'b2')).toBeNull();
    expect(areas.local!.key(0)).toBe('u:u1:pos-cart:b1');
    expect(areas.local!.getItem('u:u1:pos-cart:b1')).not.toMatch(/name"?:"?QA|phone/);
    writeOpenCart(areas, 'u1', 'b1', emptyCart('takeaway'));
    expect(readOpenCart(areas, 'u1', 'b1')).toBeNull();
  });

  it('parks and resumes sales, newest first', () => {
    const areas = memoryAreas();
    const a = holdSale(areas, 'u1', 'b1', cartWith(['i-chai']), 'Table 4', id, 1);
    const b = holdSale(areas, 'u1', 'b1', cartWith(['i-soda']), 'Takeaway · 1 item', id, 2);
    expect(a.ok && b.ok).toBe(true);
    expect(readHeldSales(areas, 'u1', 'b1').map((h) => h.label)).toEqual(['Takeaway · 1 item', 'Table 4']);
    expect(holdSale(areas, 'u1', 'b1', emptyCart('takeaway'), 'x', id)).toEqual({ ok: false, reason: 'empty' });
    const first = readHeldSales(areas, 'u1', 'b1')[1]!;
    const taken = takeHeldSale(areas, 'u1', 'b1', first.id);
    expect(taken.sale?.label).toBe('Table 4');
    expect(taken.held).toHaveLength(1);
  });
});
