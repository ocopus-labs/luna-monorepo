import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { Prisma } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import {
  CreateInventoryItemDto,
  UpdateInventoryItemDto,
  StockTransactionDto,
  ScanReceiveItemDto,
} from './dto';
import {
  InventoryItem,
  InventoryStatus,
  INVENTORY_STATUSES,
  InventoryTransaction,
  InventoryAlert,
  TRANSACTION_TYPES,
} from './interfaces';
import { v4 as uuidv4 } from 'uuid';
import { AuditLogService } from 'src/lib/common';

@Injectable()
export class InventoryService {
  private readonly logger = new Logger(InventoryService.name);

  constructor(
    private prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
  ) {}

  async create(
    restaurantId: string,
    dto: CreateInventoryItemDto,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<InventoryItem> {
    // Check for duplicate SKU
    const existing = await this.prisma.inventoryItem.findUnique({
      where: {
        restaurantId_sku: { restaurantId, sku: dto.sku },
      },
    });

    if (existing) {
      throw new ConflictException(`Item with SKU ${dto.sku} already exists`);
    }

    const totalValue = dto.currentStock * dto.costPerUnit;
    const status = this.calculateStatus(dto.currentStock, dto.minimumStock);

    const item = await this.prisma.inventoryItem.create({
      data: {
        restaurantId,
        name: dto.name,
        sku: dto.sku,
        barcode: dto.barcode || null,
        barcodeFormat: dto.barcodeFormat || null,
        category: dto.category,
        currentStock: dto.currentStock,
        minimumStock: dto.minimumStock,
        unit: dto.unit,
        costPerUnit: dto.costPerUnit,
        totalValue,
        trackExpiry: dto.trackExpiry || false,
        expiryDate: dto.expiryDate || null,
        status,
        isActive: true,
        transactions: [],
        linkedMenuItems: [],
        alerts: [],
      },
    });

    await this.auditLogService.create(
      restaurantId,
      userId,
      'CREATE',
      'inventory',
      item.id,
      {
        name: item.name,
        sku: item.sku,
      },
      context,
    );

    this.logger.log(
      `Inventory item ${item.name} created for restaurant ${restaurantId}`,
    );

    return item;
  }

  async findAll(
    restaurantId: string,
    options?: {
      category?: string;
      status?: InventoryStatus;
      isActive?: boolean;
      lowStock?: boolean;
      limit?: number;
      offset?: number;
    },
  ): Promise<{ items: InventoryItem[]; total: number }> {
    const where: Record<string, unknown> = { restaurantId };

    if (options?.category) where.category = options.category;
    if (options?.status) where.status = options.status;
    if (options?.isActive !== undefined) where.isActive = options.isActive;
    if (options?.lowStock) {
      where.status = {
        in: [INVENTORY_STATUSES.LOW_STOCK, INVENTORY_STATUSES.OUT_OF_STOCK],
      };
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.inventoryItem.findMany({
        where,
        orderBy: { name: 'asc' },
        ...(options?.limit !== undefined && { take: options.limit }),
        ...(options?.offset !== undefined && { skip: options.offset }),
      }),
      this.prisma.inventoryItem.count({ where }),
    ]);

    return { items, total };
  }

  async findById(
    restaurantId: string,
    id: string,
  ): Promise<InventoryItem | null> {
    return this.prisma.inventoryItem.findFirst({
      where: { id, restaurantId },
    });
  }

  async findByIdOrFail(
    restaurantId: string,
    id: string,
  ): Promise<InventoryItem> {
    const item = await this.findById(restaurantId, id);
    if (!item) {
      throw new NotFoundException(`Inventory item with ID ${id} not found`);
    }
    return item;
  }

  async findBySku(
    restaurantId: string,
    sku: string,
  ): Promise<InventoryItem | null> {
    return this.prisma.inventoryItem.findUnique({
      where: { restaurantId_sku: { restaurantId, sku } },
    });
  }

