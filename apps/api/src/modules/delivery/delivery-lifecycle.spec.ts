// One delivery per order (BE-14) created with the order (BE-DLV-01): the
// assign, cancel and creation paths, on small in-memory tables.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { ConflictException } from '@nestjs/common';
import { DeliveryService } from './delivery.service';
import { DeliveryOrderListener } from './delivery-order.listener';
import {
  createPendingDelivery,
  formatDeliveryAddress,
} from './delivery-record';

type Row = Record<string, any>;

function world(seed: { deliveries?: Row[]; drivers?: Row[]; orders?: Row[] }) {
  const db = {
    deliveries: seed.deliveries ?? [],
    drivers: seed.drivers ?? [
      {
        id: 'd-1',
        restaurantId: 'r-1',
        isActive: true,
        status: 'available',
      },
      {
        id: 'd-2',
        restaurantId: 'r-1',
        isActive: true,
        status: 'available',
      },
    ],
    orders: seed.orders ?? [
      {
        id: 'o-1',
        restaurantId: 'r-1',
        status: 'active',
        orderType: 'delivery',
        deliveryAddress: null,
        deliveryNotes: null,
        customerInfo: {
          name: 'Asha',
          phone: '+919800000001',
          address: { street: '12 MG Road', city: 'Pune', postalCode: '411001' },
        },
        pricing: { total: 140, deliveryFee: 40 },
      },
    ],
  };
  const matches = (row: Row, where: Row) =>
    Object.entries(where).every(([k, v]) => {
      if (v && typeof v === 'object' && 'not' in v)
        return v.not === null ? row[k] != null : row[k] !== v.not;
      if (v && typeof v === 'object' && 'notIn' in v)
        return !(v.notIn as unknown[]).includes(row[k]);
      if (v && typeof v === 'object' && 'in' in v)
        return (v.in as unknown[]).includes(row[k]);
      return (row[k] ?? null) === v;
    });
  // A board row: the delivery with its order summary and driver (BE-DLV-12).
  const boardRow = (d: Row): Row => {
    const order = db.orders.find((o) => o.id === d.orderId) ?? {};
    return {
      feeTax: 0,
      ...d,
      createdAt: d.createdAt ?? new Date('2026-10-22T10:00:00Z'),
      order: {
        id: d.orderId,
        orderNumber: order.orderNumber ?? 'ORD-1',
        dailyNumber: null,
        status: order.status ?? 'active',
        orderType: 'delivery',
        paymentStatus: 'pending',
        balanceDue: 140,
        createdAt: new Date('2026-10-22T10:00:00Z'),
      },
      driver: db.drivers.find((x) => x.id === d.driverId) ?? null,
      zone: null,
      band: null,
    };
  };
  let seq = 0;
  const client: any = {
    order: {
      findFirst: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(db.orders.find((o) => matches(o, where)) ?? null),
      ),
    },
    deliveryDriver: {
      findFirst: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(db.drivers.find((d) => matches(d, where)) ?? null),
      ),
      updateMany: jest.fn(({ where, data }: { where: Row; data: Row }) => {
        const rows = db.drivers.filter((d) => matches(d, where));
        rows.forEach((r) => Object.assign(r, data));
        return Promise.resolve({ count: rows.length });
      }),
    },
    auditLog: { create: jest.fn(() => Promise.resolve({})) },
    delivery: {
      findFirst: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(db.deliveries.find((d) => matches(d, where)) ?? null),
      ),
      findMany: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(
          db.deliveries.filter((d) => matches(d, where)).map(boardRow),
        ),
      ),
      count: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(db.deliveries.filter((d) => matches(d, where)).length),
      ),
      create: jest.fn(({ data }: { data: Row }) => {
        if (db.deliveries.some((d) => d.orderId === data.orderId)) {
          throw Object.assign(new Error('unique orderId'), { code: 'P2002' });
        }
        const row = { id: `del-${++seq}`, ...data };
        db.deliveries.push(row);
        return Promise.resolve(row);
      }),
      updateMany: jest.fn(({ where, data }: { where: Row; data: Row }) => {
        const rows = db.deliveries.filter((d) => matches(d, where));
        rows.forEach((r) => Object.assign(r, data));
        return Promise.resolve({ count: rows.length });
      }),
    },
    // QA-5: the board's checkout-method read (none on these orders).
    $queryRaw: jest.fn(() => Promise.resolve([])),
    $transaction: jest.fn(async (cb: (tx: any) => Promise<unknown>) => {
      const snap = JSON.stringify(db);
      try {
        return await cb(client);
      } catch (e) {
        const back = JSON.parse(snap) as typeof db;
        db.deliveries.splice(0, db.deliveries.length, ...back.deliveries);
        db.drivers.splice(0, db.drivers.length, ...back.drivers);
        throw e;
      }
    }),
  };
  return { db, client, service: new DeliveryService(client) };
}

const pending = (overrides: Row = {}): Row => ({
  id: 'del-p',
  restaurantId: 'r-1',
  orderId: 'o-1',
  status: 'pending',
  driverId: null,
  customerName: 'Asha',
  deliveryFee: 40,
  trackingToken: 'tok',
  ...overrides,
});

