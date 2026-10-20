import { describe, expect, it } from 'vitest';
import {
  addLine,
  attemptFor,
  cartCount,
  defaultSelection,
  EMPTY_CART,
  lineFromSelection,
  lineOptionsText,
  reconcileCart,
  selectionProblems,
  setQuantity,
  toggleChoice,
  toOrderItems,
} from '../src/storefront/cart';
import { parseStoreMenu, parseTrackedOrder } from '../src/storefront/model';
import { ApiError } from '@ocopus/contract';
import {
  isTableQrOrder,
  qrPayOpen,
  qrTrackerSteps,
  paymentLine,
  pollIntervalMs,
  readyToCollect,
  tableBillLine,
  statusDetail,
  statusHeadline,
  trackerSteps,
  trackerTitle,
  trackingExpiredOf,
} from '../src/storefront/tracker';

const MENU = parseStoreMenu({
  categories: [
    {
      id: 'c-1',
      name: 'Mains',
      items: [
        {
          id: 'm-b',
          name: 'Burger',
          price: 150,
          isVeg: false,
          modifiers: {
            sizes: [
              { id: 's-r', name: 'Regular', price: 0, isDefault: true },
              { id: 's-l', name: 'Large', price: 40 },
            ],
            addOns: [{ id: 'a-c', name: 'Cheese', price: 20 }],
            removals: ['onion'],
          },
          modifierGroups: [
            {
              id: 'g-sauce',
              name: 'Sauces',
              required: true,
              multiSelect: true,
              minSelections: 1,
              maxSelections: 2,
              options: [
                { id: 'o-m', name: 'Mint', price: 0 },
                { id: 'o-t', name: 'Tamarind', price: 10 },
                { id: 'o-g', name: 'Garlic', price: 15 },
              ],
            },
          ],
        },
        { id: 'm-t', name: 'Tea', price: 45, isVeg: true },
      ],
    },
  ],
});
const burger = MENU.categories[0].items[0];

describe('menu parsing', () => {
  it('turns own options and library groups into ordered groups with rules', () => {
    expect(burger.groups.map((g) => [g.id, g.slot, g.min, g.max])).toEqual([
      ['size', 'size', 1, 1],
      ['addons', 'addOns', 0, 1],
      ['g-sauce', 'addOns', 1, 2],
    ]);
    expect(burger.removals).toEqual(['onion']);
    expect(burger.veg).toBe(false);
  });
});

describe('item sheet selection', () => {
  it('defaults pick-one groups and reports unmet required groups', () => {
    const sel = defaultSelection(burger);
    expect(sel.size).toEqual(['s-r']);
    expect(selectionProblems(burger, sel)).toEqual({ 'g-sauce': 'Choose one' });
  });

  it('caps a multi group at its maximum', () => {
    const g = burger.groups[2];
    let sel = toggleChoice(g, {}, 'o-m');
    sel = toggleChoice(g, sel, 'o-t');
    sel = toggleChoice(g, sel, 'o-g');
    expect(sel['g-sauce']).toEqual(['o-m', 'o-t']);
  });

  it('builds a contract-shaped line: group options go to addOns', () => {
    let sel = defaultSelection(burger);
    sel = toggleChoice(burger.groups[0], sel, 's-l');
    sel = toggleChoice(burger.groups[1], sel, 'a-c');
    sel = toggleChoice(burger.groups[2], sel, 'o-t');
    const line = lineFromSelection(burger, sel, { quantity: 2, removals: ['onion'], note: ' well done ' });
    const cart = addLine(EMPTY_CART, line);
    expect(toOrderItems(cart)).toEqual([
      {
        menuItemId: 'm-b',
        name: 'Burger',
        quantity: 2,
        basePrice: 150,
        modifiers: {
          size: { id: 's-l', name: 'Large', price: 40 },
          addOns: [
            { id: 'a-c', name: 'Cheese', price: 20 },
            { id: 'o-t', name: 'Tamarind', price: 10 },
          ],
          removals: ['onion'],
          specialInstructions: 'well done',
        },
      },
    ]);
    expect(lineOptionsText(cart.lines[0])).toBe('Large · Cheese · Tamarind · no onion');
  });
});

