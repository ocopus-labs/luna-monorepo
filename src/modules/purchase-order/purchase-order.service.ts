import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { CronLock } from 'src/lib/locks';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { generatePurchaseOrderNumber } from 'src/lib/common/utils/number-generator.util';
import { AuditLogService } from 'src/lib/common';
import {
  CreatePurchaseOrderDto,
  ReceiveItemsDto,
  CreateAutoReorderRuleDto,
} from './dto';

const PO_STATUSES = {
  DRAFT: 'draft',
  SENT: 'sent',
  PARTIALLY_RECEIVED: 'partially_received',
  RECEIVED: 'received',
  CANCELLED: 'cancelled',
} as const;

@Injectable()
export class PurchaseOrderService {
  private readonly logger = new Logger(PurchaseOrderService.name);

  constructor(
    private prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
  ) {}

  async create(
    businessId: string,
    dto: CreatePurchaseOrderDto,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const orderNumber = generatePurchaseOrderNumber();

    const totalAmount = dto.items.reduce(
      (sum, item) => sum + item.quantity * item.unitPrice,
      0,
    );

    const po = await this.prisma.purchaseOrder.create({
      data: {
        restaurantId: businessId,
        supplierId: dto.supplierId,
        orderNumber,
        status: PO_STATUSES.DRAFT,
        orderDate: new Date(dto.orderDate),
        expectedDate: dto.expectedDate ? new Date(dto.expectedDate) : null,
        totalAmount,
        notes: dto.notes || null,
        createdBy: userId,
        items: {
          create: dto.items.map((item) => ({
            inventoryItemId: item.inventoryItemId,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            receivedQuantity: 0,
          })),
        },
      },
      include: { items: { include: { inventoryItem: true } } },
    });

    await this.auditLogService.create(
      businessId,
      userId,
      'CREATE',
      'purchase_order',
      po.id,
      { orderNumber, totalAmount, itemCount: dto.items.length },
      context,
    );

    this.logger.log(
      `Purchase order ${orderNumber} created for business ${businessId}`,
    );

    return po;
  }

  async findAll(
    businessId: string,
    options?: {
      status?: string;
      limit?: number;
      offset?: number;
    },
  ) {
    const where: Record<string, unknown> = { restaurantId: businessId };

    if (options?.status) where.status = options.status;

    const [orders, total] = await this.prisma.$transaction([
      this.prisma.purchaseOrder.findMany({
        where,
        include: { items: { include: { inventoryItem: true } } },
        orderBy: { createdAt: 'desc' },
        ...(options?.limit !== undefined && { take: options.limit }),
        ...(options?.offset !== undefined && { skip: options.offset }),
      }),
      this.prisma.purchaseOrder.count({ where }),
    ]);

    return { orders, total };
  }

  async findById(businessId: string, poId: string) {
    const po = await this.prisma.purchaseOrder.findFirst({
      where: { id: poId, restaurantId: businessId },
      include: { items: { include: { inventoryItem: true } } },
    });

    if (!po) {
      throw new NotFoundException(`Purchase order ${poId} not found`);
    }

    return po;
  }

  async markSent(
    businessId: string,
    poId: string,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const po = await this.findById(businessId, poId);

    if (po.status !== PO_STATUSES.DRAFT) {
      throw new BadRequestException(
        `Cannot send a purchase order with status "${po.status}". Only draft orders can be sent.`,
      );
    }

    const updated = await this.prisma.purchaseOrder.update({
      where: { id: poId },
      data: { status: PO_STATUSES.SENT },
      include: { items: { include: { inventoryItem: true } } },
    });

    await this.auditLogService.create(
      businessId,
      userId,
      'UPDATE',
      'purchase_order',
      poId,
      { action: 'mark_sent', orderNumber: po.orderNumber },
      context,
    );

    this.logger.log(`Purchase order ${po.orderNumber} marked as sent`);

    return updated;
  }

