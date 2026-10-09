// Lock-order tests (review 6, V-03): inventory rows are updated in id order
// so two transactions touching the same items can't deadlock.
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
import { postMovements } from 'src/modules/inventory/stock-ledger';
import { PurchaseOrderService } from './purchase-order.service';
import { createFakeStockDb } from '../../../test/helpers/fake-stock-db';

describe('inventory lock order', () => {
  it('the ledger updates rows in inventory-id order whatever the input order', async () => {
    const db = createFakeStockDb({
      items: ['inv-c', 'inv-a', 'inv-b'].map((id) => ({
        id,
        restaurantId: 'r-1',
        stockBase: '10',
      })),
    });
    await postMovements(
      db.client,
      'r-1',
      ['inv-c', 'inv-a', 'inv-b', 'inv-a'].map((id) => ({
        inventoryItemId: id,
        kind: 'sale' as const,
        qtyBase: new Prisma.Decimal(-1),
        sourceType: 'order_line' as const,
        performedBy: 'System',
      })),
    );
    expect(db.updateOrder).toEqual(['inv-a', 'inv-a', 'inv-b', 'inv-c']);
    expect(db.stockOf('inv-a')).toBe('8.000');
  });

  it('purchase-order receive updates inventory rows in id order', async () => {
    const db = createFakeStockDb({
      items: ['inv-z', 'inv-a', 'inv-m'].map((id) => ({
        id,
        restaurantId: 'r-1',
        stockBase: '0',
        displayUnit: 'piece',
        baseUnit: 'pc',
      })),
      restaurants: [{ id: 'r-1', enabledFeatures: ['inventory'] }],
    });
    const po = {
      id: 'po-1',
      restaurantId: 'r-1',
      orderNumber: 'PO-1',
      status: 'sent',
      items: [
        {
          id: 'poi-1',
          inventoryItemId: 'inv-z',
          quantity: new Prisma.Decimal(10),
          receivedQuantity: new Prisma.Decimal(0),
          unitPrice: new Prisma.Decimal(5),
          factorBase: new Prisma.Decimal(1),
        },
        {
          id: 'poi-2',
          inventoryItemId: 'inv-a',
          quantity: new Prisma.Decimal(10),
          receivedQuantity: new Prisma.Decimal(0),
          unitPrice: new Prisma.Decimal(5),
          factorBase: new Prisma.Decimal(1),
        },
        {
          id: 'poi-3',
          inventoryItemId: 'inv-m',
          quantity: new Prisma.Decimal(10),
          receivedQuantity: new Prisma.Decimal(0),
          unitPrice: new Prisma.Decimal(5),
          factorBase: new Prisma.Decimal(1),
        },
      ],
    };
    const c = db.client;
    c.purchaseOrder = {
      findFirst: jest.fn().mockResolvedValue(po),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    };
    c.purchaseOrderItem = {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findMany: jest.fn().mockResolvedValue(
        po.items.map((i) => ({
          quantity: i.quantity,
          receivedQuantity: new Prisma.Decimal(1),
        })),
      ),
    };
    c.recipeLine.findMany = jest.fn().mockResolvedValue([]);
    c.purchaseReceipt = { findFirst: jest.fn(), create: jest.fn() };
    const service = new PurchaseOrderService(
      c,
      { create: jest.fn() } as never,
      { recompute: jest.fn().mockResolvedValue([]) } as never,
      { emit: jest.fn() } as never,
    );

    await service.receiveItems(
      'r-1',
      'po-1',
      {
        items: [
          { purchaseOrderItemId: 'poi-1', receivedQuantity: 1 },
          { purchaseOrderItemId: 'poi-2', receivedQuantity: 1 },
          { purchaseOrderItemId: 'poi-3', receivedQuantity: 1 },
        ],
      },
      'u-1',
      'User',
    );

    expect(db.updateOrder).toEqual(['inv-a', 'inv-m', 'inv-z']);
  });
});
