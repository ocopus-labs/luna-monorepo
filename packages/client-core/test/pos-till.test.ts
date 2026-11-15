import { describe, expect, it } from 'vitest';
import {
  inlineGroups,
  keypadEntry,
  parseOpenOrders,
  parsePosMenu,
  parsePosTables,
  photoShare,
  quickCashAmounts,
  readTileDensity,
  shortOrderNumber,
  categoryGlyph,
  tileDensity,
  writeTileDensity,
  type StorageAreas,
} from '../src';

const item = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: id,
  price: 100,
  categoryId: 'c',
  isAvailable: true,
  sortOrder: 0,
  createdAt: '',
  updatedAt: '',
  ...extra,
});
const opt = (id: string, name: string, price = 0) => ({ id, name, price, sortOrder: 0 });

function menuOf(items: Record<string, unknown>[], groups: Record<string, unknown>[] = []) {
  return parsePosMenu(
    {
      menuVersion: 1,
      totalCategories: 1,
      totalItems: items.length,
      totalModifierGroups: groups.length,
      categories: [{ id: 'c', name: 'Mains', sortOrder: 0, isActive: true, createdAt: '', updatedAt: '' }],
      modifierGroups: groups,
      items,
    },
    'INR',
  );
}

describe('tile density', () => {
  it('uses photos only when at least half the available menu has them', () => {
    const half = menuOf([item('a', { image: 'https://x/a.jpg' }), item('b')]);
    const third = menuOf([item('a', { image: 'https://x/a.jpg' }), item('b'), item('c')]);
    expect(photoShare(half)).toBe(0.5);
    expect(tileDensity(half, 'auto')).toBe('photo');
    expect(tileDensity(third, 'auto')).toBe('compact');
    expect(tileDensity(third, 'photo')).toBe('photo');
  });

  it('remembers the per-device override', () => {
    const m = new Map<string, string>();
    const store = {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    } as Storage;
    const areas: StorageAreas = { local: store, session: null };
    expect(readTileDensity(areas)).toBe('auto');
    writeTileDensity(areas, 'compact');
    expect(readTileDensity(areas)).toBe('compact');
    writeTileDensity(areas, 'auto');
    expect(m.size).toBe(0);
  });
});

describe('expanding tiles', () => {
  it('takes items with up to 3 short single-pick groups only', () => {
    const menu = menuOf(
      [
        item('coffee', {
          modifiers: { sizes: [opt('s', 'S'), opt('m', 'M', 20), opt('l', 'L', 40)] },
          modifierGroupIds: ['temp'],
        }),
        item('dosa', { modifiers: { addOns: [opt('g', 'Ghee')] } }),
        item('long', { modifiers: { sizes: [opt('r', 'Regular'), opt('x', 'Large')] } }),
        item('plain'),
      ],
      [
        {
          id: 'temp',
          name: 'Temperature',
          required: true,
          multiSelect: false,
          sortOrder: 0,
          createdAt: '',
          updatedAt: '',
          options: [opt('h', 'Hot'), opt('i', 'Iced')],
        },
      ],
    );
    expect(inlineGroups(menu.byId.get('coffee')!)?.map((g) => [g.key, g.required])).toEqual([
      ['size', true],
      ['group:temp', true],
    ]);
    expect(inlineGroups(menu.byId.get('dosa')!)).toBeNull();
    expect(inlineGroups(menu.byId.get('long')!)).toBeNull();
    expect(inlineGroups(menu.byId.get('plain')!)).toBeNull();
  });
});

describe('order numbers, keypad, quick cash, glyphs', () => {
  it('reads out the last segment of an order number', () => {
    expect(shortOrderNumber('ORD-MUX6YM3N-C2D4')).toBe('C2D4');
    expect(shortOrderNumber('1042')).toBe('1042');
  });

  it('enters cash register-style in paise, with 00 and backspace', () => {
    const max = 99_999_999n;
    let v = 0n;
    for (const k of ['5', '00', '00'] as const) v = keypadEntry(v, k, max);
    expect(v).toBe(50000n);
    expect(keypadEntry(v, 'back', max)).toBe(5000n);
    expect(keypadEntry(123n, 'clear', max)).toBe(0n);
    expect(keypadEntry(99_999_999n, '1', max)).toBe(99_999_999n);
  });

  it('offers Exact and the next round notes, at most six', () => {
    expect(quickCashAmounts(50558n, 'INR')).toEqual([50558n, 51000n, 55000n, 60000n, 100000n, 200000n]);
  });

  it('picks a default glyph for a tab from its name', () => {
    expect(categoryGlyph('Hot drinks')).toBe('cup');
    expect(categoryGlyph('Chai')).toBe('tea');
    expect(categoryGlyph('Desserts')).toBe('dessert');
    expect(categoryGlyph('Mains')).toBe('dish');
  });

  it('CQ-20 (CE-15): one glyph table for till tabs and guest chips', () => {
    expect(categoryGlyph('Hot drinks')).toBe('cup'); // was a bottle on the guest page
    expect(categoryGlyph('Cold drinks')).toBe('cup');
    expect(categoryGlyph('Coffee')).toBe('cup');
    expect(categoryGlyph('Mocktails')).toBe('cup');
    expect(categoryGlyph('Cocktails')).toBe('bottle');
    expect(categoryGlyph('Bottled water')).toBe('bottle');
    expect(categoryGlyph('Salads')).toBe('leaf');
    expect(categoryGlyph('Non-veg starters')).toBe('dish');
    expect(categoryGlyph('Steaks')).toBe('dish'); // "tea" only as a word
  });
});

describe('tables and open orders', () => {
  it('reads the seated order with the server running total', () => {
    const [t] = parsePosTables({
      tables: [
        {
          id: 't1',
          tableNumber: 'T1',
          displayName: 'Table T1',
          capacity: 4,
          status: 'occupied',
          position: { section: 'Inside' },
          currentSession: { orderId: 'o1', orderNumber: 'ORD-1', startedAt: '2026-10-07T10:00:00Z', currentTotal: 312.5, itemCount: 3, openOrderCount: 2 },
        },
      ],
    });
    expect(t!.session).toEqual({ orderId: 'o1', orderNumber: 'ORD-1', startedAt: '2026-10-07T10:00:00Z', totalMinor: 31250n, itemCount: 3, openOrderCount: 2 });
  });

  it('keeps unpaid open orders, newest first', () => {
    const orders = parseOpenOrders({
      orders: [
        { id: 'a', orderNumber: 'ORD-X-AAAA', orderType: 'dine_in', status: 'active', paymentStatus: 'pending', createdAt: '2026-10-07T10:00:00Z', currency: 'INR', balanceDue: '210.00', pricing: { total: 210 }, items: [{ status: 'pending' }, { status: 'cancelled' }], table: { tableNumber: 'T2' } },
        { id: 'b', orderNumber: 'ORD-X-BBBB', orderType: 'takeaway', status: 'ready', paymentStatus: 'paid', createdAt: '2026-10-07T11:00:00Z', balanceDue: '0', pricing: { total: 90 }, items: [] },
        { id: 'c', orderNumber: 'ORD-X-CCCC', orderType: 'takeaway', status: 'preparing', paymentStatus: 'partial', createdAt: '2026-10-07T12:00:00Z', balanceDue: '40.00', pricing: { total: 100 }, items: [{}] },
      ],
    });
    expect(orders.map((o) => o.id)).toEqual(['c', 'a']);
    expect(orders[1]).toMatchObject({ tableNumber: 'T2', itemCount: 1, balanceDueMinor: 21000n });
  });
});
