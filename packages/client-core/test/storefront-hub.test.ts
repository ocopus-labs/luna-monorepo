import { describe, expect, it, vi } from 'vitest';
import {
  GUEST_ORDER_TTL_MS,
  MAX_GUEST_PLACES,
  clearGuestHistory,
  createCustomerClient,
  fetchAccountOrders,
  fetchCustomerPlaces,
  forgetFollowedOrders,
  forgetGuestOrder,
  forgetGuestPlace,
  markReviewAskedFor,
  reviewAskedFor,
  mergeLiveOrders,
  parseAccountOrders,
  parseCustomerPlaces,
  readGuestOrders,
  readGuestPlaces,
  rememberGuestOrder,
  rememberGuestPlace,
  type AccountOrder,
  type GuestOrderRef,
  type StorageAreas,
} from '../src';

/** CX3: the customer hub's device history, live orders and account reads. */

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
const areas = (): StorageAreas => ({ local: memoryStorage(), session: memoryStorage() });

const NOW = Date.UTC(2026, 9, 22, 12, 0, 0);

const ref = (over: Partial<GuestOrderRef> = {}): GuestOrderRef => ({
  token: 'tok_aaaaaaaa1',
  slug: 'apla-adda',
  businessName: 'Apla Adda',
  number: '42',
  status: 'preparing',
  orderType: 'takeaway',
  estimatedReadyAt: null,
  placedAt: NOW - 10 * 60_000,
  ...over,
});

describe('guest places', () => {
  it('remembers visits newest first, one per slug, refreshing name and logo', () => {
    const a = areas();
    rememberGuestPlace(a, { slug: 'apla-adda', name: 'Apla', logo: null }, NOW - 3000);
    rememberGuestPlace(a, { slug: 'rasoi', name: 'Rasoi', logo: null }, NOW - 2000);
    rememberGuestPlace(
      a,
      { slug: 'apla-adda', name: 'Apla Adda', logo: 'https://res.cloudinary.com/x/l.png' },
      NOW - 1000,
    );
    expect(readGuestPlaces(a, NOW)).toEqual([
      { slug: 'apla-adda', name: 'Apla Adda', logo: 'https://res.cloudinary.com/x/l.png', visitedAt: NOW - 1000 },
      { slug: 'rasoi', name: 'Rasoi', logo: null, visitedAt: NOW - 2000 },
    ]);
  });

  it(`keeps at most ${MAX_GUEST_PLACES}`, () => {
    const a = areas();
    for (let i = 0; i < 20; i++) rememberGuestPlace(a, { slug: `p-${i}`, name: `P ${i}`, logo: null }, NOW + i);
    const list = readGuestPlaces(a, NOW);
    expect(list).toHaveLength(MAX_GUEST_PLACES);
    expect(list[0].slug).toBe('p-19');
  });

  it('forgets one place, and clears everything', () => {
    const a = areas();
    rememberGuestPlace(a, { slug: 'a', name: 'A', logo: null }, NOW);
    rememberGuestPlace(a, { slug: 'b', name: 'B', logo: null }, NOW + 1);
    expect(forgetGuestPlace(a, 'b', NOW).map((p) => p.slug)).toEqual(['a']);
    rememberGuestOrder(a, ref(), NOW);
    clearGuestHistory(a);
    expect(readGuestPlaces(a, NOW)).toEqual([]);
    expect(readGuestOrders(a, NOW)).toEqual([]);
  });

  it('drops tampered entries: bad slugs, non-https logos, junk', () => {
    const a = areas();
    a.local!.setItem(
      'device:guest-places',
      JSON.stringify({
        v: [
          { slug: '../admin', name: 'X', visitedAt: 1 },
          { slug: 'ok', name: 'Ok', logo: 'javascript:alert(1)', visitedAt: 2 },
          'junk',
          { slug: 'ok', name: 'Dup', visitedAt: 3 },
        ],
        at: NOW,
      }),
    );
    expect(readGuestPlaces(a, NOW)).toEqual([{ slug: 'ok', name: 'Ok', logo: null, visitedAt: 2 }]);
  });

  it('is a no-op without storage (server, private mode)', () => {
    const none: StorageAreas = { local: null, session: null };
    expect(() => rememberGuestPlace(none, { slug: 'a', name: 'A', logo: null })).not.toThrow();
    expect(readGuestPlaces(none)).toEqual([]);
  });
});

