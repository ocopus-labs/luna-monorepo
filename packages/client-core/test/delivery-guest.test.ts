import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@ocopus/contract';
import {
  clearGuestHistory,
  createRiderQueue,
  deliverySpotStore,
  deliveryFeeShown,
  deliverySpotComplete,
  deliverySpotTitle,
  freeDeliveryShortBy,
  isFinalRefusal,
  parseDeliveryCheck,
  parseDeliverySpot,
  parseRiderJob,
  parseStoreConfig,
  parseStoreQuote,
  parseTrackedOrder,
  riderDirectionsUrl,
  riderRetryDelayMs,
  serializeDeliverySpot,
  type DeliverySpot,
  type QueueStorage,
  type RiderJob,
} from '../src';

/** CX7: the guest delivery surfaces and the rider link (consumer-pages-plan v2 §4.8–§4.12, §6). */

const quote = (delivery: Record<string, unknown> | null, pricing: Record<string, unknown> = {}, extra = {}) =>
  parseStoreQuote({
    currency: 'INR',
    pricing: { subtotal: 400, discountAmount: 0, taxAmount: 20, deliveryFee: 40, total: 460, ...pricing },
    delivery,
    blockers: [],
    ...extra,
  });

describe('the quote’s delivery and COD blocks', () => {
  it('parses the free-above threshold, the ETA window and COD', () => {
    const q = quote(
      { fee: 40, freeAbove: 500, freeAboveApplied: false, etaFrom: '2026-10-22T14:10:00Z', etaTo: '2026-10-22T14:25:00Z', distanceKm: 2.4 },
      {},
      { cod: { available: false, reason: 'COD_NEEDS_VERIFIED_PHONE', codCap: 2000 } },
    );
    expect(q.delivery).toMatchObject({
      fee: 40,
      freeAbove: 500,
      freeAboveApplied: false,
      eta: { from: '2026-10-22T14:10:00Z', to: '2026-10-22T14:25:00Z' },
      distanceKm: 2.4,
    });
    expect(q.cod).toEqual({ available: false, reason: 'COD_NEEDS_VERIFIED_PHONE', codCap: 2000 });
  });

  it('an older API without them still parses', () => {
    const q = quote({ fee: 40 });
    expect(q.delivery?.freeAbove).toBeNull();
    expect(q.delivery?.eta).toBeNull();
    expect(q.cod).toBeNull();
  });

  it('"Add ₹X more for free delivery" counts the items after the coupon', () => {
    expect(freeDeliveryShortBy(quote({ fee: 40, freeAbove: 500 }))).toBe(100);
    expect(freeDeliveryShortBy(quote({ fee: 40, freeAbove: 500 }, { discountAmount: 50 }))).toBe(150);
    expect(freeDeliveryShortBy(quote({ fee: 40, freeAbove: 399.5 }))).toBeNull();
  });

  it('QA-8 P3-2: ₹855 less a 10% offer is ₹769.50, so ₹30.50 short of free delivery at ₹800', () => {
    expect(freeDeliveryShortBy(quote({ fee: 40, freeAbove: 800 }, { subtotal: 855, discountAmount: 85.5 }))).toBe(30.5);
  });

  it('no hint when it is already free, waived, has no fee or no threshold', () => {
    expect(freeDeliveryShortBy(quote({ fee: 40, freeAbove: 500, freeAboveApplied: true }))).toBeNull();
    expect(freeDeliveryShortBy(quote({ fee: 40, freeAbove: 500, feeWaived: true }))).toBeNull();
    expect(freeDeliveryShortBy(quote({ fee: 0, freeAbove: 500 }))).toBeNull();
    expect(freeDeliveryShortBy(quote({ fee: 40, freeAbove: null }))).toBeNull();
    expect(freeDeliveryShortBy(quote(null))).toBeNull();
    expect(freeDeliveryShortBy(null)).toBeNull();
  });
});

describe('the store config (CX7 additions)', () => {
  it('phone sign-in and the delivery rules', () => {
    const c = parseStoreConfig({
      onlineOrdering: { acceptsDelivery: true, phoneSignIn: true },
      delivery: { freeAbove: 499, codCap: 2000, codNeedsVerifiedPhone: true, firstOrderPrepaid: false },
    });
    expect(c.phoneSignIn).toBe(true);
    expect(c.delivery).toEqual({ freeAbove: 499, codCap: 2000, codNeedsVerifiedPhone: true, firstOrderPrepaid: false });
    const off = parseStoreConfig({ onlineOrdering: {} });
    expect(off.phoneSignIn).toBe(false);
    expect(off.delivery).toBeNull();
  });
});