  async receiveItems(
    businessId: string,
    poId: string,
    dto: ReceiveItemsDto,
    userId: string,
    userName: string,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const po = await this.findById(businessId, poId);

    if (
      po.status !== PO_STATUSES.SENT &&
      po.status !== PO_STATUSES.PARTIALLY_RECEIVED
    ) {
      throw new BadRequestException(
        `Cannot receive items for a purchase order with status "${po.status}". Order must be sent or partially received.`,
      );
    }

    // Process items in inventory-id order so the row locks below are always
    // taken in the same order (no deadlock with a concurrent receive or
    // order completion touching the same items). Unknown lines sort first
    // and are refused before any lock is taken.
    const inventoryIdOf = (r: { purchaseOrderItemId: string }) =>
      po.items.find((i) => i.id === r.purchaseOrderItemId)?.inventoryItemId ??
      '';
    const orderedItems = [...dto.items].sort((a, b) => {
      const x = inventoryIdOf(a);
      const y = inventoryIdOf(b);
      return x < y ? -1 : x > y ? 1 : 0;
    });

    const updatedPo = await this.prisma.$transaction(async (tx) => {
      // Process each received item
      for (const receivedItem of orderedItems) {
        const poItem = po.items.find(
          (i) => i.id === receivedItem.purchaseOrderItemId,
        );

        if (!poItem) {
          throw new BadRequestException(
            `Purchase order item ${receivedItem.purchaseOrderItemId} not found in this order`,
          );
        }

        const newReceivedQty =
          Number(poItem.receivedQuantity) + receivedItem.receivedQuantity;

        if (newReceivedQty > Number(poItem.quantity)) {
          throw new BadRequestException(
            `Received quantity (${newReceivedQty}) exceeds ordered quantity (${Number(poItem.quantity)}) for item ${poItem.inventoryItemId}`,
          );
        }

        // Update PO item received quantity
        await tx.purchaseOrderItem.update({
          where: { id: poItem.id },
          data: { receivedQuantity: newReceivedQty },
        });

        // Lock the inventory row
        await tx.$queryRawUnsafe(
          `SELECT "id" FROM "inventory_items" WHERE "id" = $1 AND "restaurant_id" = $2 FOR UPDATE`,
          poItem.inventoryItemId,
          businessId,
        );

        // Get current inventory item
        const inventoryItem = await tx.inventoryItem.findFirst({
          where: { id: poItem.inventoryItemId, restaurantId: businessId },
        });

        if (!inventoryItem) {
          throw new BadRequestException(
            `Inventory item ${poItem.inventoryItemId} not found`,
          );
        }

        const previousStock = Number(inventoryItem.currentStock);
        const newStock = previousStock + receivedItem.receivedQuantity;

        // Update inventory stock
        await tx.inventoryItem.update({
          where: { id: poItem.inventoryItemId },
          data: {
            currentStock: newStock,
            totalValue: newStock * Number(inventoryItem.costPerUnit),
            status:
              newStock <= 0
                ? 'out_of_stock'
                : newStock <= Number(inventoryItem.minimumStock)
                  ? 'low_stock'
                  : 'in_stock',
          },
        });

        // Create stock transaction
        await tx.stockTransaction.create({
          data: {
            inventoryItemId: poItem.inventoryItemId,
            restaurantId: businessId,
            type: 'add',
            quantity: receivedItem.receivedQuantity,
            previousStock,
            newStock,
            reason: `Received from PO ${po.orderNumber}`,
            reference: poId,
            performedBy: userName,
          },
        });
      }

      // Re-fetch all PO items to determine overall status
      const allItems = await tx.purchaseOrderItem.findMany({
        where: { purchaseOrderId: poId },
      });

      const allFullyReceived = allItems.every(
        (item) => Number(item.receivedQuantity) >= Number(item.quantity),
      );

      const newStatus = allFullyReceived
        ? PO_STATUSES.RECEIVED
        : PO_STATUSES.PARTIALLY_RECEIVED;

      return tx.purchaseOrder.update({
        where: { id: poId },
        data: { status: newStatus },
        include: { items: { include: { inventoryItem: true } } },
      });
    });

    await this.auditLogService.create(
      businessId,
      userId,
      'UPDATE',
      'purchase_order',
      poId,
      {
        action: 'receive_items',
        orderNumber: po.orderNumber,
        receivedCount: dto.items.length,
        newStatus: updatedPo.status,
      },
      context,
    );

    this.logger.log(
      `Items received for PO ${po.orderNumber}, status: ${updatedPo.status}`,
    );

    return updatedPo;
  }

  async cancel(
    businessId: string,
    poId: string,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const po = await this.findById(businessId, poId);

    if (
      po.status === PO_STATUSES.RECEIVED ||
      po.status === PO_STATUSES.CANCELLED
    ) {
      throw new BadRequestException(
        `Cannot cancel a purchase order with status "${po.status}"`,
      );
    }

    const updated = await this.prisma.purchaseOrder.update({
      where: { id: poId },
      data: { status: PO_STATUSES.CANCELLED },
      include: { items: { include: { inventoryItem: true } } },
    });

    await this.auditLogService.create(
      businessId,
      userId,
      'UPDATE',
      'purchase_order',
      poId,
      { action: 'cancel', orderNumber: po.orderNumber },
      context,
    );

    this.logger.log(`Purchase order ${po.orderNumber} cancelled`);

    return updated;
  }

