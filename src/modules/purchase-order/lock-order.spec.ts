// Lock-order tests (review 6): inventory rows are locked in id order so two
// transactions touching the same items can't deadlock.
jest.mock('src/lib/common', () => ({
  AuditLogService: class AuditLogService {},
}));
jest.mock('src/lib/common/utils/number-generator.util', () => ({
  generatePurchaseOrderNumber: () => 'PO-1',
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('uuid', () => ({ v4: () => 'test-uuid' }));

import { PurchaseOrderService } from './purchase-order.service';
import { InventoryService } from 'src/modules/inventory/inventory.service';

describe('inventory lock order', () => {
  it('deductForOrder locks ingredients in id order whatever the recipe order', async () => {
    const service = new InventoryService({} as never, {} as never);
    const seen: string[] = [];
    jest
      .spyOn(service, 'processStockTransaction')
      .mockImplementation(async (_r: string, id: string) => {
        seen.push(id);
        return {} as never;
      });

    await service.deductForOrder(
      'r-1',
      'o-1',
      'ORD-1',
      [
        { inventoryItemId: 'inv-c', quantity: 1, unit: 'pc' },
        { inventoryItemId: 'inv-a', quantity: 1, unit: 'pc' },
        { inventoryItemId: 'inv-b', quantity: 1, unit: 'pc' },
        { inventoryItemId: 'inv-a', quantity: 2, unit: 'pc' },
      ],
      'u-1',
      'System',
      {} as never,
    );

    expect(seen).toEqual(['inv-a', 'inv-b', 'inv-c']);
  });

  it('purchase-order receive locks inventory rows in id order', async () => {
    const locked: string[] = [];
    const po = {
      id: 'po-1',
      orderNumber: 'PO-1',
      status: 'sent',
      items: [
        {
          id: 'poi-1',
          inventoryItemId: 'inv-z',
          quantity: 10,
          receivedQuantity: 0,
        },
        {
          id: 'poi-2',
          inventoryItemId: 'inv-a',
          quantity: 10,
          receivedQuantity: 0,
        },
        {
          id: 'poi-3',
          inventoryItemId: 'inv-m',
          quantity: 10,
          receivedQuantity: 0,
        },
      ],
    };
    const tx = {
      purchaseOrderItem: {
        update: jest.fn(),
        findMany: jest.fn().mockResolvedValue(po.items),
      },
      $queryRawUnsafe: jest.fn(async (sql: string, id: string) => {
        expect(sql).toContain('FOR UPDATE');
        locked.push(id);
        return [{ id }];
      }),
      inventoryItem: {
        findFirst: jest.fn(async ({ where }: any) => ({
          id: where.id,
          currentStock: 0,
          costPerUnit: 1,
          minimumStock: 0,
        })),
        update: jest.fn(),
      },
      stockTransaction: { create: jest.fn() },
      purchaseOrder: { update: jest.fn().mockResolvedValue(po) },
    };
    const prisma = {
      purchaseOrder: { findFirst: jest.fn().mockResolvedValue(po) },
      $transaction: (cb: (t: typeof tx) => unknown) => cb(tx),
    };
    const service = new PurchaseOrderService(
      prisma as never,
      { create: jest.fn() } as never,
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
      } as never,
      'u-1',
      'User',
    );

    expect(locked).toEqual(['inv-a', 'inv-m', 'inv-z']);
  });
});
