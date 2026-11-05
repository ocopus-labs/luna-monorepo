import type { TrackedOrder } from '@ocopus/client-core';
import type { Route } from '@ocopus/ui/maps';
import { describe, expect, it, vi } from 'vitest';
import {
  ANNOUNCE_GAP_MS,
  ROUTE_CACHE_MAX_AGE_MS,
  ROUTE_MIN_GAP_MS,
  forgetCachedRoute,
  nextAnnouncement,
  readCachedRoute,
  routeDecision,
  saveCachedRoute,
  trackingEta,
  trackingSummary,
  trackingView,
  type TrackingView,
} from './delivery-tracking';
import { DeliveryTracking } from './delivery-tracking.svelte';
import { between, boundsOf, easeRider } from './tracker-ease';

/**
 * MAP-5: the tracker's live part. The rider's point is only used while the
 * delivery is on the way, the route is asked for sparingly (cost) and kept
 * only in this tab until the delivery is no longer on its way (privacy),
 * and the live region speaks politely.
 */

const AREA = { lat: 12.941, lng: 77.63 };
// A straight route ~1.1 km due south to north, ending at the area.
const ROUTE: Route = {
  path: [
    { lat: 12.931, lng: 77.63 },
    { lat: 12.936, lng: 77.63 },
    { lat: 12.941, lng: 77.63 },
  ],
  distanceM: 1112,
  durationS: 600,
};

function order(over: Partial<TrackedOrder> = {}): TrackedOrder {
  return {
    id: 'ord-1',
    orderType: 'delivery',
    isTerminal: false,
    status: 'ready',
    deliveryStatus: 'in_transit',
    deliveryArea: AREA,
    riderLocation: { lat: 12.931, lng: 77.63, at: new Date().toISOString() },
    riderArriving: false,
    ...over,
  } as TrackedOrder;
}

const onTheWay = (rider = { lat: 12.931, lng: 77.63 }): TrackingView => ({
  orderId: 'ord-1',
  phase: 'on_the_way',
  rider,
  area: AREA,
});

function memoryStore() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

describe('trackingView', () => {
  it('is null for anything but a delivery', () => {
    expect(trackingView(order({ orderType: 'takeaway' }))).toBeNull();
  });

  it('uses the rider point only while on the way', () => {
    expect(trackingView(order())).toMatchObject({ phase: 'on_the_way', rider: { lat: 12.931, lng: 77.63 } });
    expect(trackingView(order({ deliveryStatus: 'picked_up' }))).toMatchObject({ phase: 'preparing', rider: null });
    expect(trackingView(order({ deliveryStatus: 'assigned', riderLocation: null }))?.phase).toBe('preparing');
    expect(trackingView(order({ riderLocation: null, riderArriving: true }))).toMatchObject({
      phase: 'arriving',
      rider: null,
    });
  });

  it('drops the rider once the delivery or the order ended, whatever the payload says', () => {
    expect(trackingView(order({ deliveryStatus: 'delivered' }))).toMatchObject({ phase: 'ended', rider: null });
    expect(trackingView(order({ isTerminal: true }))).toMatchObject({ phase: 'ended', rider: null });
    expect(trackingView(order({ deliveryStatus: 'failed' }))?.phase).toBe('ended');
  });
});

describe('routeDecision (cost guard)', () => {
  const cached = { orderId: 'ord-1', route: ROUTE, at: 0 };

  it('fetches once on the way with a point, never before pick-up or after the end', () => {
    expect(routeDecision(onTheWay(), null, null, 0)).toBe('fetch');
    expect(routeDecision({ ...onTheWay(), phase: 'preparing', rider: null }, null, null, 0)).toBe('drop');
    expect(routeDecision({ ...onTheWay(), phase: 'ended', rider: null }, cached, 0, 0)).toBe('drop');
    expect(routeDecision({ ...onTheWay(), phase: 'arriving', rider: null }, cached, 0, 0)).toBe('keep');
    expect(routeDecision({ ...onTheWay(), rider: null }, null, null, 0)).toBe('keep');
  });

  it('keeps the route while the rider is on it, however much time passes', () => {
    const onLine = onTheWay({ lat: 12.936, lng: 77.6305 }); // ~54 m off
    expect(routeDecision(onLine, cached, 0, 60 * 60_000)).toBe('keep');
  });

  it('re-fetches a rider >150 m off the line, but not sooner than the gap after the last try', () => {
    const off = onTheWay({ lat: 12.936, lng: 77.633 }); // ~325 m off
    expect(routeDecision(off, cached, 0, ROUTE_MIN_GAP_MS - 1)).toBe('keep');
    expect(routeDecision(off, cached, 0, ROUTE_MIN_GAP_MS)).toBe('fetch');
    // A failed first try waits out the gap too.
    expect(routeDecision(onTheWay(), null, 1_000, 1_000 + ROUTE_MIN_GAP_MS - 1)).toBe('keep');
  });
});

