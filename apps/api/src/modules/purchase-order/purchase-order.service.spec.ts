// BE-INV-01 (receive over-credit, CAT-08) and BE-INV-02 (cross-tenant ids,
// CAT-07) on the purchase-order money path.
jest.mock('src/lib/common', () => ({
  AuditLogService: class AuditLogService {},
}));
jest.mock('src/lib/common/utils/number-generator.util', () => ({
  generatePurchaseOrderNumber: () => 'PO-1',
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { Prisma } from '@prisma/client';
import { PurchaseOrderService } from './purchase-order.service';
import { createFakeStockDb } from '../../../test/helpers/fake-stock-db';

const D = (v: number | string) => new Prisma.Decimal(v);

function setup(line: { quantity?: number; received?: number } = {}) {
  const db = createFakeStockDb({
    items: [
      {
        id: 'paneer',
        restaurantId: 'r-A',
        stockBase: '0',
        avgCostBase: '0',
        displayUnit: 'kg',
        baseUnit: 'g',
      },
      {
        id: 'foreign',
        restaurantId: 'r-B',
        stockBase: '9000',
        avgCostBase: '0.5',
      },
    ],
    restaurants: [{ id: 'r-A', enabledFeatures: ['inventory'] }],
  });
  const poItem = {
    id: 'poi-1',
    restaurantId: 'r-A',
    inventoryItemId: 'paneer',
    quantity: D(line.quantity ?? 10),
    receivedQuantity: D(line.received ?? 0),
    unitPrice: D(380),
    unit: 'kg',
    factorBase: D(1000),
  };
  const po = {
    id: 'po-1',
    restaurantId: 'r-A',
    orderNumber: 'PO-1',
    status: 'sent',
    items: [poItem],
  };
  const c = db.client;
  const receipts: any[] = [];
  c.purchaseReceipt = {
    findFirst: jest.fn(
      async ({ where }: any) =>
        receipts.find(
          (r) =>
            r.restaurantId === where.restaurantId &&
            r.idempotencyKey === where.idempotencyKey,
        ) ?? null,
    ),
    create: jest.fn(async ({ data }: any) => {
      receipts.push(data);
      return data;
    }),
  };
  c.purchaseOrder = {
    findFirst: jest.fn(async ({ include }: any) =>
      include?.items?.include
        ? {
            ...po,
            items: [
              { ...poItem, inventoryItem: { id: 'paneer', name: 'Paneer' } },
            ],
          }
        : { ...po, items: [{ ...poItem }] },
    ),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const ok = where.status.in.includes(po.status);
      if (ok) po.status = data.status;
      return { count: ok ? 1 : 0 };
    }),
    create: jest.fn(async ({ data }: any) => ({ id: 'po-new', ...data })),
  };
  c.purchaseOrderItem = {
    updateMany: jest.fn(async ({ data }: any) => {
      poItem.receivedQuantity = poItem.receivedQuantity.add(
        D(data.receivedQuantity.increment),
      );
      return { count: 1 };
    }),
    findMany: jest.fn(async () => [
      { quantity: poItem.quantity, receivedQuantity: poItem.receivedQuantity },
    ]),
  };
  const service = new PurchaseOrderService(
    c,
    { create: jest.fn() } as never,
    { recompute: jest.fn().mockResolvedValue([]) } as never,
    { emit: jest.fn() } as never,
  );
  return { db, service, po, poItem, c, receipts };
}

describe('PurchaseOrderService.receiveItems (BE-INV-01)', () => {
  it('9.85 kg against 10 kg: stock +9850 g at ₹0.38/g, line incremented, status partial', async () => {
    const t = setup();
    await t.service.receiveItems(
      'r-A',
      'po-1',
      { items: [{ purchaseOrderItemId: 'poi-1', receivedQuantity: 9.85 }] },
      'u-1',
      'Asha',
    );
    expect(t.db.stockOf('paneer')).toBe('9850.000');
    expect(t.db.avgOf('paneer')).toBe('0.380000');
    expect(t.db.ledger[0]).toMatchObject({
      kind: 'receive',
      qtyBase: '9850.000',
      value: '3743.00',
      sourceType: 'po_receipt_line',
    });
    expect(t.poItem.receivedQuantity.toFixed(3)).toBe('9.850');
    expect(t.po.status).toBe('partially_received');
  });

  it('the cap is checked on the locked line, and the quantity is incremented, never set', async () => {
    const t = setup({ received: 6 });
    await expect(
      t.service.receiveItems(
        'r-A',
        'po-1',
        { items: [{ purchaseOrderItemId: 'poi-1', receivedQuantity: 5 }] },
        'u-1',
        'Asha',
      ),
    ).rejects.toThrow(/exceeds ordered quantity/);
    expect(t.db.ledger).toHaveLength(0);
    await t.service.receiveItems(
      'r-A',
      'po-1',
      { items: [{ purchaseOrderItemId: 'poi-1', receivedQuantity: 4 }] },
      'u-1',
      'Asha',
    );
    expect(t.poItem.receivedQuantity.toFixed(0)).toBe('10');
    expect(t.po.status).toBe('received');
  });

  it('a second receive of a received PO is refused (status re-checked under the lock)', async () => {
    const t = setup();
    await t.service.receiveItems(
      'r-A',
      'po-1',
      { items: [{ purchaseOrderItemId: 'poi-1', receivedQuantity: 10 }] },
      'u-1',
      'Asha',
    );
    await expect(
      t.service.receiveItems(
        'r-A',
        'po-1',
        { items: [{ purchaseOrderItemId: 'poi-1', receivedQuantity: 10 }] },
        'u-1',
        'Asha',
      ),
    ).rejects.toThrow(/status "received"/);
    expect(t.db.stockOf('paneer')).toBe('10000.000');
  });

  it('the same line twice in one body is a 422 RECEIVE_DUPLICATE_LINE', async () => {
    const t = setup();
    await expect(
      t.service.receiveItems(
        'r-A',
        'po-1',
        {
          items: [
            { purchaseOrderItemId: 'poi-1', receivedQuantity: 5 },
            { purchaseOrderItemId: 'poi-1', receivedQuantity: 5 },
          ],
        },
        'u-1',
        'Asha',
      ),
    ).rejects.toMatchObject({ response: { code: 'RECEIVE_DUPLICATE_LINE' } });
    expect(t.db.ledger).toHaveLength(0);
  });

  it('a retry with the same idempotency key receives nothing twice', async () => {
    const t = setup();
    const body = {
      items: [{ purchaseOrderItemId: 'poi-1', receivedQuantity: 4 }],
      idempotencyKey: 'rcv-1',
    };
    await t.service.receiveItems('r-A', 'po-1', body, 'u-1', 'Asha');
    await t.service.receiveItems('r-A', 'po-1', body, 'u-1', 'Asha');
    expect(t.db.stockOf('paneer')).toBe('4000.000');
    expect(t.db.ledger).toHaveLength(1);
  });

  it('the same key with another body is a 409 IDEMPOTENCY_KEY_REUSED', async () => {
    const t = setup();
    await t.service.receiveItems(
      'r-A',
      'po-1',
      {
        items: [{ purchaseOrderItemId: 'poi-1', receivedQuantity: 4 }],
        idempotencyKey: 'rcv-1',
      },
      'u-1',
      'Asha',
    );
    await expect(
      t.service.receiveItems(
        'r-A',
        'po-1',
        {
          items: [{ purchaseOrderItemId: 'poi-1', receivedQuantity: 5 }],
          idempotencyKey: 'rcv-1',
        },
        'u-1',
        'Asha',
      ),
    ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
    expect(t.db.stockOf('paneer')).toBe('4000.000');
  });

  it('a retry of an untracked line still receives once (the receipt row is the key)', async () => {
    const t = setup();
    t.c.inventoryItem.findMany = jest
      .fn()
      .mockResolvedValue([{ id: 'paneer', trackStock: false }]);
    const body = {
      items: [{ purchaseOrderItemId: 'poi-1', receivedQuantity: 4 }],
      idempotencyKey: 'rcv-2',
    };
    await t.service.receiveItems('r-A', 'po-1', body, 'u-1', 'Asha');
    await t.service.receiveItems('r-A', 'po-1', body, 'u-1', 'Asha');
    expect(t.poItem.receivedQuantity.toFixed(0)).toBe('4');
    expect(t.db.ledger).toHaveLength(0);
  });

  it('converts with the unit fixed on the line, not the item’s current display unit', async () => {
    const t = setup();
    // The item now displays in g; the line was raised in kg.
    t.c.inventoryItem.findMany = jest
      .fn()
      .mockResolvedValue([
        { id: 'paneer', trackStock: true, displayUnit: 'g' },
      ]);
    await t.service.receiveItems(
      'r-A',
      'po-1',
      { items: [{ purchaseOrderItemId: 'poi-1', receivedQuantity: 5 }] },
      'u-1',
      'Asha',
    );
    expect(t.db.stockOf('paneer')).toBe('5000.000');
    expect(t.db.avgOf('paneer')).toBe('0.380000');
  });

  it('a status write that lost the race is a 409 PO_STATUS_CHANGED', async () => {
    const t = setup();
    t.c.purchaseOrder.updateMany = jest.fn().mockResolvedValue({ count: 0 });
    await expect(
      t.service.receiveItems(
        'r-A',
        'po-1',
        { items: [{ purchaseOrderItemId: 'poi-1', receivedQuantity: 1 }] },
        'u-1',
        'Asha',
      ),
    ).rejects.toMatchObject({ response: { code: 'PO_STATUS_CHANGED' } });
  });
});

describe('PurchaseOrderService.create (BE-INV-02)', () => {
  it("another tenant's inventory id is a 422 INVENTORY_ITEM_INVALID; nothing written", async () => {
    const t = setup();
    await expect(
      t.service.create(
        'r-A',
        {
          supplierId: 's-1',
          orderDate: '2026-10-09',
          items: [
            { inventoryItemId: 'paneer', quantity: 1, unitPrice: 380 },
            { inventoryItemId: 'foreign', quantity: 1, unitPrice: 1 },
          ],
        },
        'u-1',
      ),
    ).rejects.toMatchObject({
      response: { code: 'INVENTORY_ITEM_INVALID', details: { index: 1 } },
    });
    expect(t.c.purchaseOrder.create).not.toHaveBeenCalled();
  });

  it('lines carry the tenant and a Decimal total; the response never embeds the whole item row', async () => {
    const t = setup();
    await t.service.create(
      'r-A',
      {
        supplierId: 's-1',
        orderDate: '2026-10-09',
        items: [{ inventoryItemId: 'paneer', quantity: 0.1, unitPrice: 0.2 }],
      },
      'u-1',
    );
    const arg = t.c.purchaseOrder.create.mock.calls[0][0];
    expect(arg.data.totalAmount).toBe('0.02');
    expect(arg.data.items.create[0]).toMatchObject({
      restaurantId: 'r-A',
      inventoryItemId: 'paneer',
    });
    expect(arg.include.items.include.inventoryItem.select).not.toHaveProperty(
      'avgCostBase',
    );
  });
});
