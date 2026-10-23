import { describe, expect, it } from 'vitest';
import { forgetCarts, onlineCartStore, tableCartStore } from '../src/storefront/cart';
import type { StorageAreas } from '../src/storage/registry';

/** QA-8: sign-out forgets every saved cart on the device (P3-4); phones read grouped (P3-8). */

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => void map.delete(k),
    setItem: (k, v) => void map.set(k, String(v)),
  };
}

const cart = {
  lines: [{ key: 'l1', menuItemId: 'm1', name: 'Tea', quantity: 1, unitPrice: 20, options: [] }],
} as never;

describe('forgetCarts', () => {
  it('removes online and table carts and nothing else', () => {
    const areas: StorageAreas = { local: memoryStorage(), session: memoryStorage() };
    onlineCartStore(areas, 'spice-route').write(cart);
    onlineCartStore(areas, 'bean-there').write(cart);
    tableCartStore(areas, 'spice-route', 'T1').write(cart);
    areas.local!.setItem('device:store-device', '"keep"');
    areas.local!.setItem('device:guest-places', '"keep"');

    expect(onlineCartStore(areas, 'spice-route').read().lines).toHaveLength(1);
    expect(tableCartStore(areas, 'spice-route', 'T1').read().lines).toHaveLength(1);

    forgetCarts(areas);

    expect(onlineCartStore(areas, 'spice-route').read().lines).toHaveLength(0);
    expect(onlineCartStore(areas, 'bean-there').read().lines).toHaveLength(0);
    expect(tableCartStore(areas, 'spice-route', 'T1').read().lines).toHaveLength(0);
    expect(areas.local!.getItem('device:store-device')).toBe('"keep"');
    expect(areas.local!.getItem('device:guest-places')).toBe('"keep"');
  });

  it('tolerates missing storage', () => {
    expect(() => forgetCarts({ local: null, session: null })).not.toThrow();
  });
});

describe('formatPhone (QA-8 P3-8)', () => {
  it('groups Indian mobiles however they were typed', async () => {
    const { formatPhone } = await import('../src/customers/display');
    for (const v of ['+919800000000', '9800000000', '+91 98000-00000', '91 98000 00000']) {
      expect(formatPhone(v), v).toBe('+91 98000 00000');
    }
    expect(formatPhone('+91•••••43210')).toBe('+91•••••43210');
    expect(formatPhone('080 2345 6789')).toBe('080 2345 6789');
    expect(formatPhone('+44 20 7946 0958')).toBe('+44 20 7946 0958');
    expect(formatPhone('')).toBeNull();
  });
});
