import { describe, expect, it, vi } from 'vitest';
import {
  createCustomerClient,
  fetchBrowseMenu,
  fetchStoreHome,
  fetchStoreItem,
  parseStoreHome,
  parseStoreItem,
} from '../src';

/** CX2: the business home, browse menu and dish page payloads (CX1 API). */

const home = {
  business: {
    id: 'b1',
    name: 'Apla Adda',
    slug: 'apla-adda',
    type: 'restaurant',
    logo: null,
    description: 'x',
    currency: 'INR',
    timezone: 'Asia/Kolkata',
    palette: 'luna',
  },
  store: { isOpen: true, nextOpenAt: null, closesAt: '2026-10-21T17:30:00.000Z', hoursConfigured: true },
  ordering: { enabled: true, acceptsDelivery: true, acceptsTakeaway: true },
  home: { landing: 'order', actions: ['order', 'menu', 'call', 'nonsense'] },
  reviews: { public: false, dishRatings: true },
  businessHours: { Monday: { open: '11:00', close: '23:00', isClosed: false } },
  storefront: { configured: true, about: 'Hello', contact: { phone: '+91 98' } },
};

describe('parseStoreHome', () => {
  it('reads the home and drops unknown actions', () => {
    const h = parseStoreHome(home);
    expect(h.business).toMatchObject({ name: 'Apla Adda', slug: 'apla-adda', currency: 'INR' });
    expect(h.home).toEqual({ landing: 'order', actions: ['order', 'menu', 'call'] });
    expect(h.store.isOpen).toBe(true);
    expect(h.ordering.enabled).toBe(true);
    expect(h.storefront.about).toBe('Hello');
    expect(h.hours?.find((d) => d.day === 'Monday')).toMatchObject({ open: '11:00', close: '23:00' });
  });

  it('never lands on ordering, or offers it, with ordering off', () => {
    const h = parseStoreHome({ ...home, ordering: { enabled: false, acceptsDelivery: true } });
    expect(h.home.landing).toBe('home');
    expect(h.home.actions).not.toContain('order');
    expect(h.ordering.acceptsDelivery).toBe(false);
  });

  it('keeps dish ratings off while reviews are private', () => {
    expect(parseStoreHome(home).reviews.dishRatings).toBe(false);
    expect(parseStoreHome({ ...home, reviews: { public: true, dishRatings: true } }).reviews.dishRatings).toBe(true);
  });

  it('defaults an empty payload safely', () => {
    const h = parseStoreHome(null);
    expect(h.home).toEqual({ landing: 'home', actions: [] });
    expect(h.hours).toBeNull();
    expect(h.business.currency).toBe('INR');
  });
});

describe('parseStoreItem', () => {
  it('reads the dish in the menu shape with its category', () => {
    const r = parseStoreItem({
      item: { id: 'i1', name: 'Chai', price: '60', isVeg: true, modifiers: { sizes: [{ id: 's', name: 'Large', price: 20 }] } },
      category: { id: 'c1', name: 'Coffee', description: '' },
    });
    expect(r?.item).toMatchObject({ id: 'i1', name: 'Chai', price: 60, veg: true, categoryId: 'c1' });
    expect(r?.item.groups[0]?.slot).toBe('size');
    expect(r?.category).toEqual({ id: 'c1', name: 'Coffee', description: '' });
  });

  it('is null for a payload without a dish', () => {
    expect(parseStoreItem({ category: { id: 'c1', name: 'Coffee' } })).toBeNull();
    expect(parseStoreItem(undefined)).toBeNull();
  });
});

describe('business page calls', () => {
  function client(body: unknown, status = 200) {
    const calls: string[] = [];
    const fetch = vi.fn(async (req: Request) => {
      calls.push(new URL(req.url).pathname);
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    });
    return { c: createCustomerClient({ baseUrl: 'http://api.test', fetch }), calls };
  }

  it('reads the public business paths', async () => {
    const a = client(home);
    expect((await fetchStoreHome(a.c, 'apla-adda')).business.slug).toBe('apla-adda');
    const b = client({ categories: [{ id: 'c', name: 'C', items: [{ id: 'i', name: 'I', price: 1 }] }] });
    expect((await fetchBrowseMenu(b.c, 'apla-adda')).categories).toHaveLength(1);
    const d = client({ item: { id: 'i', name: 'I', price: 1 }, category: { id: 'c', name: 'C' } });
    expect((await fetchStoreItem(d.c, 'apla-adda', 'i')).item.id).toBe('i');
    expect([...a.calls, ...b.calls, ...d.calls]).toEqual([
      '/api/v1/public/business/apla-adda/home',
      '/api/v1/public/business/apla-adda/menu',
      '/api/v1/public/business/apla-adda/item/i',
    ]);
  });

  it('turns a 404 dish into MENU_ITEM_NOT_FOUND', async () => {
    const e = client({ code: 'MENU_ITEM_NOT_FOUND', message: 'no' }, 404);
    await expect(fetchStoreItem(e.c, 'apla-adda', 'x')).rejects.toMatchObject({ status: 404, code: 'MENU_ITEM_NOT_FOUND' });
  });
});
