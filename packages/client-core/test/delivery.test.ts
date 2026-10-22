import { describe, expect, it } from 'vitest';
import {
  canFailDelivery,
  canReassignDelivery,
  dedupeByOrder,
  deliveryColumns,
  driverStats,
  elapsedTone,
  formatDriverPhone,
  minutesSinceIso,
  nextDeliveryAction,
  parseDeliveryBands,
  parseDeliveryBoard,
  parseDeliveryDrivers,
  parseDeliveryPointQuote,
  parseDeliveryZones,
  phoneLastFour,
} from '../src/delivery/model';

const row = (over: Record<string, unknown> = {}) => ({
  id: 'd1',
  orderId: 'o1',
  status: 'pending',
  order: {
    id: 'o1',
    orderNumber: 'ORD-AB12-C2D4',
    dailyNumber: 27,
    status: 'active',
    orderType: 'delivery',
    paymentStatus: 'pending',
    balanceDue: '540.00',
    createdAt: '2026-10-22T10:00:00.000Z',
  },
  customerName: 'Asha',
  customerPhone: '+919876543210',
  customerAddress: '12 MG Road',
  location: { lat: 12.97, lng: 77.59 },
  deliveryFee: '40.00',
  feeTax: '2.00',
  zone: { id: 'z1', name: 'Koramangala' },
  band: null,
  driver: null,
  createdAt: '2026-10-22T10:00:00.000Z',
  riderLinkActive: false,
  riderLocation: null,
  ...over,
});

describe('parseDeliveryBoard', () => {
  it('keeps money as decimal strings and parses the summary', () => {
    const board = parseDeliveryBoard({ deliveries: [row()], recent: [] });
    expect(board.deliveries).toHaveLength(1);
    const d = board.deliveries[0]!;
    expect(d.deliveryFee).toBe('40.00');
    expect(d.order.balanceDue).toBe('540.00');
    expect(d.order.dailyNumber).toBe(27);
    expect(d.stage).toBe('pending');
    expect(d.location).toEqual({ lat: 12.97, lng: 77.59 });
    expect(d.zone).toEqual({ id: 'z1', name: 'Koramangala' });
  });

  it('never throws on junk and drops rows without an id', () => {
    expect(parseDeliveryBoard(null)).toEqual({ deliveries: [], recent: [] });
    const board = parseDeliveryBoard({ deliveries: [{}, 4, row({ deliveryFee: 'x', location: { lat: 'a' } })] });
    expect(board.deliveries).toHaveLength(1);
    expect(board.deliveries[0]!.deliveryFee).toBe('0.00');
    expect(board.deliveries[0]!.location).toBeNull();
  });
});

describe('deliveryColumns', () => {
  it('groups live stages and puts ended rows in Done, newest first', () => {
    const board = parseDeliveryBoard({
      deliveries: [
        row({ id: 'a', orderId: 'oa', status: 'assigned' }),
        row({ id: 'b', orderId: 'ob', status: 'in_transit' }),
      ],
      recent: [
        row({ id: 'c', orderId: 'oc', status: 'delivered', endedAt: '2026-10-22T09:00:00.000Z' }),
        row({ id: 'd', orderId: 'od', status: 'failed', endedAt: '2026-10-22T11:00:00.000Z' }),
      ],
    });
    const cols = deliveryColumns(board);
    expect(cols.assigned.map((d) => d.id)).toEqual(['a']);
    expect(cols.in_transit.map((d) => d.id)).toEqual(['b']);
    expect(cols.pending).toEqual([]);
    expect(cols.done.map((d) => d.id)).toEqual(['d', 'c']);
  });

  it('shows one ticket per order, the most advanced', () => {
    const items = parseDeliveryBoard({
      deliveries: [row({ id: 'x', status: 'pending' }), row({ id: 'y', status: 'picked_up' })],
    }).deliveries;
    const { items: kept, duplicates } = dedupeByOrder(items);
    expect(kept.map((d) => d.id)).toEqual(['y']);
    expect(duplicates).toEqual(['o1']);
  });
});

describe('actions', () => {
  it('names the one next step per status', () => {
    expect(nextDeliveryAction('pending')).toBe('assign');
    expect(nextDeliveryAction('assigned')).toBe('picked_up');
    expect(nextDeliveryAction('picked_up')).toBe('in_transit');
    expect(nextDeliveryAction('in_transit')).toBe('delivered');
    expect(nextDeliveryAction('delivered')).toBeNull();
  });

  it('offers fail and reassign only where the server allows them', () => {
    expect(canFailDelivery('in_transit')).toBe(true);
    expect(canFailDelivery('delivered')).toBe(false);
    expect(canReassignDelivery('assigned')).toBe(true);
    expect(canReassignDelivery('picked_up')).toBe(true);
    expect(canReassignDelivery('in_transit')).toBe(false);
    expect(canReassignDelivery('pending')).toBe(false);
  });

  it('turns warning at 30 and critical at 45 minutes', () => {
    const now = Date.parse('2026-10-22T10:45:00.000Z');
    expect(minutesSinceIso('2026-10-22T10:00:00.000Z', now)).toBe(45);
    expect(minutesSinceIso(null, now)).toBeNull();
    expect(elapsedTone(29)).toBe('normal');
    expect(elapsedTone(30)).toBe('warning');
    expect(elapsedTone(45)).toBe('critical');
  });
});