describe('cart', () => {
  const tea = lineFromSelection(MENU.categories[0].items[1], {}, { quantity: 1 });

  it('merges identical lines and removes at zero', () => {
    let cart = addLine(EMPTY_CART, tea);
    cart = addLine(cart, tea);
    expect(cart.lines).toHaveLength(1);
    expect(cartCount(cart)).toBe(2);
    cart = setQuantity(cart, cart.lines[0].key, 0);
    expect(cart.lines).toHaveLength(0);
  });

  it('flags lines whose item went away, sold out, or changed price', () => {
    let cart = addLine(EMPTY_CART, tea);
    cart = addLine(cart, { ...tea, menuItemId: 'm-gone', name: 'Gone' });
    const repriced = parseStoreMenu({
      categories: [{ id: 'c', items: [{ id: 'm-t', name: 'Tea', price: 50 }] }],
    });
    const { cart: next, issues } = reconcileCart(cart, repriced);
    expect(Object.values(issues).map((i) => i.kind).sort()).toEqual(['price-changed', 'removed']);
    expect(next.lines.find((l) => l.menuItemId === 'm-t')?.basePrice).toBe(50);
  });
});

describe('checkout attempt', () => {
  it('reuses the key for the same payload and mints a new one for a change', () => {
    const a = attemptFor(null, 'p1', () => 'k1');
    expect(attemptFor(a, 'p1', () => 'k2').key).toBe('k1');
    expect(attemptFor(a, 'p2', () => 'k2').key).toBe('k2');
    // Once an order exists the attempt is bound to it; a new payload is a new attempt.
    expect(attemptFor({ ...a, orderId: 'o-1' }, 'p1', () => 'k3').key).toBe('k3');
  });
});

describe('tracker', () => {
  const order = (o: Record<string, unknown>) =>
    parseTrackedOrder({
      order: {
        id: 'o',
        orderNumber: 'ORD-1',
        status: 'pending_approval',
        paymentStatus: 'pending',
        orderType: 'takeaway',
        balanceDue: 210,
        pricing: { total: 210 },
        ...o,
      },
    });
  const money = (n: number) => `₹${n}`;

  it('steps follow the status; takeaway has no serving step', () => {
    const steps = trackerSteps(order({ status: 'preparing' }));
    expect(steps.map((s) => s.state)).toEqual(['done', 'done', 'current', 'upcoming', 'upcoming']);
    expect(trackerSteps(order({ orderType: 'delivery' })).map((s) => s.label)).toContain('Out for delivery');
  });

  it('says what happened to a cancelled order', () => {
    expect(statusHeadline(order({ status: 'cancelled', cancelledBy: 'customer' }))).toBe(
      'You cancelled this order',
    );
    expect(statusHeadline(order({ status: 'cancelled', expired: true, cancelledBy: 'system' }))).toBe(
      'This order expired',
    );
  });

  it('payment line: awaiting, partial, cash', () => {
    expect(paymentLine(order({ paymentAwaitingVerification: true }), money).tone).toBe('warning');
    expect(paymentLine(order({ paymentStatus: 'partial', balanceDue: 60 }), money).label).toBe(
      '₹150 paid · ₹60 due',
    );
    expect(paymentLine(order({ paymentMethod: 'cash' }), money).label).toBe('Pay at pickup');
  });

  it('shows the board and receipt number (D7), from the server or derived', () => {
    expect(order({ callNumber: '41', dailyNumber: 41 }).callNumber).toBe('41');
    expect(order({ orderNumber: 'ORD-AB12-9F21', dailyNumber: null }).callNumber).toBe('9F21');
    expect(order({ dailyNumber: 7 }).callNumber).toBe('7');
  });

  it('the ready moment is a counter order in ready; dine-in goes to the table', () => {
    const ready = order({ status: 'ready', callNumber: '41' });
    expect(readyToCollect(ready)).toBe(true);
    expect(statusHeadline(ready)).toBe('Ready. Collect at the counter');
    expect(trackerTitle(ready)).toBe('Ready · Order 41');
    const dineIn = order({ status: 'ready', orderType: 'dine_in', tableNumber: '12' });
    expect(readyToCollect(dineIn)).toBe(false);
    expect(statusHeadline(dineIn)).toBe('On its way to Table 12');
    expect(readyToCollect(order({ status: 'ready', orderType: 'delivery' }))).toBe(false);
  });

  it('says where the number also shows, ready-by and collected in the business zone', () => {
    const withBoard = parseTrackedOrder({
      order: { status: 'ready', orderType: 'takeaway', orderNumber: 'ORD-1' },
      business: { name: 'Chai Point', slug: 'c', hasPublicBoard: true, timezone: 'Asia/Kolkata' },
    });
    expect(statusDetail(withBoard)).toContain('on the screen by the counter');
    expect(statusDetail(order({ status: 'ready' }))).toBe('Show this number at the counter.');
    // 15:10 UTC = 8:40 pm IST.
    expect(statusDetail(order({ status: 'preparing', estimatedReadyAt: '2026-10-11T15:10:00.000Z' }))).toBe(
      'Ready by 8:40 pm',
    );
    expect(
      statusDetail(
        order({ status: 'completed', completedAt: '2026-10-11T15:22:00.000Z', isTerminal: true, balanceDue: 0 }),
      ),
    ).toBe('Collected at 8:52 pm');
    expect(statusHeadline(order({ status: 'completed', balanceDue: 0 }))).toBe('Collected');
    expect(statusHeadline(order({ status: 'completed', orderType: 'dine_in', balanceDue: 0 }))).toBe(
      'Enjoy your meal',
    );
  });

  it('pay at pickup: the kitchen finished it but it is unpaid, so say where to pay (QA P2-5)', () => {
    const served = order({ status: 'serving' });
    expect(readyToCollect(served)).toBe(true);
    expect(statusHeadline(served)).toBe('Ready. Collect at the counter');
    expect(statusDetail(served)).toBe('Pay ₹210.00 at the counter.');
    // Still "Ready" on the steps, not "Picked up".
    expect(trackerSteps(served).find((s) => s.state === 'current')?.id).toBe('ready');
    // Closed by the restaurant with money still due: never "Collected".
    const closed = order({ status: 'completed', isTerminal: true });
    expect(statusHeadline(closed)).toBe('Your bill is still open');
    expect(statusDetail(closed)).toBe('Pay ₹210.00 at the counter.');
    // Paid at the counter: closed as before.
    expect(readyToCollect(order({ status: 'serving', balanceDue: 0 }))).toBe(false);
  });

  it('recognises an expired link (410 TRACKING_EXPIRED) and keeps only the business', () => {
    const err = new ApiError({
      status: 410,
      code: 'TRACKING_EXPIRED',
      message: 'This order is closed.',
      details: { business: { name: 'Chai Point', slug: 'chai-point' } },
    });
    expect(trackingExpiredOf(err)).toEqual({ name: 'Chai Point', slug: 'chai-point' });
    expect(trackingExpiredOf(new ApiError({ status: 404, message: 'x' }))).toBeNull();
    expect(trackingExpiredOf(new Error('x'))).toBeNull();
  });

  it('keeps a 30 s poll in a hidden tab until ready, then waits for the tab (D12)', () => {
    const now = 1_000_000;
    expect(pollIntervalMs(order({ status: 'preparing' }), null, now, true)).toBe(30_000);
    expect(pollIntervalMs(order({ status: 'pending_approval' }), now, now, true)).toBe(30_000);
    expect(pollIntervalMs(order({ status: 'ready' }), null, now, true)).toBeNull();
    expect(pollIntervalMs(order({ status: 'completed', isTerminal: true }), null, now, true)).toBeNull();
    expect(pollIntervalMs(order({ status: 'ready' }), null, now, false)).toBe(10_000);
  });

  it('polls every 10 s, faster right after a gateway return, never once terminal', () => {
    const now = 1_000_000;
    expect(pollIntervalMs(order({}), null, now)).toBe(10_000);
    expect(pollIntervalMs(order({}), now - 30_000, now)).toBe(3_000);
    expect(pollIntervalMs(order({ isTerminal: true }), null, now)).toBeNull();
  });
});

