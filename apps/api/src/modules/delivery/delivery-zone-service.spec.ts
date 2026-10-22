/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- fake-db rows and jest mock args are untyped */
// DeliveryZoneService (CX5): zone outlines and overlap (BE-DLV-04/05),
// money as decimal strings (BE-DLV-06), distance bands (plan §6.3) and the
// fee lookup (BE-DLV-13), on in-memory zone and band tables. The band
// writes go through a separate `tx` object so the tests can prove they (and
// the audit row) happen inside the transaction.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DeliveryZoneService } from './delivery-zone.service';

type Row = Record<string, any>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v && typeof v === 'object') {
      if ('not' in v) return row[k] !== v.not;
      if ('in' in v) return (v.in as unknown[]).includes(row[k]);
    }
    return (row[k] ?? null) === v;
  });
}

/** A square `[lat, lng]` outline with its south-west corner at (lat, lng). */
const square = (lat: number, lng: number, size = 0.02): [number, number][] => [
  [lat, lng],
  [lat, lng + size],
  [lat + size, lng + size],
  [lat + size, lng],
];

const OUTLET = {
  street: 'FC Road',
  coordinates: { lat: 18.5195, lng: 73.8553 },
};

function world(
  seed: { zones?: Row[]; bands?: Row[]; restaurant?: Row | null } = {},
) {
  const db = {
    zones: seed.zones ?? [],
    bands: seed.bands ?? [],
    audits: [] as Row[],
  };
  let seq = 0;
  const bandTable = {
    findMany: jest.fn(({ where }: { where: Row }) =>
      Promise.resolve(
        db.bands
          .filter((b) => matches(b, where))
          .sort((a, b) => Number(a.maxKm) - Number(b.maxKm))
          .map((b) => ({ ...b })),
      ),
    ),
    create: jest.fn(({ data }: { data: Row }) => {
      const row = { id: `band-${++seq}`, ...data };
      db.bands.push(row);
      return Promise.resolve(row);
    }),
    updateMany: jest.fn(({ where, data }: { where: Row; data: Row }) => {
      const rows = db.bands.filter((b) => matches(b, where));
      rows.forEach((r) => Object.assign(r, data));
      return Promise.resolve({ count: rows.length });
    }),
  };
  const tx = {
    deliveryBand: bandTable,
    auditLog: {
      create: jest.fn(({ data }: { data: Row }) => {
        db.audits.push(data);
        return Promise.resolve({});
      }),
    },
  };
  const restaurant =
    seed.restaurant === undefined
      ? { id: 'r-1', enabledFeatures: ['delivery'], address: OUTLET }
      : seed.restaurant;
  const prisma: any = {
    deliveryZone: {
      findMany: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(db.zones.filter((z) => matches(z, where))),
      ),
      findFirst: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(db.zones.find((z) => matches(z, where)) ?? null),
      ),
      create: jest.fn(({ data }: { data: Row }) => {
        const row = { id: `zone-${++seq}`, isActive: true, ...data };
        db.zones.push(row);
        return Promise.resolve(row);
      }),
      update: jest.fn(({ where, data }: { where: Row; data: Row }) => {
        const row = db.zones.find((z) => z.id === where.id);
        Object.assign(row, data);
        return Promise.resolve(row);
      }),
    },
    // Reads outside the transaction (the fee lookup) use the same table;
    // band *writes* must go through tx (asserted below).
    deliveryBand: { findMany: bandTable.findMany },
    restaurant: {
      findUnique: jest.fn(() => Promise.resolve(restaurant)),
    },
    auditLog: { create: jest.fn() },
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => {
      const snap = structuredClone({ bands: db.bands, audits: db.audits });
      try {
        return await cb(tx);
      } catch (e) {
        db.bands.splice(0, db.bands.length, ...snap.bands);
        db.audits.splice(0, db.audits.length, ...snap.audits);
        throw e;
      }
    }),
  };
  return { db, prisma, tx, service: new DeliveryZoneService(prisma) };
}

const zoneInput = (overrides: Row = {}) => ({
  name: 'Central',
  polygon: square(18.5, 73.8),
  deliveryFee: 40,
  minOrderAmount: 0,
  estimatedMinutes: 30,
  ...overrides,
});

const bodyOf = (e: unknown) =>
  (e as BadRequestException).getResponse() as Record<string, any>;

