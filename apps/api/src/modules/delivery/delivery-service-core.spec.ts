/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- fake-db rows and jest mock args are untyped */
// DeliveryService core (CX5): status moves (BE-DLV-10), reassign (BE-DLV-03),
// cancel close, rider links, the board DTO (BE-DLV-12) and drivers
// (BE-DLV-11), on small in-memory tables whose conditional `updateMany`
// behaves like Postgres (only rows matching `where` change) and whose
// `$transaction` rolls every table back when the callback throws. The tests
// assert on the resulting rows, not on the calls the service happened to make,
// except where the contract *is* the query (tenant scope, conditional write).
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import {
  BadRequestException,
  ConflictException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import {
  DELIVERY_TRANSITIONS,
  RIDER_LINK_GRACE_MINUTES,
  TERMINAL_DELIVERY_STATUSES,
} from '@ocopus/domain';
import { sealText } from 'src/lib/crypto';
import { DeliveryService, hashRiderToken } from './delivery.service';

type Row = Record<string, any>;

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** The orders of the current world (for `order: {…}` relation filters). */
let worldOrders: Row[] = [];

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === 'OR') return (v as Row[]).some((w) => matches(row, w));
    if (k === 'NOT') return !matches(row, v as Row);
    if (k === 'order' && v && typeof v === 'object' && !('id' in v)) {
      const o = worldOrders.find((x) => x.id === row.orderId);
      return !!o && matches(o, v as Row);
    }
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('not' in v) return v.not === null ? row[k] != null : row[k] !== v.not;
      if ('notIn' in v) return !(v.notIn as unknown[]).includes(row[k]);
      if ('in' in v) return (v.in as unknown[]).includes(row[k]);
      if ('gte' in v) return row[k] != null && row[k] >= v.gte;
      if ('gt' in v) return row[k] != null && row[k] > v.gt;
    }
    return (row[k] ?? null) === v;
  });
}

function world(seed: {
  deliveries?: Row[];
  drivers?: Row[];
  orders?: Row[];
  restaurants?: Row[];
}) {
  const db = {
    restaurants: seed.restaurants ?? [
      {
        id: 'r-1',
        name: 'Apla Adda',
        logo: null,
        status: 'active',
        enabledFeatures: ['delivery'],
        timezone: 'Asia/Kolkata',
        address: {
          street: '1 FC Road',
          city: 'Pune',
          state: 'MH',
          postalCode: '411004',
          lat: 18.52,
          lng: 73.84,
        },
        contact: { phone: '+912012345678', email: 'owner@apla.test' },
        settings: {},
        currency: 'INR',
      },
    ],
    deliveries: seed.deliveries ?? [],
    drivers: seed.drivers ?? [
      {
        id: 'd-1',
        restaurantId: 'r-1',
        name: 'Ravi',
        phone: '+919811111111',
        vehicleType: 'scooter',
        isActive: true,
        status: 'busy',
      },
      {
        id: 'd-2',
        restaurantId: 'r-1',
        name: 'Sunil',
        phone: '+919822222222',
        vehicleType: 'motorcycle',
        isActive: true,
        status: 'available',
      },
    ],
    orders: seed.orders ?? [
      {
        id: 'o-1',
        restaurantId: 'r-1',
        orderNumber: 'ORD-1',
        dailyNumber: 7,
        status: 'active',
        orderType: 'delivery',
        paymentStatus: 'pending',
        balanceDue: 540,
        createdAt: new Date('2026-10-22T10:00:00Z'),
        // Present on the real row; must never reach the board.
        items: [{ name: 'Paneer tikka', price: 250 }],
        customerInfo: { name: 'Asha', phone: '+919800000001' },
      },
    ],
    audits: [] as Row[],
  };
  worldOrders = db.orders;
  const boardRow = (d: Row): Row => {
    const order = db.orders.find((o) => o.id === d.orderId) ?? {};
    return {
      feeTax: 0,
      ...d,
      createdAt: d.createdAt ?? new Date('2026-10-22T10:00:00Z'),
      // The fake returns the whole order row; the service must pick fields.
      order: { ...order },
      driver: db.drivers.find((x) => x.id === d.driverId) ?? null,
      zone: null,
      band: null,
    };
  };
  let seq = 0;
  const client: any = {
    restaurant: {
      findUnique: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(db.restaurants.find((r) => r.id === where.id) ?? null),
      ),
    },
    order: {
      findFirst: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(db.orders.find((o) => matches(o, where)) ?? null),
      ),
    },
    deliveryDriver: {
      findFirst: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(db.drivers.find((d) => matches(d, where)) ?? null),
      ),
      findMany: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(db.drivers.filter((d) => matches(d, where))),
      ),
      create: jest.fn(({ data }: { data: Row }) => {
        const row = { id: `drv-${++seq}`, isActive: true, ...data };
        db.drivers.push(row);
        return Promise.resolve(row);
      }),
      update: jest.fn(({ where, data }: { where: Row; data: Row }) => {
        const row = db.drivers.find((d) => d.id === where.id);
        if (!row) throw new Error('P2025');
        Object.assign(row, data);
        return Promise.resolve(row);
      }),
      updateMany: jest.fn(({ where, data }: { where: Row; data: Row }) => {
        const rows = db.drivers.filter((d) => matches(d, where));
        rows.forEach((r) => Object.assign(r, data));
        return Promise.resolve({ count: rows.length });
      }),
    },
    auditLog: {
      create: jest.fn(({ data }: { data: Row }) => {
        db.audits.push(data);
        return Promise.resolve({});
      }),
    },
    delivery: {
      findFirst: jest.fn(({ where, select }: { where: Row; select?: Row }) =>
        Promise.resolve(
          (() => {
            const r = db.deliveries.find((d) => matches(d, where));
            if (!r) return null;
            return select?.order
              ? {
                  ...r,
                  order: {
                    ...(db.orders.find((o) => o.id === r.orderId) ?? {}),
                  },
                }
              : { ...r };
          })(),
        ),
      ),
      findMany: jest.fn(({ where, take }: { where: Row; take?: number }) => {
        const rows = db.deliveries
          .filter((d) => matches(d, where))
          .map(boardRow);
        return Promise.resolve(take ? rows.slice(0, take) : rows);
      }),
      count: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(db.deliveries.filter((d) => matches(d, where)).length),
      ),
      updateMany: jest.fn(({ where, data }: { where: Row; data: Row }) => {
        const rows = db.deliveries.filter((d) => matches(d, where));
        rows.forEach((r) => Object.assign(r, data));
        return Promise.resolve({ count: rows.length });
      }),
    },
    pendingGatewayAttempt: {
      findFirst: jest.fn(() => Promise.resolve(null)),
    },
    // QA-5: `customer_info->>'paymentMethod'` for the board ([biz, ...ids]).
    $queryRaw: jest.fn((q: { values: unknown[] }) => {
      const [biz, ...ids] = q.values;
      return Promise.resolve(
        db.orders
          .filter((o) => o.restaurantId === biz && ids.includes(o.id))
          .map((o) => ({
            id: o.id,
            paymentMethod: o.customerInfo?.paymentMethod ?? null,
          })),
      );
    }),
    $transaction: jest.fn(async (cb: (tx: any) => Promise<unknown>) => {
      const snap = structuredClone({
        deliveries: db.deliveries,
        drivers: db.drivers,
        audits: db.audits,
      });
      try {
        return await cb(client);
      } catch (e) {
        db.deliveries.splice(0, db.deliveries.length, ...snap.deliveries);
        db.drivers.splice(0, db.drivers.length, ...snap.drivers);
        db.audits.splice(0, db.audits.length, ...snap.audits);
        throw e;
      }
    }),
  };
  const events = { emit: jest.fn() };
  return {
    db,
    client,
    events,
    service: new DeliveryService(client, events as any),
  };
}

const delivery = (overrides: Row = {}): Row => ({
  id: 'del-1',
  restaurantId: 'r-1',
  orderId: 'o-1',
  status: 'assigned',
  driverId: 'd-1',
  customerName: 'Asha',
  customerPhone: '+919800000001',
  customerAddress: '12 MG Road, Pune',
  deliveryFee: 40,
  feeTax: 0,
  estimatedMinutes: null,
  etaFrom: null,
  etaTo: null,
  trackingToken: 'track-tok',
  riderToken: null,
  riderTokenExpiresAt: null,
  riderLat: null,
  riderLng: null,
  riderLocatedAt: null,
  endedAt: null,
  failedReason: null,
  ...overrides,
});

const responseOf = (e: unknown) =>
  (e as ConflictException).getResponse() as Record<string, any>;

const PII = ['Asha', '+919800000001', '9800000001', 'MG Road'];
const expectNoPii = (value: unknown) => {
  const json = JSON.stringify(value);
  for (const p of PII) expect(json).not.toContain(p);
};

// ─────────────────────────────────────────────────────────────────────────

