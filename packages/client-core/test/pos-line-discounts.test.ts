import { describe, expect, it } from 'vitest';
import {
  addToCart,
  buildOrderItems,
  capCartDiscounts,
  cartApprovalDiscount,
  cartHash,
  createBody,
  defaultChoices,
  emptyCart,
  hasCartLineDiscounts,
  parsePosMenu,
  quoteBody,
  setContext,
  setLineDiscount,
  setLineSoldBy,
  type PosCart,
} from '../src/index';
import { createOutbox, OutboxCaptureError, rowCommand, type CaptureInput } from '../src/outbox/outbox';
import { createOutboxStore } from '../src/outbox/store';
import { nodeBridge } from './node-bridge';
import { BIZ, CTX, DEVICE, deviceKeyPair, fakeClock } from './outbox-helpers';

// RX-20: line discounts and the salesperson on the till cart, and in the
// offline capture.

const menu = parsePosMenu(
  {
    menuVersion: 1,
    revision: 3,
    categories: [{ id: 'c', name: 'Wear', sortOrder: 0, isActive: true, createdAt: '', updatedAt: '' }],
    items: [
      { id: 'blazer', name: 'Blazer', price: 2800, categoryId: 'c', isAvailable: true, sortOrder: 0, createdAt: '', updatedAt: '' },
      { id: 'tee', name: 'Tee', price: 999, categoryId: 'c', isAvailable: true, sortOrder: 1, createdAt: '', updatedAt: '' },
    ],
    modifierGroups: [],
    groups: [],
  },
  'INR',
);

let n = 0;
const newId = () => `l${++n}`;
function cartWith(...ids: string[]): PosCart {
  let cart = emptyCart('counter');
  for (const id of ids) {
    const item = menu.byId.get(id)!;
    const r = addToCart(cart, item, defaultChoices(item), menu.version, newId);
    if (!r.ok) throw new Error(r.reason);
    cart = r.cart;
  }
  return cart;
}

describe('line discounts on the cart', () => {
  it('sends each line its discount and seller, and the sale its salesperson', () => {
    let cart = cartWith('blazer', 'tee');
    const [a, b] = cart.lines;
    cart = setLineDiscount(cart, a!.lineId, { type: 'percentage', value: '15' });
    cart = setLineSoldBy(cart, b!.lineId, 'u-arun');
    cart = setContext(cart, { salesStaffId: 'u-priya' });
    const items = buildOrderItems(cart, menu);
    expect(items[0]).toMatchObject({ menuItemId: 'blazer', discount: { type: 'percentage', value: 15 } });
    expect(items[0]).not.toHaveProperty('soldBy');
    expect(items[1]).toMatchObject({ menuItemId: 'tee', soldBy: 'u-arun' });
    expect(items[1]).not.toHaveProperty('discount');
    expect(quoteBody(cart, menu).salesStaffId).toBe('u-priya');
    expect(createBody(cart, menu, 'pos-key-1').salesStaffId).toBe('u-priya');
    expect(hasCartLineDiscounts(cart)).toBe(true);
  });

  it('a zero discount takes it off; a round never carries line fields', () => {
    let cart = cartWith('tee');
    const id = cart.lines[0]!.lineId;
    cart = setLineDiscount(cart, id, { type: 'fixed', value: '50' });
    expect(cart.lines[0]!.discount).toEqual({ type: 'fixed', value: '50' });
    expect(setLineDiscount(cart, id, { type: 'fixed', value: '0' }).lines[0]).not.toHaveProperty('discount');
    const round: PosCart = { ...cart, appendTo: { orderId: 'o', orderNumber: '1', tableNumber: null } };
    expect(buildOrderItems(round, menu)[0]).not.toHaveProperty('discount');
  });

  it('a discounted line is never bumped by scanning the item again', () => {
    let cart = cartWith('tee');
    cart = setLineDiscount(cart, cart.lines[0]!.lineId, { type: 'percentage', value: '10' });
    const item = menu.byId.get('tee')!;
    const r = addToCart(cart, item, defaultChoices(item), menu.version, newId);
    expect(r.ok && r.merged).toBe(false);
    expect(r.ok && r.cart.lines).toHaveLength(2);
  });

  it('the hash moves with a line discount or a salesperson, and is unchanged without', () => {
    const cart = cartWith('tee');
    const before = cartHash(cart, menu.version);
    expect(cartHash(setContext(cart, {}), menu.version)).toBe(before);
    expect(cartHash(setLineDiscount(cart, cart.lines[0]!.lineId, { type: 'fixed', value: '5' }), menu.version)).not.toBe(before);
    expect(cartHash(setContext(cart, { salesStaffId: 'u-1' }), menu.version)).not.toBe(before);
  });

  it('the approval discount: the bill discount alone without line discounts; one fixed figure with them', () => {
    let cart = setContext(cartWith('blazer'), { discount: { type: 'percentage', value: '15' } });
    const plain = cartApprovalDiscount(cart, menu)!;
    expect(plain.discount).toBe(cart.discount);
    expect(plain.subtotal).toBe(2800);
    cart = setLineDiscount(cart, cart.lines[0]!.lineId, { type: 'percentage', value: '10' });
    // 280 off the line + 15% of 2,520 (378) = 658 of 2,800.
    expect(cartApprovalDiscount(cart, menu)).toEqual({
      discount: { type: 'fixed', value: '658.00' },
      subtotal: 2800,
    });
    expect(cartApprovalDiscount(cartWith('tee'), menu)).toBeNull();
  });
});