async function expectBad(p: Promise<unknown>, code?: string) {
  const err = await p.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(BadRequestException);
  if (code) expect(bodyOf(err).code).toBe(code);
  return bodyOf(err);
}

// ─────────────────────────────────────────────────────────────────────────

describe('createZone / updateZone: outline (BE-DLV-04)', () => {
  it('stores the outline as [lat, lng][] rounded to 6 dp, duplicates and the closing vertex collapsed', async () => {
    const { db, service } = world();
    await service.createZone(
      'r-1',
      zoneInput({
        name: '  Central  ',
        polygon: [
          [18.5000004, 73.8000001],
          [18.5, 73.8],
          [18.5, 73.82],
          [18.52, 73.8200004],
          [18.52, 73.82],
          [18.52, 73.8],
          [18.5, 73.8],
        ],
      }),
    );
    expect(db.zones).toHaveLength(1);
    expect(db.zones[0]).toMatchObject({
      restaurantId: 'r-1',
      name: 'Central',
      estimatedMinutes: 30,
    });
    expect(db.zones[0].polygon).toEqual([
      [18.5, 73.8],
      [18.5, 73.82],
      [18.52, 73.82],
      [18.52, 73.8],
    ]);
  });

  const circle = (n: number): [number, number][] =>
    Array.from({ length: n }, (_, i) => [
      18.5 + 0.1 * Math.sin((2 * Math.PI * i) / n),
      73.8 + 0.1 * Math.cos((2 * Math.PI * i) / n),
    ]);

  it.each([
    [
      'fewer than 3 points',
      [
        [18.5, 73.8],
        [18.51, 73.81],
      ],
      'too_few',
    ],
    [
      '3 points that collapse to 2',
      [
        [18.5, 73.8],
        [18.5000001, 73.8],
        [18.51, 73.81],
      ],
      'too_few',
    ],
    ['more than 200 points', circle(201), 'too_many'],
    [
      'a bow-tie',
      [
        [18.5, 73.8],
        [18.5, 73.82],
        [18.52, 73.8],
        [18.52, 73.82],
      ],
      'self_intersects',
    ],
    [
      'a latitude out of range',
      [
        [91, 73.8],
        [18.5, 73.82],
        [18.52, 73.82],
      ],
      'invalid',
    ],
    [
      'a longitude out of range',
      [
        [18.5, 181],
        [18.5, 73.82],
        [18.52, 73.82],
      ],
      'invalid',
    ],
    [
      'not a list of pairs',
      [{ lat: 18.5, lng: 73.8 }, [18.5, 73.82], [18.52, 73.82]],
      'invalid',
    ],
    ['a string', 'POLYGON((…))', 'invalid'],
  ])(
    'refuses %s with 400 DELIVERY_ZONE_INVALID_POLYGON',
    async (_label, polygon, problem) => {
      const { db, prisma, service } = world();
      const body = await expectBad(
        service.createZone('r-1', zoneInput({ polygon })),
        'DELIVERY_ZONE_INVALID_POLYGON',
      );
      expect(body.details).toEqual({ problem });
      expect(prisma.deliveryZone.create).not.toHaveBeenCalled();
      expect(db.zones).toHaveLength(0);
    },
  );

  it('accepts exactly 200 points', async () => {
    const { db, service } = world();
    await service.createZone('r-1', zoneInput({ polygon: circle(200) }));
    expect(db.zones[0].polygon).toHaveLength(200);
  });

  it('updateZone checks a new outline the same way', async () => {
    const { db, prisma, service } = world({
      zones: [
        {
          id: 'z-a',
          restaurantId: 'r-1',
          name: 'A',
          isActive: true,
          polygon: square(18.5, 73.8),
        },
      ],
    });
    const body = await expectBad(
      service.updateZone('r-1', 'z-a', {
        polygon: [
          [18.5, 73.8],
          [18.5, 73.82],
          [18.52, 73.8],
          [18.52, 73.82],
        ],
      }),
      'DELIVERY_ZONE_INVALID_POLYGON',
    );
    expect(body.details).toEqual({ problem: 'self_intersects' });
    expect(prisma.deliveryZone.update).not.toHaveBeenCalled();
    expect(db.zones[0].polygon).toEqual(square(18.5, 73.8));
  });
});

// ─────────────────────────────────────────────────────────────────────────

