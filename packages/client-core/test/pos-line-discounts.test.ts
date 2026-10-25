import { describe, expect, it } from 'vitest';
import {
  addToCart,
  buildOrderItems,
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