describe('"Set to 20%" brings discounts within the STAFF cap (QA-F2 POS-3)', () => {
  const within = (cart: PosCart) => {
    const d = cartApprovalDiscount(cart, menu);
    return !d || Number(d.discount.value) <= d.subtotal * 0.2 + 0.004;
  };

  it('caps a line over the limit at 20 % and adds no bill discount on top', () => {
    let cart = cartWith('tee');
    cart = setLineDiscount(cart, cart.lines[0]!.lineId, { type: 'percentage', value: '30' });
    expect(within(cart)).toBe(false);
    const capped = capCartDiscounts(cart, menu, 20);
    expect(capped.lines[0]!.discount).toEqual({ type: 'percentage', value: '20' });
    expect(capped.discount ?? null).toBeNull();
    expect(within(capped)).toBe(true);
  });

  it('keeps a line already within the limit, caps an amount over 20 % of its line', () => {
    let cart = cartWith('blazer', 'tee');
    const [a, b] = cart.lines;
    cart = setLineDiscount(cart, a!.lineId, { type: 'percentage', value: '10' });
    // 300 off a 999 tee is 30 %.
    cart = setLineDiscount(cart, b!.lineId, { type: 'fixed', value: '300' });
    const capped = capCartDiscounts(cart, menu, 20);
    expect(capped.lines[0]!.discount).toEqual({ type: 'percentage', value: '10' });
    // Lowered in the cashier's own units: 20 % of 999 is 199.80.
    expect(capped.lines[1]!.discount).toEqual({ type: 'fixed', value: '199.80' });
    expect(within(capped)).toBe(true);
  });

  it('judges an amount on the line after schemes (the last quote)', () => {
    let cart = cartWith('tee');
    cart = setLineDiscount(cart, cart.lines[0]!.lineId, { type: 'fixed', value: '150' });
    // A ₹199 scheme on the tee: 20 % of 800 = 160, so 150 is within the cap.
    expect(capCartDiscounts(cart, menu, 20, [19900n])).toBe(cart);
    // A ₹299 scheme: 20 % of 700 = 140.
    expect(capCartDiscounts(cart, menu, 20, [29900n]).lines[0]!.discount).toEqual({
      type: 'fixed',
      value: '140.00',
    });
  });

  it('leaves an amount on a line it cannot value, and a locked cart, alone', () => {
    let cart = cartWith('tee');
    cart = setLineDiscount(cart, cart.lines[0]!.lineId, { type: 'fixed', value: '600' });
    expect(capCartDiscounts(cart, null, 20)).toBe(cart);
    const locked: PosCart = {
      ...cart,
      attempt: { key: 'k', hash: cartHash(cart, menu.version), unresolved: true },
    };
    expect(capCartDiscounts(locked, menu, 20)).toBe(locked);
  });

  it('never gives more off than before, line by line', () => {
    const cases: Array<{ type: 'percentage' | 'fixed'; value: string }> = [
      { type: 'percentage', value: '5' },
      { type: 'percentage', value: '20' },
      { type: 'percentage', value: '45' },
      { type: 'fixed', value: '10' },
      { type: 'fixed', value: '199.80' },
      { type: 'fixed', value: '560' },
      { type: 'fixed', value: '2000' },
    ];
    const off = (d: { type: string; value: string } | null | undefined, gross: number) =>
      !d ? 0 : d.type === 'percentage' ? (gross * Number(d.value)) / 100 : Number(d.value);
    for (const a of cases) {
      for (const b of cases) {
        let cart = cartWith('blazer', 'tee');
        cart = setLineDiscount(cart, cart.lines[0]!.lineId, a);
        cart = setLineDiscount(cart, cart.lines[1]!.lineId, b);
        const capped = capCartDiscounts(cart, menu, 20);
        [2800, 999].forEach((gross, i) => {
          expect(off(capped.lines[i]!.discount, gross)).toBeLessThanOrEqual(
            off(cart.lines[i]!.discount, gross) + 0.001,
          );
        });
        expect(within(capped)).toBe(true);
      }
    }
  });

  it('never raises a discount: a small amount stays as it is', () => {
    let cart = cartWith('tee');
    cart = setLineDiscount(cart, cart.lines[0]!.lineId, { type: 'fixed', value: '50' });
    expect(capCartDiscounts(cart, menu, 20)).toBe(cart);
  });

  it('drops the bill discount when lines and bill together pass the cap; keeps it when they fit', () => {
    let cart = cartWith('blazer');
    cart = setLineDiscount(cart, cart.lines[0]!.lineId, { type: 'percentage', value: '30' });
    cart = setContext(cart, { discount: { type: 'percentage', value: '10' } });
    const capped = capCartDiscounts(cart, menu, 20);
    expect(capped.lines[0]!.discount).toEqual({ type: 'percentage', value: '20' });
    expect(capped.discount).toBeNull();
    expect(within(capped)).toBe(true);

    let fits = cartWith('blazer', 'tee');
    fits = setLineDiscount(fits, fits.lines[1]!.lineId, { type: 'percentage', value: '25' });
    // 2 % off the bill on top: 249.75 + 2 % of 3,549.25 (70.99) = 320.74 of 3,799 (8.4 %).
    fits = setContext(fits, { discount: { type: 'percentage', value: '2' } });
    const kept = capCartDiscounts(fits, menu, 20);
    expect(kept.discount).toEqual({ type: 'percentage', value: '2' });
    expect(kept.lines[1]!.discount).toEqual({ type: 'percentage', value: '20' });
  });

  it('without line discounts, a bill discount over the cap becomes the cap; one within it stays', () => {
    const cart = setContext(cartWith('tee'), { discount: { type: 'percentage', value: '35' } });
    expect(capCartDiscounts(cart, menu, 20).discount).toEqual({ type: 'percentage', value: '20' });
    const small = setContext(cartWith('tee'), { discount: { type: 'fixed', value: '50' } });
    expect(capCartDiscounts(small, menu, 20)).toBe(small);
  });
});

