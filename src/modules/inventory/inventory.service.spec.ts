// Importing InventoryService pulls in the lib/common barrel, which transitively
// loads guards and the ESM-only better-auth dep. Stub it so the unit under test
// loads in isolation (it only needs AuditLogService from there).
jest.mock('src/lib/common', () => ({
  AuditLogService: class AuditLogService {},
}));
// uuid ships as ESM; stub it so ts-jest doesn't choke on the import.
jest.mock('uuid', () => ({ v4: () => 'test-uuid' }));

import { BadRequestException } from '@nestjs/common';
import { InventoryService } from './inventory.service';

/**
 * Money-path regression tests. Focus: the atomic order-deduction behaviour
 * added in the "close money-path correctness races" fix (Bug 5):
 *  - deductForOrder joins the caller's transaction and propagates errors there
 *    (so a failed deduction rolls back the order) but swallows them when run
 *    standalone.
 *  - auto-deduction uses allowNegative so an oversell is recorded rather than
 *    blocking order completion; standalone stock ops keep the negative guard.
 */

const makeService = () => {
  const prisma = { $transaction: jest.fn() };
  const auditLogService = { create: jest.fn() };
  const service = new InventoryService(prisma as any, auditLogService as any);
  return { service, prisma, auditLogService };
};

describe('InventoryService.deductForOrder (Bug 5)', () => {
  it('aggregates duplicate line items and forwards the caller tx + allowNegative', async () => {
    const { service } = makeService();
    const spy = jest
      .spyOn(service, 'processStockTransaction')
      .mockResolvedValue({} as any);
    const tx = { marker: 'outer-tx' };

    await service.deductForOrder(
      'r-1',
      'o-1',
      'ORD-1',
      [
        { inventoryItemId: 'inv-1', quantity: 2, unit: 'kg' },
        { inventoryItemId: 'inv-1', quantity: 3, unit: 'kg' },
        { inventoryItemId: 'inv-2', quantity: 1, unit: 'pcs' },
      ],
      'u-1',
      'System',
      tx as any,
    );

    // inv-1's two lines (2 + 3) collapse into a single deduction of 5.
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenCalledWith(
      'r-1',
      'inv-1',
      expect.objectContaining({ type: 'remove', quantity: 5 }),
      'u-1',
      'System',
      undefined,
      tx,
      true, // allowNegative — never block completion on low stock
    );
  });

  it('propagates a deduction failure when running inside the caller tx', async () => {
    const { service } = makeService();
    jest
      .spyOn(service, 'processStockTransaction')
      .mockRejectedValue(new Error('insufficient / not found'));

    await expect(
      service.deductForOrder(
        'r-1',
        'o-1',
        'ORD-1',
        [{ inventoryItemId: 'inv-1', quantity: 1, unit: 'kg' }],
        'u-1',
        'System',
        { marker: 'outer-tx' } as any,
      ),
    ).rejects.toThrow('insufficient / not found');
  });

  it('swallows a deduction failure when running standalone (no tx)', async () => {
    const { service } = makeService();
    jest
      .spyOn(service, 'processStockTransaction')
      .mockRejectedValue(new Error('boom'));

    await expect(
      service.deductForOrder(
        'r-1',
        'o-1',
        'ORD-1',
        [{ inventoryItemId: 'inv-1', quantity: 1, unit: 'kg' }],
        'u-1',
        'System',
      ),
    ).resolves.toBeUndefined();
  });
});

describe('InventoryService.processStockTransaction — allowNegative (Bug 5 / Bug 4)', () => {
  const item = {
    id: 'inv-1',
    currentStock: 5,
    minimumStock: 2,
    costPerUnit: 3,
    transactions: [],
    alerts: [],
    status: 'in_stock',
    name: 'Tomato',
    unit: 'kg',
  };

  const makeTx = () => ({
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    inventoryItem: {
      findFirst: jest.fn().mockResolvedValue(item),
      update: jest
        .fn()
        .mockImplementation(({ data }: { data: Record<string, unknown> }) => ({
          ...item,
          ...data,
        })),
    },
    stockTransaction: { create: jest.fn().mockResolvedValue({}) },
  });

  it('allows stock to go negative when allowNegative is set (auto-deduction)', async () => {
    const { service } = makeService();
    const tx = makeTx();

    await service.processStockTransaction(
      'r-1',
      'inv-1',
      { type: 'remove', quantity: 10, reason: 'sale' } as any,
      'u-1',
      'System',
      undefined,
      tx as any,
      true,
    );

    // 5 - 10 = -5 recorded (oversell), not blocked.
    expect(tx.inventoryItem.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ currentStock: -5 }),
      }),
    );
  });

  it('blocks a remove that exceeds stock when allowNegative is not set', async () => {
    const { service } = makeService();
    const tx = makeTx();

    await expect(
      service.processStockTransaction(
        'r-1',
        'inv-1',
        { type: 'remove', quantity: 10, reason: 'manual' } as any,
        'u-1',
        'System',
        undefined,
        tx as any,
        false,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(tx.inventoryItem.update).not.toHaveBeenCalled();
  });
});
