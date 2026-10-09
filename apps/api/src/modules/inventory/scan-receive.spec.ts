// Barcode receive without a PO (BE-INV-24): one transaction, idempotency,
// STAFF need a note and are sent to an open PO, no ACCOUNTANT writes.
jest.mock('src/lib/common', () => ({
  AuditLogService: class AuditLogService {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { InventoryService } from './inventory.service';
import { createFakeStockDb } from '../../../test/helpers/fake-stock-db';

const STAFF = { userId: 'u-s', name: 'Sam', role: 'staff' };
const MANAGER = { userId: 'u-m', name: 'Asha', role: 'manager' };
const ACCOUNTANT = { userId: 'u-a', name: 'Ana', role: 'accountant' };

const BARCODES: Record<string, string> = {
  '8901': 'water',
  '8902': 'chips',
  '8903': 'napkin',
};

function setup(openPoLines: Array<Record<string, any>> = []) {
  const db = createFakeStockDb({
    items: [
      {
        id: 'water',
        restaurantId: 'r-1',
        kind: 'retail',
        baseUnit: 'pc',
        displayUnit: 'piece',
        stockBase: '10',
        avgCostBase: '12',
      },
      {
        id: 'chips',
        restaurantId: 'r-1',
        kind: 'retail',
        baseUnit: 'pc',
        displayUnit: 'dozen',
        stockBase: '0',
      },
      {
        id: 'napkin',
        restaurantId: 'r-1',
        kind: 'supply',
        baseUnit: 'pc',
        displayUnit: 'piece',
        stockBase: '0',
        trackStock: false,
      },
    ],
    restaurants: [{ id: 'r-1', enabledFeatures: ['inventory'] }],
  });
  const c = db.client;
  // The fake has no barcode column: map the scanned codes onto its rows.
  const findMany = c.inventoryItem.findMany;
  c.inventoryItem.findMany = jest.fn(async (args: any) => {
    const codes: string[] | undefined = args.where?.barcode?.in;
    if (!codes) return findMany(args);
    const { barcode: _b, ...where } = args.where;
    const ids = codes.map((b) => BARCODES[b]).filter(Boolean);
    const rows = await findMany({
      ...args,
      where: { ...where, id: { in: ids } },
    });
    return rows.map((r: any) => ({
      ...r,
      barcode: Object.keys(BARCODES).find((k) => BARCODES[k] === r.id),
    }));
  });
  c.stockTransaction.count = jest.fn(
    async ({ where }: any) =>
      db.ledger.filter(
        (r) =>
          r.restaurantId === where.restaurantId &&
          where.idempotencyKey.in.includes(r.idempotencyKey),
      ).length,
  );
  c.purchaseOrderItem = {
    findFirst: jest.fn(async ({ where }: any) => {
      const hit = openPoLines.find(
        (l) =>
          l.restaurantId === where.restaurantId &&
          where.inventoryItemId.in.includes(l.inventoryItemId) &&
          l.closedAt == null &&
          where.purchaseOrder.status.in.includes(l.status),
      );
      return hit
        ? {
            inventoryItemId: hit.inventoryItemId,
            purchaseOrderId: hit.purchaseOrderId,
            purchaseOrder: { orderNumber: hit.orderNumber },
          }
        : null;
    }),
  };
  const availability = { recompute: jest.fn().mockResolvedValue([]) };
  const service = new InventoryService(
    c,
    {} as never,
    availability as never,
    { emit: jest.fn() } as never,
  );
  return { db, c, service };
}

describe('InventoryService.scanReceive (BE-INV-24)', () => {
  it('posts every scan in one transaction; the same barcode twice is one add', async () => {
    const t = setup();
    const r = await t.service.scanReceive(
      'r-1',
      {
        items: [
          { barcode: '8901', quantity: 6 },
          { barcode: '8902', quantity: 1 },
          { barcode: '8901', quantity: 6 },
        ],
      },
      MANAGER,
    );
    expect(r).toEqual({ received: 2, errors: [] });
    expect(t.c.$transaction).toHaveBeenCalledTimes(1);
    expect(t.db.stockOf('water')).toBe('22.000');
    // 1 dozen = 12 pc.
    expect(t.db.stockOf('chips')).toBe('12.000');
    const adds = t.db.ledger.filter((l) => l.inventoryItemId === 'water');
    expect(adds).toHaveLength(1);
    expect(adds[0]).toMatchObject({
      kind: 'add',
      qtyBase: '12.000',
      sourceType: 'manual',
      reason: 'Barcode scan',
      performedById: 'u-m',
    });
  });

  it('reports unknown barcodes and untracked items and skips them', async () => {
    const t = setup();
    const r = await t.service.scanReceive(
      'r-1',
      {
        items: [
          { barcode: '0000', quantity: 1 },
          { barcode: '8903', quantity: 5 },
          { barcode: '8901', quantity: 1 },
        ],
      },
      MANAGER,
    );
    expect(r.received).toBe(1);
    expect(r.errors).toEqual([
      'No item found for barcode: 0000',
      "napkin doesn't track stock (barcode 8903)",
    ]);
    expect(t.db.stockOf('napkin')).toBe('0.000');
    expect(t.db.ledger).toHaveLength(1);
  });

  it('nothing known: no transaction at all', async () => {
    const t = setup();
    const r = await t.service.scanReceive(
      'r-1',
      { items: [{ barcode: '0000', quantity: 1 }] },
      MANAGER,
    );
    expect(r).toEqual({
      received: 0,
      errors: ['No item found for barcode: 0000'],
    });
    expect(t.c.$transaction).not.toHaveBeenCalled();
  });

  it('STAFF without a note → 422 REASON_REQUIRED; nothing posted', async () => {
    const t = setup();
    await expect(
      t.service.scanReceive(
        'r-1',
        { items: [{ barcode: '8901', quantity: 1 }], note: '  ' },
        STAFF,
      ),
    ).rejects.toMatchObject({
      status: 422,
      response: { code: 'REASON_REQUIRED', details: { field: 'note' } },
    });
    expect(t.db.ledger).toHaveLength(0);
  });

  it('STAFF with a note posts, and the note is the reason', async () => {
    const t = setup();
    await t.service.scanReceive(
      'r-1',
      {
        items: [{ barcode: '8901', quantity: 2 }],
        note: 'Bought at the market',
      },
      STAFF,
    );
    expect(t.db.ledger[0]).toMatchObject({ reason: 'Bought at the market' });
    expect(t.db.stockOf('water')).toBe('12.000');
  });

  it('STAFF scanning an item on an open PO line → 409 RECEIVE_USE_PO', async () => {
    const t = setup([
      {
        restaurantId: 'r-1',
        inventoryItemId: 'water',
        purchaseOrderId: 'po-7',
        orderNumber: 'PO-0007',
        status: 'partially_received',
        closedAt: null,
      },
    ]);
    await expect(
      t.service.scanReceive(
        'r-1',
        { items: [{ barcode: '8901', quantity: 2 }], note: 'Van' },
        STAFF,
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'RECEIVE_USE_PO',
        details: { purchaseOrderId: 'po-7', orderNumber: 'PO-0007' },
      },
    });
    expect(t.db.ledger).toHaveLength(0);
    const where = t.c.purchaseOrderItem.findFirst.mock.calls[0][0].where;
    expect(where).toMatchObject({
      restaurantId: 'r-1',
      closedAt: null,
      purchaseOrder: {
        restaurantId: 'r-1',
        status: { in: ['sent', 'partially_received'] },
      },
    });
  });

  it('a closed or draft PO line doesn’t redirect STAFF', async () => {
    const t = setup([
      {
        restaurantId: 'r-1',
        inventoryItemId: 'water',
        purchaseOrderId: 'po-1',
        orderNumber: 'PO-0001',
        status: 'sent',
        closedAt: new Date(),
      },
      {
        restaurantId: 'r-1',
        inventoryItemId: 'water',
        purchaseOrderId: 'po-2',
        orderNumber: 'PO-0002',
        status: 'draft',
        closedAt: null,
      },
    ]);
    const r = await t.service.scanReceive(
      'r-1',
      { items: [{ barcode: '8901', quantity: 1 }], note: 'Van' },
      STAFF,
    );
    expect(r.received).toBe(1);
  });

  it('a manager is never redirected to the PO and needs no note', async () => {
    const t = setup([
      {
        restaurantId: 'r-1',
        inventoryItemId: 'water',
        purchaseOrderId: 'po-7',
        orderNumber: 'PO-0007',
        status: 'sent',
        closedAt: null,
      },
    ]);
    const r = await t.service.scanReceive(
      'r-1',
      { items: [{ barcode: '8901', quantity: 1 }] },
      MANAGER,
    );
    expect(r.received).toBe(1);
    expect(t.c.purchaseOrderItem.findFirst).not.toHaveBeenCalled();
  });

  it('ACCOUNTANT → 403 STOCK_ACTION_NOT_ALLOWED', async () => {
    const t = setup();
    await expect(
      t.service.scanReceive(
        'r-1',
        { items: [{ barcode: '8901', quantity: 1 }] },
        ACCOUNTANT,
      ),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'STOCK_ACTION_NOT_ALLOWED' },
    });
  });

  it('a retry with the same key posts nothing twice; keys are scan:<key>:<item>', async () => {
    const t = setup();
    const body = {
      items: [
        { barcode: '8901', quantity: 1 },
        { barcode: '8902', quantity: 1 },
      ],
      idempotencyKey: 'scan-1',
    };
    await t.service.scanReceive('r-1', body, MANAGER);
    expect(t.db.ledger.map((l) => l.idempotencyKey).sort()).toEqual([
      'scan:scan-1:chips',
      'scan:scan-1:water',
    ]);
    const again = await t.service.scanReceive('r-1', body, MANAGER);
    // A replay reports what the first send received.
    expect(again).toMatchObject({ received: 2, idempotentReplay: true });
    expect(t.db.stockOf('water')).toBe('11.000');
    expect(t.db.ledger).toHaveLength(2);
    expect(t.c.$transaction).toHaveBeenCalledTimes(1);
  });

  it('two sends of one key at once: the unique-index loser replays the winner', async () => {
    const t = setup();
    const body = {
      items: [{ barcode: '8901', quantity: 1 }],
      idempotencyKey: 'k',
    };
    const real = t.c.$transaction;
    // The winner commits its rows; this send then hits the unique index.
    t.c.$transaction = jest.fn(async (fn: any) => {
      await real(fn);
      const { Prisma } = await import('@prisma/client');
      throw new Prisma.PrismaClientKnownRequestError('unique', {
        code: 'P2002',
        clientVersion: 'test',
      });
    });
    const r = await t.service.scanReceive('r-1', body, MANAGER);
    expect(r).toMatchObject({ received: 1, idempotentReplay: true });
    expect(t.db.ledger).toHaveLength(1);
  });

  it('the same key with a different quantity is a 409 IDEMPOTENCY_KEY_REUSED', async () => {
    const t = setup();
    await t.service.scanReceive(
      'r-1',
      { items: [{ barcode: '8901', quantity: 1 }], idempotencyKey: 'k2' },
      MANAGER,
    );
    await expect(
      t.service.scanReceive(
        'r-1',
        { items: [{ barcode: '8901', quantity: 5 }], idempotencyKey: 'k2' },
        MANAGER,
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'IDEMPOTENCY_KEY_REUSED' },
    });
    expect(t.db.ledger).toHaveLength(1);
  });

  it('the same key with an added barcode is a 409, not a silent replay', async () => {
    const t = setup();
    await t.service.scanReceive(
      'r-1',
      { items: [{ barcode: '8901', quantity: 1 }], idempotencyKey: 'k3' },
      MANAGER,
    );
    await expect(
      t.service.scanReceive(
        'r-1',
        {
          items: [
            { barcode: '8901', quantity: 1 },
            { barcode: '8902', quantity: 1 },
          ],
          idempotencyKey: 'k3',
        },
        MANAGER,
      ),
    ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
    expect(t.db.ledger).toHaveLength(1);
  });
});