  // ─── Auto-Reorder Rules ───────────────────────────────────────

  async findAutoReorderRules(businessId: string) {
    return this.prisma.autoReorderRule.findMany({
      where: { restaurantId: businessId },
      include: { inventoryItem: true },
    });
  }

  async upsertAutoReorderRule(
    businessId: string,
    dto: CreateAutoReorderRuleDto,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    // Verify inventory item belongs to business
    const item = await this.prisma.inventoryItem.findFirst({
      where: { id: dto.inventoryItemId, restaurantId: businessId },
    });

    if (!item) {
      throw new NotFoundException(
        `Inventory item ${dto.inventoryItemId} not found`,
      );
    }

    const rule = await this.prisma.autoReorderRule.upsert({
      where: {
        restaurantId_inventoryItemId: {
          restaurantId: businessId,
          inventoryItemId: dto.inventoryItemId,
        },
      },
      create: {
        restaurantId: businessId,
        inventoryItemId: dto.inventoryItemId,
        reorderPoint: dto.reorderPoint,
        reorderQuantity: dto.reorderQuantity,
        enabled: true,
      },
      update: {
        reorderPoint: dto.reorderPoint,
        reorderQuantity: dto.reorderQuantity,
        enabled: true,
      },
      include: { inventoryItem: true },
    });

    await this.auditLogService.create(
      businessId,
      userId,
      'UPDATE',
      'auto_reorder_rule',
      rule.id,
      { inventoryItemId: dto.inventoryItemId },
      context,
    );

    return rule;
  }

  // ─── Scheduled Auto-Reorder Check ─────────────────────────────

  @Cron('0 */6 * * *')
  @CronLock('purchase-order:auto-reorder')
  async checkAutoReorder() {
    this.logger.log('Running auto-reorder check across all businesses...');

    const rules = await this.prisma.autoReorderRule.findMany({
      where: { enabled: true },
      include: { inventoryItem: true },
    });

    let created = 0;
    let skipped = 0;

    // Group rules by restaurant for batch PO creation
    const rulesByBusiness = new Map<string, (typeof rules)[number][]>();
    for (const rule of rules) {
      const existing = rulesByBusiness.get(rule.restaurantId) || [];
      existing.push(rule);
      rulesByBusiness.set(rule.restaurantId, existing);
    }

    for (const [businessId, businessRules] of rulesByBusiness) {
      const itemsToReorder: {
        inventoryItemId: string;
        quantity: number;
        unitPrice: number;
      }[] = [];

      for (const rule of businessRules) {
        const currentStock = Number(rule.inventoryItem.currentStock);
        const reorderPoint = Number(rule.reorderPoint);

        if (currentStock <= reorderPoint) {
          // Check if there's already an open PO for this item
          const existingPo = await this.prisma.purchaseOrder.findFirst({
            where: {
              restaurantId: businessId,
              status: { in: ['draft', 'sent'] },
              items: {
                some: { inventoryItemId: rule.inventoryItemId },
              },
            },
          });

          if (existingPo) {
            skipped++;
            continue;
          }

          itemsToReorder.push({
            inventoryItemId: rule.inventoryItemId,
            quantity: Number(rule.reorderQuantity),
            unitPrice: Number(rule.inventoryItem.costPerUnit),
          });
        }
      }

      if (itemsToReorder.length > 0) {
        try {
          const orderNumber = generatePurchaseOrderNumber();
          const totalAmount = itemsToReorder.reduce(
            (sum, item) => sum + item.quantity * item.unitPrice,
            0,
          );

          await this.prisma.purchaseOrder.create({
            data: {
              restaurantId: businessId,
              supplierId: 'auto-reorder',
              orderNumber,
              status: PO_STATUSES.DRAFT,
              orderDate: new Date(),
              totalAmount,
              notes: 'Auto-generated by reorder rules',
              createdBy: 'system',
              items: {
                create: itemsToReorder.map((item) => ({
                  inventoryItemId: item.inventoryItemId,
                  quantity: item.quantity,
                  unitPrice: item.unitPrice,
                  receivedQuantity: 0,
                })),
              },
            },
          });

          created++;
          this.logger.log(
            `Auto-reorder PO ${orderNumber} created for business ${businessId} with ${itemsToReorder.length} items`,
          );
        } catch (error) {
          this.logger.error(
            `Failed to create auto-reorder PO for business ${businessId}: ${error.message}`,
          );
        }
      }
    }

    this.logger.log(
      `Auto-reorder check complete: ${created} POs created, ${skipped} items skipped (existing open POs)`,
    );
  }
}