describe('delivery check', () => {
  it('parses a serviceable answer', () => {
    const c = parseDeliveryCheck({
      serviceable: true,
      fee: 30,
      minOrder: 200,
      shortBy: 60,
      freeDelivery: false,
      freeAbove: 500,
      etaFrom: '2026-10-22T14:10:00Z',
      etaTo: '2026-10-22T14:25:00Z',
      pickupDistanceKm: 2.4,
      acceptsTakeaway: true,
      currency: 'INR',
    });
    expect(c).toMatchObject({ serviceable: true, fee: 30, shortBy: 60, pickupDistanceKm: 2.4, reason: null });
    expect(c.eta).toEqual({ from: '2026-10-22T14:10:00Z', to: '2026-10-22T14:25:00Z' });
  });

  it('parses a refusal with the next opening', () => {
    const c = parseDeliveryCheck({
      serviceable: false,
      reason: 'DELIVERY_CLOSED',
      details: { nextOpenAt: '2026-10-23T05:30:00Z' },
      pickupDistanceKm: 7.1,
    });
    expect(c).toMatchObject({ serviceable: false, reason: 'DELIVERY_CLOSED', nextOpenAt: '2026-10-23T05:30:00Z', eta: null });
  });
});

describe('the delivery spot (the "Deliver to" chip)', () => {
  const spot: DeliverySpot = {
    pin: { lat: 12.93, lng: 77.62 },
    line1: 'Flat 4B, Lake View',
    line2: '',
    landmark: 'Opp. the park',
    city: 'Bengaluru',
    state: 'KA',
    pincode: '560034',
    label: null,
    addressId: null,
  };

  it('round-trips through storage', () => {
    expect(parseDeliverySpot(JSON.parse(serializeDeliverySpot(spot)))).toEqual(spot);
  });

  it('refuses another version, a bad pin and junk', () => {
    expect(parseDeliverySpot({ ...spot, v: 2 })).toBeNull();
    expect(parseDeliverySpot({ ...spot, v: 1, pin: { lat: 200, lng: 0 } })).toBeNull();
    expect(parseDeliverySpot('nope')).toBeNull();
  });

  it('titles and completeness', () => {
    expect(deliverySpotTitle(spot)).toBe('Flat 4B, Lake View');
    expect(deliverySpotTitle({ ...spot, label: 'Home' })).toBe('Home');
    expect(deliverySpotComplete(spot)).toBe(true);
    expect(deliverySpotComplete({ ...spot, pincode: '5600' })).toBe(false);
    expect(deliverySpotComplete({ ...spot, line1: ' ' })).toBe(false);
    expect(deliverySpotComplete(null)).toBe(false);
  });
});

describe('the tracker’s CX7 fields', () => {
  it('outlet pin, delivery status and the rider point', () => {
    const t = parseTrackedOrder({
      order: {
        orderType: 'delivery',
        deliveryStatus: 'in_transit',
        outlet: { lat: 12.9352, lng: 77.6245 },
        riderLocation: { lat: 12.93, lng: 77.62, at: '2026-10-22T14:00:00Z' },
        deliveryArea: { lat: 12.936, lng: 77.625 },
      },
    });
    expect(t.deliveryStatus).toBe('in_transit');
    expect(t.outlet).toEqual({ lat: 12.9352, lng: 77.6245 });
    expect(t.riderLocation).toEqual({ lat: 12.93, lng: 77.62, at: '2026-10-22T14:00:00Z' });
  });

  it('missing or malformed points are null', () => {
    const t = parseTrackedOrder({ order: { outlet: { lat: 'x' }, riderLocation: { lat: 1, lng: 2 } } });
    expect(t.outlet).toBeNull();
    expect(t.riderLocation).toBeNull();
    expect(t.deliveryStatus).toBeNull();
  });
});

const rawJob = (overrides: Record<string, unknown> = {}) => ({
  state: 'active',
  status: 'assigned',
  moves: ['picked_up', 'failed'],
  next: 'picked_up',
  linkExpiresAt: '2026-10-23T10:00:00Z',
  eta: { from: '2026-10-22T14:10:00Z', to: '2026-10-22T14:25:00Z' },
  order: { callNumber: '41', lines: [{ name: 'Masala chai', quantity: 2 }], collect: { amount: '540.00', currency: 'INR' } },
  pickup: { name: 'Apla Adda', address: '1 FC Road, Pune', location: { lat: 18.52, lng: 73.84 }, phone: '+912012345678' },
  dropoff: {
    name: 'Asha',
    phone: '+919800000001',
    address: '12 MG Road',
    location: { lat: 18.531234, lng: 73.851234 },
    notes: null,
  },
  liveLocation: { allowed: true, accepting: false, sharing: false },
  business: { name: 'Apla Adda', logo: null, timezone: 'Asia/Kolkata' },
  ...overrides,
});

