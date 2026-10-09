// Lock-order tests (review 6, V-03): inventory rows are updated in id order
// so two transactions touching the same items can't deadlock.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { Prisma } from '@prisma/client';
import { postMovements } from 'src/modules/inventory/stock-ledger';
import { PurchaseOrderService } from './purchase-order.service';
import { SupplierService } from './supplier.service';
import { createFakeStockDb } from '../../../test/helpers/fake-stock-db';
import { createFakePoDb } from '../../../test/helpers/fake-po-db';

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
    const db = createFakePoDb({
      items: ['inv-z', 'inv-a', 'inv-m'].map((id) => ({
        id,
        restaurantId: 'r-1',
        stockBase: '0',
        displayUnit: 'piece',
        baseUnit: 'pc',
      })),
      restaurants: [{ id: 'r-1', enabledFeatures: ['inventory'] }],
      suppliers: [{ id: 's-1', restaurantId: 'r-1', name: 'Supplier' }],
      pos: [
        {
          id: 'po-1',
          restaurantId: 'r-1',
          status: 'sent',
          supplierId: 's-1',
          lines: ['inv-z', 'inv-a', 'inv-m'].map((id, n) => ({
            id: `poi-${n + 1}`,
            inventoryItemId: id,
            quantity: '10',
            unitPrice: '5',
            unit: 'piece',
            factorBase: '1',
          })),
        },
      ],
    });
    const service = new PurchaseOrderService(
      db.client,
      { recompute: jest.fn().mockResolvedValue([]) } as never,
      { emit: jest.fn() } as never,
      new SupplierService(db.client),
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
      { userId: 'u-1', name: 'User', role: 'manager' },
    );

    expect(db.updateOrder).toEqual(['inv-a', 'inv-m', 'inv-z']);
  });
});