describe('drivers', () => {
  it('derives availability and counts the strip', () => {
    const drivers = parseDeliveryDrivers({
      drivers: [
        { id: '1', name: 'Ravi', phone: '+919876543210', status: 'available', isActive: true },
        { id: '2', name: 'Meena', phone: '+919876500000', status: 'busy', isActive: true },
        { id: '3', name: 'Old', phone: '+919800000000', status: 'available', isActive: false },
      ],
    });
    expect(drivers.map((d) => d.status)).toEqual(['available', 'busy', 'offline']);
    expect(driverStats(drivers)).toEqual({ total: 3, active: 2, available: 1, busy: 1, offline: 1 });
  });

  it('formats Indian mobiles and keeps the last four', () => {
    expect(formatDriverPhone('+919876543210')).toBe('+91 98765 43210');
    expect(formatDriverPhone('+447700900123')).toBe('+447700900123');
    expect(phoneLastFour('+919876543210')).toBe('3210');
  });
});

describe('zones, bands, point quote', () => {
  it('parses [lat, lng] outlines and decimal money', () => {
    const zones = parseDeliveryZones({
      zones: [
        {
          id: 'z',
          name: 'Koramangala',
          polygon: [
            [12.9, 77.6],
            [12.95, 77.6],
            [12.95, 77.65],
          ],
          deliveryFee: '40',
          minOrderAmount: 200,
          estimatedMinutes: 35,
        },
      ],
    });
    expect(zones[0]!.polygon).toHaveLength(3);
    expect(zones[0]!.deliveryFee).toBe('40.00');
    expect(zones[0]!.minOrderAmount).toBe('200.00');
  });

  it('sorts bands nearest first', () => {
    const bands = parseDeliveryBands({
      bands: [
        { id: 'b2', maxKm: 6, fee: '60.00', minOrder: '0.00', extraMinutes: 10 },
        { id: 'b1', maxKm: 3, fee: '30.00', minOrder: '0.00', extraMinutes: 0 },
      ],
    });
    expect(bands.map((b) => b.id)).toEqual(['b1', 'b2']);
  });

  it('reads a test-point answer', () => {
    expect(parseDeliveryPointQuote({ available: false, message: 'no' })).toEqual({ available: false });
    expect(
      parseDeliveryPointQuote({
        available: true,
        zoneName: 'Koramangala',
        deliveryFee: '40.00',
        minOrderAmount: '200.00',
        estimatedMinutes: 35,
        distanceKm: 2.4,
      }),
    ).toMatchObject({ available: true, zoneName: 'Koramangala', deliveryFee: '40.00', distanceKm: 2.4 });
  });
});

describe('QA-5: Needs action and dispatch blocks', () => {
  it('a failed delivery waiting for staff gets its own column, never Done', () => {
    const board = parseDeliveryBoard({
      deliveries: [
        row({
          id: 'f',
          orderId: 'of',
          status: 'failed',
          needsAction: true,
          failedReason: 'Customer not reachable',
        }),
        row({ id: 'a', orderId: 'oa', status: 'assigned' }),
      ],
      recent: [
        row({
          id: 'p',
          orderId: 'op',
          status: 'failed',
          resolution: 'pickup',
          endedAt: '2026-10-22T11:00:00.000Z',
        }),
      ],
    });
    const cols = deliveryColumns(board);
    expect(cols.needs_action.map((d) => d.id)).toEqual(['f']);
    expect(cols.done.map((d) => d.id)).toEqual(['p']);
    expect(cols.done[0]!.resolution).toBe('pickup');
    expect(cols.needs_action[0]!.stage).toBe('needs_action');
  });

  it('parses the dispatch block and the checkout method; unknown values are null', () => {
    const [blocked, junk] = parseDeliveryBoard({
      deliveries: [
        row({
          id: 'b',
          dispatchBlock: 'awaiting_online_payment',
          order: { id: 'o1', paymentMethod: 'online' },
        }),
        row({ id: 'j', orderId: 'oj', dispatchBlock: 'nope', needsAction: true }),
      ],
    }).deliveries;
    expect(blocked!.dispatchBlock).toBe('awaiting_online_payment');
    expect(blocked!.order.paymentMethod).toBe('online');
    expect(junk!.dispatchBlock).toBeNull();
    // needsAction only ever on a failed delivery.
    expect(junk!.needsAction).toBe(false);
  });
});
