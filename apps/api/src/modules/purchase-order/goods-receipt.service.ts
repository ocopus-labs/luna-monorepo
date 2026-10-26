import { enqueueAccounting } from 'src/lib/accounting';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import {
  canOverrideReceiptCost,
  canSeeStockCost,
  formatGoodsReceiptNumber,
  STANDARD_UNITS,
  type BaseUnit,
} from '@ocopus/domain';
import {
  dec,
  landedUnitCostBase,
  roundCost,
  roundMoney,
  roundPrice,
  roundQty,
  unitFactor,
  ZERO,
  type Decimal,
} from 'src/lib/inventory';
import {
  isUniqueViolation,
  requestFingerprint,
} from 'src/lib/common/utils/idempotency.util';
import { isValidTimeZone } from 'src/lib/common/utils/date.util';
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import {
  loadInventoryFlags,
  postMovements,
  StockAvailabilityService,
} from 'src/modules/inventory';
import { readByCode } from 'src/modules/catalog';
import { PrismaService } from 'src/modules/prisma';
import { SupplierService } from './supplier.service';
import {
  assertReceiptSize,
  chargesOf,
  goodsReceiptView,
  invoiceDateOf,
  landedShares,
  loadCatalogLines,
  nextGoodsReceiptNumber,
  postedUnitCostBase,
  RECEIPT_INCLUDE,
} from './goods-receipt-core';
import type { CatalogLineRef, ResolvedCatalogLine } from './po-catalog-lines';
import type {
  CreateGoodsReceiptDto,
  GoodsReceiptLookupResponseDto,
  PurchaseReceiptDto,
} from './dto';
import type { PurchaseActor } from './purchase-order.service';

/** No role = the system or an owner-scoped agent: sees costs. */
const seesCost = (actor: Pick<PurchaseActor, 'role' | 'canSeeCost'>): boolean =>
  actor.canSeeCost ?? (actor.role == null ? true : canSeeStockCost(actor.role));

const lineInvalid = (index: number, reason: string, message: string) =>
  new UnprocessableEntityException({
    code: 'GRN_LINE_INVALID',
    message,
    details: { index, reason },
  });

const ITEM_SELECT = {
  id: true,
  name: true,
  sku: true,
  baseUnit: true,
  displayUnit: true,
  trackStock: true,
  avgCostBase: true,
  units: { select: { name: true, factorBase: true, isPurchaseDefault: true } },
} satisfies Prisma.InventoryItemSelect;

type ItemRow = Prisma.InventoryItemGetPayload<{ select: typeof ITEM_SELECT }>;

/** The unit a delivery of `item` is entered in, and base units in one. */
function unitOf(
  item: ItemRow,
  requested: string | null | undefined,
): { unit: string; factor: Decimal } | null {
  const baseUnit = item.baseUnit as BaseUnit;
  const purchaseDefault = item.units.find((u) => u.isPurchaseDefault);
  const unit = (
    requested?.trim() ||
    purchaseDefault?.name ||
    item.displayUnit
  ).trim();
  const factor = unitFactor(unit, baseUnit, item.units);
  if (!factor) return null;
  const custom = item.units.find(
    (u) => u.name.trim().toLowerCase() === unit.toLowerCase(),
  );
  return {
    unit: custom
      ? custom.name
      : STANDARD_UNITS[unit.toLowerCase()]
        ? unit.toLowerCase()
        : unit,
    factor,
  };
}

/**
 * Goods receipts (RX-04, retail-ERP plan §6 lane A): the list of every
 * receipt (against a PO or direct), one receipt, a direct receipt from a
 * supplier without a PO (with cost, supplier invoice and landed charges),
 * and the scan lookup that turns a variant barcode or SKU into the stock
 * item it receives into (CAT-9 `catalog_codes` → variant → its stock link;
 * else the stock item's own barcode or SKU) and, for a PO, its open line.
 * Receiving against a PO stays `PurchaseOrderService.receiveItems`.
 *
 * Every query is scoped by `businessId`. A direct receipt is one
 * transaction: the GRN number under a per-business advisory lock, the
 * receipt and its lines, stock through the ledger at the landed cost
 * (weighted average), the audit row. A retry with the same idempotency key
 * returns the first receipt; another body under that key is 409.
 */
