// Importing InventoryService pulls in the lib/common barrel, which transitively
// loads guards and the ESM-only better-auth dep. Stub it so the unit under test
// loads in isolation (it only needs AuditLogService from there).
jest.mock('src/lib/common', () => ({
  AuditLogService: class AuditLogService {},
}));
// uuid ships as ESM; stub it so ts-jest doesn't choke on the import.
jest.mock('uuid', () => ({ v4: () => 'test-uuid' }));

import { BadRequestException, NotFoundException } from '@nestjs/common';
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

describe('InventoryService — deleted ingredients never block order completion (CAT-02)', () => {
  const activeItem = {
    id: 'inv-active',
    currentStock: 10,
    minimumStock: 2,
    costPerUnit: 1,
    transactions: [],
    alerts: [],
    status: 'in_stock',
    name: 'Bun',
    unit: 'pcs',
  };

  // Mirrors the real query: only active rows match `isActive: true`.
  const makeTx = () => ({
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    inventoryItem: {
      findFirst: jest
        .fn()
        .mockImplementation(({ where }: { where: { id: string } }) =>
          where.id === activeItem.id ? activeItem : null,
        ),
      update: jest
        .fn()
        .mockImplementation(({ data }: { data: Record<string, unknown> }) => ({
          ...activeItem,
          ...data,
        })),
    },
    stockTransaction: { create: jest.fn().mockResolvedValue({}) },
  });

  it('skips a deleted ingredient inside the order tx and still deducts the others', async () => {
    const { service } = makeService();
    const tx = makeTx();

    await expect(
      service.deductForOrder(
        'r-1',
        'o-1',
        'ORD-1',
        [
          { inventoryItemId: 'inv-deleted', quantity: 2, unit: 'kg' },
          { inventoryItemId: 'inv-active', quantity: 3, unit: 'pcs' },
        ],
        'u-1',
        'System',
        tx as any,
      ),
    ).resolves.toBeUndefined();

    // Only the active ingredient is written; 10 - 3 = 7.
    expect(tx.inventoryItem.update).toHaveBeenCalledTimes(1);
    expect(tx.inventoryItem.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'inv-active' },
        data: expect.objectContaining({ currentStock: 7 }),
      }),
    );
    expect(tx.stockTransaction.create).toHaveBeenCalledTimes(1);
  });

  it('still propagates non-404 failures inside the order tx', async () => {
    const { service } = makeService();
    const tx = makeTx();
    tx.inventoryItem.update.mockRejectedValue(new Error('db down'));

    await expect(
      service.deductForOrder(
        'r-1',
        'o-1',
        'ORD-1',
        [{ inventoryItemId: 'inv-active', quantity: 1, unit: 'pcs' }],
        'u-1',
        'System',
        tx as any,
      ),
    ).rejects.toThrow('db down');
  });

  it('keeps the 404 for a direct stock transaction on a deleted item', async () => {
    const { service } = makeService();
    const tx = makeTx();

    await expect(
      service.processStockTransaction(
        'r-1',
        'inv-deleted',
        { type: 'add', quantity: 5, reason: 'manual' } as any,
        'u-1',
        'Alice',
        undefined,
        tx as any,
      ),
    ).rejects.toThrow(NotFoundException);
  });
});

describe('InventoryService.delete — unlinks recipes in the same transaction (CAT-02)', () => {
  const GROUPS = [{ id: 'grp-1', name: 'Lunch', itemIds: ['m-burger'] }];
  const POS_LAYOUT = {
    tabs: [{ id: 't-1', type: 'group', referenceId: 'grp-1' }],
  };

  const makeDeleteHarness = () => {
    const menuBlob = {
      categories: [{ id: 'cat-1', name: 'Mains' }],
      modifierGroups: [],
      groups: GROUPS,
      posLayout: POS_LAYOUT,
      items: [
        {
          id: 'm-burger',
          name: 'Burger',
          foodCost: 3.5,
          ingredients: [
            { inventoryItemId: 'inv-beef', quantityUsed: 1, costPerUnit: 3 },
            { inventoryItemId: 'inv-bun', quantityUsed: 1, costPerUnit: 0.5 },
          ],
        },
        {
          id: 'm-fries',
          name: 'Fries',
          ingredients: [
            { inventoryItemId: 'inv-potato', quantityUsed: 2, costPerUnit: 1 },
          ],
        },
      ],
    };
    const tx = {
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      inventoryItem: { update: jest.fn().mockResolvedValue({}) },
      menuItem: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'menu-1', categories: menuBlob }]),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const prisma = {
      inventoryItem: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'inv-beef', name: 'Beef', sku: 'B1' }),
        update: jest.fn(),
      },
      $transaction: jest
        .fn()
        .mockImplementation((cb: (client: typeof tx) => unknown) => cb(tx)),
    };
    const auditLogService = { create: jest.fn() };
    const service = new InventoryService(prisma as any, auditLogService as any);
    return { service, prisma, tx, auditLogService };
  };

  it('soft-deletes and removes the ingredient from recipes, preserving the rest of the menu', async () => {
    const { service, prisma, tx, auditLogService } = makeDeleteHarness();

    await service.delete('r-1', 'inv-beef', 'u-1');

    // Soft delete happens inside the transaction, not standalone.
    expect(prisma.inventoryItem.update).not.toHaveBeenCalled();
    expect(tx.inventoryItem.update).toHaveBeenCalledWith({
      where: { id: 'inv-beef' },
      data: expect.objectContaining({ isActive: false, linkedMenuItems: [] }),
    });

    // Menu rows are tenant-scoped and locked before the rewrite.
    expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(
      expect.stringContaining('FOR UPDATE'),
      'r-1',
    );
    expect(tx.menuItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { restaurantId: 'r-1' } }),
    );

    expect(tx.menuItem.update).toHaveBeenCalledTimes(1);
    type WrittenItem = {
      id: string;
      foodCost?: number;
      ingredients: unknown[];
    };
    const [[updateArgs]] = tx.menuItem.update.mock.calls as [
      [
        {
          data: {
            categories: Record<string, unknown> & { items: WrittenItem[] };
          };
        },
      ],
    ];
    const written = updateArgs.data.categories;
    const burger = written.items.find((i) => i.id === 'm-burger');
    expect(burger?.ingredients).toEqual([
      { inventoryItemId: 'inv-bun', quantityUsed: 1, costPerUnit: 0.5 },
    ]);
    expect(burger?.foodCost).toBe(0.5);
    // Untouched recipe and sibling menu sections survive.
    const fries = written.items.find((i) => i.id === 'm-fries');
    expect(fries?.ingredients).toHaveLength(1);
    expect(written.groups).toEqual(GROUPS);
    expect(written.posLayout).toEqual(POS_LAYOUT);

    expect(auditLogService.create).toHaveBeenCalledWith(
      'r-1',
      'u-1',
      'DELETE',
      'inventory',
      'inv-beef',
      expect.objectContaining({ unlinkedMenuItemIds: ['m-burger'] }),
      undefined,
    );
  });

  it('does not rewrite the menu when no recipe uses the item', async () => {
    const { service, tx } = makeDeleteHarness();

    await service.delete('r-1', 'inv-unused', 'u-1');

    expect(tx.inventoryItem.update).toHaveBeenCalled();
    expect(tx.menuItem.update).not.toHaveBeenCalled();
  });
});