describe('route cache', () => {
  it('saves, reads and forgets one entry per order; stale or broken entries read as none', () => {
    const store = memoryStore();
    saveCachedRoute(store, { orderId: 'ord-1', route: ROUTE, at: 1_000 });
    expect(readCachedRoute(store, 'ord-1', 2_000)?.route).toEqual(ROUTE);
    expect(readCachedRoute(store, 'ord-2', 2_000)).toBeNull();
    expect(readCachedRoute(store, 'ord-1', 1_000 + ROUTE_CACHE_MAX_AGE_MS)).toBeNull();
    forgetCachedRoute(store, 'ord-1');
    expect(store.data.size).toBe(0);
    store.setItem('ocopus:track-route:ord-1', '{"orderId":"ord-1","at":1,"route":{"path":[1,2]}}');
    expect(readCachedRoute(store, 'ord-1', 2)).toBeNull();
    expect(readCachedRoute(null, 'ord-1', 2)).toBeNull();
  });
});

describe('ETA and summary', () => {
  it('scales the route time by what is left, and measures km along it', () => {
    const eta = trackingEta(onTheWay({ lat: 12.936, lng: 77.63 }), ROUTE);
    expect(eta?.minutes).toBe(5);
    expect(eta?.km).toBeCloseTo(0.556, 2);
    expect(trackingSummary(onTheWay(), trackingEta(onTheWay(), ROUTE))).toBe(
      'Arriving in about 10 minutes · rider 1.1 km away',
    );
  });

  it('says one minute, never zero', () => {
    const eta = trackingEta(onTheWay({ lat: 12.9409, lng: 77.63 }), ROUTE);
    expect(eta?.minutes).toBe(1);
    expect(trackingSummary(onTheWay(), eta)).toBe('Arriving in about 1 minute · rider 50 m away');
  });

  it('without a route: the straight-line distance only', () => {
    const eta = trackingEta(onTheWay(), null);
    expect(eta?.minutes).toBeNull();
    expect(trackingSummary(onTheWay(), eta)).toBe('Your rider is 1.1 km away');
  });

  it('arriving, preparing and ended', () => {
    expect(trackingSummary({ ...onTheWay(), phase: 'arriving', rider: null }, null)).toBe('Your rider is arriving');
    expect(trackingSummary({ ...onTheWay(), phase: 'preparing', rider: null }, null)).toBeNull();
    expect(trackingEta({ ...onTheWay(), phase: 'ended', rider: null }, ROUTE)).toBeNull();
    expect(trackingSummary(null, null)).toBeNull();
  });
});

describe('nextAnnouncement (polite, not every ping)', () => {
  it('says a new phase at once and a new ETA only after the gap', () => {
    const a = nextAnnouncement(null, 'Arriving in about 9 minutes', 'on_the_way', 0)!;
    expect(a.text).toBe('Arriving in about 9 minutes');
    expect(nextAnnouncement(a, 'Arriving in about 8 minutes', 'on_the_way', ANNOUNCE_GAP_MS - 1)).toBe(a);
    expect(nextAnnouncement(a, 'Arriving in about 8 minutes', 'on_the_way', ANNOUNCE_GAP_MS)?.text).toBe(
      'Arriving in about 8 minutes',
    );
    expect(nextAnnouncement(a, 'Your rider is arriving', 'arriving', 1)?.text).toBe('Your rider is arriving');
    expect(nextAnnouncement(a, null, 'ended', 2)).toBeNull();
  });
});