describe('the rider job', () => {
  it('parses money as a number and keeps only known moves', () => {
    const j = parseRiderJob(rawJob({ moves: ['picked_up', 'cancelled', 'failed'] }));
    expect(j.order.collect).toEqual({ amount: 540, currency: 'INR' });
    expect(j.moves).toEqual(['picked_up', 'failed']);
    expect(j.dropoff?.location).toEqual({ lat: 18.531234, lng: 73.851234 });
  });

  it('an ended job has no drop-off and nothing to collect', () => {
    const j = parseRiderJob(rawJob({ state: 'ended', status: 'delivered', dropoff: null, moves: [], next: null, order: { callNumber: '41', lines: [], collect: null } }));
    expect(j.state).toBe('ended');
    expect(j.dropoff).toBeNull();
    expect(j.order.collect).toBeNull();
  });

  it('directions go to the exact pin', () => {
    expect(riderDirectionsUrl({ lat: 18.531234, lng: 73.851234 })).toBe(
      'https://www.google.com/maps/dir/?api=1&destination=18.531234,73.851234&travelmode=driving',
    );
  });
});

function memoryStorage(): QueueStorage & { value: string | null } {
  const s = {
    value: null as string | null,
    read: () => s.value,
    write: (v: string) => {
      s.value = v;
    },
    clear: () => {
      s.value = null;
    },
  };
  return s;
}

const job = parseRiderJob(rawJob()) as RiderJob;
const offline = () => new ApiError({ status: 0, message: 'Failed to fetch' });

