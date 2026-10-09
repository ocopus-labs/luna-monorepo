import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { Cron } from '@nestjs/schedule';
import { CronLock } from 'src/lib/locks';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { generatePurchaseOrderNumber } from 'src/lib/common/utils/number-generator.util';
import { AuditLogService } from 'src/lib/common';
import { PURCHASE_ORDER_STATUSES, STANDARD_UNITS } from '@ocopus/domain';
import { dec, roundCost, roundMoney, roundQty, ZERO } from 'src/lib/inventory';
import {
  isUniqueViolation,
  requestFingerprint,
} from 'src/lib/common/utils/idempotency.util';
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import { loadInventoryFlags } from 'src/modules/inventory/inventory-flags';
import { postMovements } from 'src/modules/inventory/stock-ledger';
import { StockAvailabilityService } from 'src/modules/inventory/stock-availability.service';
import {
  CreatePurchaseOrderDto,
  ReceiveItemsDto,
  CreateAutoReorderRuleDto,
} from './dto';

const PO_STATUSES = PURCHASE_ORDER_STATUSES;

/**
 * The item fields a PO shows: never the whole row (costs and stock of an item
 * belong to the item screens). The composite FK means the item is always
 * this tenant's.
 */
const PO_INCLUDE = {
  items: {
    include: {
      inventoryItem: {
        select: {
          id: true,
          name: true,
          sku: true,
          displayUnit: true,
          baseUnit: true,
          isActive: true,
        },
      },
    },
  },
} satisfies Prisma.PurchaseOrderInclude;

@Injectable()
export class PurchaseOrderService {
  private readonly logger = new Logger(PurchaseOrderService.name);

  constructor(
    private prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
    private readonly availability: StockAvailabilityService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /**
   * Every line's inventory item must be this business's and active
   * (BE-INV-02, CAT-07): one query, the first miss is a 422 naming its index.
   * The composite FK on `purchase_order_items` refuses it at the database too.
   */
  private async assertItemsOwned(
    businessId: string,
    ids: readonly string[],
  ): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    const found = await this.prisma.inventoryItem.findMany({
      where: { id: { in: unique }, restaurantId: businessId, isActive: true },
      select: { id: true, displayUnit: true },
    });
    const ok = new Set(found.map((f) => f.id));
    const index = ids.findIndex((id) => !ok.has(id));
    if (index >= 0) {
      throw new UnprocessableEntityException({
        code: 'INVENTORY_ITEM_INVALID',
        message:
          'A line names an item that is not in your inventory. Pick it again.',
        details: { index },
      });
    }
    return new Map(found.map((f) => [f.id, f.displayUnit.toLowerCase()]));
  }