describe('createPendingDelivery (BE-DLV-01)', () => {
  it('writes a pending row with the customer, address, fee and a tracking token', async () => {
    const { client, db } = world({});
    await createPendingDelivery(client, {
      restaurantId: 'r-1',
      orderId: 'o-9',
      customerName: ' Asha ',
      customerPhone: '+919800000001',
      customerAddress: formatDeliveryAddress({
        street: '12 MG Road',
        city: 'Pune',
        state: 'MH',
        postalCode: '411001',
      }),
      deliveryFee: 40,
      zoneId: 'z-1',
      estimatedMinutes: 30,
    });
    expect(db.deliveries[0]).toMatchObject({
      status: 'pending',
      customerName: 'Asha',
      customerPhone: '+919800000001',
      customerAddress: '12 MG Road, Pune, MH, 411001',
      deliveryFee: 40,
      zoneId: 'z-1',
      estimatedMinutes: 30,
      trackingToken: expect.stringMatching(/^[0-9a-f]{32}$/),
    });
  });
});

describe('assignDelivery: one delivery per order (BE-14)', () => {
  it('updates the pending row instead of inserting a second one', async () => {
    const { db, service } = world({ deliveries: [pending()] });

    const result = await service.assignDelivery('r-1', 'o-1', 'd-1');

    expect(db.deliveries).toHaveLength(1);
    expect(db.deliveries[0]).toMatchObject({
      id: 'del-p',
      status: 'assigned',
      driverId: 'd-1',
      trackingToken: 'tok',
      deliveryFee: 40,
    });
    expect(result?.id).toBe('del-p');
    expect(db.drivers[0].status).toBe('busy');
  });

  it('a second assign is a 409 and leaves the second driver free', async () => {
    const { db, service } = world({ deliveries: [pending()] });
    await service.assignDelivery('r-1', 'o-1', 'd-1');

    const err = await service
      .assignDelivery('r-1', 'o-1', 'd-2')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'DELIVERY_ALREADY_ASSIGNED',
    });
    expect(db.deliveries).toHaveLength(1);
    expect(db.drivers[1].status).toBe('available');
  });

  it('an order from before this change gets its row, filled from the order', async () => {
    const { db, service } = world({});
    await service.assignDelivery('r-1', 'o-1', 'd-1');
    expect(db.deliveries).toHaveLength(1);
    expect(db.deliveries[0]).toMatchObject({
      orderId: 'o-1',
      status: 'assigned',
      customerName: 'Asha',
      customerAddress: '12 MG Road, Pune, 411001',
      deliveryFee: 40,
    });
  });

  it('a busy driver is refused before anything changes', async () => {
    const { db, service } = world({ deliveries: [pending()] });
    db.drivers[0].status = 'busy';
    const err = await service
      .assignDelivery('r-1', 'o-1', 'd-1')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'DRIVER_BUSY',
    });
    expect(db.deliveries[0].status).toBe('pending');
  });

  it('two assigns racing for one driver: the second loses on the driver claim', async () => {
    const { db, service, client } = world({
      deliveries: [pending(), pending({ id: 'del-q', orderId: 'o-2' })],
      orders: [
        { id: 'o-1', restaurantId: 'r-1', status: 'active', pricing: {} },
        { id: 'o-2', restaurantId: 'r-1', status: 'active', pricing: {} },
      ],
    });
    // Both read the driver as available before either transaction ran.
    client.deliveryDriver.findFirst.mockResolvedValue({ ...db.drivers[0] });
    await service.assignDelivery('r-1', 'o-1', 'd-1');
    await expect(service.assignDelivery('r-1', 'o-2', 'd-1')).rejects.toThrow(
      'This driver is on another delivery',
    );
    expect(db.deliveries.find((d) => d.id === 'del-q')?.status).toBe('pending');
  });
});

describe('cancelled order closes its delivery', () => {
  it('marks it cancelled and frees the driver; a finished delivery is left alone', async () => {
    const { db, service } = world({
      deliveries: [pending({ status: 'assigned', driverId: 'd-1' })],
    });
    db.drivers[0].status = 'busy';

    await new DeliveryOrderListener(service).handleOrderStatusChanged({
      businessId: 'r-1',
      orderId: 'o-1',
      previousStatus: 'active',
      newStatus: 'cancelled',
      order: {},
    });

    expect(db.deliveries[0].status).toBe('cancelled');
    expect(db.drivers[0].status).toBe('available');
    expect(await service.closeForCancelledOrder('r-1', 'o-1')).toBeNull();
  });

  it('ignores other status changes', async () => {
    const { db, service } = world({ deliveries: [pending()] });
    await new DeliveryOrderListener(service).handleOrderStatusChanged({
      businessId: 'r-1',
      orderId: 'o-1',
      previousStatus: 'active',
      newStatus: 'completed',
      order: {},
    });
    expect(db.deliveries[0].status).toBe('pending');
  });

  it('is scoped to the business: another tenant cannot close it', async () => {
    const { db, service } = world({ deliveries: [pending()] });
    expect(await service.closeForCancelledOrder('r-2', 'o-1')).toBeNull();
    expect(db.deliveries[0].status).toBe('pending');
  });
});