describe('guest orders', () => {
  it('adds and updates by token; a closed order leaves', () => {
    const a = areas();
    rememberGuestOrder(a, ref(), NOW);
    rememberGuestOrder(a, ref({ status: 'ready' }), NOW);
    expect(readGuestOrders(a, NOW).map((o) => o.status)).toEqual(['ready']);
    rememberGuestOrder(a, ref({ status: 'completed' }), NOW);
    expect(readGuestOrders(a, NOW)).toEqual([]);
  });

  it('follows an order for a day at most', () => {
    const a = areas();
    rememberGuestOrder(a, ref({ placedAt: NOW - GUEST_ORDER_TTL_MS + 60_000 }), NOW);
    expect(readGuestOrders(a, NOW)).toHaveLength(1);
    expect(readGuestOrders(a, NOW + 2 * 60_000)).toEqual([]);
  });

  it('sign-out forgets every followed order (tokens are credentials) but keeps the places', () => {
    const a = areas();
    rememberGuestPlace(a, { slug: 'apla-adda', name: 'Apla Adda', logo: null }, NOW);
    rememberGuestOrder(a, ref(), NOW);
    forgetFollowedOrders(a);
    expect(readGuestOrders(a, NOW)).toEqual([]);
    expect(readGuestPlaces(a, NOW)).toHaveLength(1);
  });

  it('refuses malformed tokens and forgets one on request', () => {
    const a = areas();
    rememberGuestOrder(a, ref({ token: 'bad token/../' }), NOW);
    expect(readGuestOrders(a, NOW)).toEqual([]);
    rememberGuestOrder(a, ref({ token: 'tok_bbbbbbbb2' }), NOW);
    rememberGuestOrder(a, ref({ token: 'tok_cccccccc3', placedAt: NOW - 1000 }), NOW);
    expect(forgetGuestOrder(a, 'tok_cccccccc3', NOW).map((o) => o.token)).toEqual(['tok_bbbbbbbb2']);
  });
});

const accountOrder = (over: Partial<AccountOrder> = {}): AccountOrder => ({
  id: 'o1',
  orderNumber: 'ORD-1',
  dailyNumber: 7,
  status: 'ready',
  paymentStatus: 'pending',
  currency: 'INR',
  createdAt: new Date(NOW - 5 * 60_000).toISOString(),
  total: 100,
  pricing: {} as AccountOrder['pricing'],
  lines: [],
  trackingToken: 'tok_aaaaaaaa1',
  orderType: 'delivery',
  estimatedReadyAt: null,
  restaurant: { id: 'r1', name: 'Apla Adda', slug: 'apla-adda', logo: 'https://x/l.png' },
  ...over,
});

describe('mergeLiveOrders', () => {
  it('one per token; the account copy wins', () => {
    const live = mergeLiveOrders([ref()], [accountOrder()]);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ status: 'ready', number: '7', orderType: 'delivery', businessLogo: 'https://x/l.png' });
  });

  it('adds the account’s orders from other devices, newest first', () => {
    const live = mergeLiveOrders(
      [ref({ placedAt: NOW - 60 * 60_000 })],
      [accountOrder({ trackingToken: 'tok_zzzzzzzz9', restaurant: { id: 'r2', name: 'Rasoi', slug: 'rasoi', logo: null } })],
    );
    expect(live.map((o) => o.slug)).toEqual(['rasoi', 'apla-adda']);
  });

  it('an order the account says closed drops out; untrackable ones are skipped', () => {
    expect(mergeLiveOrders([ref()], [accountOrder({ status: 'completed' })])).toEqual([]);
    expect(mergeLiveOrders([], [accountOrder({ trackingToken: null })])).toEqual([]);
  });
});