describe('offline capture with line discounts (RX-20)', () => {
  async function setup() {
    const store = createOutboxStore(nodeBridge(), DEVICE);
    const { key } = await deviceKeyPair();
    const outbox = createOutbox({
      store,
      businessId: BIZ,
      deviceId: DEVICE,
      deviceKey: key,
      context: () => CTX,
      clock: fakeClock(),
      refs: () => ({ deviceCode: 'AB', day: '2026-10-25' }),
      capsFor: () => ({ orders: true, tenders: ['cash'] }),
    });
    return { store, outbox };
  }
  const create = (items: unknown[], over: Record<string, unknown> = {}): CaptureInput =>
    ({
      kind: 'order.create',
      payload: { orderType: 'takeaway', items, ...over },
      actorUserId: 'u-staff',
      grantId: 'g-1',
    }) as unknown as CaptureInput;

  it('carries the line discount, the seller and the salesperson; the device prices the line discount', async () => {
    const { store, outbox } = await setup();
    const r = await outbox.capture(
      create([{ menuItemId: 'm-dosa', quantity: 2, discount: { type: 'percentage', value: 10 }, soldBy: 'u-arun' }], {
        salesStaffId: 'u-priya',
      }),
    );
    const c = rowCommand((await store.unfinished(BIZ, 10))[0]!);
    expect(c.payload.salesStaffId).toBe('u-priya');
    expect((c.payload.items as Record<string, unknown>[])[0]).toMatchObject({
      menuItemId: 'm-dosa',
      discount: { type: 'percentage', value: 10 },
      soldBy: 'u-arun',
    });
    const view = (await outbox.order(r.orderId!))!.order;
    // 2 × 120 = 240 less 10% = 216, + 5% flat = 226.8.
    expect(view.pricing).toMatchObject({ subtotal: 216, lineDiscountAmount: 24, total: 226.8 });
    expect(view.salesStaffId).toBe('u-priya');
  });

  it('refuses a bad line discount, and line fields on a round', async () => {
    const { outbox } = await setup();
    await expect(
      outbox.capture(create([{ menuItemId: 'm-dosa', quantity: 1, discount: { type: 'bogus', value: 1 } }])),
    ).rejects.toBeInstanceOf(OutboxCaptureError);
    const r = await outbox.capture(create([{ menuItemId: 'm-dosa', quantity: 1 }]));
    await expect(
      outbox.capture({
        kind: 'order.addItems',
        payload: { orderId: r.orderId!, items: [{ menuItemId: 'm-tea', quantity: 1, discount: { type: 'fixed', value: 5 } }] },
        actorUserId: 'u-staff',
        grantId: 'g-1',
      } as unknown as CaptureInput),
    ).rejects.toBeInstanceOf(OutboxCaptureError);
  });
});