describe('table-QR tracker (qr-ordering-simple-brief §3.1)', () => {
  const qr = (o: Record<string, unknown> = {}) =>
    parseTrackedOrder({
      order: {
        id: 'o',
        orderNumber: 'ORD-1',
        status: 'pending_approval',
        paymentStatus: 'pending',
        orderType: 'dine_in',
        orderSource: 'customer_qr',
        tableNumber: '4',
        balanceDue: 450,
        pricing: { total: 450 },
        ...o,
      },
      business: { name: 'Apla Adda', slug: 'a', timezone: 'Asia/Kolkata' },
    });
  const money = (n: number) => `₹${n}`;

  it('is recognised by its source, and parses canPayUpi', () => {
    expect(qr({ canPayUpi: true }).canPayUpi).toBe(true);
    expect(qr().canPayUpi).toBe(false);
    expect(isTableQrOrder(qr())).toBe(true);
    expect(isTableQrOrder(qr({ orderSource: 'online' }))).toBe(false);
  });

  it.each([
    ['pending_approval', {}, 'Sent to the restaurant', 'Waiting for staff to accept it. This usually takes a minute.'],
    ['active', {}, 'Accepted', 'The kitchen has it.'],
    ['active', { estimatedReadyAt: '2026-10-11T15:10:00.000Z' }, 'Accepted', 'The kitchen has it. Ready by 8:40 pm'],
    ['preparing', {}, 'Preparing your order', ''],
    ['preparing', { estimatedReadyAt: '2026-10-11T15:10:00.000Z' }, 'Preparing your order', 'Ready by 8:40 pm'],
    ['ready', {}, 'On its way to Table 4', ''],
    // QA P2-5: kitchen done with the bill open says so, never "Enjoy" alone.
    ['serving', {}, 'Your food is served', '₹450.00 to pay. Pay here, or at the counter when you’re ready.'],
    ['serving', { tableNumber: null }, 'Your food is served', '₹450.00 to pay. Pay here, or at the counter when you’re ready.'],
    ['serving', { balanceDue: 0, paymentStatus: 'paid' }, 'Enjoy your meal', ''],
    ['completed', { isTerminal: true, balanceDue: 0, paymentStatus: 'paid' }, 'Enjoy your meal', ''],
    ['completed', { isTerminal: true }, 'Your bill is still open', '₹450.00 to pay. Pay here, or at the counter when you’re ready.'],
    ['cancelled', { cancelledBy: 'restaurant' }, 'The restaurant couldn’t take this order', 'Nothing was charged. Please ask the staff.'],
    ['cancelled', { cancelledBy: 'customer' }, 'You cancelled this order', 'Nothing was charged.'],
    ['cancelled', { paymentStatus: 'refunded' }, 'The restaurant couldn’t take this order', 'Your online payment was refunded.'],
  ])('%s %o: headline and line', (status, extra, headline, detail) => {
    const o = qr({ status, ...extra });
    expect(statusHeadline(o)).toBe(headline);
    expect(statusDetail(o)).toBe(detail);
  });

  it('shows the whole table bill when the table has more than this order (QA P2-6)', () => {
    expect(tableBillLine(qr({ status: 'serving', tableBill: { balanceDue: 1240.5, orders: 3 } }))).toBe(
      'Table bill ₹1,240.50 · 3 orders',
    );
    expect(tableBillLine(qr({ status: 'serving', tableBill: { balanceDue: 450, orders: 1 } }))).toBeNull();
    expect(tableBillLine(qr({ status: 'serving' }))).toBeNull();
  });

  it('four steps: Sent · Accepted · Preparing · Served', () => {
    const states = (status: string) => qrTrackerSteps({ status }).map((s) => s.state);
    expect(qrTrackerSteps({ status: 'pending_approval' }).map((s) => s.label)).toEqual([
      'Sent',
      'Accepted',
      'Preparing',
      'Served',
    ]);
    expect(states('pending_approval')).toEqual(['current', 'upcoming', 'upcoming', 'upcoming']);
    expect(states('active')).toEqual(['done', 'current', 'upcoming', 'upcoming']);
    expect(states('preparing')).toEqual(['done', 'done', 'current', 'upcoming']);
    expect(states('ready')).toEqual(['done', 'done', 'done', 'current']);
    expect(states('serving')).toEqual(['done', 'done', 'done', 'current']);
    expect(states('completed')).toEqual(['done', 'done', 'done', 'done']);
    expect(states('cancelled')).toEqual(['upcoming', 'upcoming', 'upcoming', 'upcoming']);
  });

  it('the pay section opens from Accepted, never while waiting or once settled', () => {
    expect(qrPayOpen(qr())).toBe(false);
    for (const status of ['active', 'preparing', 'ready', 'serving']) {
      expect(qrPayOpen(qr({ status }))).toBe(true);
    }
    expect(qrPayOpen(qr({ status: 'cancelled' }))).toBe(false);
    expect(qrPayOpen(qr({ status: 'completed', isTerminal: true }))).toBe(false);
    expect(qrPayOpen(qr({ status: 'active', paymentStatus: 'paid', balanceDue: 0 }))).toBe(false);
    expect(qrPayOpen(qr({ status: 'active', paymentStatus: 'partial', balanceDue: 100 }))).toBe(true);
    expect(qrPayOpen(qr({ status: 'active', orderSource: 'online' }))).toBe(false);
  });

  it('payment line: "Pay at the end" (muted) while unpaid; paid and partial as before', () => {
    expect(paymentLine(qr(), money)).toEqual({ label: 'Pay at the end', tone: 'muted' });
    expect(paymentLine(qr({ status: 'active' }), money)).toEqual({ label: 'Pay at the end', tone: 'muted' });
    expect(paymentLine(qr({ paymentStatus: 'paid', balanceDue: 0 }), money).label).toBe('Paid');
    expect(paymentLine(qr({ paymentStatus: 'partial', balanceDue: 150 }), money).label).toBe('₹300 paid · ₹150 due');
    expect(paymentLine(qr({ status: 'cancelled' }), money).label).toBe('Not charged');
  });

  it('online orders keep their copy', () => {
    const online = qr({ orderSource: 'online', orderType: 'takeaway' });
    expect(statusHeadline(online)).toBe('Waiting for the restaurant to accept your order');
    expect(paymentLine(online, money).label).toBe('₹450 to pay');
  });
});