describe('account reads (CX3)', () => {
  it('parses places and the new order fields', () => {
    expect(
      parseCustomerPlaces({
        places: [
          { id: 'r1', name: 'Apla', slug: 'apla', logo: null, lastOrderAt: '2026-10-20T10:00:00Z', orderCount: 3 },
          { id: 'x', name: '', slug: '' },
        ],
      }),
    ).toEqual([{ id: 'r1', name: 'Apla', slug: 'apla', logo: null, lastOrderAt: '2026-10-20T10:00:00Z', orderCount: 3 }]);
    const { orders } = parseAccountOrders({
      orders: [
        {
          id: 'o1',
          orderNumber: 'N1',
          status: 'preparing',
          orderType: 'takeaway',
          estimatedReadyAt: '2026-10-22T12:30:00Z',
          createdAt: '2026-10-22T12:00:00Z',
          restaurant: { id: 'r1', name: 'Apla', slug: 'apla', logo: 'https://x/l.png' },
        },
      ],
    });
    expect(orders[0]).toMatchObject({
      orderType: 'takeaway',
      estimatedReadyAt: '2026-10-22T12:30:00Z',
      restaurant: { id: 'r1', name: 'Apla', slug: 'apla', logo: 'https://x/l.png' },
    });
  });

  // FND-2: `business` is the wire name (what FND-1+ servers send); the old
  // `restaurant` stays readable for older servers.
  it('reads an order history row with `business`, preferring it over `restaurant`', () => {
    const { orders } = parseAccountOrders({
      orders: [
        { id: 'o1', business: { id: 'b1', name: 'Apla', slug: 'apla', logo: null } },
        {
          id: 'o2',
          business: { id: 'b1', name: 'Apla', slug: 'apla', logo: null },
          restaurant: { id: 'old', name: 'Old', slug: 'old', logo: null },
        },
      ],
    });
    expect(orders.map((o) => o.restaurant?.slug)).toEqual(['apla', 'apla']);
  });

  it('asks for live orders of one business with `live=1&business=`', async () => {
    const fetchFn = vi.fn(
      async (_req: Request) =>
        new Response(JSON.stringify({ orders: [], nextCursor: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const c = createCustomerClient({ baseUrl: 'http://api.test', fetch: fetchFn as unknown as typeof fetch });
    await fetchAccountOrders(c, { slug: 'apla', live: true, limit: 5 });
    const url = new URL((fetchFn.mock.calls[0][0] as Request).url);
    expect(url.pathname).toBe('/api/v1/customer-auth/me/orders');
    expect(Object.fromEntries(url.searchParams)).toEqual({ limit: '5', business: 'apla', live: '1' });

    fetchFn.mockImplementationOnce(
      async () =>
        new Response(JSON.stringify({ places: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    expect(await fetchCustomerPlaces(c)).toEqual([]);
    expect(new URL((fetchFn.mock.calls[1][0] as Request).url).pathname).toBe(
      '/api/v1/customer-auth/me/places',
    );
  });
});

describe('review sheet asked once per order (CX9)', () => {
  it('keeps order ids only, the newest 50, and forgets them with the history and on sign-out', () => {
    const a = areas();
    expect(reviewAskedFor(a, 'o1')).toBe(false);
    markReviewAskedFor(a, 'o1');
    markReviewAskedFor(a, 'o1');
    expect(reviewAskedFor(a, 'o1')).toBe(true);
    expect(reviewAskedFor(a, 'o2')).toBe(false);
    for (let i = 0; i < 60; i++) markReviewAskedFor(a, `x${i}`);
    expect(reviewAskedFor(a, 'o1')).toBe(false);
    expect(reviewAskedFor(a, 'x59')).toBe(true);
    clearGuestHistory(a);
    expect(reviewAskedFor(a, 'x59')).toBe(false);
    markReviewAskedFor(a, 'o3');
    forgetFollowedOrders(a);
    expect(reviewAskedFor(a, 'o3')).toBe(false);
  });

  it('expires after the 30-day review window', () => {
    const a = areas();
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-10-01T10:00:00Z'));
      markReviewAskedFor(a, 'o1');
      vi.setSystemTime(new Date('2026-11-01T10:00:00Z'));
      expect(reviewAskedFor(a, 'o1')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