describe('the rider’s offline retry queue (plan §6.2)', () => {
  it('sends queued moves in order and empties storage', async () => {
    const storage = memoryStorage();
    const sent: string[] = [];
    const q = createRiderQueue({ storage, send: async (m) => (sent.push(m.status), job) });
    q.enqueue({ status: 'picked_up' });
    q.enqueue({ status: 'in_transit' });
    expect(JSON.parse(storage.value!)).toHaveLength(2);
    const out = await q.flush();
    expect(out.kind).toBe('sent');
    expect(sent).toEqual(['picked_up', 'in_transit']);
    expect(q.pending()).toEqual([]);
    expect(storage.value).toBeNull();
  });

  it('keeps a move it couldn’t send, survives a reload, and backs off', async () => {
    const storage = memoryStorage();
    const send = vi.fn().mockRejectedValueOnce(offline()).mockResolvedValue(job);
    const q = createRiderQueue({ storage, send });
    q.enqueue({ status: 'delivered' });
    const first = await q.flush();
    expect(first).toEqual({ kind: 'waiting', retryInMs: 2000 });
    // A reload: a new queue over the same storage still has it.
    const again = createRiderQueue({ storage, send });
    expect(again.pending()).toMatchObject([{ status: 'delivered', tries: 1 }]);
    expect((await again.flush()).kind).toBe('sent');
    expect(again.pending()).toEqual([]);
  });

  it('a 5xx or 429 is retried; a 409/410 is dropped and reported', async () => {
    const busy = new ApiError({ status: 429, message: 'slow down' });
    const moved = new ApiError({ status: 409, code: 'DELIVERY_INVALID_TRANSITION', message: 'moved' });
    const q = createRiderQueue({
      storage: memoryStorage(),
      send: vi.fn().mockRejectedValueOnce(busy).mockRejectedValueOnce(moved).mockResolvedValue(job),
    });
    q.enqueue({ status: 'delivered' });
    expect((await q.flush()).kind).toBe('waiting');
    const out = await q.flush();
    expect(out.kind).toBe('refused');
    expect(q.pending()).toEqual([]);
  });

  it('the same status is not queued twice; a failed reason travels', () => {
    const q = createRiderQueue({ storage: memoryStorage(), send: async () => job });
    q.enqueue({ status: 'failed', reason: 'unreachable', note: 'no answer' });
    q.enqueue({ status: 'failed', reason: 'refused' });
    expect(q.pending()).toMatchObject([{ status: 'failed', reason: 'unreachable', note: 'no answer' }]);
  });

  it('one flush at a time', async () => {
    let resolve!: (j: RiderJob) => void;
    const send = vi.fn(() => new Promise<RiderJob>((r) => (resolve = r)));
    const q = createRiderQueue({ storage: memoryStorage(), send });
    q.enqueue({ status: 'picked_up' });
    const a = q.flush();
    const b = q.flush();
    resolve(job);
    await Promise.all([a, b]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('junk in storage reads as empty', () => {
    const storage = memoryStorage();
    storage.value = '{not json';
    expect(createRiderQueue({ storage, send: async () => job }).pending()).toEqual([]);
  });

  it('retry delays and final refusals', () => {
    expect([1, 2, 3, 4, 5, 9].map(riderRetryDelayMs)).toEqual([2000, 4000, 8000, 16000, 30000, 30000]);
    expect(isFinalRefusal(new ApiError({ status: 410, message: 'gone' }))).toBe(true);
    expect(isFinalRefusal(new ApiError({ status: 408, message: 'timeout' }))).toBe(false);
    expect(isFinalRefusal(offline())).toBe(false);
    expect(isFinalRefusal(new Error('x'))).toBe(false);
  });
});

describe('the fee beside "We deliver here" (money review: the quote wins)', () => {
  const check = { fee: 40, freeDelivery: true };
  it('a coupon that takes the items below free-above: the quote charges the fee, so no "Free"', () => {
    expect(deliveryFeeShown(check, { fee: 40, feeWaived: false, freeAboveApplied: false })).toEqual({ free: false, fee: 40 });
  });
  it('free when the quote waived it or applied free-above', () => {
    expect(deliveryFeeShown({ fee: 40, freeDelivery: false }, { fee: 40, feeWaived: true, freeAboveApplied: false }).free).toBe(true);
    expect(deliveryFeeShown({ fee: 40, freeDelivery: false }, { fee: 40, feeWaived: false, freeAboveApplied: true }).free).toBe(true);
  });
  it('the check alone before there is a quote', () => {
    expect(deliveryFeeShown({ fee: 30, freeDelivery: false }, null)).toEqual({ free: false, fee: 30 });
    expect(deliveryFeeShown(check, undefined)).toEqual({ free: true, fee: 0 });
    expect(deliveryFeeShown(null, null)).toEqual({ free: false, fee: null });
  });
});

describe('a shared phone forgets the delivery spots', () => {
  function areas() {
    const map = new Map<string, string>();
    const local = {
      get length() {
        return map.size;
      },
      key: (i: number) => [...map.keys()][i] ?? null,
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
      clear: () => map.clear(),
    } as unknown as Storage;
    return { areas: { local, session: null }, map };
  }
  const spot: DeliverySpot = {
    pin: { lat: 12.93, lng: 77.62 },
    line1: 'Flat 4B',
    line2: '',
    landmark: '',
    city: 'Bengaluru',
    state: 'KA',
    pincode: '560034',
    label: null,
    addressId: null,
  };
  it('Clear this device history removes every business spot', () => {
    const { areas: a, map } = areas();
    deliverySpotStore(a, 'one').write(spot);
    deliverySpotStore(a, 'two').write(spot);
    expect(deliverySpotStore(a, 'one').read()).toEqual(spot);
    clearGuestHistory(a);
    expect([...map.keys()].filter((k) => k.includes('store-delivery-spot'))).toEqual([]);
    expect(deliverySpotStore(a, 'two').read()).toBeNull();
  });
});

describe('QA-5: a collection rides with Delivered through the queue', () => {
  it('keeps the collection (and its key) across a reload and sends it as is', async () => {
    const storage = memoryStorage();
    const send = vi.fn().mockRejectedValueOnce(offline()).mockResolvedValue(job);
    const q = createRiderQueue({ storage, send });
    const collected = { method: 'cash' as const, amount: '586.96', idempotencyKey: 'key-123456' };
    q.enqueue({ status: 'delivered', collected });
    await q.flush();
    const again = createRiderQueue({ storage, send });
    expect(again.pending()).toMatchObject([{ status: 'delivered', collected }]);
    await again.flush();
    // Both tries carried the same key: the server replays, never a second payment.
    expect(send.mock.calls.map((c) => c[0].collected)).toEqual([collected, collected]);
  });

  it('drops a malformed stored collection instead of sending it', () => {
    const storage = memoryStorage();
    storage.value = JSON.stringify([
      { status: 'delivered', collected: { method: 'card', amount: '1' }, at: 1, tries: 0 },
    ]);
    const q = createRiderQueue({ storage, send: async () => job });
    expect(q.pending()[0]).not.toHaveProperty('collected');
  });
});