describe('createZone / updateZone: overlap (BE-DLV-05)', () => {
  const north = {
    id: 'z-n',
    restaurantId: 'r-1',
    name: 'North',
    isActive: true,
    polygon: square(18.5, 73.8),
  };

  it('refuses an outline sharing area with an active zone, naming it', async () => {
    const { db, prisma, service } = world({ zones: [{ ...north }] });
    const body = await expectBad(
      service.createZone('r-1', zoneInput({ polygon: square(18.51, 73.81) })),
      'DELIVERY_ZONE_OVERLAP',
    );
    expect(body.details).toEqual({ zoneId: 'z-n', zoneName: 'North' });
    expect(body.message).toContain('North');
    expect(prisma.deliveryZone.create).not.toHaveBeenCalled();
    expect(db.zones).toHaveLength(1);
  });

  it('refuses one fully inside another, and an identical one', async () => {
    const { service } = world({ zones: [{ ...north }] });
    await expectBad(
      service.createZone(
        'r-1',
        zoneInput({ polygon: square(18.505, 73.805, 0.005) }),
      ),
      'DELIVERY_ZONE_OVERLAP',
    );
    await expectBad(
      service.createZone('r-1', zoneInput({ polygon: square(18.5, 73.8) })),
      'DELIVERY_ZONE_OVERLAP',
    );
  });

  it('allows a zone that only touches along an edge or at a corner', async () => {
    const { db, service } = world({ zones: [{ ...north }] });
    await service.createZone(
      'r-1',
      zoneInput({ name: 'East', polygon: square(18.5, 73.82) }),
    );
    await service.createZone(
      'r-1',
      zoneInput({ name: 'Corner', polygon: square(18.52, 73.84) }),
    );
    expect(db.zones.map((z) => z.name)).toEqual(['North', 'East', 'Corner']);
  });

  it("ignores an inactive zone and another business's zone; the lookup is scoped", async () => {
    const { db, prisma, service } = world({
      zones: [
        { ...north, isActive: false },
        {
          id: 'z-x',
          restaurantId: 'r-2',
          name: 'Theirs',
          isActive: true,
          polygon: square(18.5, 73.8),
        },
      ],
    });
    await service.createZone('r-1', zoneInput());
    expect(db.zones).toHaveLength(3);
    expect(prisma.deliveryZone.findMany.mock.calls[0][0].where).toEqual({
      restaurantId: 'r-1',
      isActive: true,
    });
  });

  it('updateZone excludes the zone itself from the overlap check', async () => {
    const { db, prisma, service } = world({ zones: [{ ...north }] });
    await service.updateZone('r-1', 'z-n', { polygon: square(18.501, 73.801) });
    expect(prisma.deliveryZone.findMany.mock.calls[0][0].where).toEqual({
      restaurantId: 'r-1',
      isActive: true,
      id: { not: 'z-n' },
    });
    expect(db.zones[0].polygon).toEqual(square(18.501, 73.801));
  });

  it('updateZone still refuses overlapping a different zone', async () => {
    const { db, service } = world({
      zones: [
        { ...north },
        {
          id: 'z-e',
          restaurantId: 'r-1',
          name: 'East',
          isActive: true,
          polygon: square(18.5, 73.82),
        },
      ],
    });
    const body = await expectBad(
      service.updateZone('r-1', 'z-e', { polygon: square(18.5, 73.81) }),
      'DELIVERY_ZONE_OVERLAP',
    );
    expect(body.details).toEqual({ zoneId: 'z-n', zoneName: 'North' });
    expect(db.zones[1].polygon).toEqual(square(18.5, 73.82));
  });

  it('reactivating an overlapping zone is refused', async () => {
    const { db, service } = world({
      zones: [
        { ...north },
        {
          id: 'z-old',
          restaurantId: 'r-1',
          name: 'Old',
          isActive: false,
          polygon: square(18.51, 73.81),
        },
      ],
    });
    await expectBad(
      service.updateZone('r-1', 'z-old', { isActive: true }),
      'DELIVERY_ZONE_OVERLAP',
    );
    expect(db.zones[1].isActive).toBe(false);
  });

  it("another business can't update the zone (404)", async () => {
    const { prisma, service } = world({ zones: [{ ...north }] });
    await expect(
      service.updateZone('r-2', 'z-n', { name: 'Mine' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.deliveryZone.findFirst.mock.calls[0][0].where).toEqual({
      id: 'z-n',
      restaurantId: 'r-2',
    });
    expect(prisma.deliveryZone.update).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────

describe('zone money (BE-DLV-06)', () => {
  it.each([
    [40, '40'],
    ['40.50', '40.50'],
    [40.5, '40.5'],
    [' 25 ', '25'],
    [0, '0'],
  ])('deliveryFee %p is stored as %p', async (fee, stored) => {
    const { db, service } = world();
    await service.createZone(
      'r-1',
      zoneInput({ deliveryFee: fee, minOrderAmount: '199.99' }),
    );
    expect(db.zones[0].deliveryFee).toBe(stored);
    expect(db.zones[0].minOrderAmount).toBe('199.99');
  });

  it.each([40.123, -1, '1e3', 'abc', '40.', 123456789])(
    'refuses deliveryFee %p (never rounds)',
    async (fee) => {
      const { db, service } = world();
      await expectBad(
        service.createZone('r-1', zoneInput({ deliveryFee: fee })),
      );
      expect(db.zones).toHaveLength(0);
    },
  );

  it('refuses a bad minOrderAmount', async () => {
    const { db, service } = world();
    await expectBad(
      service.createZone('r-1', zoneInput({ minOrderAmount: 10.005 })),
    );
    expect(db.zones).toHaveLength(0);
  });

  it('updateZone checks money too and leaves the row alone on refusal', async () => {
    const { db, service } = world({
      zones: [
        {
          id: 'z-a',
          restaurantId: 'r-1',
          name: 'A',
          isActive: true,
          polygon: square(18.5, 73.8),
          deliveryFee: '40',
        },
      ],
    });
    await expectBad(service.updateZone('r-1', 'z-a', { deliveryFee: 40.123 }));
    expect(db.zones[0].deliveryFee).toBe('40');
    await service.updateZone('r-1', 'z-a', { deliveryFee: 45 });
    expect(db.zones[0].deliveryFee).toBe('45');
  });
});

// ─────────────────────────────────────────────────────────────────────────

describe('replaceBands (plan §6.3)', () => {
  const band = (maxKm: number, fee = '20', extra: Partial<Row> = {}) => ({
    maxKm,
    fee,
    minOrder: '0',
    extraMinutes: 10,
    ...extra,
  });
  const stored = (
    id: string,
    maxKm: string,
    restaurantId = 'r-1',
    isActive = true,
  ) => ({
    id,
    restaurantId,
    maxKm,
    fee: '30.00',
    minOrder: '0.00',
    extraMinutes: 5,
    sort: 0,
    isActive,
  });

  it.each([
    ['more than 6', [1, 2, 3, 4, 5, 6, 7].map((k) => band(k)), 'too_many'],
    ['not increasing', [band(3), band(2)], 'not_increasing'],
    ['equal reaches', [band(3), band(3)], 'not_increasing'],
    ['0 km', [band(0)], 'bad_distance'],
    ['51 km', [band(51)], 'bad_distance'],
    ['rounds to 0 km', [band(0.004)], 'bad_distance'],
  ])(
    'refuses %s with 400 DELIVERY_BANDS_INVALID',
    async (_l, bands, problem) => {
      const { db, prisma, service } = world({ bands: [stored('b-1', '3.00')] });
      const body = await expectBad(
        service.replaceBands('r-1', bands, 'u-1'),
        'DELIVERY_BANDS_INVALID',
      );
      expect(body.details).toEqual({ problem });
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(db.bands[0].isActive).toBe(true);
    },
  );

  it('accepts exactly 6 bands up to 50 km', async () => {
    const { db, service } = world();
    const res = await service.replaceBands(
      'r-1',
      [1, 2, 5, 10, 25, 50].map((k) => band(k)),
      null,
    );
    expect(res.map((b) => b.maxKm)).toEqual([1, 2, 5, 10, 25, 50]);
    expect(db.bands).toHaveLength(6);
  });

  it.each([
    ['no address', null],
    ['an address without a pin', { street: 'FC Road' }],
    ['a pin out of range', { coordinates: { lat: 200, lng: 73.8 } }],
  ])(
    'refuses bands with %s: 400 DELIVERY_OUTLET_PIN_REQUIRED',
    async (_l, address) => {
      const { db, prisma, service } = world({
        restaurant: { id: 'r-1', enabledFeatures: ['delivery'], address },
      });
      await expectBad(
        service.replaceBands('r-1', [band(3)], 'u-1'),
        'DELIVERY_OUTLET_PIN_REQUIRED',
      );
      expect(prisma.restaurant.findUnique.mock.calls[0][0].where).toEqual({
        id: 'r-1',
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(db.bands).toHaveLength(0);
    },
  );

  it('an empty list needs no pin and retires every band', async () => {
    const { db, prisma, service } = world({
      restaurant: { id: 'r-1', enabledFeatures: ['delivery'], address: null },
      bands: [stored('b-1', '3.00'), stored('b-2', '6.00')],
    });
    const res = await service.replaceBands('r-1', [], 'u-1');
    expect(res).toEqual([]);
    expect(prisma.restaurant.findUnique).not.toHaveBeenCalled();
    expect(db.bands.map((b) => [b.id, b.isActive])).toEqual([
      ['b-1', false],
      ['b-2', false],
    ]);
  });

  it('updates kept bands by id, creates new ones, deactivates the rest (never deletes), all in the transaction', async () => {
    const { db, tx, prisma, service } = world({
      bands: [
        stored('b-1', '3.00'),
        stored('b-2', '6.00'),
        stored('b-x', '4.00', 'r-2'),
      ],
    });

    const res = await service.replaceBands(
      'r-1',
      [
        band(4, '20', { id: 'b-1', minOrder: '150.5', extraMinutes: 15 }),
        band(8, '45.50'),
      ],
      'u-1',
    );

    // b-1 kept and edited in place, scoped by restaurant.
    expect(tx.deliveryBand.updateMany).toHaveBeenCalledWith({
      where: { id: 'b-1', restaurantId: 'r-1' },
      data: {
        maxKm: '4.00',
        fee: '20',
        minOrder: '150.5',
        extraMinutes: 15,
        sort: 0,
        isActive: true,
      },
    });
    // The new band is created with the restaurant.
    expect(tx.deliveryBand.create).toHaveBeenCalledWith({
      data: {
        restaurantId: 'r-1',
        maxKm: '8.00',
        fee: '45.50',
        minOrder: '0',
        extraMinutes: 10,
        sort: 1,
        isActive: true,
      },
    });
    // b-2 deactivated, still in the table; the other business's band untouched.
    expect(db.bands.find((b) => b.id === 'b-2')).toMatchObject({
      isActive: false,
    });
    expect(db.bands.find((b) => b.id === 'b-x')).toEqual(
      stored('b-x', '4.00', 'r-2'),
    );
    const retire = tx.deliveryBand.updateMany.mock.calls.find(
      (c: any[]) => c[0].data.isActive === false,
    )[0];
    expect(retire.where).toEqual({ restaurantId: 'r-1', id: { in: ['b-2'] } });

    // Audit row through tx, ids/amounts only.
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(db.audits).toHaveLength(1);
    expect(db.audits[0]).toMatchObject({
      restaurantId: 'r-1',
      userId: 'u-1',
      action: 'delivery.bands_updated',
      resource: 'delivery_band',
    });
    expect(db.audits[0].details.bands).toHaveLength(2);

    // Response: active bands, nearest first, money as 2-dp strings.
    expect(res).toEqual([
      {
        id: 'b-1',
        maxKm: 4,
        fee: '20.00',
        minOrder: '150.50',
        extraMinutes: 15,
        sort: 0,
      },
      {
        id: expect.any(String),
        maxKm: 8,
        fee: '45.50',
        minOrder: '0.00',
        extraMinutes: 10,
        sort: 1,
      },
    ]);
  });

  it('an id from another business is not updated: a new row is created instead', async () => {
    const { db, tx, service } = world({
      bands: [stored('b-x', '4.00', 'r-2')],
    });
    await service.replaceBands('r-1', [band(3, '20', { id: 'b-x' })], null);
    expect(tx.deliveryBand.updateMany).not.toHaveBeenCalled();
    expect(db.bands.find((b) => b.id === 'b-x')).toEqual(
      stored('b-x', '4.00', 'r-2'),
    );
    expect(db.bands.filter((b) => b.restaurantId === 'r-1')).toHaveLength(1);
  });

  it('an inactive band id is revived as a new row, not reactivated in place', async () => {
    const { db, tx, service } = world({
      bands: [stored('b-old', '3.00', 'r-1', false)],
    });
    await service.replaceBands('r-1', [band(3, '20', { id: 'b-old' })], null);
    expect(tx.deliveryBand.updateMany).not.toHaveBeenCalled();
    expect(db.bands.find((b) => b.id === 'b-old')?.isActive).toBe(false);
    expect(db.bands.filter((b) => b.isActive)).toHaveLength(1);
  });

  it('a bad band fee rolls the whole save back', async () => {
    const { db, service } = world({
      bands: [stored('b-1', '3.00'), stored('b-2', '6.00')],
    });
    await expectBad(
      service.replaceBands(
        'r-1',
        [band(3, '20', { id: 'b-1' }), band(6, '20.555', { id: 'b-2' })],
        null,
      ),
    );
    expect(db.bands).toEqual([stored('b-1', '3.00'), stored('b-2', '6.00')]);
    expect(db.audits).toHaveLength(0);
  });

  it('rounds reach to 2 dp before checking and storing', async () => {
    const { db, service } = world();
    await service.replaceBands('r-1', [band(2.499), band(2.5051)], null);
    expect(db.bands.map((b) => b.maxKm)).toEqual(['2.50', '2.51']);
  });
});

// ─────────────────────────────────────────────────────────────────────────

describe('calculateDeliveryFee (BE-DLV-13)', () => {
  const zone = {
    id: 'z-c',
    restaurantId: 'r-1',
    name: 'Central',
    isActive: true,
    polygon: square(18.5, 73.8),
    deliveryFee: '40',
    minOrderAmount: '199',
    estimatedMinutes: 25,
  };

  it('is null when the business lacks the delivery feature', async () => {
    const { prisma, service } = world({
      zones: [zone],
      restaurant: {
        id: 'r-1',
        enabledFeatures: ['qr-ordering'],
        address: OUTLET,
      },
    });
    expect(await service.calculateDeliveryFee('r-1', 18.51, 73.81)).toBeNull();
    expect(prisma.deliveryZone.findMany).not.toHaveBeenCalled();
  });

  it('is null for an unknown business', async () => {
    const { service } = world({ zones: [zone], restaurant: null });
    expect(await service.calculateDeliveryFee('r-1', 18.51, 73.81)).toBeNull();
  });

  it.each([
    [NaN, 73.81],
    [18.51, Infinity],
    [-Infinity, 73.81],
  ])(
    'is null for a non-finite pin (%p, %p) without reading anything',
    async (lat, lng) => {
      const { prisma, service } = world({ zones: [zone] });
      expect(await service.calculateDeliveryFee('r-1', lat, lng)).toBeNull();
      expect(prisma.restaurant.findUnique).not.toHaveBeenCalled();
    },
  );

  it('is null for a pin out of area', async () => {
    const { service } = world({ zones: [zone] });
    expect(await service.calculateDeliveryFee('r-1', 19.5, 72.8)).toBeNull();
  });

  it('is null when the business has no zones or bands', async () => {
    const { service } = world();
    expect(await service.calculateDeliveryFee('r-1', 18.51, 73.81)).toBeNull();
  });

  it('a pin in a zone gets its fee as a decimal string', async () => {
    const { prisma, service } = world({ zones: [zone] });
    const res = await service.calculateDeliveryFee('r-1', 18.51, 73.81);
    expect(res).toMatchObject({
      zoneId: 'z-c',
      zoneName: 'Central',
      bandId: null,
      deliveryFee: '40.00',
      minOrderAmount: '199.00',
      estimatedMinutes: 25,
    });
    expect(prisma.deliveryZone.findMany.mock.calls[0][0].where).toEqual({
      restaurantId: 'r-1',
      isActive: true,
    });
  });

  it('a pin within a band from the outlet gets the band fee', async () => {
    const { service } = world({
      bands: [
        {
          id: 'b-3',
          restaurantId: 'r-1',
          maxKm: '3.00',
          fee: '25.5',
          minOrder: '0',
          extraMinutes: 10,
          sort: 0,
          isActive: true,
        },
      ],
    });
    // ~2 km north of the outlet.
    const res = await service.calculateDeliveryFee(
      'r-1',
      18.5195 + 2 / 111.195,
      73.8553,
    );
    expect(res).toMatchObject({
      bandId: 'b-3',
      bandMaxKm: 3,
      deliveryFee: '25.50',
    });
    expect(res.distanceKm).toBeCloseTo(2, 1);
    expect(
      await service.calculateDeliveryFee('r-1', 18.5195 + 4 / 111.195, 73.8553),
    ).toBeNull();
  });

  it("another business's zone never prices this business's pin", async () => {
    const { service } = world({ zones: [{ ...zone, restaurantId: 'r-2' }] });
    expect(await service.calculateDeliveryFee('r-1', 18.51, 73.81)).toBeNull();
  });
});