@Injectable()
export class GoodsReceiptService {
  private readonly logger = new Logger(GoodsReceiptService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly availability: StockAvailabilityService,
    private readonly eventEmitter: EventEmitter2,
    private readonly suppliers: SupplierService,
  ) {}

  // ── Reads ────────────────────────────────────────────────────────────

  async list(
    businessId: string,
    options: {
      supplierId?: string;
      purchaseOrderId?: string;
      kind?: string;
      q?: string;
      limit: number;
      offset: number;
    },
    canSeeCost: boolean,
  ): Promise<{ receipts: PurchaseReceiptDto[]; total: number }> {
    const q = options.q?.trim();
    const grn = q ? /^(?:grn-?)?0*(\d{1,9})$/i.exec(q) : null;
    const where: Prisma.PurchaseReceiptWhereInput = {
      businessId,
      ...(options.supplierId && { supplierId: options.supplierId }),
      ...(options.purchaseOrderId && {
        purchaseOrderId: options.purchaseOrderId,
      }),
      ...(options.kind && { kind: options.kind }),
      ...(q && {
        OR: [
          ...(grn ? [{ number: Number(grn[1]) }] : []),
          { supplierInvoiceNo: { contains: q, mode: 'insensitive' } },
          {
            supplier: {
              businessId,
              name: { contains: q, mode: 'insensitive' },
            },
          },
          {
            purchaseOrder: {
              businessId,
              orderNumber: { contains: q, mode: 'insensitive' },
            },
          },
        ],
      }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.purchaseReceipt.findMany({
        where,
        include: RECEIPT_INCLUDE,
        orderBy: [{ receivedAt: 'desc' }, { number: 'desc' }],
        take: options.limit,
        skip: options.offset,
      }),
      this.prisma.purchaseReceipt.count({ where }),
    ]);
    return {
      receipts: rows.map((r) => goodsReceiptView(r, canSeeCost)),
      total,
    };
  }

  async findById(
    businessId: string,
    id: string,
    canSeeCost: boolean,
  ): Promise<PurchaseReceiptDto> {
    const row = await this.prisma.purchaseReceipt.findFirst({
      where: { id, businessId },
      include: RECEIPT_INCLUDE,
    });
    if (!row) throw new NotFoundException('Goods receipt not found');
    return goodsReceiptView(row, canSeeCost);
  }