  async create(
    businessId: string,
    dto: CreatePurchaseOrderDto,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const owned = await this.assertItemsOwned(
      businessId,
      dto.items.map((i) => i.inventoryItemId),
    );
    const orderNumber = generatePurchaseOrderNumber();

    const totalAmount = roundMoney(
      dto.items.reduce(
        (sum, item) => sum.add(dec(item.quantity).mul(dec(item.unitPrice))),
        ZERO,
      ),
    ).toFixed(2);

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
          create: dto.items.map((item) => {
            // The line keeps the unit it was ordered in (a later display-
            // unit change can't turn 5 kg into 5 g).
            const unit = owned.get(item.inventoryItemId)!;
            return {
              restaurantId: businessId,
              inventoryItemId: item.inventoryItemId,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              receivedQuantity: 0,
              unit,
              factorBase: STANDARD_UNITS[unit]?.factor ?? '1',
            };
          }),
        },
      },
      include: PO_INCLUDE,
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
        include: PO_INCLUDE,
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
      include: PO_INCLUDE,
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

    const sent = await this.prisma.purchaseOrder.updateMany({
      where: { id: poId, restaurantId: businessId, status: PO_STATUSES.DRAFT },
      data: { status: PO_STATUSES.SENT },
    });
    if (sent.count !== 1) {
      throw new ConflictException({
        code: 'PO_STATUS_CHANGED',
        message:
          'This purchase order changed while you were sending it. Reload it.',
      });
    }
    const updated = await this.findById(businessId, poId);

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

  /**
   * Receive delivered quantities (BE-INV-01, CAT-08). One transaction under
   * the PO row lock (`SELECT … FOR UPDATE`): the status is re-checked on the
   * locked row, duplicate lines are refused, `received_quantity` is
   * incremented with the cap checked against the locked line, stock goes
   * through the ledger (an atomic delta, valued at the PO price, which
   * updates the weighted average, BE-INV-15), and the status write is
   * conditional. An `idempotencyKey` makes a retry return the first result
   * without receiving twice. PO quantities are in the item's display unit.
   */
  async receiveItems(
    businessId: string,
    poId: string,
    dto: ReceiveItemsDto,
    userId: string,
    userName: string,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const seen = new Set<string>();
    for (const r of dto.items) {
      if (seen.has(r.purchaseOrderItemId)) {
        throw new UnprocessableEntityException({
          code: 'RECEIVE_DUPLICATE_LINE',
          message:
            'The same line is in this delivery twice. Enter it once with the total.',
          details: { purchaseOrderItemId: r.purchaseOrderItemId },
        });
      }
      seen.add(r.purchaseOrderItemId);
    }
    const requestHash = requestFingerprint({ poId, items: dto.items });

    const flags = await loadInventoryFlags(this.prisma, businessId);
    const result = await this.prisma
      .$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "purchase_orders" WHERE "id" = ${poId} AND "restaurant_id" = ${businessId} FOR UPDATE`;
        const po = await tx.purchaseOrder.findFirst({
          where: { id: poId, restaurantId: businessId },
          include: { items: true },
        });
        if (!po)
          throw new NotFoundException(`Purchase order ${poId} not found`);

        // A retry of a receive that went through: the receipt row (unique
        // per tenant and key) says so; another body under the same key is a 409.
        if (dto.idempotencyKey) {
          const prior = await tx.purchaseReceipt.findFirst({
            where: {
              restaurantId: businessId,
              idempotencyKey: dto.idempotencyKey,
            },
            select: { purchaseOrderId: true, requestHash: true },
          });
          if (prior) {
            if (
              prior.purchaseOrderId !== poId ||
              prior.requestHash !== requestHash
            ) {
              throw new ConflictException({
                code: 'IDEMPOTENCY_KEY_REUSED',
                message:
                  'This receive key was already used for a different delivery. Start a new receive.',
              });
            }
            return { replay: true, stockStates: [] as never[] };
          }
        }

        if (
          po.status !== PO_STATUSES.SENT &&
          po.status !== PO_STATUSES.PARTIALLY_RECEIVED
        ) {
          throw new BadRequestException(
            `Cannot receive items for a purchase order with status "${po.status}". Order must be sent or partially received.`,
          );
        }

        const items = await tx.inventoryItem.findMany({
          where: {
            restaurantId: businessId,
            id: { in: po.items.map((i) => i.inventoryItemId) },
          },
          select: { id: true, trackStock: true },
        });
        const itemOf = new Map(items.map((i) => [i.id, i]));
        const movements: Parameters<typeof postMovements>[2][number][] = [];
        for (const r of dto.items) {
          const line = po.items.find((i) => i.id === r.purchaseOrderItemId);
          if (!line) {
            throw new BadRequestException(
              `Purchase order item ${r.purchaseOrderItemId} not found in this order`,
            );
          }
          const qty = roundQty(dec(r.receivedQuantity));
          const next = dec(line.receivedQuantity).add(qty);
          if (next.gt(dec(line.quantity))) {
            throw new BadRequestException(
              `Received quantity (${next.toFixed()}) exceeds ordered quantity (${dec(line.quantity).toFixed()}) for this line`,
            );
          }
          // Increment on the locked row; never set from a snapshot.
          await tx.purchaseOrderItem.updateMany({
            where: {
              id: line.id,
              purchaseOrderId: poId,
              restaurantId: businessId,
            },
            data: { receivedQuantity: { increment: qty.toFixed(3) } },
          });
          const item = itemOf.get(line.inventoryItemId);
          if (!item?.trackStock) continue;
          // The unit fixed on the line when the PO was raised.
          const factor = dec(line.factorBase ?? '1');
          movements.push({
            inventoryItemId: line.inventoryItemId,
            kind: 'receive',
            qtyBase: roundQty(qty.mul(factor)),
            unitCostBase: roundCost(dec(line.unitPrice).div(factor)),
            sourceType: 'po_receipt_line',
            sourceId: line.id,
            reason: `Received from PO ${po.orderNumber}`,
            reference: poId,
            performedById: userId,
            performedBy: userName,
          });
        }
        await tx.purchaseReceipt.create({
          data: {
            restaurantId: businessId,
            purchaseOrderId: poId,
            idempotencyKey: dto.idempotencyKey ?? null,
            requestHash,
            receivedBy: userId,
          },
        });
        await postMovements(tx, businessId, movements);

        const after = await tx.purchaseOrderItem.findMany({
          where: { purchaseOrderId: poId, restaurantId: businessId },
          select: { quantity: true, receivedQuantity: true },
        });
        const done = after.every((i) =>
          dec(i.receivedQuantity).gte(dec(i.quantity)),
        );
        const moved = await tx.purchaseOrder.updateMany({
          where: {
            id: poId,
            restaurantId: businessId,
            status: { in: [PO_STATUSES.SENT, PO_STATUSES.PARTIALLY_RECEIVED] },
          },
          data: {
            status: done
              ? PO_STATUSES.RECEIVED
              : PO_STATUSES.PARTIALLY_RECEIVED,
          },
        });
        if (moved.count !== 1) {
          throw new ConflictException({
            code: 'PO_STATUS_CHANGED',
            message:
              'This purchase order changed while you were receiving it. Reload it.',
          });
        }
        await tx.auditLog.create({
          data: {
            restaurantId: businessId,
            userId,
            action: 'UPDATE',
            resource: 'purchase_order',
            resourceId: poId,
            details: {
              action: 'receive_items',
              orderNumber: po.orderNumber,
              receivedCount: dto.items.length,
              newStatus: done
                ? PO_STATUSES.RECEIVED
                : PO_STATUSES.PARTIALLY_RECEIVED,
            } as object,
            ipAddress: context?.ipAddress,
            userAgent: context?.userAgent,
          },
        });
        const stockStates = await this.availability.recompute(
          tx,
          businessId,
          { inventoryItemIds: movements.map((m) => m.inventoryItemId) },
          flags.settings.lowPortionThreshold,
        );
        return { replay: false, stockStates };
      })
      .catch((err: unknown) => {
        // The same key on another PO at the same moment: the unique index.
        if (dto.idempotencyKey && isUniqueViolation(err)) {
          throw new ConflictException({
            code: 'IDEMPOTENCY_KEY_REUSED',
            message:
              'This receive key was already used for a different delivery. Start a new receive.',
          });
        }
        throw err;
      });

    if (flags.enabled)
      emitCatalogStockState(this.eventEmitter, businessId, result.stockStates);
    const updatedPo = await this.findById(businessId, poId);
    this.logger.log(
      `Items received for PO ${updatedPo.orderNumber}, status: ${updatedPo.status}`,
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

    const cancelled = await this.prisma.purchaseOrder.updateMany({
      where: {
        id: poId,
        restaurantId: businessId,
        status: {
          in: [
            PO_STATUSES.DRAFT,
            PO_STATUSES.SENT,
            PO_STATUSES.PARTIALLY_RECEIVED,
          ],
        },
      },
      data: { status: PO_STATUSES.CANCELLED },
    });
    if (cancelled.count !== 1) {
      throw new ConflictException({
        code: 'PO_STATUS_CHANGED',
        message:
          'This purchase order changed while you were cancelling it. Reload it.',
      });
    }
    const updated = await this.findById(businessId, poId);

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
                  restaurantId: businessId,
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