describe('DeliveryTracking', () => {
  const TOKEN = 'pk.x.y';

  function setup(token: string | null = TOKEN) {
    let now = 0;
    const store = memoryStore();
    const fetchRoute = vi.fn(async () => ROUTE);
    const t = new DeliveryTracking({ token, fetchRoute, store, now: () => now });
    return { t, store, fetchRoute, tick: (ms: number) => (now += ms) };
  }

  it('asks for one route on the way, caches it, and draws from the rider on', async () => {
    const { t, store, fetchRoute } = setup();
    t.update(onTheWay({ lat: 12.936, lng: 77.63 }));
    await vi.waitFor(() => expect(t.route).toEqual(ROUTE));
    expect(fetchRoute).toHaveBeenCalledTimes(1);
    expect(fetchRoute.mock.calls[0]!.slice(0, 3)).toEqual([TOKEN, { lat: 12.936, lng: 77.63 }, AREA]);
    expect(t.path?.[0]).toEqual({ lat: 12.936, lng: 77.63 });
    expect(t.summary).toBe('Arriving in about 5 minutes · rider 550 m away');
    expect(store.data.size).toBe(1);
    // Pings on the line: no more requests.
    t.update(onTheWay({ lat: 12.938, lng: 77.6301 }));
    expect(fetchRoute).toHaveBeenCalledTimes(1);
  });

  it('reuses the cached route after a reload (no request)', () => {
    const { t, store, fetchRoute } = setup();
    saveCachedRoute(store, { orderId: 'ord-1', route: ROUTE, at: 0 });
    t.update(onTheWay());
    expect(t.route).toEqual(ROUTE);
    expect(fetchRoute).not.toHaveBeenCalled();
  });

  it('asks for nothing while the tab is hidden, and catches up when shown', async () => {
    const { t, fetchRoute } = setup();
    t.setHidden(true);
    t.update(onTheWay());
    expect(fetchRoute).not.toHaveBeenCalled();
    expect(t.announcement).toBe('');
    t.setHidden(false);
    await vi.waitFor(() => expect(fetchRoute).toHaveBeenCalledTimes(1));
    expect(t.announcement).not.toBe('');
  });

  it('re-fetches a rider who left the line, once the gap has passed', async () => {
    const { t, fetchRoute, tick } = setup();
    t.update(onTheWay());
    await vi.waitFor(() => expect(t.route).not.toBeNull());
    const off = onTheWay({ lat: 12.936, lng: 77.634 });
    t.update(off);
    expect(fetchRoute).toHaveBeenCalledTimes(1);
    tick(ROUTE_MIN_GAP_MS);
    t.update(off);
    await vi.waitFor(() => expect(fetchRoute).toHaveBeenCalledTimes(2));
  });

  it('forgets the route and the rider when the delivery ends', async () => {
    const { t, store } = setup();
    t.update(onTheWay());
    await vi.waitFor(() => expect(store.data.size).toBe(1));
    t.update({ orderId: 'ord-1', phase: 'ended', rider: null, area: AREA });
    expect(store.data.size).toBe(0);
    expect(t.route).toBeNull();
    expect(t.path).toBeNull();
    expect(t.summary).toBeNull();
  });

  it('without a Mapbox token: no request, the straight-line summary', () => {
    const { t, fetchRoute } = setup(null);
    t.update(onTheWay());
    expect(fetchRoute).not.toHaveBeenCalled();
    expect(t.summary).toBe('Your rider is 1.1 km away');
  });
});

describe('tracker-ease', () => {
  it('interpolates, bounds, and glides to the exact point', () => {
    expect(between({ lat: 0, lng: 0 }, { lat: 2, lng: 4 }, 0.5)).toEqual({ lat: 1, lng: 2 });
    expect(boundsOf([AREA, { lat: 12.9, lng: 77.7 }])).toEqual({ west: 77.63, south: 12.9, east: 77.7, north: 12.941 });
    const frames: Array<(t: number) => void> = [];
    const seen: Array<{ lat: number; lng: number }> = [];
    easeRider({ lat: 0, lng: 0 }, { lat: 1, lng: 1 }, (p) => seen.push(p), {
      duration: 100,
      raf: (fn: FrameRequestCallback) => frames.push(fn) as unknown as number,
      caf: () => undefined,
    });
    for (const t of [0, 50, 100]) frames.shift()!(t);
    expect(seen.at(-1)).toEqual({ lat: 1, lng: 1 });
    expect(seen[1]!.lat).toBeGreaterThan(0);
    expect(seen[1]!.lat).toBeLessThan(1);
  });
});

describe('route cache sweep', () => {
  it('removes routes of other orders and expired ones, keeps the current one', async () => {
    const { sweepCachedRoutes } = await import('./delivery-tracking');
    const data = new Map<string, string>();
    const store = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
      key: (i: number) => [...data.keys()][i] ?? null,
      get length() {
        return data.size;
      },
    };
    saveCachedRoute(store, { orderId: 'ord-1', route: ROUTE, at: 0 });
    saveCachedRoute(store, { orderId: 'ord-2', route: ROUTE, at: 0 });
    data.set('other:key', 'x');
    sweepCachedRoutes(store, 'ord-1', 1_000);
    expect([...data.keys()].sort()).toEqual(['ocopus:track-route:ord-1', 'other:key']);
    sweepCachedRoutes(store, 'ord-1', ROUTE_CACHE_MAX_AGE_MS + 1);
    expect([...data.keys()]).toEqual(['other:key']);
  });
});
