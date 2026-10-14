import { BadRequestException, GoneException } from '@nestjs/common';
import { CHANGE_CURSOR_ZERO, encodeChangeCursor } from '@ocopus/domain';
import { ChangeFeedService, coalesce } from './change-feed.service';

/**
 * OFF-02a: `GET …/pos/changes`. Tenant scoping of every read, the cursor
 * contract (400 / 410 / paging / head), coalescing, and the device-store
 * projections of inlined rows.
 */

interface Row {
  id: bigint;
  xid: string;
  entity: string;
  entity_id: string;
  op: string;
  version: bigint;
}

const row = (
  id: number,
  entity: string,
  entityId: string,
  op = 'upsert',
  xid = '1000',
): Row => ({
  id: BigInt(id),
  xid,
  entity,
  entity_id: entityId,
  op,
  version: BigInt(id),
});

const makeService = (
  opts: {
    rows?: Row[];
    xmin?: string;
    watermark?: { xid: string; row_id: bigint } | null;
    orders?: unknown[];
    tables?: unknown[];
    stock?: unknown[];
  } = {},
) => {
  const feedCalls: unknown[][] = [];
  const prisma = {
    $queryRaw: jest.fn((strings: string[], ...values: unknown[]) => {
      const sql = strings.join('?');
      if (sql.includes('change_log_watermark')) {
        return Promise.resolve(opts.watermark ? [opts.watermark] : []);
      }
      feedCalls.push(values);
      const limit = values[3] as number;
      const xmin = opts.xmin ?? '2000';
      const rows = (opts.rows ?? []).slice(0, limit);
      return Promise.resolve(
        rows.length ? rows.map((r) => ({ ...r, xmin })) : [{ id: null, xmin }],
      );
    }),
    order: { findMany: jest.fn().mockResolvedValue(opts.orders ?? []) },
    table: { findMany: jest.fn().mockResolvedValue(opts.tables ?? []) },
    catalogStockState: {
      findMany: jest.fn().mockResolvedValue(opts.stock ?? []),
    },
  };
  return {
    service: new ChangeFeedService(prisma as never),
    prisma,
    feedCalls,
  };
};

const START = encodeChangeCursor(500, 0);

describe('ChangeFeedService — cursor contract', () => {
  it.each([undefined, '', 'abc', 'eyJpZCI6MX0', `${CHANGE_CURSOR_ZERO}x`])(
    '400 CHANGES_CURSOR_INVALID for %p',
    async (since) => {
      const { service, prisma } = makeService();
      const err = await service
        .read('biz-1', 'staff', since)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as BadRequestException).getResponse()).toMatchObject({
        code: 'CHANGES_CURSOR_INVALID',
      });
      expect(prisma.order.findMany).not.toHaveBeenCalled();
    },
  );

  it('410 CHANGES_CURSOR_EXPIRED when the cursor is older than the pruned rows', async () => {
    const { service, feedCalls } = makeService({
      watermark: { xid: '900', row_id: 77n },
    });
    const err = await service
      .read('biz-1', 'staff', encodeChangeCursor(899, 1_000))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GoneException);
    expect((err as GoneException).getResponse()).toMatchObject({
      code: 'CHANGES_CURSOR_EXPIRED',
    });
    expect(feedCalls).toHaveLength(0);
  });

  it('410 when the retention sweep moves the watermark past the cursor during the read', async () => {
    const { service, prisma } = makeService({
      rows: [row(1, 'menu', 'm-1')],
    });
    const base = prisma.$queryRaw.getMockImplementation();
    if (!base) throw new Error('no mock');
    let watermarkReads = 0;
    prisma.$queryRaw.mockImplementation((strings: string[], ...values) => {
      if (strings.join('?').includes('change_log_watermark')) {
        watermarkReads++;
        // Before the read: nothing pruned. After it: pruned past `since`.
        return Promise.resolve(
          watermarkReads === 1 ? [] : [{ xid: '600', row_id: 1n }],
        );
      }
      return base(strings, ...values);
    });
    const err = await service
      .read('biz-1', 'staff', START)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GoneException);
    expect(watermarkReads).toBe(2);
  });

  it('a cursor at or after the watermark is served', async () => {
    const { service } = makeService({
      watermark: { xid: '900', row_id: 77n },
    });
    await expect(
      service.read('biz-1', 'staff', encodeChangeCursor(900, 77)),
    ).resolves.toMatchObject({ more: false });
  });

  it('reads one row past the page to know whether more are waiting', async () => {
    const rows = [1, 2, 3].map((i) => row(i, 'menu', `m-${i}`));
    const { service, feedCalls } = makeService({ rows });
    const res = await service.read('biz-1', 'staff', START, 2);
    expect(feedCalls[0]).toEqual(['biz-1', '500', '0', 3]);
    expect(res.more).toBe(true);
    expect(res.changes.map((c) => c.entityId)).toEqual(['m-1', 'm-2']);
    // The cursor stops at the last row returned, not at the head.
    expect(res.cursor).toBe(encodeChangeCursor('1000', 2));
  });

  it('a final page moves the cursor to the snapshot head', async () => {
    const { service } = makeService({
      rows: [row(5, 'menu', 'm-1')],
      xmin: '4242',
    });
    const res = await service.read('biz-1', 'staff', START);
    expect(res.more).toBe(false);
    expect(res.cursor).toBe(encodeChangeCursor('4242', 0));
  });

  it('an empty page keeps a cursor that is already ahead of the head', async () => {
    const ahead = encodeChangeCursor(9999, 3);
    const { service } = makeService({ xmin: '4242' });
    await expect(service.read('biz-1', 'staff', ahead)).resolves.toEqual({
      cursor: ahead,
      more: false,
      changes: [],
    });
  });

  it('caps the page at 500 rows', async () => {
    const { service, feedCalls } = makeService();
    await service.read('biz-1', 'staff', START, 10_000);
    expect(feedCalls[0][3]).toBe(501);
  });
});