  async update(
    restaurantId: string,
    id: string,
    dto: UpdateInventoryItemDto,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<InventoryItem> {
    const existing = await this.findByIdOrFail(restaurantId, id);

    // Check for duplicate SKU if being changed
    if (dto.sku && dto.sku !== existing.sku) {
      const duplicate = await this.findBySku(restaurantId, dto.sku);
      if (duplicate) {
        throw new ConflictException(`Item with SKU ${dto.sku} already exists`);
      }
    }

    const updateData: Record<string, unknown> = {};

    if (dto.name) updateData.name = dto.name;
    if (dto.sku) updateData.sku = dto.sku;
    if (dto.category) updateData.category = dto.category;
    if (dto.minimumStock !== undefined) {
      updateData.minimumStock = dto.minimumStock;
      // Recalculate status
      updateData.status = this.calculateStatus(
        Number(existing.currentStock),
        dto.minimumStock,
      );
    }
    if (dto.unit) updateData.unit = dto.unit;
    if (dto.costPerUnit !== undefined) {
      updateData.costPerUnit = dto.costPerUnit;
      updateData.totalValue = Number(existing.currentStock) * dto.costPerUnit;
    }
    if (dto.trackExpiry !== undefined) updateData.trackExpiry = dto.trackExpiry;
    if (dto.expiryDate !== undefined) updateData.expiryDate = dto.expiryDate;
    if (dto.status) updateData.status = dto.status;
    if (dto.isActive !== undefined) updateData.isActive = dto.isActive;
    if (dto.barcode !== undefined) updateData.barcode = dto.barcode || null;
    if (dto.barcodeFormat !== undefined)
      updateData.barcodeFormat = dto.barcodeFormat || null;

    const item = await this.prisma.inventoryItem.update({
      where: { id },
      data: updateData,
    });

    await this.auditLogService.create(
      restaurantId,
      userId,
      'UPDATE',
      'inventory',
      id,
      {
        updatedFields: Object.keys(dto),
      },
      context,
    );

    return item;
  }

  async processStockTransaction(
    restaurantId: string,
    id: string,
    dto: StockTransactionDto,
    userId: string,
    userName: string,
    context?: { ipAddress?: string; userAgent?: string },
    tx?: Prisma.TransactionClient,
    allowNegative = false,
  ): Promise<InventoryItem> {
    // All reads and writes inside a single transaction with row-level locking
    // to prevent concurrent stock updates from causing negative stock. When a
    // caller passes its own `tx` (e.g. order completion), we join that
    // transaction so the stock change commits atomically with the caller's work
    // instead of in a separate, independently-committing transaction.
    const apply = async (
      client: Prisma.TransactionClient,
    ): Promise<InventoryItem> => {
      // Lock the inventory row with SELECT ... FOR UPDATE
      await client.$queryRawUnsafe(
        `SELECT "id" FROM "inventory_items" WHERE "id" = $1 AND "restaurant_id" = $2 FOR UPDATE`,
        id,
        restaurantId,
      );

      const item = await client.inventoryItem.findFirst({
        where: { id, restaurantId, isActive: true },
      });

      if (!item) {
        throw new NotFoundException('Inventory item not found');
      }

      const previousStock = Number(item.currentStock);
      let newStock: number;

      switch (dto.type) {
        case TRANSACTION_TYPES.ADD:
          newStock = previousStock + dto.quantity;
          break;
        case TRANSACTION_TYPES.REMOVE:
        case TRANSACTION_TYPES.WASTE:
          // `allowNegative` is used for auto-deduction on order completion: the
          // sale physically happened, so we record the consumption (stock may go
          // negative, surfacing an oversell) rather than blocking the order.
          if (!allowNegative && dto.quantity > previousStock) {
            throw new BadRequestException(
              `Insufficient stock. Available: ${previousStock}, Requested: ${dto.quantity}`,
            );
          }
          newStock = previousStock - dto.quantity;
          break;
        case TRANSACTION_TYPES.ADJUST:
          newStock = dto.quantity; // Absolute adjustment
          break;
        default:
          throw new BadRequestException(
            `Invalid transaction type: ${dto.type}`,
          );
      }

      const transaction: InventoryTransaction = {
        id: uuidv4(),
        type: dto.type,
        quantity: dto.quantity,
        previousStock,
        newStock,
        reason: dto.reason,
        reference: dto.reference,
        performedBy: userName,
        performedAt: new Date().toISOString(),
      };

      const existingTransactions = (item.transactions || []) as object[];
      const status = this.calculateStatus(newStock, Number(item.minimumStock));
      const totalValue = newStock * Number(item.costPerUnit);

      // Check for low stock alert
      const alerts = (item.alerts || []) as object[];
      if (
        status === INVENTORY_STATUSES.LOW_STOCK &&
        item.status !== INVENTORY_STATUSES.LOW_STOCK
      ) {
        const alert: InventoryAlert = {
          type: 'low_stock',
          message: `${item.name} is running low. Current stock: ${newStock} ${item.unit}`,
          createdAt: new Date().toISOString(),
          acknowledged: false,
        };
        alerts.push(alert);
      } else if (status === INVENTORY_STATUSES.OUT_OF_STOCK) {
        const alert: InventoryAlert = {
          type: 'out_of_stock',
          message: `${item.name} is out of stock`,
          createdAt: new Date().toISOString(),
          acknowledged: false,
        };
        alerts.push(alert);
      }

      const updated = await client.inventoryItem.update({
        where: { id },
        data: {
          currentStock: newStock,
          totalValue,
          status,
          transactions: [...existingTransactions, transaction] as object[],
          alerts: alerts,
        },
      });

      // Also write to the StockTransaction table
      await client.stockTransaction.create({
        data: {
          inventoryItemId: id,
          restaurantId,
          type: dto.type,
          quantity: dto.quantity,
          previousStock,
          newStock,
          reason: dto.reason,
          reference: dto.reference,
          performedBy: userName,
        },
      });

      return updated;
    };

    // Join the caller's transaction when given one, otherwise run standalone.
    const updatedItem = tx
      ? await apply(tx)
      : await this.prisma.$transaction(apply);

    // A standalone audit-log write would escape the caller's transaction, so
    // only emit it for standalone calls; when joined, the caller owns the audit
    // trail (and the StockTransaction row above is the durable in-tx record).
    if (!tx) {
      await this.auditLogService.create(
        restaurantId,
        userId,
        'STOCK_TRANSACTION',
        'inventory',
        id,
        {
          type: dto.type,
          quantity: dto.quantity,
        },
        context,
      );
    }

    this.logger.log(
      `Stock ${dto.type} for item ${id}: quantity ${dto.quantity}`,
    );

    return updatedItem;
  }

  async getLowStockItems(restaurantId: string): Promise<InventoryItem[]> {
    return this.prisma.inventoryItem.findMany({
      where: {
        restaurantId,
        isActive: true,
        status: {
          in: [INVENTORY_STATUSES.LOW_STOCK, INVENTORY_STATUSES.OUT_OF_STOCK],
        },
      },
      orderBy: { currentStock: 'asc' },
    });
  }

  async getExpiringItems(
    restaurantId: string,
    daysAhead: number = 7,
  ): Promise<InventoryItem[]> {
    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + daysAhead);

    return this.prisma.inventoryItem.findMany({
      where: {
        restaurantId,
        isActive: true,
        trackExpiry: true,
        expiryDate: { lte: futureDate },
      },
      orderBy: { expiryDate: 'asc' },
    });
  }