describe('updateDeliveryStatus (BE-DLV-10)', () => {
  const statuses = Object.keys(DELIVERY_TRANSITIONS);
  const pairs = statuses.flatMap((from) => statuses.map((to) => [from, to]));
  const allowed = pairs.filter(([f, t]) =>
    (DELIVERY_TRANSITIONS as Record<string, readonly string[]>)[f].includes(t),
  );
  const refused = pairs.filter(
    ([f, t]) =>
      !(DELIVERY_TRANSITIONS as Record<string, readonly string[]>)[f].includes(
        t,
      ),
  );

  it.each(allowed)('allows %s → %s and writes it', async (from, to) => {
    const { db, service } = world({
      deliveries: [
        delivery({ status: from, driverId: from === 'pending' ? null : 'd-1' }),
      ],
    });
    await service.updateDeliveryStatus('r-1', 'del-1', to);
    expect(db.deliveries[0].status).toBe(to);
    expect(db.audits).toHaveLength(1);
  });

  it.each(refused)(
    'refuses %s → %s with 409 DELIVERY_INVALID_TRANSITION and writes nothing',
    async (from, to) => {
      const { db, client, events, service } = world({
        deliveries: [delivery({ status: from })],
      });
      const before = structuredClone(db.deliveries[0]);
      const err = await service
        .updateDeliveryStatus('r-1', 'del-1', to)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect(responseOf(err)).toMatchObject({
        code: 'DELIVERY_INVALID_TRANSITION',
        details: { from, to },
      });
      expect(db.deliveries[0]).toEqual(before);
      expect(client.delivery.updateMany).not.toHaveBeenCalled();
      expect(db.audits).toHaveLength(0);
      expect(events.emit).not.toHaveBeenCalled();
    },
  );

  it('the write is conditional on the status read: a concurrent move makes it a 409 with nothing written', async () => {
    const { db, client, events, service } = world({
      deliveries: [delivery({ status: 'assigned', estimatedMinutes: 20 })],
    });
    // The service reads 'assigned'; another request moves it before the write.
    client.delivery.findFirst.mockImplementationOnce(
      ({ where }: { where: Row }) => {
        const read = { ...db.deliveries.find((d) => matches(d, where)) };
        db.deliveries[0].status = 'failed';
        return Promise.resolve(read);
      },
    );

    const err = await service
      .updateDeliveryStatus('r-1', 'del-1', 'picked_up')
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ConflictException);
    expect(responseOf(err)).toMatchObject({
      code: 'DELIVERY_INVALID_TRANSITION',
      details: { from: 'assigned', to: 'picked_up' },
    });
    expect(client.delivery.updateMany.mock.calls[0][0].where).toEqual({
      id: 'del-1',
      restaurantId: 'r-1',
      status: 'assigned',
    });
    expect(db.deliveries[0].status).toBe('failed');
    expect(db.deliveries[0].pickedUpAt).toBeUndefined();
    expect(db.deliveries[0].etaFrom).toBeNull();
    expect(db.drivers[0].status).toBe('busy');
    expect(db.audits).toHaveLength(0);
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('writes one audit row per move with ids and statuses only', async () => {
    const { db, service } = world({
      deliveries: [delivery({ status: 'assigned' })],
    });
    await service.updateDeliveryStatus(
      'r-1',
      'del-1',
      'picked_up',
      undefined,
      'u-7',
    );
    await service.updateDeliveryStatus(
      'r-1',
      'del-1',
      'in_transit',
      undefined,
      'u-7',
    );

    expect(db.audits).toHaveLength(2);
    expect(db.audits[0]).toMatchObject({
      restaurantId: 'r-1',
      userId: 'u-7',
      action: 'delivery.status_changed',
      resource: 'delivery',
      resourceId: 'del-1',
    });
    expect(db.audits[0].details).toEqual({
      orderId: 'o-1',
      from: 'assigned',
      to: 'picked_up',
    });
    expect(db.audits[1].details).toEqual({
      orderId: 'o-1',
      from: 'picked_up',
      to: 'in_transit',
    });
    expectNoPii(db.audits);
  });

  it('failed with a reason stores it scrubbed, in the row and the audit', async () => {
    const { db, service } = world({
      deliveries: [delivery({ status: 'in_transit' })],
    });
    await service.updateDeliveryStatus(
      'r-1',
      'del-1',
      'failed',
      '  Customer not reachable on 98765 43210  ',
    );
    expect(db.deliveries[0].failedReason).toBe(
      'Customer not reachable on [number]',
    );
    expect(db.audits[0].details).toEqual({
      orderId: 'o-1',
      from: 'in_transit',
      to: 'failed',
      reason: 'Customer not reachable on [number]',
    });
    expect(JSON.stringify(db.audits)).not.toContain('43210');
  });

  it('a reason is not stored on a non-failed move', async () => {
    const { db, service } = world({
      deliveries: [delivery({ status: 'in_transit' })],
    });
    await service.updateDeliveryStatus(
      'r-1',
      'del-1',
      'delivered',
      'left at door',
    );
    expect(db.deliveries[0].failedReason).toBeNull();
    expect(db.audits[0].details).not.toHaveProperty('reason');
  });

  describe.each(['delivered', 'failed'])('terminal move to %s', (to) => {
    it('stamps endedAt, clears the rider location and frees an active driver', async () => {
      const { db, service } = world({
        deliveries: [
          delivery({
            status: 'in_transit',
            riderLat: 18.52,
            riderLng: 73.85,
            riderLocatedAt: new Date(),
          }),
        ],
      });
      const t0 = Date.now();
      await service.updateDeliveryStatus('r-1', 'del-1', to);
      const row = db.deliveries[0];
      expect(row.endedAt).toBeInstanceOf(Date);
      expect(row.endedAt.getTime()).toBeGreaterThanOrEqual(t0);
      expect(row.endedAt.getTime()).toBeLessThanOrEqual(Date.now());
      expect(row.deliveredAt).toEqual(row.endedAt);
      expect(row.riderLat).toBeNull();
      expect(row.riderLng).toBeNull();
      expect(row.riderLocatedAt).toBeNull();
      expect(db.drivers[0].status).toBe('available');
    });

    it('frees a deactivated driver as offline', async () => {
      const { db, service } = world({
        deliveries: [delivery({ status: 'in_transit' })],
      });
      db.drivers[0].isActive = false;
      await service.updateDeliveryStatus('r-1', 'del-1', to);
      expect(db.drivers[0].status).toBe('offline');
    });

    it('shortens a long rider link to end + grace', async () => {
      const { db, service } = world({
        deliveries: [
          delivery({
            status: 'in_transit',
            riderToken: 'h',
            riderTokenExpiresAt: new Date(Date.now() + 20 * HOUR),
          }),
        ],
      });
      await service.updateDeliveryStatus('r-1', 'del-1', to);
      const row = db.deliveries[0];
      expect(RIDER_LINK_GRACE_MINUTES).toBe(120);
      expect(row.riderTokenExpiresAt.getTime()).toBe(
        row.endedAt.getTime() + 120 * MIN,
      );
    });

    it('never lengthens a rider link that expires sooner', async () => {
      const soon = new Date(Date.now() + 30 * MIN);
      const { db, service } = world({
        deliveries: [
          delivery({
            status: 'in_transit',
            riderToken: 'h',
            riderTokenExpiresAt: soon,
          }),
        ],
      });
      await service.updateDeliveryStatus('r-1', 'del-1', to);
      expect(db.deliveries[0].riderTokenExpiresAt.getTime()).toBe(
        soon.getTime(),
      );
    });

    it('leaves a delivery without a rider link without one', async () => {
      const { db, service } = world({
        deliveries: [delivery({ status: 'in_transit' })],
      });
      await service.updateDeliveryStatus('r-1', 'del-1', to);
      expect(db.deliveries[0].riderTokenExpiresAt).toBeNull();
    });
  });

  it('a non-terminal move keeps the driver busy and the rider location', async () => {
    const at = new Date();
    const { db, service } = world({
      deliveries: [
        delivery({
          status: 'picked_up',
          riderLat: 18.5,
          riderLng: 73.8,
          riderLocatedAt: at,
        }),
      ],
    });
    await service.updateDeliveryStatus('r-1', 'del-1', 'in_transit');
    expect(db.drivers[0].status).toBe('busy');
    expect(db.deliveries[0]).toMatchObject({
      riderLat: 18.5,
      riderLng: 73.8,
      endedAt: null,
    });
  });

  it('picked_up stamps pickedUpAt and re-estimates the arrival window from now', async () => {
    const { db, service } = world({
      deliveries: [delivery({ status: 'assigned', estimatedMinutes: 25 })],
    });
    const t0 = Date.now();
    await service.updateDeliveryStatus('r-1', 'del-1', 'picked_up');
    const t1 = Date.now();
    const row = db.deliveries[0];
    expect(row.pickedUpAt).toBeInstanceOf(Date);
    expect(row.pickedUpAt.getTime()).toBeGreaterThanOrEqual(t0);
    expect(row.etaFrom).toBeInstanceOf(Date);
    expect(row.etaTo).toBeInstanceOf(Date);
    // A 15-minute-aligned window starting no earlier than now and no later
    // than now + 25 min.
    expect(row.etaFrom.getTime()).toBeGreaterThan(t0);
    expect(row.etaFrom.getTime()).toBeLessThanOrEqual(t1 + 25 * MIN);
    expect(row.etaTo.getTime()).toBeGreaterThan(row.etaFrom.getTime());
  });

  it('picked_up without minutes on the road keeps the old window', async () => {
    const old = new Date('2026-10-22T11:00:00Z');
    const { db, service } = world({
      deliveries: [
        delivery({
          status: 'assigned',
          estimatedMinutes: null,
          etaFrom: old,
          etaTo: old,
        }),
      ],
    });
    await service.updateDeliveryStatus('r-1', 'del-1', 'picked_up');
    expect(db.deliveries[0].pickedUpAt).toBeInstanceOf(Date);
    expect(db.deliveries[0].etaFrom).toBe(old);
  });

  it('another business cannot move it (404, nothing written)', async () => {
    const { db, client, events, service } = world({
      deliveries: [delivery({ status: 'assigned' })],
    });
    await expect(
      service.updateDeliveryStatus('r-2', 'del-1', 'picked_up'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(client.delivery.findFirst.mock.calls[0][0].where).toEqual({
      id: 'del-1',
      restaurantId: 'r-2',
    });
    expect(db.deliveries[0].status).toBe('assigned');
    expect(db.audits).toHaveLength(0);
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('emits delivery.updated after the write, with ids and status only', async () => {
    const { client, events, service } = world({
      deliveries: [delivery({ status: 'in_transit' })],
    });
    await service.updateDeliveryStatus('r-1', 'del-1', 'delivered');
    expect(events.emit).toHaveBeenCalledTimes(1);
    const [name, payload] = events.emit.mock.calls[0];
    expect(name).toBe('delivery.updated');
    expect({ ...payload }).toEqual({
      businessId: 'r-1',
      deliveryId: 'del-1',
      orderId: 'o-1',
      status: 'delivered',
      reason: 'status',
    });
    expectNoPii(payload);
    expect(events.emit.mock.invocationCallOrder[0]).toBeGreaterThan(
      client.delivery.updateMany.mock.invocationCallOrder[0],
    );
    expect(events.emit.mock.invocationCallOrder[0]).toBeGreaterThan(
      client.auditLog.create.mock.invocationCallOrder[0],
    );
  });

  it('does not emit when the transaction fails', async () => {
    const { db, client, events, service } = world({
      deliveries: [delivery({ status: 'in_transit' })],
    });
    client.auditLog.create.mockRejectedValueOnce(new Error('db down'));
    await expect(
      service.updateDeliveryStatus('r-1', 'del-1', 'delivered'),
    ).rejects.toThrow('db down');
    // Rolled back: the status and the driver are as before.
    expect(db.deliveries[0].status).toBe('in_transit');
    expect(db.drivers[0].status).toBe('busy');
    expect(events.emit).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────

describe('reassignDelivery (BE-DLV-03)', () => {
  const withRider = (overrides: Row = {}) =>
    delivery({
      status: 'assigned',
      riderToken: 'old-hash',
      riderTokenExpiresAt: new Date(Date.now() + 10 * HOUR),
      riderLat: 18.5,
      riderLng: 73.8,
      riderLocatedAt: new Date(),
      ...overrides,
    });

  it.each(['assigned', 'picked_up'])(
    'from %s: swaps the driver, revokes the rider link and location, frees the old driver',
    async (status) => {
      const { db, service, events } = world({
        deliveries: [withRider({ status })],
      });
      await service.reassignDelivery('r-1', 'del-1', 'd-2', undefined, 'u-1');
      expect(db.deliveries[0]).toMatchObject({
        status,
        driverId: 'd-2',
        riderToken: null,
        riderTokenExpiresAt: null,
        riderLat: null,
        riderLng: null,
        riderLocatedAt: null,
      });
      expect(db.drivers.find((d) => d.id === 'd-1')?.status).toBe('available');
      expect(db.drivers.find((d) => d.id === 'd-2')?.status).toBe('busy');
      expect(events.emit).toHaveBeenCalledWith(
        'delivery.updated',
        expect.objectContaining({ deliveryId: 'del-1', reason: 'reassigned' }),
      );
    },
  );

  it('frees a deactivated old driver as offline', async () => {
    const { db, service } = world({ deliveries: [withRider()] });
    db.drivers[0].isActive = false;
    await service.reassignDelivery('r-1', 'del-1', 'd-2', undefined, null);
    expect(db.drivers[0].status).toBe('offline');
  });

  it('writes a delivery.reassigned audit row with both drivers and a scrubbed reason', async () => {
    const { db, service } = world({ deliveries: [withRider()] });
    await service.reassignDelivery(
      'r-1',
      'del-1',
      'd-2',
      ' Bike broke down, ring Ravi on +91 98111 11111 ',
      'u-1',
    );
    expect(db.audits).toHaveLength(1);
    expect(db.audits[0]).toMatchObject({
      restaurantId: 'r-1',
      userId: 'u-1',
      action: 'delivery.reassigned',
      resourceId: 'del-1',
    });
    expect(db.audits[0].details).toEqual({
      orderId: 'o-1',
      fromDriverId: 'd-1',
      toDriverId: 'd-2',
      reason: 'Bike broke down, ring Ravi on [number]',
    });
    expectNoPii(db.audits);
  });

  it.each([
    ['pending', null],
    ['in_transit', 'd-1'],
    ['delivered', 'd-1'],
    ['assigned', null],
  ])(
    'refuses status %s / driver %s with 409 DELIVERY_NOT_REASSIGNABLE',
    async (status, driverId) => {
      const { db, client, service } = world({
        deliveries: [withRider({ status, driverId })],
      });
      const err = await service
        .reassignDelivery('r-1', 'del-1', 'd-2', undefined, null)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect(responseOf(err).code).toBe('DELIVERY_NOT_REASSIGNABLE');
      expect(client.$transaction).not.toHaveBeenCalled();
      expect(db.drivers[1].status).toBe('available');
    },
  );

  it('a busy new driver is a 409 DRIVER_BUSY and nothing changes', async () => {
    const { db, events, service } = world({ deliveries: [withRider()] });
    db.drivers[1].status = 'busy';
    const before = structuredClone(db.deliveries[0]);

    const err = await service
      .reassignDelivery('r-1', 'del-1', 'd-2', 'x', 'u-1')
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ConflictException);
    expect(responseOf(err).code).toBe('DRIVER_BUSY');
    expect(db.deliveries[0]).toEqual(before);
    expect(db.drivers[0].status).toBe('busy');
    expect(db.drivers[1].status).toBe('busy');
    expect(db.audits).toHaveLength(0);
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('a delivery that moved meanwhile rolls back the new driver claim', async () => {
    const { db, client, service } = world({ deliveries: [withRider()] });
    client.delivery.findFirst.mockImplementationOnce(
      ({ where }: { where: Row }) => {
        const read = { ...db.deliveries.find((d) => matches(d, where)) };
        db.deliveries[0].status = 'in_transit';
        return Promise.resolve(read);
      },
    );
    const err = await service
      .reassignDelivery('r-1', 'del-1', 'd-2', undefined, null)
      .catch((e: unknown) => e);
    expect(responseOf(err).code).toBe('DELIVERY_NOT_REASSIGNABLE');
    expect(db.deliveries[0].driverId).toBe('d-1');
    expect(db.drivers[1].status).toBe('available');
    expect(db.drivers[0].status).toBe('busy');
  });

  it("can't claim another business's driver", async () => {
    const { db, service } = world({ deliveries: [withRider()] });
    db.drivers.push({
      id: 'd-x',
      restaurantId: 'r-2',
      isActive: true,
      status: 'available',
    });
    const err = await service
      .reassignDelivery('r-1', 'del-1', 'd-x', undefined, null)
      .catch((e: unknown) => e);
    expect(responseOf(err).code).toBe('DRIVER_BUSY');
    expect(db.drivers.find((d) => d.id === 'd-x')?.status).toBe('available');
    expect(db.deliveries[0].driverId).toBe('d-1');
  });

  it('another business gets a 404', async () => {
    const { service } = world({ deliveries: [withRider()] });
    await expect(
      service.reassignDelivery('r-2', 'del-1', 'd-2', undefined, null),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

// ─────────────────────────────────────────────────────────────────────────

describe('closeForCancelledOrder', () => {
  it('cancels, stamps endedAt, clears the rider location, frees the driver, emits once; idempotent', async () => {
    const { db, events, service } = world({
      deliveries: [
        delivery({
          status: 'picked_up',
          riderLat: 18.5,
          riderLng: 73.8,
          riderLocatedAt: new Date(),
          riderToken: 'h',
          riderTokenExpiresAt: new Date(Date.now() + 20 * HOUR),
        }),
      ],
    });

    expect(await service.closeForCancelledOrder('r-1', 'o-1')).toBe('del-1');
    const row = db.deliveries[0];
    expect(row.status).toBe('cancelled');
    expect(row.endedAt).toBeInstanceOf(Date);
    expect(row.riderLat).toBeNull();
    expect(row.riderLng).toBeNull();
    expect(row.riderLocatedAt).toBeNull();
    expect(row.riderTokenExpiresAt.getTime()).toBe(
      row.endedAt.getTime() + 120 * MIN,
    );
    expect(db.drivers[0].status).toBe('available');
    expect(events.emit).toHaveBeenCalledTimes(1);
    expect({ ...events.emit.mock.calls[0][1] }).toEqual({
      businessId: 'r-1',
      deliveryId: 'del-1',
      orderId: 'o-1',
      status: 'cancelled',
      reason: 'cancelled',
    });

    const endedAt = row.endedAt;
    expect(await service.closeForCancelledOrder('r-1', 'o-1')).toBeNull();
    expect(db.deliveries[0].endedAt).toBe(endedAt);
    expect(events.emit).toHaveBeenCalledTimes(1);
  });

  it('leaves a delivered delivery alone', async () => {
    const { db, events, service } = world({
      deliveries: [delivery({ status: 'delivered' })],
    });
    db.drivers[0].status = 'busy';
    expect(await service.closeForCancelledOrder('r-1', 'o-1')).toBeNull();
    expect(db.deliveries[0].status).toBe('delivered');
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('a pending delivery without a driver closes without touching drivers', async () => {
    const { db, client, service } = world({
      deliveries: [delivery({ status: 'pending', driverId: null })],
    });
    await service.closeForCancelledOrder('r-1', 'o-1');
    expect(db.deliveries[0].status).toBe('cancelled');
    expect(client.deliveryDriver.updateMany).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────

describe('issueRiderLink (plan §4.9)', () => {
  const savedOrigin = process.env.GUEST_ORIGIN;
  beforeAll(() => {
    process.env.GUEST_ORIGIN = 'https://guest.example.test';
  });
  afterAll(() => {
    if (savedOrigin === undefined) delete process.env.GUEST_ORIGIN;
    else process.env.GUEST_ORIGIN = savedOrigin;
  });
  const now = new Date('2026-10-22T12:00:00.000Z');
  const tokenOf = (url: string) => url.split('/r/')[1];

  it.each(['assigned', 'picked_up', 'in_transit'])(
    'for %s: returns a 22-char base64url token URL and stores only its SHA-256',
    async (status) => {
      const { db, service } = world({ deliveries: [delivery({ status })] });
      const res = await service.issueRiderLink('r-1', 'del-1', 'u-1', now);

      expect(res.url).toMatch(
        /^https:\/\/guest\.example\.test\/r\/[A-Za-z0-9_-]{22}$/,
      );
      const token = tokenOf(res.url);
      const stored = db.deliveries[0].riderToken;
      expect(stored).toMatch(/^[0-9a-f]{64}$/);
      expect(stored).toBe(hashRiderToken(token));
      expect(stored).not.toBe(token);
      expect(res.expiresAt).toBe(
        new Date(now.getTime() + 24 * HOUR).toISOString(),
      );
      expect(db.deliveries[0].riderTokenExpiresAt.getTime()).toBe(
        now.getTime() + 24 * HOUR,
      );
    },
  );

  it('a second call rotates the token (the old hash is gone)', async () => {
    const { db, service } = world({ deliveries: [delivery()] });
    const a = await service.issueRiderLink('r-1', 'del-1', null, now);
    const first = db.deliveries[0].riderToken;
    const b = await service.issueRiderLink('r-1', 'del-1', null, now);
    expect(tokenOf(b.url)).not.toBe(tokenOf(a.url));
    expect(db.deliveries[0].riderToken).not.toBe(first);
    expect(db.deliveries[0].riderToken).toBe(hashRiderToken(tokenOf(b.url)));
  });

  it('writes a delivery.rider_link_issued audit row without the token or its hash', async () => {
    const { db, events, service } = world({ deliveries: [delivery()] });
    const res = await service.issueRiderLink('r-1', 'del-1', 'u-1', now);
    expect(db.audits).toHaveLength(1);
    expect(db.audits[0]).toMatchObject({
      action: 'delivery.rider_link_issued',
      userId: 'u-1',
      resourceId: 'del-1',
      details: { orderId: 'o-1' },
    });
    const json = JSON.stringify(db.audits);
    expect(json).not.toContain(tokenOf(res.url));
    expect(json).not.toContain(db.deliveries[0].riderToken);
    expect(JSON.stringify(events.emit.mock.calls)).not.toContain(
      tokenOf(res.url),
    );
  });

  it.each([
    ['pending', null],
    ['delivered', 'd-1'],
    ['failed', 'd-1'],
    ['cancelled', 'd-1'],
    ['assigned', null],
  ])(
    'refuses %s (driver %s) with 409 RIDER_LINK_UNAVAILABLE',
    async (status, driverId) => {
      const { db, events, service } = world({
        deliveries: [delivery({ status, driverId })],
      });
      const err = await service
        .issueRiderLink('r-1', 'del-1', null, now)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect(responseOf(err).code).toBe('RIDER_LINK_UNAVAILABLE');
      expect(db.deliveries[0].riderToken).toBeNull();
      expect(db.audits).toHaveLength(0);
      expect(events.emit).not.toHaveBeenCalled();
    },
  );

  it('another business gets a 404', async () => {
    const { db, service } = world({ deliveries: [delivery()] });
    await expect(
      service.issueRiderLink('r-2', 'del-1', null, now),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(db.deliveries[0].riderToken).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────

describe('board (BE-DLV-12)', () => {
  const now = new Date('2026-10-22T12:00:00.000Z');
  const ORDER_KEYS = [
    'balanceDue',
    'createdAt',
    'dailyNumber',
    'id',
    'orderNumber',
    'orderType',
    'paymentStatus',
    'status',
  ];

  it('getBoard: active and recent lists, order summary only, money as strings', async () => {
    const { client, service } = world({
      deliveries: [
        delivery({
          id: 'a-1',
          status: 'assigned',
          deliveryFee: 40,
          feeTax: 7.2,
        }),
        delivery({
          id: 'p-1',
          orderId: 'o-1',
          status: 'pending',
          driverId: null,
        }),
        delivery({
          id: 'r-ok',
          status: 'delivered',
          endedAt: new Date(now.getTime() - 2 * HOUR),
        }),
        delivery({
          id: 'r-old',
          status: 'delivered',
          endedAt: new Date(now.getTime() - 13 * HOUR),
        }),
        delivery({
          id: 'r-legacy',
          status: 'failed',
          endedAt: null,
          updatedAt: new Date(now.getTime() - HOUR),
        }),
        delivery({ id: 'other', restaurantId: 'r-2', status: 'assigned' }),
      ],
    });

    const board = await service.getBoard('r-1', now);

    // QA-5: a failed delivery nobody decided stays with the open ones.
    expect(board.deliveries.map((d) => d.id).sort()).toEqual([
      'a-1',
      'p-1',
      'r-legacy',
    ]);
    expect(board.recent.map((d) => d.id).sort()).toEqual(['r-ok']);

    const a = board.deliveries.find((d) => d.id === 'a-1');
    expect(a.deliveryFee).toBe('40.00');
    expect(a.feeTax).toBe('7.20');
    expect(Object.keys(a.order).sort()).toEqual(
      [...ORDER_KEYS, 'paymentMethod'].sort(),
    );
    expect(a.order).toEqual({
      paymentMethod: null,
      id: 'o-1',
      orderNumber: 'ORD-1',
      dailyNumber: 7,
      status: 'active',
      orderType: 'delivery',
      paymentStatus: 'pending',
      balanceDue: '540.00',
      createdAt: '2026-10-22T10:00:00.000Z',
    });
    expect(JSON.stringify(board)).not.toContain('Paneer');
    expect(a).not.toHaveProperty('customerInfo');
    expect(a).not.toHaveProperty('items');

    // The query itself selects only the summary, never lines or guest JSON.
    for (const call of client.delivery.findMany.mock.calls) {
      const args = call[0];
      expect(args.where.restaurantId).toBe('r-1');
      expect(Object.keys(args.select.order.select).sort()).toEqual(ORDER_KEYS);
    }
    const recentArgs = client.delivery.findMany.mock.calls.find(
      (c: any[]) => c[0].take,
    )![0];
    expect([...recentArgs.where.status.in].sort()).toEqual(
      [...TERMINAL_DELIVERY_STATUSES].sort(),
    );
    const since = new Date(now.getTime() - 12 * HOUR);
    expect(recentArgs.where.OR).toEqual([
      { endedAt: { gte: since } },
      { endedAt: null, updatedAt: { gte: since } },
    ]);
    expect(recentArgs.take).toBe(30);
    const activeArgs = client.delivery.findMany.mock.calls.find(
      (c: any[]) => !c[0].take,
    )![0];
    expect([...activeArgs.where.OR[0].status.in].sort()).toEqual([
      'assigned',
      'in_transit',
      'pending',
      'picked_up',
    ]);
    // QA-5: plus failed deliveries nobody decided (order not cancelled).
    expect(activeArgs.where.OR[1]).toEqual({
      status: 'failed',
      resolution: null,
      order: { status: { not: 'cancelled' } },
    });
    // The checkout method is read as the one JSON key, tenant-scoped.
    expect(client.$queryRaw).toHaveBeenCalled();
    for (const call of client.$queryRaw.mock.calls) {
      expect(call[0].sql).toContain("customer_info->>'paymentMethod'");
      expect(call[0].values[0]).toBe('r-1');
    }
  });

  const row = (overrides: Row = {}): any => ({
    ...delivery(),
    deliveryFee: 40,
    feeTax: null,
    latitude: null,
    longitude: null,
    notes: null,
    assignedAt: null,
    pickedUpAt: null,
    deliveredAt: null,
    createdAt: new Date('2026-10-22T10:00:00Z'),
    updatedAt: new Date('2026-10-22T10:00:00Z'),
    order: {
      id: 'o-1',
      orderNumber: 'ORD-1',
      dailyNumber: null,
      status: 'active',
      orderType: 'delivery',
      paymentStatus: 'pending',
      balanceDue: null,
      createdAt: new Date('2026-10-22T10:00:00Z'),
    },
    driver: null,
    zone: null,
    band: null,
    ...overrides,
  });

  it('toBoardItem: decimal strings even for Decimal-like and null values', () => {
    const item = DeliveryService.toBoardItem(
      row({
        deliveryFee: { valueOf: () => 40.5, toString: () => '40.5' },
        feeTax: null,
      }),
      now,
    );
    expect(item.deliveryFee).toBe('40.50');
    expect(item.feeTax).toBe('0.00');
    expect(item.order.balanceDue).toBe('0.00');
    expect(item.order.dailyNumber).toBeNull();
  });

  it('toBoardItem: plain-text contact passes through', () => {
    const item = DeliveryService.toBoardItem(row(), now);
    expect(item.customerPhone).toBe('+919800000001');
    expect(item.customerAddress).toBe('12 MG Road, Pune');
  });

  it('toBoardItem: an empty phone is null, a missing address is ""', () => {
    const item = DeliveryService.toBoardItem(
      row({ customerPhone: '', customerAddress: null }),
      now,
    );
    expect(item.customerPhone).toBeNull();
    expect(item.customerAddress).toBe('');
  });

  describe('with field encryption on', () => {
    const saved = process.env.FIELD_ENCRYPTION_KEY;
    beforeAll(() => {
      process.env.FIELD_ENCRYPTION_KEY = '0123456789abcdef'.repeat(4);
    });
    afterAll(() => {
      if (saved === undefined) delete process.env.FIELD_ENCRYPTION_KEY;
      else process.env.FIELD_ENCRYPTION_KEY = saved;
    });

    it('opens sealed phone and address for staff', () => {
      const phone = sealText('+919800000001', { untrusted: true });
      const address = sealText('12 MG Road, Pune', { untrusted: true });
      expect(phone).not.toContain('9800000001');
      const item = DeliveryService.toBoardItem(
        row({ customerPhone: phone, customerAddress: address }),
        now,
      );
      expect(item.customerPhone).toBe('+919800000001');
      expect(item.customerAddress).toBe('12 MG Road, Pune');
    });

    it('legacy plaintext still passes through', () => {
      const item = DeliveryService.toBoardItem(row(), now);
      expect(item.customerPhone).toBe('+919800000001');
    });
  });

  it('toBoardItem: tracking token while under way and within 30 days of the end, null after', () => {
    expect(
      DeliveryService.toBoardItem(row({ status: 'in_transit' }), now)
        .trackingToken,
    ).toBe('track-tok');
    const fresh = DeliveryService.toBoardItem(
      row({ status: 'delivered', endedAt: new Date(now.getTime() - 29 * DAY) }),
      now,
    );
    expect(fresh.trackingToken).toBe('track-tok');
    expect(fresh.trackingExpiresAt).toBe(
      new Date(now.getTime() + DAY).toISOString(),
    );
    const expired = DeliveryService.toBoardItem(
      row({ status: 'delivered', endedAt: new Date(now.getTime() - 31 * DAY) }),
      now,
    );
    expect(expired.trackingToken).toBeNull();
    const exactly = DeliveryService.toBoardItem(
      row({ status: 'failed', endedAt: new Date(now.getTime() - 30 * DAY) }),
      now,
    );
    expect(exactly.trackingToken).toBeNull();
  });

  it('toBoardItem: riderLinkActive only while the link expiry is in the future', () => {
    const live = DeliveryService.toBoardItem(
      row({ riderTokenExpiresAt: new Date(now.getTime() + MIN) }),
      now,
    );
    expect(live.riderLinkActive).toBe(true);
    expect(live.riderLinkExpiresAt).toBe(
      new Date(now.getTime() + MIN).toISOString(),
    );
    for (const exp of [now, new Date(now.getTime() - MIN), null]) {
      const item = DeliveryService.toBoardItem(
        row({ riderTokenExpiresAt: exp }),
        now,
      );
      expect(item.riderLinkActive).toBe(false);
      expect(item.riderLinkExpiresAt).toBeNull();
    }
  });

  it('toBoardItem never exposes the stored rider token hash', () => {
    const item = DeliveryService.toBoardItem(
      row({ riderToken: 'secret-hash' }),
      now,
    );
    expect(JSON.stringify(item)).not.toContain('secret-hash');
  });
});

// ─────────────────────────────────────────────────────────────────────────

describe('drivers (BE-DLV-11)', () => {
  const savedRegion = process.env.DEFAULT_PHONE_REGION;
  beforeAll(() => {
    delete process.env.DEFAULT_PHONE_REGION;
  });
  afterAll(() => {
    if (savedRegion !== undefined)
      process.env.DEFAULT_PHONE_REGION = savedRegion;
  });

  it('createDriver normalises a local number to E.164 and starts available', async () => {
    const { db, service } = world({ drivers: [] });
    const d = await service.createDriver('r-1', {
      name: '  Ravi  ',
      phone: '98765 43210',
      vehicleType: 'scooter',
    });
    expect(d).toMatchObject({
      restaurantId: 'r-1',
      name: 'Ravi',
      phone: '+919876543210',
      vehicleType: 'scooter',
      status: 'available',
    });
    expect(db.drivers).toHaveLength(1);
  });

  it('createDriver: no vehicle is stored as null', async () => {
    const { service } = world({ drivers: [] });
    const d = await service.createDriver('r-1', {
      name: 'Ravi',
      phone: '9876543210',
    });
    expect(d.vehicleType).toBeNull();
  });

  it.each(['12345', 'not a phone', '987654321'])(
    'createDriver refuses phone %p with 400 DRIVER_PHONE_INVALID',
    async (phone) => {
      const { db, client, service } = world({ drivers: [] });
      const err = await service
        .createDriver('r-1', { name: 'Ravi', phone })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(responseOf(err).code).toBe('DRIVER_PHONE_INVALID');
      expect(client.deliveryDriver.create).not.toHaveBeenCalled();
      expect(db.drivers).toHaveLength(0);
    },
  );

  it('createDriver refuses a vehicle outside VEHICLE_TYPES', async () => {
    const { client, service } = world({ drivers: [] });
    await expect(
      service.createDriver('r-1', {
        name: 'Ravi',
        phone: '9876543210',
        vehicleType: 'rocket',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(client.deliveryDriver.create).not.toHaveBeenCalled();
  });

  it('updateDriver ignores a status in the body', async () => {
    const { db, client, service } = world({});
    await service.updateDriver('r-1', 'd-2', {
      name: 'Sunil K',
      status: 'busy',
    } as any);
    expect(
      client.deliveryDriver.update.mock.calls[0][0].data,
    ).not.toHaveProperty('status');
    expect(db.drivers[1]).toMatchObject({
      name: 'Sunil K',
      status: 'available',
    });
  });

  it('updateDriver normalises the phone and refuses an invalid one', async () => {
    const { db, service } = world({});
    await service.updateDriver('r-1', 'd-2', { phone: '098765 43210' });
    expect(db.drivers[1].phone).toBe('+919876543210');
    const err = await service
      .updateDriver('r-1', 'd-2', { phone: '123' })
      .catch((e: unknown) => e);
    expect(responseOf(err).code).toBe('DRIVER_PHONE_INVALID');
    expect(db.drivers[1].phone).toBe('+919876543210');
  });

  it('updateDriver refuses a vehicle outside VEHICLE_TYPES', async () => {
    const { db, service } = world({});
    await expect(
      service.updateDriver('r-1', 'd-2', { vehicleType: 'tank' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.drivers[1].vehicleType).toBe('motorcycle');
  });

  it('deactivating a driver on an active delivery keeps them busy', async () => {
    const { db, client, service } = world({
      deliveries: [delivery({ status: 'in_transit' })],
    });
    await service.updateDriver('r-1', 'd-1', { isActive: false });
    expect(db.drivers[0]).toMatchObject({ isActive: false, status: 'busy' });
    expect(client.delivery.count.mock.calls[0][0].where).toMatchObject({
      restaurantId: 'r-1',
      driverId: 'd-1',
    });
  });

  it('deactivating a free driver sets offline; a finished delivery does not count', async () => {
    const { db, service } = world({
      deliveries: [delivery({ driverId: 'd-2', status: 'delivered' })],
    });
    await service.updateDriver('r-1', 'd-2', { isActive: false });
    expect(db.drivers[1]).toMatchObject({ isActive: false, status: 'offline' });
  });

  it("another business's active delivery doesn't keep the driver busy", async () => {
    const { db, service } = world({
      deliveries: [
        delivery({ restaurantId: 'r-2', driverId: 'd-2', status: 'assigned' }),
      ],
    });
    await service.updateDriver('r-1', 'd-2', { isActive: false });
    expect(db.drivers[1].status).toBe('offline');
  });

  describe('CX8: deactivating a driver revokes their live rider links', () => {
    const now = Date.now();
    const live = (over: Row = {}) =>
      delivery({
        status: 'in_transit',
        riderToken: hashRiderToken('Rider_Token-deactivate1'),
        riderTokenExpiresAt: new Date(now + 2 * HOUR),
        riderLat: 18.5255,
        riderLng: 73.8455,
        riderLocatedAt: new Date(now - 10_000),
        ...over,
      });

    it('expires the link and clears the shared point, in one transaction', async () => {
      const { db, client, events, service } = world({ deliveries: [live()] });
      await service.updateDriver('r-1', 'd-1', { isActive: false });
      expect(client.$transaction).toHaveBeenCalledTimes(1);
      const d = db.deliveries[0];
      expect(d.riderTokenExpiresAt.getTime()).toBeLessThanOrEqual(Date.now());
      expect(d).toMatchObject({
        riderLat: null,
        riderLng: null,
        riderLocatedAt: null,
      });
      expect(db.drivers[0]).toMatchObject({ isActive: false, status: 'busy' });
      // The board hears it (no PII in the event).
      expect(events.emit).toHaveBeenCalled();
    });

    it('the rider page then answers 410 RIDER_LINK_EXPIRED', async () => {
      const { service } = world({ deliveries: [live()] });
      await service.updateDriver('r-1', 'd-1', { isActive: false });
      const err = await service
        .riderJob('Rider_Token-deactivate1', new Date(Date.now() + 1000))
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(GoneException);
      expect(responseOf(err).code).toBe('RIDER_LINK_EXPIRED');
    });

    it("never touches another driver's or another business's links", async () => {
      const { db, service } = world({
        deliveries: [
          live({ id: 'del-2', orderId: 'o-2', driverId: 'd-2' }),
          live({ id: 'del-3', orderId: 'o-3', restaurantId: 'r-2' }),
        ],
      });
      await service.updateDriver('r-1', 'd-1', { isActive: false });
      expect(db.deliveries[0].riderLat).toBe(18.5255);
      expect(db.deliveries[1].riderLat).toBe(18.5255);
      expect(db.deliveries[1].riderTokenExpiresAt.getTime()).toBeGreaterThan(
        Date.now(),
      );
    });

    it('an edit that keeps the driver active revokes nothing', async () => {
      const { db, client, service } = world({ deliveries: [live()] });
      await service.updateDriver('r-1', 'd-1', { name: 'Ravi K' });
      expect(client.$transaction).not.toHaveBeenCalled();
      expect(db.deliveries[0].riderLat).toBe(18.5255);
    });
  });

  it('reactivating a driver sets available', async () => {
    const { db, service } = world({});
    db.drivers[1].isActive = false;
    db.drivers[1].status = 'offline';
    await service.updateDriver('r-1', 'd-2', { isActive: true });
    expect(db.drivers[1]).toMatchObject({
      isActive: true,
      status: 'available',
    });
  });

  it('isActive unchanged leaves the status alone', async () => {
    const { db, client, service } = world({});
    await service.updateDriver('r-1', 'd-1', { isActive: true });
    expect(db.drivers[0].status).toBe('busy');
    expect(client.delivery.count).not.toHaveBeenCalled();
  });

  it("another business can't edit the driver (404)", async () => {
    const { db, client, service } = world({});
    await expect(
      service.updateDriver('r-2', 'd-2', { name: 'X' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(client.deliveryDriver.update).not.toHaveBeenCalled();
    expect(db.drivers[1].name).toBe('Sunil');
  });
});

// ─────────────────────────────────────────────────────────────────────────

describe('rider link page (CX7, plan §4.9–§4.10)', () => {
  const TOKEN = 'Rider_Token-abcdefghij'; // 22 chars, base64url like the issued ones
  // The wall clock: a delivery's end stamps its grace from `new Date()`.
  const now = new Date();
  const riding = (overrides: Row = {}) =>
    delivery({
      riderToken: hashRiderToken(TOKEN),
      riderTokenExpiresAt: new Date(now.getTime() + 6 * HOUR),
      customerPhone: sealText('+919800000001', { untrusted: true }),
      customerAddress: sealText('12 MG Road, Pune · near the temple', {
        untrusted: true,
      }),
      latitude: 18.531234,
      longitude: 73.851234,
      ...overrides,
    });

  describe('riderJob', () => {
    it('finds the delivery by the token hash and shows the drop-off while under way', async () => {
      const { client, service } = world({ deliveries: [riding()] });
      const job = await service.riderJob(TOKEN, now);
      expect(client.delivery.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { riderToken: hashRiderToken(TOKEN) },
        }),
      );
      expect(job).toMatchObject({
        state: 'active',
        status: 'assigned',
        moves: ['picked_up', 'failed'],
        next: 'picked_up',
        order: {
          callNumber: '7',
          collect: { amount: '540.00', currency: 'INR' },
        },
        pickup: {
          name: 'Apla Adda',
          address: '1 FC Road, Pune, MH 411004',
          location: { lat: 18.52, lng: 73.84 },
          phone: '+912012345678',
        },
        dropoff: {
          name: 'Asha',
          phone: '+919800000001',
          address: '12 MG Road, Pune · near the temple',
          location: { lat: 18.531234, lng: 73.851234 },
        },
        liveLocation: { allowed: true, accepting: false, sharing: false },
      });
      // Tenant: the order is read by the delivery's own id + restaurant.
      expect(client.order.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'o-1', restaurantId: 'r-1' } }),
      );
      // Never the owner's email or the bill.
      const json = JSON.stringify(job);
      expect(json).not.toContain('owner@apla.test');
      expect(json).not.toContain('price');
    });

    it('drops the guest’s details once the delivery ended (the link answers its grace period)', async () => {
      const { service } = world({
        deliveries: [riding({ status: 'delivered', endedAt: now })],
      });
      const job = await service.riderJob(TOKEN, now);
      expect(job.state).toBe('ended');
      expect(job.dropoff).toBeNull();
      expect(job.order.collect).toBeNull();
      expect(job.moves).toEqual([]);
      expectNoPii(job);
    });

    it('no cash to collect on a paid order', async () => {
      const { db, service } = world({ deliveries: [riding()] });
      db.orders[0].paymentStatus = 'paid';
      db.orders[0].balanceDue = 0;
      expect((await service.riderJob(TOKEN, now)).order.collect).toBeNull();
    });

    it.each([
      ['an unknown token', 'Unknown_Token-abcdefgh'],
      ['a malformed token', 'x'],
      ['a token with odd characters', 'abc/def?ghi=jklmnopqr'],
    ])('404 RIDER_LINK_NOT_FOUND for %s', async (_, token) => {
      const { service } = world({ deliveries: [riding()] });
      const err = await service.riderJob(token, now).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(NotFoundException);
      expect(responseOf(err).code).toBe('RIDER_LINK_NOT_FOUND');
    });

    it('404 when the business switched delivery off, or the driver was taken off', async () => {
      const off = world({ deliveries: [riding()] });
      off.db.restaurants[0].enabledFeatures = [];
      expect(
        responseOf(await off.service.riderJob(TOKEN, now).catch((e) => e)).code,
      ).toBe('RIDER_LINK_NOT_FOUND');
      const noDriver = world({ deliveries: [riding({ driverId: null })] });
      expect(
        responseOf(await noDriver.service.riderJob(TOKEN, now).catch((e) => e))
          .code,
      ).toBe('RIDER_LINK_NOT_FOUND');
    });

    it('410 RIDER_LINK_EXPIRED past the expiry, with only the business name', async () => {
      const { service } = world({
        deliveries: [
          riding({ riderTokenExpiresAt: new Date(now.getTime() - 1) }),
        ],
      });
      const err = await service.riderJob(TOKEN, now).catch((e: unknown) => e);
      expect((err as GoneException).getStatus()).toBe(410);
      expect(responseOf(err)).toMatchObject({
        code: 'RIDER_LINK_EXPIRED',
        details: { business: { name: 'Apla Adda' } },
      });
      expectNoPii(responseOf(err));
    });

    it('a suspended business answers its blocked code', async () => {
      const { db, service } = world({ deliveries: [riding()] });
      db.restaurants[0].status = 'suspended';
      await expect(service.riderJob(TOKEN, now)).rejects.toBeDefined();
    });
  });

  describe('riderMove', () => {
    it('walks Picked up → On the way → Delivered, freeing the driver and clearing the location at the end', async () => {
      const { db, service } = world({ deliveries: [riding()] });
      // Prepaid (QA-5: a cash-on-delivery order needs its collection).
      db.orders[0].paymentStatus = 'paid';
      db.orders[0].balanceDue = 0;
      await service.riderMove(TOKEN, 'picked_up', undefined, now);
      expect(db.deliveries[0].status).toBe('picked_up');
      await service.riderMove(TOKEN, 'in_transit', undefined, now);
      db.deliveries[0].riderLat = 18.53;
      db.deliveries[0].riderLng = 73.85;
      db.deliveries[0].riderLocatedAt = now;
      const done = await service.riderMove(TOKEN, 'delivered', undefined, now);
      const row = db.deliveries[0];
      expect(row.status).toBe('delivered');
      // Plan §14.2: the rider's point is gone the moment it ends.
      expect(row.riderLat).toBeNull();
      expect(row.riderLng).toBeNull();
      expect(row.riderLocatedAt).toBeNull();
      expect(row.endedAt).toEqual(expect.any(Date));
      // The link keeps working 2 h after the end, never longer.
      expect(row.riderTokenExpiresAt.getTime()).toBeLessThanOrEqual(
        Date.now() + RIDER_LINK_GRACE_MINUTES * MIN + 1000,
      );
      expect(db.drivers.find((d) => d.id === 'd-1')!.status).toBe('available');
      expect(done.dropoff).toBeNull();
      // Every move is audited as the rider link's, with no contact details.
      expect(db.audits.map((a) => a.details.via)).toEqual([
        'rider_link',
        'rider_link',
        'rider_link',
      ]);
      expectNoPii(db.audits);
    });

    it('a retried move that is already done succeeds without writing again', async () => {
      const { db, service } = world({
        deliveries: [riding({ status: 'in_transit' })],
      });
      const job = await service.riderMove(TOKEN, 'picked_up', undefined, now);
      expect(job.status).toBe('in_transit');
      expect(db.audits).toHaveLength(0);
    });

    it.each([
      ['assigned', 'delivered'],
      ['assigned', 'in_transit'],
      ['failed', 'delivered'],
    ])('refuses %s → %s with 409', async (from, to) => {
      const { db, service } = world({
        deliveries: [riding({ status: from })],
      });
      const err = await service
        .riderMove(TOKEN, to, undefined, now)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect(responseOf(err).code).toBe('DELIVERY_INVALID_TRANSITION');
      expect(db.deliveries[0].status).toBe(from);
    });

    it('Couldn’t deliver stores the reason words, scrubbed', async () => {
      const { db, service } = world({
        deliveries: [riding({ status: 'in_transit' })],
      });
      await service.riderMove(
        TOKEN,
        'failed',
        { code: 'unreachable', text: 'called 9800000001 twice' },
        now,
      );
      expect(db.deliveries[0].status).toBe('failed');
      expect(db.deliveries[0].failedReason).toMatch(
        /^Customer not reachable: /,
      );
      expect(db.deliveries[0].failedReason).not.toContain('9800000001');
    });

    it('a link rotated between the read and the write moves nothing', async () => {
      const { db, client, service } = world({ deliveries: [riding()] });
      const realFind = client.delivery.findFirst.getMockImplementation();
      let calls = 0;
      client.delivery.findFirst.mockImplementation((args: any) => {
        calls += 1;
        // The second read (inside updateDeliveryStatus) sees a new hash.
        if (calls === 2) db.deliveries[0].riderToken = 'rotated';
        return realFind(args);
      });
      await expect(
        service.riderMove(TOKEN, 'picked_up', undefined, now),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(db.deliveries[0].status).toBe('assigned');
    });
  });

  describe('riderLocation', () => {
    it('keeps only the latest point while on the way, rounded to ~1 m', async () => {
      const { db, events, service } = world({
        deliveries: [riding({ status: 'in_transit' })],
      });
      const res = await service.riderLocation(
        TOKEN,
        { lat: 18.5312345678, lng: 73.8512345678, accuracy: 12 },
        now,
      );
      expect(res).toEqual({ accepted: true, reason: null });
      expect(db.deliveries[0]).toMatchObject({
        riderLat: 18.53123,
        riderLng: 73.85123,
        riderLocatedAt: now,
      });
      expect(events.emit).toHaveBeenCalledTimes(1);
      // A second point 15 s later replaces it, and doesn't ping the board again.
      db.deliveries[0].riderLocatedAt = now;
      const later = new Date(now.getTime() + 15_000);
      await service.riderLocation(
        TOKEN,
        { lat: 18.54, lng: 73.86, accuracy: 20 },
        later,
      );
      expect(db.deliveries[0].riderLat).toBe(18.54);
      expect(events.emit).toHaveBeenCalledTimes(1);
    });

    it.each(['assigned', 'delivered', 'failed'])(
      'is ignored while %s',
      async (status) => {
        const { db, service } = world({ deliveries: [riding({ status })] });
        const res = await service.riderLocation(
          TOKEN,
          { lat: 18.53, lng: 73.85 },
          now,
        );
        expect(res).toEqual({ accepted: false, reason: 'not_on_the_way' });
        expect(db.deliveries[0].riderLat).toBeNull();
      },
    );

    it('is ignored when the business doesn’t allow live location', async () => {
      const { db, service } = world({
        deliveries: [riding({ status: 'in_transit' })],
      });
      db.restaurants[0].settings = {
        ordering: { onlineOrdering: { delivery: { liveLocation: false } } },
      };
      const res = await service.riderLocation(
        TOKEN,
        { lat: 18.53, lng: 73.85, accuracy: 20 },
        now,
      );
      expect(res).toEqual({ accepted: false, reason: 'not_allowed' });
      expect(db.deliveries[0].riderLat).toBeNull();
    });

    it('drops a fix with no accuracy', async () => {
      const { db, service } = world({
        deliveries: [riding({ status: 'in_transit' })],
      });
      const res = await service.riderLocation(
        TOKEN,
        { lat: 18.53, lng: 73.85 },
        now,
      );
      expect(res.reason).toBe('imprecise');
      expect(db.deliveries[0].riderLat).toBeNull();
    });

    it('an erased guest reads as nothing to the rider, never the sentinel', async () => {
      const { service } = world({
        deliveries: [
          riding({ customerPhone: 'REDACTED', customerAddress: 'REDACTED' }),
        ],
      });
      const job = await service.riderJob(TOKEN, now);
      expect(job.dropoff).toMatchObject({ phone: null, address: '' });
    });

    it('drops an imprecise fix', async () => {
      const { db, service } = world({
        deliveries: [riding({ status: 'picked_up' })],
      });
      const res = await service.riderLocation(
        TOKEN,
        { lat: 18.53, lng: 73.85, accuracy: 1500 },
        now,
      );
      expect(res.reason).toBe('imprecise');
      expect(db.deliveries[0].riderLat).toBeNull();
    });

    it('stop sharing clears the point at once', async () => {
      const { db, service } = world({
        deliveries: [
          riding({
            status: 'in_transit',
            riderLat: 18.53,
            riderLng: 73.85,
            riderLocatedAt: now,
          }),
        ],
      });
      await service.riderStopSharing(TOKEN, now);
      expect(db.deliveries[0]).toMatchObject({
        riderLat: null,
        riderLng: null,
        riderLocatedAt: null,
      });
    });

    it('an expired link can’t post a point', async () => {
      const { db, service } = world({
        deliveries: [
          riding({
            status: 'in_transit',
            riderTokenExpiresAt: new Date(now.getTime() - 1),
          }),
        ],
      });
      await expect(
        service.riderLocation(TOKEN, { lat: 18.53, lng: 73.85 }, now),
      ).rejects.toBeInstanceOf(GoneException);
      expect(db.deliveries[0].riderLat).toBeNull();
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────
// QA-5: delivery closes the order. The order and payment services are fakes
// that record what the delivery asked of them (their own rules have their
// own specs: payment-delivery-collection.spec.ts, the order status specs).

describe('QA-5: delivery settles and closes the order', () => {
  const TOKEN = 'Rider_Token-abcdefghij';
  const now = new Date();
  const riding = (overrides: Row = {}) =>
    delivery({
      riderToken: hashRiderToken(TOKEN),
      riderTokenExpiresAt: new Date(now.getTime() + 6 * HOUR),
      customerPhone: sealText('+919800000001', { untrusted: true }),
      customerAddress: sealText('12 MG Road, Pune', { untrusted: true }),
      ...overrides,
    });

  /** A world with fake order + payment services wired into the delivery service. */
  function settled(seed: Parameters<typeof world>[0]) {
    const w = world(seed);
    const payments: Row[] = [];
    const paymentsSvc = {
      findDeliveryCollection: jest.fn(
        (_b: string, deliveryId: string, key: string) =>
          Promise.resolve(
            payments.find(
              (p) => p.deliveryId === deliveryId && p.key === key,
            ) ?? null,
          ),
      ),
      recordDeliveryCollection: jest.fn(
        (businessId: string, input: Row): Promise<any> => {
          const seen = payments.find(
            (p) =>
              p.deliveryId === input.deliveryId &&
              p.key === input.idempotencyKey,
          );
          if (seen) {
            if (seen.method !== input.method || seen.amount !== input.amount) {
              return Promise.reject(
                new ConflictException('IDEMPOTENCY_KEY_REUSED'),
              );
            }
            return Promise.resolve({ idempotentReplay: true, payment: seen });
          }
          const order = w.db.orders.find((o) => o.id === input.orderId)!;
          // The real service re-validates under the order lock.
          if (input.amount > Number(order.balanceDue) + 0.001) {
            return Promise.reject(
              new BadRequestException('exceeds balance due'),
            );
          }
          const row = {
            id: `pay-${payments.length + 1}`,
            businessId,
            deliveryId: input.deliveryId,
            key: input.idempotencyKey,
            method: input.method,
            amount: input.amount,
          };
          payments.push(row);
          order.balanceDue =
            Math.round((Number(order.balanceDue) - input.amount) * 100) / 100;
          order.paymentStatus = order.balanceDue <= 0 ? 'paid' : 'partial';
          return Promise.resolve({ payment: row });
        },
      ),
    };
    const moves: Row[] = [];
    const ordersSvc = {
      updateOrderStatus: jest.fn(
        (
          businessId: string,
          orderId: string,
          staffId: string,
          dto: Row,
          _a: unknown,
          opts: Row,
        ) => {
          moves.push({
            businessId,
            orderId,
            staffId,
            status: dto.status,
            ...opts,
          });
          const order = w.db.orders.find((o) => o.id === orderId)!;
          if (
            !['active', 'preparing', 'ready', 'serving'].includes(order.status)
          ) {
            return Promise.resolve({});
          }
          if (opts.deliveryMove === 'picked_up') order.status = 'serving';
          else if (Number(order.balanceDue) <= 0) order.status = 'completed';
          else order.status = 'serving';
          return Promise.resolve({});
        },
      ),
      closeWhenSettled: jest.fn(() => Promise.resolve()),
    };
    const service = new DeliveryService(
      w.client,
      w.events as any,
      undefined,
      ordersSvc as any,
      paymentsSvc as any,
    );
    return { ...w, service, payments, paymentsSvc, moves, ordersSvc };
  }

  const cod = (over: Row = {}): Row => ({
    id: 'o-1',
    restaurantId: 'r-1',
    orderNumber: 'ORD-1',
    dailyNumber: 18,
    status: 'active',
    orderType: 'delivery',
    paymentStatus: 'pending',
    balanceDue: 586.96,
    currency: 'INR',
    createdAt: new Date('2026-10-22T10:00:00Z'),
    items: [{ name: 'Butter Chicken', quantity: 1 }],
    customerInfo: { name: 'Kavya', paymentMethod: 'cash' },
    ...over,
  });

  const collected = (over: Row = {}) => ({
    method: 'cash' as const,
    amount: '586.96',
    idempotencyKey: 'collect-0001',
    ...over,
  });

  describe('rider collects at the door (P0-1)', () => {
    it('cash: a payment for the balance, then delivered, and the order closes', async () => {
      const { db, service, payments, moves } = settled({
        orders: [cod({ status: 'serving' })],
        deliveries: [riding({ status: 'in_transit' })],
      });
      const job = await service.riderMove(
        TOKEN,
        'delivered',
        undefined,
        now,
        collected(),
      );

      expect(payments).toEqual([
        expect.objectContaining({
          method: 'cash',
          amount: 586.96,
          deliveryId: 'del-1',
          key: 'collect-0001',
        }),
      ]);
      expect(db.deliveries[0].status).toBe('delivered');
      expect(db.orders[0]).toMatchObject({
        status: 'completed',
        paymentStatus: 'paid',
        balanceDue: 0,
      });
      expect(moves).toEqual([
        expect.objectContaining({
          orderId: 'o-1',
          status: 'completed',
          deliveryMove: 'delivered',
          staffId: '',
        }),
      ]);
      expect(job.state).toBe('ended');
      expect(job.order.collect).toBeNull();
    });

    it('UPI: recorded as a UPI collection (the payment service marks it to verify)', async () => {
      const { service, paymentsSvc } = settled({
        orders: [cod({ status: 'serving' })],
        deliveries: [riding({ status: 'in_transit' })],
      });
      await service.riderMove(
        TOKEN,
        'delivered',
        undefined,
        now,
        collected({ method: 'upi' }),
      );
      expect(paymentsSvc.recordDeliveryCollection).toHaveBeenCalledWith(
        'r-1',
        expect.objectContaining({
          method: 'upi',
          amount: 586.96,
          driverId: 'd-1',
        }),
        undefined,
      );
    });

    it('a COD order with money due is not delivered without a collection', async () => {
      const { db, service, payments } = settled({
        orders: [cod()],
        deliveries: [riding({ status: 'in_transit' })],
      });
      const err = await service
        .riderMove(TOKEN, 'delivered', undefined, now)
        .catch((e) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect(responseOf(err)).toMatchObject({
        code: 'DELIVERY_COLLECTION_REQUIRED',
        details: { amount: '586.96', currency: 'INR' },
      });
      expect(db.deliveries[0].status).toBe('in_transit');
      expect(payments).toHaveLength(0);
    });

    it.each([
      ['under', '500.00'],
      ['over', '600.00'],
    ])(
      '%s-collection is refused with the expected amount; nothing recorded',
      async (_, amount) => {
        const { db, service, payments } = settled({
          orders: [cod()],
          deliveries: [riding({ status: 'in_transit' })],
        });
        const err = await service
          .riderMove(TOKEN, 'delivered', undefined, now, collected({ amount }))
          .catch((e) => e);
        expect(responseOf(err)).toMatchObject({
          code: 'DELIVERY_COLLECTION_MISMATCH',
          details: { expected: '586.96' },
        });
        expect(payments).toHaveLength(0);
        expect(db.deliveries[0].status).toBe('in_transit');
      },
    );

    it('an offline retry of the same collection replays: one payment, delivered once', async () => {
      const { db, service, payments, paymentsSvc } = settled({
        orders: [cod({ status: 'serving' })],
        deliveries: [riding({ status: 'in_transit' })],
      });
      await service.riderMove(TOKEN, 'delivered', undefined, now, collected());
      // The answer was lost; the queue sends it again.
      const again = await service.riderMove(
        TOKEN,
        'delivered',
        undefined,
        now,
        collected(),
      );
      expect(payments).toHaveLength(1);
      expect(paymentsSvc.recordDeliveryCollection).toHaveBeenCalledTimes(2);
      expect(
        await paymentsSvc.recordDeliveryCollection.mock.results[1].value,
      ).toMatchObject({
        idempotentReplay: true,
      });
      expect(db.deliveries[0].status).toBe('delivered');
      expect(again.state).toBe('ended');
      expect(db.orders[0].status).toBe('completed');
    });

    it('paid meanwhile at the till: the collection is refused (DELIVERY_ALREADY_PAID), delivered without one works', async () => {
      const { db, service, payments } = settled({
        orders: [
          cod({ paymentStatus: 'paid', balanceDue: 0, status: 'serving' }),
        ],
        deliveries: [riding({ status: 'in_transit' })],
      });
      const err = await service
        .riderMove(TOKEN, 'delivered', undefined, now, collected())
        .catch((e) => e);
      expect(responseOf(err).code).toBe('DELIVERY_ALREADY_PAID');
      expect(payments).toHaveLength(0);
      await service.riderMove(TOKEN, 'delivered', undefined, now);
      expect(db.deliveries[0].status).toBe('delivered');
    });

    it('a delivery that moved meanwhile takes no payment', async () => {
      const { service, payments } = settled({
        orders: [cod()],
        deliveries: [riding({ status: 'assigned' })],
      });
      const err = await service
        .riderMove(TOKEN, 'delivered', undefined, now, collected())
        .catch((e) => e);
      expect(responseOf(err).code).toBe('DELIVERY_INVALID_TRANSITION');
      expect(payments).toHaveLength(0);
    });

    it('a collection is only sent with Delivered', async () => {
      const { service } = settled({ orders: [cod()], deliveries: [riding()] });
      await expect(
        service.riderMove(TOKEN, 'picked_up', undefined, now, collected()),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('an online-pay order is never collected by a rider, and the job never says "Collect"', async () => {
      const { service, payments } = settled({
        orders: [
          cod({ customerInfo: { paymentMethod: 'online' }, status: 'serving' }),
        ],
        deliveries: [riding({ status: 'in_transit' })],
      });
      expect((await service.riderJob(TOKEN, now)).order.collect).toBeNull();
      const err = await service
        .riderMove(TOKEN, 'delivered', undefined, now, collected())
        .catch((e) => e);
      expect(responseOf(err).code).toBe('DELIVERY_AWAITING_ONLINE_PAYMENT');
      expect(payments).toHaveLength(0);
    });

    it('prepaid: delivered closes the order with no collection step', async () => {
      const { db, service, payments } = settled({
        orders: [
          cod({
            paymentStatus: 'paid',
            balanceDue: 0,
            status: 'serving',
            customerInfo: { paymentMethod: 'online' },
          }),
        ],
        deliveries: [riding({ status: 'in_transit' })],
      });
      expect((await service.riderJob(TOKEN, now)).order.collect).toBeNull();
      await service.riderMove(TOKEN, 'delivered', undefined, now);
      expect(payments).toHaveLength(0);
      expect(db.orders[0].status).toBe('completed');
    });

    it('picked up = kitchen done: the order leaves the KDS (serving)', async () => {
      const { db, service, moves } = settled({
        orders: [cod({ status: 'active' })],
        deliveries: [riding({ status: 'assigned' })],
      });
      await service.riderMove(TOKEN, 'picked_up', undefined, now);
      expect(moves).toEqual([
        expect.objectContaining({
          status: 'serving',
          deliveryMove: 'picked_up',
        }),
      ]);
      expect(db.orders[0].status).toBe('serving');
    });

    it('staff marking delivered on an unpaid COD order: kitchen done, stays on the till (closes on its payment)', async () => {
      const { db, service, payments } = settled({
        orders: [cod({ status: 'active' })],
        deliveries: [delivery({ status: 'in_transit' })],
      });
      await service.updateDeliveryStatus(
        'r-1',
        'del-1',
        'delivered',
        undefined,
        'staff-1',
      );
      expect(payments).toHaveLength(0);
      expect(db.orders[0]).toMatchObject({
        status: 'serving',
        paymentStatus: 'pending',
      });
    });
  });

  describe('money review follow-ups', () => {
    it('the till paid meanwhile: coded DELIVERY_ALREADY_PAID and an audit row of what the rider took', async () => {
      const { db, service, paymentsSvc } = settled({
        orders: [cod({ status: 'serving' })],
        deliveries: [riding({ status: 'in_transit' })],
      });
      // Between the rider's read and the order lock, the till takes it.
      paymentsSvc.recordDeliveryCollection.mockImplementationOnce(() => {
        db.orders[0].paymentStatus = 'paid';
        db.orders[0].balanceDue = 0;
        return Promise.reject(
          new BadRequestException('Order is already fully paid'),
        );
      });
      const err = await service
        .riderMove(TOKEN, 'delivered', undefined, now, collected())
        .catch((e) => e);
      expect(responseOf(err).code).toBe('DELIVERY_ALREADY_PAID');
      expect(db.audits).toContainEqual(
        expect.objectContaining({
          action: 'delivery.collection_refused',
          userId: null,
          details: expect.objectContaining({
            orderId: 'o-1',
            method: 'cash',
            claimedAmount: 586.96,
            reason: 'paid_meanwhile',
          }),
        }),
      );
      expect(db.deliveries[0].status).toBe('in_transit');
      // The rider page refreshes (nothing to collect) and marks it delivered.
      await service.riderMove(TOKEN, 'delivered', undefined, now);
      expect(db.deliveries[0].status).toBe('delivered');
    });

    it('a concurrent resend that committed first replays instead of refusing', async () => {
      const { db, service, payments, paymentsSvc } = settled({
        orders: [cod({ status: 'serving' })],
        deliveries: [riding({ status: 'in_transit' })],
      });
      paymentsSvc.recordDeliveryCollection.mockImplementationOnce(() => {
        // The other send of this key committed while this one waited.
        payments.push({
          deliveryId: 'del-1',
          key: 'collect-0001',
          method: 'cash',
          amount: 586.96,
        });
        db.orders[0].paymentStatus = 'paid';
        db.orders[0].balanceDue = 0;
        return Promise.reject(new BadRequestException('exceeds balance due'));
      });
      await service.riderMove(TOKEN, 'delivered', undefined, now, collected());
      expect(payments).toHaveLength(1);
      expect(db.deliveries[0].status).toBe('delivered');
    });

    it('card on delivery: Delivered needs no collection (the till settles the card)', async () => {
      const { db, service, payments } = settled({
        orders: [cod({ customerInfo: { paymentMethod: 'card' } })],
        deliveries: [riding({ status: 'in_transit' })],
      });
      await service.riderMove(TOKEN, 'delivered', undefined, now);
      expect(payments).toHaveLength(0);
      expect(db.deliveries[0].status).toBe('delivered');
      expect(db.orders[0]).toMatchObject({
        status: 'serving',
        paymentStatus: 'pending',
      });
    });

    it('no switch to COD while the guest\u2019s online payment may still capture', async () => {
      const { db, service, client } = settled({
        orders: [
          cod({ customerInfo: { paymentMethod: 'online' }, balanceDue: 669.9 }),
        ],
        deliveries: [delivery({ status: 'pending', driverId: null })],
      });
      client.pendingGatewayAttempt.findFirst.mockResolvedValueOnce({
        id: 'att-1',
      });
      const err = await service
        .assignDelivery('r-1', 'o-1', 'd-2', 'mgr-1', { convertToCod: true })
        .catch((e) => e);
      expect(responseOf(err).code).toBe('GATEWAY_ATTEMPT_PENDING');
      expect(db.deliveries[0].status).toBe('pending');
      expect(db.orders[0].customerInfo.paymentMethod).toBe('online');
    });

    it('the rider\u2019s request origin reaches the payment\u2019s audit', async () => {
      const { service, paymentsSvc } = settled({
        orders: [cod({ status: 'serving' })],
        deliveries: [riding({ status: 'in_transit' })],
      });
      await service.riderMove(TOKEN, 'delivered', undefined, now, collected(), {
        ipAddress: '10.0.0.7',
        userAgent: 'Rider phone',
      });
      expect(paymentsSvc.recordDeliveryCollection).toHaveBeenCalledWith(
        'r-1',
        expect.anything(),
        { ipAddress: '10.0.0.7', userAgent: 'Rider phone' },
      );
    });
  });

  describe('dispatch guards (P1-1)', () => {
    it('assign is refused while the order waits for acceptance', async () => {
      const { db, service } = settled({
        orders: [cod({ status: 'pending_approval' })],
        deliveries: [delivery({ status: 'pending', driverId: null })],
      });
      const err = await service
        .assignDelivery('r-1', 'o-1', 'd-2', 'mgr-1')
        .catch((e) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect(responseOf(err).code).toBe('DELIVERY_ORDER_NOT_ACCEPTED');
      expect(db.deliveries[0].status).toBe('pending');
      expect(db.drivers[1].status).toBe('available');
    });

    it('a rider link and picked up are refused before acceptance', async () => {
      const { service } = settled({
        orders: [cod({ status: 'pending_approval' })],
        deliveries: [delivery({ status: 'assigned' })],
      });
      expect(
        responseOf(
          await service.issueRiderLink('r-1', 'del-1', 'mgr-1').catch((e) => e),
        ).code,
      ).toBe('DELIVERY_ORDER_NOT_ACCEPTED');
      expect(
        responseOf(
          await service
            .updateDeliveryStatus('r-1', 'del-1', 'picked_up')
            .catch((e) => e),
        ).code,
      ).toBe('DELIVERY_ORDER_NOT_ACCEPTED');
    });

    it('an unpaid online-pay order is refused; a manager converting it to COD dispatches it (audited)', async () => {
      const { db, service, client } = settled({
        orders: [
          cod({
            customerInfo: {
              name: 'Kavya',
              paymentMethod: 'online',
              phone: sealText('+919800000009', { untrusted: true }),
              phoneIndex: 'idx-1',
            },
            balanceDue: 669.9,
          }),
        ],
        deliveries: [delivery({ status: 'pending', driverId: null })],
      });
      // The convert's SQL patch: values [chosen, orderId, businessId, method].
      client.$executeRaw = jest.fn((q: { sql: string; values: unknown[] }) => {
        const [chosen, orderId, biz, method] = q.values;
        const o = db.orders.find(
          (x) => x.id === orderId && x.restaurantId === biz,
        );
        if (
          !q.sql.includes('customer_info || jsonb_build_object') ||
          !o ||
          !['pending', 'partial'].includes(o.paymentStatus) ||
          o.customerInfo?.paymentMethod !== method
        ) {
          return Promise.resolve(0);
        }
        o.customerInfo = {
          ...o.customerInfo,
          paymentMethod: 'cash',
          paymentMethodChosen: chosen,
        };
        return Promise.resolve(1);
      });
      const err = await service
        .assignDelivery('r-1', 'o-1', 'd-2', 'mgr-1')
        .catch((e) => e);
      expect(responseOf(err)).toMatchObject({
        code: 'DELIVERY_AWAITING_ONLINE_PAYMENT',
        details: { balanceDue: '669.90', canConvert: true },
      });
      expect(db.deliveries[0].status).toBe('pending');

      const item = await service.assignDelivery('r-1', 'o-1', 'd-2', 'mgr-1', {
        convertToCod: true,
      });
      expect(item.status).toBe('assigned');
      const sealedPhone = db.orders[0].customerInfo.phone;
      expect(db.orders[0].customerInfo).toMatchObject({
        paymentMethod: 'cash',
        paymentMethodChosen: 'online',
        name: 'Kavya',
        // The sealed contact is untouched (never opened and re-stored).
        phone: sealedPhone,
        phoneIndex: 'idx-1',
      });
      // Only the two keys are patched, tenant-scoped, never the whole JSON.
      const patch = client.$executeRaw.mock.calls.at(-1)[0];
      expect(patch.sql).toContain(
        "customer_info || jsonb_build_object('paymentMethod', 'cash'",
      );
      expect(patch.values).toEqual(['online', 'o-1', 'r-1', 'online']);
      expect(db.audits).toContainEqual(
        expect.objectContaining({
          action: 'order.converted_to_cod',
          resourceId: 'o-1',
          userId: 'mgr-1',
        }),
      );
    });

    it('the board marks such cards so the advance buttons hide', async () => {
      const { service } = settled({
        orders: [cod({ status: 'pending_approval' })],
        deliveries: [delivery({ status: 'pending', driverId: null })],
      });
      const board = await service.getBoard('r-1');
      expect(board.deliveries[0]).toMatchObject({
        dispatchBlock: 'not_accepted',
        needsAction: false,
        order: { paymentMethod: 'cash' },
      });
      // The guest's sealed contact JSON never reaches the board as is.
      expect(JSON.stringify(board)).not.toContain('customerInfo');
    });
  });

  describe('failed delivery: staff decide (P1-6)', () => {
    const failed = (over: Row = {}) =>
      delivery({
        status: 'failed',
        driverId: 'd-1',
        endedAt: new Date(Date.now() - 20 * HOUR),
        updatedAt: new Date(Date.now() - 20 * HOUR),
        failedReason: 'Customer not reachable',
        resolution: null,
        ...over,
      });

    it('stays on the board as "Needs action" whatever its age, never in Done', async () => {
      const { service } = settled({
        orders: [cod({ status: 'serving' })],
        deliveries: [failed()],
      });
      const board = await service.getBoard('r-1');
      expect(board.deliveries.map((d) => [d.id, d.needsAction])).toEqual([
        ['del-1', true],
      ]);
      expect(board.recent).toEqual([]);
    });

    it('send again: back to assigned with a new driver, reason and end cleared, audited', async () => {
      const { db, service } = settled({
        orders: [cod({ status: 'serving' })],
        deliveries: [failed({ riderToken: 'old-hash' })],
      });
      db.drivers[0].status = 'available';
      const item = await service.retryDelivery('r-1', 'del-1', 'd-2', 'mgr-1');
      expect(item).toMatchObject({
        status: 'assigned',
        needsAction: false,
        driver: { id: 'd-2' },
      });
      expect(db.deliveries[0]).toMatchObject({
        status: 'assigned',
        driverId: 'd-2',
        endedAt: null,
        failedReason: null,
        riderToken: null,
      });
      expect(db.drivers[1].status).toBe('busy');
      expect(db.audits).toContainEqual(
        expect.objectContaining({
          action: 'delivery.sent_again',
          // No free-text reason copied into the new audit row.
          details: { orderId: 'o-1', driverId: 'd-2' },
        }),
      );
    });

    it('send again with a busy driver rolls back (the delivery stays failed)', async () => {
      const { db, service } = settled({
        orders: [cod({ status: 'serving' })],
        deliveries: [failed()],
      });
      const err = await service
        .retryDelivery('r-1', 'del-1', 'd-1', 'mgr-1')
        .catch((e) => e);
      expect(responseOf(err).code).toBe('DRIVER_BUSY');
      expect(db.deliveries[0].status).toBe('failed');
    });

    it('switch to pickup: resolution recorded, out of Needs action, the settled order may close', async () => {
      const { db, service, ordersSvc } = settled({
        orders: [
          cod({ status: 'serving', paymentStatus: 'paid', balanceDue: 0 }),
        ],
        deliveries: [failed()],
      });
      const item = await service.switchToPickup('r-1', 'del-1', 'mgr-1');
      expect(item).toMatchObject({
        status: 'failed',
        resolution: 'pickup',
        needsAction: false,
      });
      expect(db.deliveries[0].resolvedAt).toEqual(expect.any(Date));
      expect(ordersSvc.closeWhenSettled).toHaveBeenCalledWith(
        expect.objectContaining({ businessId: 'r-1', orderId: 'o-1' }),
      );
      expect(db.audits).toContainEqual(
        expect.objectContaining({
          action: 'delivery.switched_to_pickup',
          userId: 'mgr-1',
        }),
      );
      // Decided once: a second decision is refused.
      expect(
        responseOf(
          await service
            .retryDelivery('r-1', 'del-1', 'd-2', 'mgr-1')
            .catch((e) => e),
        ).code,
      ).toBe('DELIVERY_NOT_FAILED');
    });

    it('cancel (through the order): a cancelled order has nothing left to decide', async () => {
      const { service } = settled({
        orders: [cod({ status: 'cancelled' })],
        deliveries: [failed()],
      });
      const board = await service.getBoard('r-1');
      expect(board.deliveries).toEqual([]);
      expect(
        responseOf(
          await service.switchToPickup('r-1', 'del-1', 'mgr-1').catch((e) => e),
        ).code,
      ).toBe('DELIVERY_NOT_FAILED');
    });

    it('decisions are tenant-scoped: another business gets 404', async () => {
      const { service } = settled({
        orders: [cod({ status: 'serving' })],
        deliveries: [failed()],
      });
      await expect(
        service.switchToPickup('r-2', 'del-1', 'mgr-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.retryDelivery('r-2', 'del-1', 'd-2', 'mgr-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