describe('ChangeFeedService — tenant isolation', () => {
  it('scopes the log read and every inlined read by the authorised business', async () => {
    const { service, prisma, feedCalls } = makeService({
      rows: [
        row(1, 'order', 'o-1'),
        row(2, 'table', 't-1'),
        row(3, 'stock', 'dish-1:'),
      ],
    });
    await service.read('biz-1', 'staff', START);
    expect(feedCalls[0][0]).toBe('biz-1');
    expect(prisma.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { restaurantId: 'biz-1', id: { in: ['o-1'] } },
      }),
    );
    expect(prisma.table.findMany).toHaveBeenCalledWith({
      where: { restaurantId: 'biz-1', id: { in: ['t-1'] } },
    });
    expect(prisma.catalogStockState.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          restaurantId: 'biz-1',
          OR: [{ menuItemId: 'dish-1', optionId: '' }],
        },
      }),
    );
  });

  it('an id whose row is not in this business comes back as a delete with no data', async () => {
    // The scoped read finds nothing (the row belongs to someone else or is
    // gone): never fetch it unscoped, never leak it.
    const { service } = makeService({
      rows: [row(1, 'order', 'foreign-order'), row(2, 'table', 'foreign-t')],
    });
    const res = await service.read('biz-1', 'staff', START);
    expect(res.changes).toEqual([
      { entity: 'order', entityId: 'foreign-order', op: 'delete', version: 1 },
      { entity: 'table', entityId: 'foreign-t', op: 'delete', version: 2 },
    ]);
  });
});