  /**
   * A scanned barcode (or typed SKU) → the stock item it receives into. A
   * catalog code resolves through the variant's stock link (422
   * `PO_VARIANT_NO_STOCK_LINK` when it isn't linked to one stock item);
   * otherwise the stock item's own barcode or SKU. With `purchaseOrderId`,
   * also the open line of that PO it receives into (the variant's line
   * first, else the stock item's), or null when it isn't on the order.
   */
  async lookup(
    businessId: string,
    code: string,
    purchaseOrderId: string | undefined,
    canSeeCost: boolean,
  ): Promise<GoodsReceiptLookupResponseDto> {
    const c = code.trim();
    let inventoryItemId: string | null;
    let catalogItemId: string | null = null;
    let variantId: string | null = null;
    let description: string | null = null;
    const hit = await readByCode(this.prisma, businessId, c);
    if (hit) {
      // RX-39: read only; a brand variant gets its stock link from the PO
      // or the receipt write, never from a scan.
      const resolved = await loadCatalogLines(
        this.prisma,
        businessId,
        [{ index: 0, catalogItemId: hit.item.id, variantId: hit.variantId }],
        { link: false },
      );
      const line = resolved.get(0)!;
      inventoryItemId = line.inventoryItemId;
      catalogItemId = line.catalogItemId;
      variantId = line.variantId;
      description = line.description;
    } else {
      const own = await this.prisma.inventoryItem.findFirst({
        where: {
          businessId,
          isActive: true,
          OR: [{ barcode: c }, { sku: c }],
        },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
      inventoryItemId = own?.id ?? null;
    }
    const item = inventoryItemId
      ? await this.prisma.inventoryItem.findFirst({
          where: { id: inventoryItemId, businessId, isActive: true },
          select: ITEM_SELECT,
        })
      : null;
    if (!item) {
      throw new NotFoundException({
        code: 'GRN_CODE_NOT_FOUND',
        message: `Nothing here has the code ${c}. Check the label, or add the item first.`,
        details: { code: c },
      });
    }
    let purchaseOrderItemId: string | null = null;
    let unit = unitOf(item, null);
    if (purchaseOrderId) {
      const po = await this.prisma.purchaseOrder.findFirst({
        where: { id: purchaseOrderId, businessId },
        select: { id: true },
      });
      if (!po) throw new NotFoundException('Purchase order not found');
      const open = await this.prisma.purchaseOrderItem.findMany({
        where: {
          businessId,
          purchaseOrderId: po.id,
          closedAt: null,
          inventoryItemId: item.id,
        },
        select: { id: true, variantId: true, unit: true, sortOrder: true },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      });
      const line =
        (variantId && open.find((l) => l.variantId === variantId)) || open[0];
      if (line) {
        purchaseOrderItemId = line.id;
        unit = unitOf(item, line.unit) ?? unit;
      }
    }
    const u = unit ?? { unit: item.displayUnit, factor: dec(1) };
    return {
      code: c,
      inventoryItemId: item.id,
      name: item.name,
      sku: item.sku ?? null,
      baseUnit: item.baseUnit as BaseUnit,
      displayUnit: item.displayUnit,
      unit: u.unit,
      factorBase: u.factor.toFixed(6),
      catalogItemId,
      variantId,
      description,
      lastUnitCost: canSeeCost
        ? roundPrice(dec(item.avgCostBase).mul(u.factor)).toFixed(4)
        : null,
      purchaseOrderItemId,
    };
  }

  // ── Direct receipt ───────────────────────────────────────────────────

  async createDirect(
    businessId: string,
    dto: CreateGoodsReceiptDto,
    actor: PurchaseActor,
  ): Promise<{ receipt: PurchaseReceiptDto; idempotentReplay?: boolean }> {
    if (!seesCost(actor)) {
      throw new ForbiddenException({
        code: 'STOCK_ACTION_NOT_ALLOWED',
        message:
          'Only a manager can receive without a purchase order: it needs a cost.',
        details: { field: 'unitCost' },
      });
    }
    const { idempotencyKey, ...body } = dto;
    const requestHash = requestFingerprint({ direct: body });
    if (idempotencyKey) {
      const prior = await this.replayOf(
        businessId,
        idempotencyKey,
        requestHash,
      );
      if (prior) return prior;
    }
    const charges = chargesOf(dto, true);
    const invoiceNo = dto.supplierInvoiceNo?.trim() || null;
    const [flags, biz] = await Promise.all([
      loadInventoryFlags(this.prisma, businessId),
      this.prisma.business.findUnique({
        where: { id: businessId },
        select: { timezone: true },
      }),
    ]);
    const timeZone =
      biz?.timezone && isValidTimeZone(biz.timezone) ? biz.timezone : 'UTC';
    const invoiceDate = invoiceDateOf(dto.supplierInvoiceDate, timeZone);
    const lines = await this.resolveDirectLines(businessId, dto);
    const shares = landedShares(lines, charges);
    const goodsValue = lines.reduce((s, l) => s.add(l.value), ZERO);
    assertReceiptSize(goodsValue, charges);
    // A direct receipt has no PO an owner approved: above the approval
    // threshold it is the owner's to post (the PO path's guard, B2).
    const threshold = flags.settings.poApprovalThreshold;
    if (
      threshold > 0 &&
      goodsValue.add(charges.total).gt(threshold) &&
      !canOverrideReceiptCost(actor.role)
    ) {
      throw new ForbiddenException({
        code: 'GRN_APPROVAL_REQUIRED',
        message: `This receipt is above the ${threshold} approval limit. Raise a purchase order for an owner to approve, or ask an owner to receive it.`,
        details: { threshold: String(threshold) },
      });
    }
    const damagedValue = lines.reduce((s, l) => s.add(l.damagedValue), ZERO);

    let result: {
      receiptId: string;
      stockStates: Awaited<ReturnType<StockAvailabilityService['recompute']>>;
    };
    try {
      result = await this.prisma.$transaction(async (tx) => {
        const supplier = await this.suppliers.assertUsable(
          tx,
          businessId,
          dto.supplierId,
        );
        // An item archived since the lines were resolved can't take stock.
        const ids = [...new Set(lines.map((l) => l.item.id))];
        const live = await tx.inventoryItem.findMany({
          where: { id: { in: ids }, businessId, isActive: true },
          select: { id: true },
        });
        if (live.length !== ids.length) {
          throw lineInvalid(
            0,
            'unknown',
            'An item on this receipt was archived just now. Reload and try again.',
          );
        }
        const number = await nextGoodsReceiptNumber(tx, businessId);
        const grnNumber = formatGoodsReceiptNumber(number);
        const receipt = await tx.purchaseReceipt.create({
          data: {
            businessId,
            purchaseOrderId: null,
            kind: 'direct',
            number,
            supplierId: supplier.id,
            supplierInvoiceNo: invoiceNo,
            supplierInvoiceDate: invoiceDate,
            freightAmount: charges.freight.toFixed(2),
            otherCharges: charges.other.toFixed(2),
            landedBasis: charges.basis,
            goodsValue: goodsValue.toFixed(2),
            landedValue: goodsValue.add(charges.total).toFixed(2),
            damagedValue: damagedValue.toFixed(2),
            idempotencyKey: idempotencyKey ?? null,
            requestHash,
            receivedBy: actor.userId,
            receivedByName: actor.name,
            note: dto.note?.trim() || null,
          },
          select: { id: true },
        });
        const movements: Parameters<typeof postMovements>[2][number][] = [];
        for (const [i, l] of lines.entries()) {
          const landed = shares[i];
          const unitCostBase = postedUnitCostBase(
            l.value,
            landed,
            l.qtyBase,
            l.unitCost,
            l.factor,
          );
          const row = await tx.purchaseReceiptLine.create({
            select: { id: true },
            data: {
              businessId,
              receiptId: receipt.id,
              purchaseOrderItemId: null,
              inventoryItemId: l.item.id,
              catalogItemId: l.catalogItemId,
              variantId: l.variantId,
              description: l.description,
              unit: l.unit,
              qty: l.qty.toFixed(3),
              qtyBase: l.qtyBase.toFixed(3),
              unitCost: l.unitCost.toFixed(4),
              unitCostBase: unitCostBase.toFixed(6),
              value: l.value.toFixed(2),
              landedCost: landed.toFixed(2),
              damagedQty: l.damaged.toFixed(3),
              damagedValue: l.damagedValue.toFixed(2),
              varianceValue: '0',
              receivedTotalBase: l.qtyBase.toFixed(3),
              variancePct: '0',
              verdict: 'within',
              note: l.note,
            },
          });
          if (!l.stocked) continue;
          movements.push({
            inventoryItemId: l.item.id,
            kind: 'receive',
            qtyBase: l.qtyBase,
            unitCostBase,
            sourceType: 'po_receipt_line',
            sourceId: row.id,
            reason: `Received on ${grnNumber} from ${supplier.name}`,
            reference: receipt.id,
            performedById: actor.userId,
            performedBy: actor.name,
          });
        }
        await postMovements(tx, businessId, movements);
        // RX-29: the GRN reaches the books (stock in against Goods received,
        // not invoiced), in the receive's own transaction.
        await enqueueAccounting(tx, {
          businessId,
          docType: 'goods_receipt',
          docId: receipt.id,
        });
        await tx.auditLog.create({
          data: {
            businessId,
            userId: actor.userId,
            action: 'CREATE',
            resource: 'goods_receipt',
            resourceId: receipt.id,
            details: {
              action: 'receive_direct',
              grnNumber,
              supplierId: supplier.id,
              lineCount: lines.length,
              goodsValue: goodsValue.toFixed(2),
              landedCharges: charges.total.toFixed(2),
            } as object,
            ipAddress: actor.context?.ipAddress,
            userAgent: actor.context?.userAgent,
          },
        });
        const stockStates = await this.availability.recompute(
          tx,
          businessId,
          { inventoryItemIds: movements.map((m) => m.inventoryItemId) },
          flags.settings.lowPortionThreshold,
        );
        return { receiptId: receipt.id, stockStates };
      });
    } catch (err) {
      // The same key twice at once: the unique index picked a winner.
      if (idempotencyKey && isUniqueViolation(err)) {
        const prior = await this.replayOf(
          businessId,
          idempotencyKey,
          requestHash,
        );
        if (prior) return prior;
      }
      throw err;
    }
    if (flags.enabled)
      emitCatalogStockState(this.eventEmitter, businessId, result.stockStates);
    const receipt = await this.findById(businessId, result.receiptId, true);
    this.logger.log(`Direct receipt ${receipt.grnNumber} for ${businessId}`);
    return { receipt };
  }

  private async replayOf(
    businessId: string,
    key: string,
    requestHash: string,
  ): Promise<{ receipt: PurchaseReceiptDto; idempotentReplay: true } | null> {
    const prior = await this.prisma.purchaseReceipt.findFirst({
      where: { businessId, idempotencyKey: key },
      select: { id: true, kind: true, requestHash: true },
    });
    if (!prior) return null;
    if (prior.kind !== 'direct' || prior.requestHash !== requestHash) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message:
          'This receive key was already used for a different delivery. Start a new receive.',
      });
    }
    return {
      receipt: await this.findById(businessId, prior.id, true),
      idempotentReplay: true,
    };
  }

  /** Each direct line → its stock item, unit and amounts (server-side). */
  private async resolveDirectLines(
    businessId: string,
    dto: CreateGoodsReceiptDto,
  ) {
    const refs: Array<CatalogLineRef & { index: number }> = [];
    dto.lines.forEach((l, index) => {
      if (!!l.inventoryItemId === !!l.catalogItemId) {
        throw lineInvalid(
          index,
          'one_of',
          'Each line receives one stock item or one catalog product.',
        );
      }
      if (l.variantId && !l.catalogItemId) {
        throw lineInvalid(
          index,
          'variant_without_item',
          'A variant needs its product. Pick it again.',
        );
      }
      if (l.catalogItemId) {
        refs.push({
          index,
          catalogItemId: l.catalogItemId,
          variantId: l.variantId ?? null,
        });
      }
    });
    const catalog = refs.length
      ? await loadCatalogLines(this.prisma, businessId, refs)
      : new Map<number, ResolvedCatalogLine>();
    const stockId = (index: number): string =>
      dto.lines[index].inventoryItemId ?? catalog.get(index)!.inventoryItemId;
    const ids = [...new Set(dto.lines.map((_, i) => stockId(i)))];
    const found = await this.prisma.inventoryItem.findMany({
      where: { id: { in: ids }, businessId, isActive: true },
      select: ITEM_SELECT,
    });
    const byId = new Map(found.map((f) => [f.id, f]));
    const seen = new Set<string>();
    return dto.lines.map((l, index) => {
      const cat = catalog.get(index) ?? null;
      const item = byId.get(stockId(index));
      if (!item) {
        throw lineInvalid(
          index,
          'unknown',
          'A line names an item that is not in your stock. Pick it again.',
        );
      }
      if (seen.has(item.id)) {
        throw lineInvalid(
          index,
          'duplicate',
          `${item.name} is on this receipt twice. Enter it once with the total.`,
        );
      }
      seen.add(item.id);
      const u = unitOf(item, l.unit);
      if (!u) {
        throw new UnprocessableEntityException({
          code: 'UNIT_INCOMPATIBLE',
          message: `${l.unit} isn’t a unit of ${item.name}. Pick one of its units.`,
          details: { index, field: 'unit' },
        });
      }
      const qty = roundQty(dec(l.quantity));
      const damaged = roundQty(dec(l.damagedQuantity ?? 0));
      if (qty.isZero() && damaged.isZero()) {
        throw lineInvalid(
          index,
          'nothing',
          `Enter what arrived of ${item.name}.`,
        );
      }
      const qtyBase = roundQty(qty.mul(u.factor));
      if (qty.gt(0) && qtyBase.lte(0)) {
        throw new UnprocessableEntityException({
          code: 'UNIT_INCOMPATIBLE',
          message: 'That quantity is too small for this unit.',
          details: { index, field: 'quantity' },
        });
      }
      const unitCost = roundPrice(dec(l.unitCost));
      return {
        item,
        catalogItemId: cat?.catalogItemId ?? null,
        variantId: cat?.variantId ?? null,
        description: cat?.description ?? null,
        unit: u.unit,
        factor: u.factor,
        qty,
        qtyBase,
        unitCost,
        value: roundMoney(qty.mul(unitCost)),
        damaged,
        damagedValue: roundMoney(damaged.mul(unitCost)),
        stocked: item.trackStock && qtyBase.gt(0),
        note: l.note?.trim() || null,
      };
    });
  }
}