  async getInventoryStats(restaurantId: string): Promise<{
    totalItems: number;
    activeItems: number;
    lowStockCount: number;
    outOfStockCount: number;
    totalValue: number;
    expiringCount: number;
    categoryBreakdown: Record<string, number>;
  }> {
    const { items } = await this.findAll(restaurantId);
    const expiringItems = await this.getExpiringItems(restaurantId);

    const stats = {
      totalItems: items.length,
      activeItems: 0,
      lowStockCount: 0,
      outOfStockCount: 0,
      totalValue: 0,
      expiringCount: expiringItems.length,
      categoryBreakdown: {} as Record<string, number>,
    };

    for (const item of items) {
      if (item.isActive) stats.activeItems++;
      if (item.status === INVENTORY_STATUSES.LOW_STOCK) stats.lowStockCount++;
      if (item.status === INVENTORY_STATUSES.OUT_OF_STOCK)
        stats.outOfStockCount++;
      stats.totalValue += Number(item.totalValue);

      if (!stats.categoryBreakdown[item.category]) {
        stats.categoryBreakdown[item.category] = 0;
      }
      stats.categoryBreakdown[item.category]++;
    }

    return stats;
  }

  async delete(
    restaurantId: string,
    id: string,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<void> {
    const item = await this.findByIdOrFail(restaurantId, id);

    // Soft delete, and in the same transaction remove this item from every
    // recipe that uses it (CAT-02). A recipe pointing at a deleted ingredient
    // is dead weight: the item can no longer be stocked, and leaving it linked
    // means the menu keeps showing an ingredient that no longer exists.
    const unlinkedMenuItems = await this.prisma.$transaction(async (tx) => {
      await tx.inventoryItem.update({
        where: { id },
        data: {
          isActive: false,
          status: INVENTORY_STATUSES.DISCONTINUED,
          linkedMenuItems: [],
        },
      });
      return this.unlinkFromRecipes(tx, restaurantId, id);
    });

    await this.auditLogService.create(
      restaurantId,
      userId,
      'DELETE',
      'inventory',
      id,
      {
        name: item.name,
        sku: item.sku,
        unlinkedMenuItemIds: unlinkedMenuItems.map((m) => m.id),
      },
      context,
    );

    if (unlinkedMenuItems.length > 0) {
      this.logger.log(
        `Inventory item ${id} removed from ${unlinkedMenuItems.length} recipe(s): ${unlinkedMenuItems.map((m) => m.id).join(', ')}`,
      );
    }

    this.logger.log(
      `Inventory item ${item.name} deleted from restaurant ${restaurantId}`,
    );
  }

  /**
   * Remove an inventory item from every menu-item recipe of a business.
   *
   * Recipes live inside the menu JSON blob (`menu_items.categories.items[].
   * ingredients[]`), so this rewrites only the `items` section of each blob,
   * spreading the rest so `groups` / `posLayout` etc. are preserved. The menu
   * rows are locked first so a concurrent menu edit can't interleave.
   * Returns the menu items whose recipes were changed.
   */
  private async unlinkFromRecipes(
    tx: Prisma.TransactionClient,
    restaurantId: string,
    inventoryItemId: string,
  ): Promise<{ id: string; name: string }[]> {
    await tx.$queryRawUnsafe(
      `SELECT "id" FROM "menu_items" WHERE "restaurant_id" = $1 FOR UPDATE`,
      restaurantId,
    );
    const menuRecords = await tx.menuItem.findMany({
      where: { restaurantId },
      select: { id: true, categories: true },
    });

    type RecipeItem = {
      id: string;
      name: string;
      foodCost?: number;
      ingredients?: {
        inventoryItemId: string;
        quantityUsed?: number;
        costPerUnit?: number;
      }[];
    };
    const unlinked: { id: string; name: string }[] = [];

    for (const record of menuRecords) {
      const blob = (record.categories ?? {}) as {
        items?: RecipeItem[];
        [key: string]: unknown;
      };
      if (!Array.isArray(blob.items)) continue;

      let changed = false;
      const items = blob.items.map((menuItem) => {
        const ingredients = menuItem.ingredients;
        if (
          !Array.isArray(ingredients) ||
          !ingredients.some((ing) => ing.inventoryItemId === inventoryItemId)
        ) {
          return menuItem;
        }
        changed = true;
        unlinked.push({ id: menuItem.id, name: menuItem.name });
        const remaining = ingredients.filter(
          (ing) => ing.inventoryItemId !== inventoryItemId,
        );
        // Keep the stored food cost in step with the recipe (same formula as
        // MenuService.resolveIngredients).
        const foodCost =
          Math.round(
            remaining.reduce(
              (sum, ing) =>
                sum +
                Number(ing.quantityUsed ?? 0) * Number(ing.costPerUnit ?? 0),
              0,
            ) * 100,
          ) / 100;
        return {
          ...menuItem,
          ingredients: remaining,
          ...(menuItem.foodCost !== undefined ? { foodCost } : {}),
        };
      });

      if (changed) {
        await tx.menuItem.update({
          where: { id: record.id },
          data: { categories: { ...blob, items } as object },
        });
      }
    }

    return unlinked;
  }

  async getTransactionHistory(
    restaurantId: string,
    itemId: string,
    options?: { limit?: number; offset?: number },
  ) {
    await this.findByIdOrFail(restaurantId, itemId);

    const [transactions, total] = await Promise.all([
      this.prisma.stockTransaction.findMany({
        where: { inventoryItemId: itemId, restaurantId },
        orderBy: { performedAt: 'desc' },
        take: options?.limit || 50,
        skip: options?.offset || 0,
      }),
      this.prisma.stockTransaction.count({
        where: { inventoryItemId: itemId, restaurantId },
      }),
    ]);

    return { transactions, total };
  }

  async deductForOrder(
    restaurantId: string,
    orderId: string,
    orderNumber: string,
    items: {
      inventoryItemId: string;
      quantity: number;
      unit: string;
    }[],
    userId: string,
    userName: string,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    // Aggregate total deduction per inventory item
    const aggregated = new Map<
      string,
      { totalQuantity: number; unit: string }
    >();
    for (const item of items) {
      const existing = aggregated.get(item.inventoryItemId);
      if (existing) {
        existing.totalQuantity += item.quantity;
      } else {
        aggregated.set(item.inventoryItemId, {
          totalQuantity: item.quantity,
          unit: item.unit,
        });
      }
    }

    // Lock rows in a stable (id) order: two completions touching the same
    // ingredients in a different order would otherwise deadlock.
    const ordered = [...aggregated].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    for (const [inventoryItemId, { totalQuantity }] of ordered) {
      const runDeduction = () =>
        this.processStockTransaction(
          restaurantId,
          inventoryItemId,
          {
            type: 'remove',
            quantity: totalQuantity,
            reference: orderId,
            reason: `Auto-deduct for order ${orderNumber}`,
          },
          userId,
          userName,
          undefined,
          tx,
          // Auto-deduction never blocks order completion on low stock; it
          // records the consumption and lets stock go negative (oversell).
          true,
        );

      if (tx) {
        // Inside the caller's transaction: let genuine failures (DB errors)
        // propagate so they roll back the whole order completion rather than
        // silently leaving stock un-deducted.
        //
        // The one exception is an ingredient that is deleted / inactive
        // (CAT-02): catalog state must never make a sale uncompletable, so we
        // skip it. processStockTransaction throws NotFoundException only after
        // two successful statements (row lock + lookup returning no row), so
        // the Postgres transaction is still healthy and can continue.
        try {
          await runDeduction();
        } catch (err) {
          if (!(err instanceof NotFoundException)) throw err;
          this.logger.warn(
            `Skipping auto-deduct of inactive/deleted inventory item ${inventoryItemId} (restaurant ${restaurantId}, order ${orderId})`,
          );
        }
      } else {
        try {
          await runDeduction();
        } catch (err) {
          this.logger.warn(
            `Failed to deduct inventory ${inventoryItemId} for order ${orderNumber}: ${err}`,
          );
        }
      }
    }
  }

  async findByBarcode(
    restaurantId: string,
    barcode: string,
  ): Promise<InventoryItem | null> {
    return this.prisma.inventoryItem.findFirst({
      where: { restaurantId, barcode, isActive: true },
    });
  }

  async scanReceive(
    restaurantId: string,
    items: ScanReceiveItemDto[],
    userId: string,
    userName: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<{ received: number; errors: string[] }> {
    const errors: string[] = [];
    let received = 0;

    for (const scanItem of items) {
      const inventoryItem = await this.findByBarcode(
        restaurantId,
        scanItem.barcode,
      );

      if (!inventoryItem) {
        errors.push(`No item found for barcode: ${scanItem.barcode}`);
        continue;
      }

      try {
        await this.processStockTransaction(
          restaurantId,
          inventoryItem.id,
          {
            type: 'add',
            quantity: scanItem.quantity,
            reason: 'Barcode scan receive',
            reference: `scan:${scanItem.barcode}`,
          },
          userId,
          userName,
          context,
        );
        received++;
      } catch (err) {
        errors.push(
          `Failed to receive barcode ${scanItem.barcode}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return { received, errors };
  }

  private calculateStatus(
    currentStock: number,
    minimumStock: number,
  ): InventoryStatus {
    if (currentStock <= 0) {
      return INVENTORY_STATUSES.OUT_OF_STOCK;
    }
    if (currentStock <= minimumStock) {
      return INVENTORY_STATUSES.LOW_STOCK;
    }
    return INVENTORY_STATUSES.IN_STOCK;
  }
}