describe('ChangeFeedService — inlined data', () => {
  const order = {
    id: 'o-1',
    restaurantId: 'biz-1',
    status: 'active',
    deletedAt: null,
    pricing: { total: 420 },
    customerInfo: { name: 'Asha', phone: '+919999999999' },
    deliveryAddress: { line1: '12 MG Road' },
    trackingToken: 'secret-track',
    idempotencyHash: 'h',
    qrDeviceHash: 'd',
    auditTrail: [{ details: { name: 'Asha' } }],
    payments: [{ gatewayPayload: {} }],
    customer: { id: 'c-1', name: 'Asha', phone: 'x' },
    staff: { id: 'u-1', name: 'Ravi' },
    table: { id: 't-1', tableNumber: '4', displayName: 'T4' },
  };

  it('orders go through toPersistedOrder: no contact data, tokens, payments or trail', async () => {
    const { service, prisma } = makeService({
      rows: [row(1, 'order', 'o-1')],
      orders: [order],
    });
    const res = await service.read('biz-1', 'staff', START);
    const data = res.changes[0].data ?? {};
    const json = JSON.stringify(data);
    for (const leak of [
      'customerInfo',
      'deliveryAddress',
      'trackingToken',
      'secret-track',
      'idempotencyHash',
      'qrDeviceHash',
      'auditTrail',
      'payments',
      '+919999999999',
      'Asha',
    ]) {
      expect(json).not.toContain(leak);
    }
    expect(data).toMatchObject({
      id: 'o-1',
      status: 'active',
      // The guest's own running bill: allowed for STAFF (staff money rule).
      pricing: { total: 420 },
      customer: { id: 'c-1' },
      staff: { id: 'u-1', name: 'Ravi' },
      table: { id: 't-1', tableNumber: '4', displayName: 'T4' },
    });
    // The staff member's email is never selected, and the table only by the
    // order allow-list (no QR token or session PIN).
    const include = (
      prisma.order.findMany.mock.calls[0] as [
        { include: { staff: unknown; table: { select: unknown } } },
      ]
    )[0].include;
    expect(include.staff).toEqual({ select: { id: true, name: true } });
    expect(include.table.select).toEqual({
      id: true,
      tableNumber: true,
      displayName: true,
      capacity: true,
      status: true,
    });
  });

  it('a soft-deleted order is a delete', async () => {
    const { service } = makeService({
      rows: [row(1, 'order', 'o-1')],
      orders: [{ ...order, deletedAt: new Date() }],
    });
    const res = await service.read('biz-1', 'staff', START);
    expect(res.changes[0]).toEqual({
      entity: 'order',
      entityId: 'o-1',
      op: 'delete',
      version: 1,
    });
  });

  it('tables drop the QR secret, the session PIN and guest bookings, even for a manager', async () => {
    const table = {
      id: 't-1',
      restaurantId: 'biz-1',
      tableNumber: '4',
      status: 'occupied',
      qrToken: 'qr-secret',
      qrCode: 'https://x/qr?t=qr-secret',
      currentSession: {
        orderId: 'o-1',
        currentTotal: 420,
        qrPin: '4321',
        qrPinDevices: ['hmac'],
      },
      reservations: [{ customerName: 'Asha', phone: '+91' }],
      maintenanceLog: [{ note: 'x' }],
      settings: { notes: 'VIP Mr Rao', isReservable: true },
    };
    const { service } = makeService({
      rows: [row(1, 'table', 't-1')],
      tables: [table],
    });
    const res = await service.read('biz-1', 'manager', START);
    const json = JSON.stringify(res.changes[0].data);
    for (const leak of ['qr-secret', '4321', 'hmac', 'Asha', 'VIP', 'note']) {
      expect(json).not.toContain(leak);
    }
    expect(res.changes[0].data).toMatchObject({
      id: 't-1',
      status: 'occupied',
      currentSession: { orderId: 'o-1', currentTotal: 420 },
      settings: { isReservable: true },
    });
  });

  it('stock states carry the stock-states shape', async () => {
    const { service } = makeService({
      rows: [row(1, 'stock', 'dish-1:opt-2')],
      stock: [
        {
          menuItemId: 'dish-1',
          optionId: 'opt-2',
          state: 'low',
          portions: { toString: () => '3' },
        },
      ],
    });
    const res = await service.read('biz-1', 'staff', START);
    expect(res.changes[0].data).toEqual({
      menuItemId: 'dish-1',
      optionId: 'opt-2',
      state: 'low',
      portions: 3,
    });
  });

  it('menu, floor, settings and member changes carry a version only', async () => {
    const { service, prisma } = makeService({
      rows: [
        row(1, 'menu', 'm-1'),
        row(2, 'floor', 'a-1'),
        row(3, 'settings', 'tax'),
        row(4, 'member', 'u-9'),
      ],
    });
    const res = await service.read('biz-1', 'staff', START);
    expect(res.changes.every((c) => c.data === undefined)).toBe(true);
    expect(prisma.order.findMany).not.toHaveBeenCalled();
    expect(prisma.table.findMany).not.toHaveBeenCalled();
  });
});

describe('coalesce', () => {
  it('keeps the newest row per entity, in commit order', () => {
    const rows = [
      row(1, 'order', 'a'),
      row(2, 'order', 'b'),
      row(3, 'order', 'a', 'upsert'),
      row(4, 'table', 'a'),
      row(5, 'order', 'b', 'delete'),
    ].map((r) => ({
      id: r.id,
      xid: r.xid,
      entity: r.entity as never,
      entityId: r.entity_id,
      op: r.op as never,
      version: r.version,
    }));
    expect(
      coalesce(rows).map((r) => [r.entity, r.entityId, r.op, Number(r.id)]),
    ).toEqual([
      ['order', 'a', 'upsert', 3],
      ['table', 'a', 'upsert', 4],
      ['order', 'b', 'delete', 5],
    ]);
  });
});
