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
import { randomUUID } from 'crypto';
import {
  canEnterPurchaseReturn,
  checkGstin,
  formatGoodsReceiptNumber,
  formatPurchaseBillNumber,
  registeredGstinOf,
  type PurchaseReturnKind,
  type PurchaseReturnReason,
  type PurchaseReturnSource,
} from '@ocopus/domain';
import { enqueueAccounting } from 'src/lib/accounting';
import { requestFingerprint } from 'src/lib/common/utils/idempotency.util';
import {
  formatDateOnlyInTz,
  isValidTimeZone,
} from 'src/lib/common/utils/date.util';
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import {
  dec,
  isBaseUnit,
  unitFactor,
  ZERO,
  type Decimal,
} from 'src/lib/inventory';
import { PdfService } from 'src/lib/common/services/pdf.service';
import {
  loadInventoryFlags,
  lockItemsForRevaluation,
  postPurchaseReturns,
  StockAvailabilityService,
} from 'src/modules/inventory';
import { PrismaService } from 'src/modules/prisma';
import { issueGstNoteNumberInTx } from 'src/modules/tax';
import {
  computeBillReturn,
  computeStockReturn,
  returnableOf,
  type BillLineSource,
  type ComputedReturn,
  type ReturnItemOnHand,
  type ReturnLineInput,
  type StockItemSource,
} from './purchase-return-core';
import { purchaseTaxContextOf } from './purchase-tax';
import { addressLinesOf } from './purchase-order-pdf';
import { debitNotePdfDoc } from './purchase-return-pdf';
import type {
  CreatePurchaseReturnDto,
  PurchaseReturnDto,
  PurchaseReturnLineDto,
  PurchaseReturnPreviewDto,
  PurchaseReturnReturnableResponseDto,
  ReturnableBillDto,
} from './dto';
import type { PurchaseActor } from './purchase-order.service';

type Db = Prisma.TransactionClient | PrismaService;

const RETURN_INCLUDE = {
  supplier: { select: { id: true, name: true } },
  bill: { select: { id: true, number: true } },
  lines: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
} satisfies Prisma.PurchaseReturnInclude;

type LoadedReturn = Prisma.PurchaseReturnGetPayload<{
  include: typeof RETURN_INCLUDE;
}>;

const BILL_LINE_SELECT = {
  id: true,
  billId: true,
  kind: true,
  receiptId: true,
  receiptLineId: true,
  inventoryItemId: true,
  description: true,
  hsnCode: true,
  unit: true,
  qty: true,
  matchedQty: true,
  unitPrice: true,
  grnUnitCost: true,
  taxableValue: true,
  gstRate: true,
  cgstAmount: true,
  sgstAmount: true,
  igstAmount: true,
  itcEligible: true,
  revaluedAmount: true,
  returnedStockQty: true,
  returnedDamagedQty: true,
  returnedTaxable: true,
  returnedCgst: true,
  returnedSgst: true,
  returnedIgst: true,
  returnedRevalued: true,
  receipt: { select: { number: true } },
  receiptLine: {
    select: {
      qty: true,
      qtyBase: true,
      unitCostBase: true,
      damagedQty: true,
      returnedDamagedQty: true,
    },
  },
} satisfies Prisma.PurchaseBillLineSelect;

type BillLineRow = Prisma.PurchaseBillLineGetPayload<{
  select: typeof BILL_LINE_SELECT;
}>;

const money = (v: Prisma.Decimal | string | number) => dec(v).toFixed(2);
const dateKey = (d: Date) => d.toISOString().slice(0, 10);

function billLineSourceOf(l: BillLineRow): BillLineSource | null {
  const r = l.receiptLine;
  if (l.kind !== 'goods' || !r || !l.receiptLineId || !l.inventoryItemId)
    return null;
  const rq = dec(r.qty);
  return {
    billLineId: l.id,
    receiptLineId: l.receiptLineId,
    inventoryItemId: l.inventoryItemId,
    description: l.description,
    hsnCode: l.hsnCode,
    unit: l.unit,
    qty: dec(l.qty),
    matchedQty: dec(l.matchedQty),
    factor: rq.gt(0) ? dec(r.qtyBase).div(rq) : dec(1),
    unitPrice: dec(l.unitPrice),
    grnUnitCost: dec(l.grnUnitCost ?? 0),
    landedUnitCostBase: dec(r.unitCostBase),
    taxable: dec(l.taxableValue),
    gstRate: dec(l.gstRate),
    cgst: dec(l.cgstAmount),
    sgst: dec(l.sgstAmount),
    igst: dec(l.igstAmount),
    itcEligible: l.itcEligible,
    revalued: dec(l.revaluedAmount),
    returnedStockQty: dec(l.returnedStockQty),
    returnedDamagedQty: dec(l.returnedDamagedQty),
    returnedTaxable: dec(l.returnedTaxable),
    returnedCgst: dec(l.returnedCgst),
    returnedSgst: dec(l.returnedSgst),
    returnedIgst: dec(l.returnedIgst),
    returnedRevalued: dec(l.returnedRevalued),
    receiptDamagedQty: dec(r.damagedQty),
    receiptReturnedDamagedQty: dec(r.returnedDamagedQty),
  };
}

interface Prepared {
  kind: PurchaseReturnKind;
  supplier: { id: string; name: string; stateCode: string | null };
  supplierGstin: string | null;
  placeOfSupply: string | null;
  timeZone: string;
  reasonCode: PurchaseReturnReason;
  note: string | null;
}

interface BillHead {
  id: string;
  number: number;
  supplierInvoiceNo: string;
  supplierInvoiceDate: Date;
  supplierGstin: string | null;
  supplierStateCode: string | null;
  placeOfSupply: string | null;
  supplyType: 'intra' | 'inter' | null;
}

/**
 * Purchase returns / debit notes (RX-06, retail-erp-plan §6 lane A): goods
 * sent back to the supplier from a posted bill (good goods from stock, or
 * the receipt's damaged pieces the bill charged for) or from stock without a
 * bill. The arithmetic is `purchase-return-core.ts`.
 *
 * Every query is scoped by `businessId`. Create is one transaction, locking
 * the bill `FOR UPDATE`, its named lines, their receipt lines, then the
 * items (`FOR UPDATE`, id order): receipt lines → items is the order a
 * bill's create takes too, and the bill row is the one its release and
 * cancel take first, so no two of them wait on each other in a cycle. What a line can still
 * return is decided on those locked rows, so two returns racing for one
 * bill line can't both take the last piece. Then: the debit note number
 * (note series row lock, last, as refunds and transfers take it), the
 * return and its lines, the bill lines' and receipt lines' returned
 * counters, the goods out of stock (`postPurchaseReturns`, one row per
 * item), the accounting outbox row (`debit_note`) and the audit row. A
 * refused return rolls the number back, so the series has no gaps.
 */
@Injectable()
export class PurchaseReturnService {
  private readonly logger = new Logger(PurchaseReturnService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly availability: StockAvailabilityService,
    private readonly eventEmitter: EventEmitter2,
    private readonly pdf: PdfService,
  ) {}

  // ── Reads ────────────────────────────────────────────────────────────

  async list(
    businessId: string,
    options: {
      kind?: string;
      supplierId?: string;
      billId?: string;
      q?: string;
      limit: number;
      offset: number;
    },
  ): Promise<{ returns: PurchaseReturnDto[]; total: number }> {
    const q = options.q?.trim();
    const where: Prisma.PurchaseReturnWhereInput = {
      businessId,
      ...(options.kind && { kind: options.kind }),
      ...(options.supplierId && { supplierId: options.supplierId }),
      ...(options.billId && { billId: options.billId }),
      ...(q && {
        OR: [
          { debitNoteNumber: { contains: q, mode: 'insensitive' } },
          { againstInvoiceNo: { contains: q, mode: 'insensitive' } },
          {
            supplier: {
              businessId,
              name: { contains: q, mode: 'insensitive' },
            },
          },
        ],
      }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.purchaseReturn.findMany({
        where,
        include: RETURN_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: options.limit,
        skip: options.offset,
      }),
      this.prisma.purchaseReturn.count({ where }),
    ]);
    return { returns: rows.map((r) => this.view(r)), total };
  }

  async findById(businessId: string, id: string): Promise<PurchaseReturnDto> {
    const row = await this.prisma.purchaseReturn.findFirst({
      where: { id, businessId },
      include: RETURN_INCLUDE,
    });
    if (!row) throw this.notFound();
    return this.view(row);
  }

  /**
   * Posted bills' goods lines with what each can still send back: one bill,
   * or every posted bill that billed lines of one goods receipt.
   */
  async returnable(
    businessId: string,
    query: { billId?: string; receiptId?: string },
  ): Promise<PurchaseReturnReturnableResponseDto> {
    if (!query.billId && !query.receiptId) {
      throw new UnprocessableEntityException({
        code: 'PURCHASE_RETURN_BILL_INVALID',
        message: 'Pick the bill or the goods receipt to return from.',
        details: { field: 'billId' },
      });
    }
    const lines = await this.prisma.purchaseBillLine.findMany({
      where: {
        businessId,
        kind: 'goods',
        ...(query.billId && { billId: query.billId }),
        ...(query.receiptId && { receiptId: query.receiptId }),
        bill: { businessId, status: 'posted' },
      },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      take: 500,
      select: {
        ...BILL_LINE_SELECT,
        bill: {
          select: {
            id: true,
            number: true,
            supplierInvoiceNo: true,
            supplierInvoiceDate: true,
            supplyType: true,
            supplier: { select: { id: true, name: true } },
          },
        },
      },
    });
    const bills = new Map<string, ReturnableBillDto>();
    for (const l of lines) {
      const src = billLineSourceOf(l);
      if (!src) continue;
      const b = l.bill;
      let entry = bills.get(b.id);
      if (!entry) {
        entry = {
          billId: b.id,
          billNumber: formatPurchaseBillNumber(b.number),
          supplier: { id: b.supplier.id, name: b.supplier.name },
          supplierInvoiceNo: b.supplierInvoiceNo,
          supplierInvoiceDate: dateKey(b.supplierInvoiceDate),
          supplyType:
            b.supplyType === 'intra' || b.supplyType === 'inter'
              ? b.supplyType
              : null,
          lines: [],
        };
        bills.set(b.id, entry);
      }
      const r = returnableOf(src);
      entry.lines.push({
        billLineId: l.id,
        receiptId: l.receiptId,
        receiptLineId: src.receiptLineId,
        grnNumber: formatGoodsReceiptNumber(l.receipt.number),
        inventoryItemId: src.inventoryItemId,
        description: src.description,
        unit: src.unit,
        qty: src.qty.toFixed(3),
        unitPrice: src.unitPrice.toFixed(4),
        gstRate: src.gstRate.toFixed(2),
        itcEligible: src.itcEligible,
        returnedQty: src.returnedStockQty
          .add(src.returnedDamagedQty)
          .toFixed(3),
        returnableStock: r.stock.toFixed(3),
        returnableDamaged: r.damaged.toFixed(3),
      });
    }
    return {
      bills: [...bills.values()].sort((a, b) =>
        b.billNumber.localeCompare(a.billNumber),
      ),
    };
  }

  // ── Preview and create ───────────────────────────────────────────────

  /** What the return would be (value, tax, ITC reversal), writing nothing. */
  async preview(
    businessId: string,
    dto: CreatePurchaseReturnDto,
    actor: PurchaseActor,
  ): Promise<PurchaseReturnPreviewDto> {
    this.assertCanEnter(actor);
    // The preview shows the value as quantities are typed, before the
    // reason's note is written (QA INV-5): it writes nothing, so the note
    // is only required on create.
    const prep = await this.prepare(this.prisma, businessId, dto, {
      requireNote: false,
    });
    const { computed, bill } = await this.compute(
      this.prisma,
      businessId,
      dto,
      prep,
      false,
    );
    return {
      kind: prep.kind,
      supplyType: bill?.supplyType ?? null,
      ...this.totalsData(computed),
      lines: computed.lines.map((l) => this.lineView(null, l)),
    };
  }

  async create(
    businessId: string,
    dto: CreatePurchaseReturnDto,
    actor: PurchaseActor,
  ): Promise<{
    purchaseReturn: PurchaseReturnDto;
    idempotentReplay?: boolean;
  }> {
    this.assertCanEnter(actor);
    const { idempotencyKey, ...body } = dto;
    const requestHash = requestFingerprint({ purchaseReturn: body });
    if (idempotencyKey) {
      const prior = await this.replayOf(
        businessId,
        idempotencyKey,
        requestHash,
      );
      if (prior) return prior;
    }
    const prep = await this.prepare(this.prisma, businessId, dto);
    const flags = await loadInventoryFlags(this.prisma, businessId);

    let result: {
      id: string;
      stockStates: Awaited<ReturnType<StockAvailabilityService['recompute']>>;
    };
    try {
      result = await this.prisma.$transaction(async (tx) => {
        // RX-07: the supplier row first (FOR SHARE: payments take it FOR
        // UPDATE before the bill, so the order is supplier → bill here too),
        // so the opening payable can't be edited under a new debit note.
        await tx.$queryRaw`SELECT "id" FROM "suppliers"
          WHERE "business_id" = ${businessId} AND "id" = ${prep.supplier.id} FOR SHARE`;
        const { computed, bill } = await this.compute(
          tx,
          businessId,
          dto,
          prep,
          true,
        );
        const now = new Date();
        const note = await issueGstNoteNumberInTx(
          tx,
          businessId,
          'debit_note',
          now,
        );
        if (!note) throw new NotFoundException('Business not found');
        const t = computed.totals;
        const created = await tx.purchaseReturn.create({
          select: { id: true },
          data: {
            businessId,
            supplierId: prep.supplier.id,
            kind: prep.kind,
            billId: bill?.id ?? null,
            debitNoteNumber: note.number,
            debitNoteFinancialYear: note.financialYear,
            debitNoteDate: new Date(
              `${formatDateOnlyInTz(now, prep.timeZone)}T00:00:00.000Z`,
            ),
            reasonCode: prep.reasonCode,
            note: prep.note,
            supplierGstin: bill ? bill.supplierGstin : prep.supplierGstin,
            supplierStateCode: bill
              ? bill.supplierStateCode
              : prep.supplier.stateCode,
            placeOfSupply: bill ? bill.placeOfSupply : prep.placeOfSupply,
            supplyType: bill?.supplyType ?? null,
            againstInvoiceNo: bill?.supplierInvoiceNo ?? null,
            againstInvoiceDate: bill?.supplierInvoiceDate ?? null,
            ...this.totalsData(computed),
            idempotencyKey: idempotencyKey ?? null,
            requestHash,
            createdBy: actor.userId,
            createdByName: actor.name,
          },
        });
        const lineIds = computed.lines.map(() => randomUUID());
        await tx.purchaseReturnLine.createMany({
          data: computed.lines.map((l, i) => ({
            id: lineIds[i],
            businessId,
            returnId: created.id,
            sortOrder: i,
            source: l.source,
            billLineId: l.billLineId,
            receiptLineId: l.receiptLineId,
            inventoryItemId: l.inventoryItemId,
            description: l.description,
            hsnCode: l.hsnCode,
            unit: l.unit,
            qty: l.qty.toFixed(3),
            qtyBase: l.qtyBase.toFixed(3),
            unitPrice: l.unitPrice.toFixed(4),
            taxableValue: l.taxable.toFixed(2),
            gstRate: l.gstRate.toFixed(2),
            cgstAmount: l.cgst.toFixed(2),
            sgstAmount: l.sgst.toFixed(2),
            igstAmount: l.igst.toFixed(2),
            itcReversed: l.itcReversed,
            stockValue: l.stockValue.toFixed(2),
            revaluationReversed: l.revaluationReversed.toFixed(2),
            varianceAccountAmount: l.varianceAccount.toFixed(2),
          })),
        });
        // What the bill lines and receipt lines gave back, under their locks.
        for (const l of computed.lines) {
          if (!l.billLineId) continue;
          const stockQty = l.source === 'stock' ? l.qty : ZERO;
          const damagedQty = l.source === 'damaged' ? l.qty : ZERO;
          await tx.$executeRaw`UPDATE "purchase_bill_lines" SET
              "returned_stock_qty" = "returned_stock_qty" + ${stockQty.toFixed(3)}::numeric,
              "returned_damaged_qty" = "returned_damaged_qty" + ${damagedQty.toFixed(3)}::numeric,
              "returned_taxable" = "returned_taxable" + ${l.taxable.toFixed(2)}::numeric,
              "returned_cgst" = "returned_cgst" + ${l.cgst.toFixed(2)}::numeric,
              "returned_sgst" = "returned_sgst" + ${l.sgst.toFixed(2)}::numeric,
              "returned_igst" = "returned_igst" + ${l.igst.toFixed(2)}::numeric,
              "returned_revalued" = "returned_revalued" + ${l.revaluationReversed.toFixed(2)}::numeric
            WHERE "business_id" = ${businessId} AND "id" = ${l.billLineId}`;
          if (l.source === 'damaged' && l.receiptLineId) {
            await tx.$executeRaw`UPDATE "purchase_receipt_lines" SET
                "returned_damaged_qty" = "returned_damaged_qty" + ${l.qty.toFixed(3)}::numeric
              WHERE "business_id" = ${businessId} AND "id" = ${l.receiptLineId}`;
          }
        }
        // Out of stock: one row per item (the split floored each item's
        // value on its exact locked numbers, so it moves once by the sum).
        const tracked = await this.trackedItems(
          tx,
          businessId,
          computed.lines.map((l) => l.inventoryItemId),
        );
        const byItem = new Map<
          string,
          { qtyBase: Decimal; value: Decimal; sourceId: string }
        >();
        computed.lines.forEach((l, i) => {
          if (l.source !== 'stock' || !tracked.has(l.inventoryItemId)) return;
          const prior = byItem.get(l.inventoryItemId);
          byItem.set(l.inventoryItemId, {
            qtyBase: (prior?.qtyBase ?? ZERO).add(l.qtyBase),
            value: (prior?.value ?? ZERO).add(l.stockValue),
            sourceId: prior?.sourceId ?? lineIds[i],
          });
        });
        await postPurchaseReturns(
          tx,
          businessId,
          [...byItem].map(([inventoryItemId, m]) => ({
            inventoryItemId,
            qtyBase: m.qtyBase,
            value: m.value,
            sourceId: m.sourceId,
            reason: `Returned to supplier on ${note.number}`,
            reference: note.number,
            performedById: actor.userId,
            performedBy: actor.name,
          })),
        );
        await enqueueAccounting(tx, {
          businessId,
          docType: 'debit_note',
          docId: created.id,
        });
        await tx.auditLog.create({
          data: {
            businessId,
            userId: actor.userId,
            action: 'CREATE',
            resource: 'purchase_return',
            resourceId: created.id,
            details: {
              action: 'purchase_returned',
              debitNoteNumber: note.number,
              kind: prep.kind,
              supplierId: prep.supplier.id,
              billId: bill?.id ?? null,
              lineCount: computed.lines.length,
              totalAmount: t.total.toFixed(2),
              stockValue: t.stockValue.toFixed(2),
            } as object,
            ipAddress: actor.context?.ipAddress,
            userAgent: actor.context?.userAgent,
          },
        });
        const stockStates = byItem.size
          ? await this.availability.recompute(
              tx,
              businessId,
              { inventoryItemIds: [...byItem.keys()] },
              flags.settings.lowPortionThreshold,
            )
          : [];
        return { id: created.id, stockStates };
      });
    } catch (err) {
      // The same key twice at once: the first committed, and the second
      // either hit the unique index or (waiting on the first's locks)
      // recomputed on its counters and found nothing left. Either way it is
      // a retry of a return that exists: replay it.
      if (idempotencyKey) {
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
    const purchaseReturn = await this.findById(businessId, result.id);
    this.logger.log(
      `Debit note ${purchaseReturn.debitNoteNumber} (${purchaseReturn.kind}) for ${businessId}`,
    );
    return { purchaseReturn };
  }

  // ── Debit note PDF ───────────────────────────────────────────────────

  /** The debit note as a PDF (`INV2627-D000001.pdf`). Never bank details. */
  async pdfFor(
    businessId: string,
    id: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const doc = await this.findById(businessId, id);
    const [business, supplier] = await Promise.all([
      this.prisma.business.findUnique({
        where: { id: businessId },
        select: { name: true, address: true, settings: true, currency: true },
      }),
      this.prisma.supplier.findFirst({
        where: { id: doc.supplier.id, businessId },
        select: {
          name: true,
          address: true,
          city: true,
          pincode: true,
          stateCode: true,
        },
      }),
    ]);
    if (!business) throw new NotFoundException('Business not found');
    const gstin = registeredGstinOf(business.settings);
    const buffer = await this.pdf.render(
      debitNotePdfDoc({
        doc,
        issuer: {
          name: business.name,
          addressLines: addressLinesOf(business.address),
          gstin,
          stateCode: doc.placeOfSupply ?? (gstin ? gstin.slice(0, 2) : null),
        },
        supplier: {
          name: supplier?.name ?? doc.supplier.name,
          addressLines: supplier
            ? [
                supplier.address ?? '',
                [supplier.city, supplier.pincode].filter(Boolean).join(' '),
              ].filter((l) => l.trim())
            : [],
          gstin: doc.supplierGstin,
          stateCode: doc.supplierStateCode ?? supplier?.stateCode ?? null,
        },
        currency: business.currency || 'INR',
        renderedAt: new Date(doc.createdAt),
      }),
    );
    return {
      buffer,
      filename: `${doc.debitNoteNumber.replace(/[^A-Za-z0-9-]/g, '-')}.pdf`,
    };
  }

  // ── Internals ────────────────────────────────────────────────────────

  private assertCanEnter(actor: PurchaseActor): void {
    // No role = the system or an owner-scoped agent.
    if (actor.role != null && !canEnterPurchaseReturn(actor.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Only a manager can send goods back to a supplier.',
        details: { required: 'manager' },
      });
    }
  }

  /** Everything about the return that doesn't depend on locked rows. */
  private async prepare(
    db: Db,
    businessId: string,
    dto: CreatePurchaseReturnDto,
    opts: { requireNote: boolean } = { requireNote: true },
  ): Promise<Prepared> {
    const [biz, supplier] = await Promise.all([
      db.business.findUnique({
        where: { id: businessId },
        select: { timezone: true, settings: true },
      }),
      db.supplier.findFirst({
        where: { id: dto.supplierId, businessId },
        select: { id: true, name: true, stateCode: true, taxId: true },
      }),
    ]);
    if (!supplier) {
      throw new UnprocessableEntityException({
        code: 'SUPPLIER_INVALID',
        message: 'That supplier is not on this business. Pick another.',
        details: { field: 'supplierId' },
      });
    }
    const kind: PurchaseReturnKind = dto.billId ? 'bill' : 'stock';
    const note = dto.note?.trim() || null;
    if (
      opts.requireNote &&
      !note &&
      (kind === 'stock' || dto.reasonCode === 'other')
    ) {
      throw new UnprocessableEntityException({
        code: 'PURCHASE_RETURN_REASON_REQUIRED',
        message:
          kind === 'stock'
            ? 'Say why these goods go back without a bill.'
            : 'Say why the goods go back.',
        details: { field: 'note' },
      });
    }
    const gstin = checkGstin(supplier.taxId);
    return {
      kind,
      supplier: {
        id: supplier.id,
        name: supplier.name,
        stateCode: supplier.stateCode,
      },
      supplierGstin: gstin.valid ? gstin.gstin : null,
      placeOfSupply: purchaseTaxContextOf(biz?.settings).placeOfSupply,
      timeZone:
        biz?.timezone && isValidTimeZone(biz.timezone) ? biz.timezone : 'UTC',
      reasonCode: dto.reasonCode,
      note,
    };
  }

  /**
   * Read (and when `lock`, lock in order) the bill, its named lines, their
   * receipt lines and the items, and compute the return.
   */
  private async compute(
    db: Db,
    businessId: string,
    dto: CreatePurchaseReturnDto,
    prep: Prepared,
    lock: boolean,
  ): Promise<{ computed: ComputedReturn; bill: BillHead | null }> {
    const inputs: ReturnLineInput[] = dto.lines.map((l) => ({
      billLineId: l.billLineId,
      source: l.source,
      inventoryItemId: l.inventoryItemId,
      quantity: l.quantity,
    }));
    if (prep.kind === 'stock') {
      const ids = [
        ...new Set(
          dto.lines.flatMap((l) =>
            l.inventoryItemId ? [l.inventoryItemId] : [],
          ),
        ),
      ];
      await this.assertNotOnABill(db, businessId, prep.supplier.id, dto);
      const items = await this.stockItems(db, businessId, ids, lock);
      return { computed: computeStockReturn(inputs, items), bill: null };
    }

    const bill = await this.billHead(db, businessId, dto.billId ?? '', lock);
    if (bill.supplierId !== prep.supplier.id) {
      throw new UnprocessableEntityException({
        code: 'PURCHASE_RETURN_BILL_INVALID',
        message: 'That bill is from another supplier. Pick the bill again.',
        details: { field: 'billId' },
      });
    }
    if (bill.status !== 'posted') {
      throw new UnprocessableEntityException({
        code: 'PURCHASE_RETURN_BILL_INVALID',
        message:
          bill.status === 'held'
            ? 'This bill is held. Cancel it instead, or return after the owner releases it.'
            : 'This bill is cancelled: there is nothing on it to return.',
        details: { field: 'billId', status: bill.status },
      });
    }
    const lineIds = [
      ...new Set(
        dto.lines.flatMap((l) => (l.billLineId ? [l.billLineId] : [])),
      ),
    ].sort();
    if (lock && lineIds.length) {
      await db.$queryRaw`
        SELECT "id" FROM "purchase_bill_lines"
         WHERE "business_id" = ${businessId} AND "bill_id" = ${bill.id}
           AND "id" IN (${Prisma.join(lineIds)})
         ORDER BY "id" FOR UPDATE`;
    }
    const rows = lineIds.length
      ? await db.purchaseBillLine.findMany({
          where: { businessId, billId: bill.id, id: { in: lineIds } },
          select: BILL_LINE_SELECT,
        })
      : [];
    const receiptLineIds = [
      ...new Set(
        rows.flatMap((r) => (r.receiptLineId ? [r.receiptLineId] : [])),
      ),
    ].sort();
    let fresh = rows;
    if (lock && receiptLineIds.length) {
      await db.$queryRaw`
        SELECT "id" FROM "purchase_receipt_lines"
         WHERE "business_id" = ${businessId} AND "id" IN (${Prisma.join(receiptLineIds)})
         ORDER BY "id" FOR UPDATE`;
      // Re-read the receipt lines' counters now that they are locked.
      fresh = await db.purchaseBillLine.findMany({
        where: { businessId, billId: bill.id, id: { in: lineIds } },
        select: BILL_LINE_SELECT,
      });
    }
    const sources = new Map<string, BillLineSource>();
    for (const r of fresh) {
      const s = billLineSourceOf(r);
      if (s) sources.set(s.billLineId, s);
    }
    const itemIds = [...sources.values()].map((s) => s.inventoryItemId);
    const items: Map<string, ReturnItemOnHand> = lock
      ? await lockItemsForRevaluation(db, businessId, itemIds)
      : await this.readItems(db, businessId, itemIds);
    return {
      computed: computeBillReturn(inputs, sources, items),
      bill: {
        id: bill.id,
        number: bill.number,
        supplierInvoiceNo: bill.supplierInvoiceNo,
        supplierInvoiceDate: bill.supplierInvoiceDate,
        supplierGstin: bill.supplierGstin,
        supplierStateCode: bill.supplierStateCode,
        placeOfSupply: bill.placeOfSupply,
        supplyType:
          bill.supplyType === 'intra' || bill.supplyType === 'inter'
            ? bill.supplyType
            : null,
      },
    };
  }

  /**
   * Goods this supplier billed (a posted bill line with something left to
   * return from stock) go back against that bill, not without one: a return
   * without a bill touches no bill line, so the same pieces could otherwise
   * go back twice (once here, once on the bill with GST and ITC reversed).
   */
  private async assertNotOnABill(
    db: Db,
    businessId: string,
    supplierId: string,
    dto: CreatePurchaseReturnDto,
  ): Promise<void> {
    const ids = [
      ...new Set(
        dto.lines.flatMap((l) =>
          l.inventoryItemId ? [l.inventoryItemId] : [],
        ),
      ),
    ];
    if (!ids.length) return;
    const billed = await db.purchaseBillLine.findMany({
      where: {
        businessId,
        kind: 'goods',
        inventoryItemId: { in: ids },
        bill: { businessId, supplierId, status: 'posted' },
      },
      select: {
        inventoryItemId: true,
        matchedQty: true,
        returnedStockQty: true,
        bill: { select: { id: true, number: true } },
      },
      take: 200,
    });
    const open = billed.find((l) =>
      dec(l.matchedQty).gt(dec(l.returnedStockQty)),
    );
    if (!open) return;
    const index = dto.lines.findIndex(
      (l) => l.inventoryItemId === open.inventoryItemId,
    );
    const billNumber = formatPurchaseBillNumber(open.bill.number);
    throw new UnprocessableEntityException({
      code: 'PURCHASE_RETURN_LINE_INVALID',
      message: `This supplier billed this item on ${billNumber}. Return it against that bill so its tax is reversed.`,
      details: { index, reason: 'billed', billId: open.bill.id, billNumber },
    });
  }

  private async billHead(
    db: Db,
    businessId: string,
    id: string,
    lock: boolean,
  ) {
    if (lock) {
      await db.$queryRaw`
        SELECT "id" FROM "purchase_bills"
         WHERE "business_id" = ${businessId} AND "id" = ${id} FOR UPDATE`;
    }
    const bill = await db.purchaseBill.findFirst({
      where: { id, businessId },
      select: {
        id: true,
        number: true,
        status: true,
        supplierId: true,
        supplierInvoiceNo: true,
        supplierInvoiceDate: true,
        supplierGstin: true,
        supplierStateCode: true,
        placeOfSupply: true,
        supplyType: true,
      },
    });
    if (!bill) {
      throw new UnprocessableEntityException({
        code: 'PURCHASE_RETURN_BILL_INVALID',
        message: 'That bill isn’t on this business. Pick it again.',
        details: { field: 'billId' },
      });
    }
    return bill;
  }

  private async readItems(
    db: Db,
    businessId: string,
    ids: readonly string[],
  ): Promise<Map<string, ReturnItemOnHand>> {
    const unique = [...new Set(ids)];
    const rows = unique.length
      ? await db.inventoryItem.findMany({
          where: { businessId, id: { in: unique } },
          select: {
            id: true,
            stockBase: true,
            avgCostBase: true,
            trackStock: true,
          },
        })
      : [];
    return new Map(
      rows.map((r) => [
        r.id,
        {
          stockBase: dec(r.stockBase),
          avgCostBase: dec(r.avgCostBase),
          trackStock: r.trackStock,
        },
      ]),
    );
  }

  private async stockItems(
    db: Db,
    businessId: string,
    ids: readonly string[],
    lock: boolean,
  ): Promise<Map<string, StockItemSource>> {
    const onHand = lock
      ? await lockItemsForRevaluation(db, businessId, ids)
      : await this.readItems(db, businessId, ids);
    const rows = ids.length
      ? await db.inventoryItem.findMany({
          where: { businessId, id: { in: [...ids] } },
          select: { id: true, name: true, displayUnit: true, baseUnit: true },
        })
      : [];
    const out = new Map<string, StockItemSource>();
    for (const r of rows) {
      const h = onHand.get(r.id);
      if (!h) continue;
      const factor =
        (isBaseUnit(r.baseUnit)
          ? unitFactor(r.displayUnit, r.baseUnit)
          : null) ?? dec(1);
      out.set(r.id, {
        ...h,
        inventoryItemId: r.id,
        name: r.name,
        unit: r.displayUnit,
        factor,
      });
    }
    return out;
  }

  private async trackedItems(
    tx: Prisma.TransactionClient,
    businessId: string,
    ids: readonly string[],
  ): Promise<Set<string>> {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Set();
    const rows = await tx.inventoryItem.findMany({
      where: { businessId, id: { in: unique }, trackStock: true },
      select: { id: true },
    });
    return new Set(rows.map((r) => r.id));
  }

  private notFound() {
    return new NotFoundException({
      code: 'PURCHASE_RETURN_NOT_FOUND',
      message: 'That return isn’t on this business.',
    });
  }

  private async replayOf(
    businessId: string,
    key: string,
    requestHash: string,
  ): Promise<{
    purchaseReturn: PurchaseReturnDto;
    idempotentReplay: true;
  } | null> {
    const prior = await this.prisma.purchaseReturn.findFirst({
      where: { businessId, idempotencyKey: key },
      select: { id: true, requestHash: true },
    });
    if (!prior) return null;
    if (prior.requestHash !== requestHash) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message:
          'This key was already used for a different return. Start a new return.',
      });
    }
    return {
      purchaseReturn: await this.findById(businessId, prior.id),
      idempotentReplay: true,
    };
  }

  private totalsData(c: ComputedReturn) {
    const t = c.totals;
    return {
      taxableAmount: t.taxable.toFixed(2),
      cgstAmount: t.cgst.toFixed(2),
      sgstAmount: t.sgst.toFixed(2),
      igstAmount: t.igst.toFixed(2),
      totalAmount: t.total.toFixed(2),
      itcReversalCgst: t.itcCgst.toFixed(2),
      itcReversalSgst: t.itcSgst.toFixed(2),
      itcReversalIgst: t.itcIgst.toFixed(2),
      stockValue: t.stockValue.toFixed(2),
      revaluationReversed: t.revaluationReversed.toFixed(2),
      varianceAccountAmount: t.varianceAccount.toFixed(2),
    };
  }

  private lineView(
    id: string | null,
    l: ComputedReturn['lines'][number],
  ): PurchaseReturnLineDto {
    return {
      id,
      source: l.source,
      billLineId: l.billLineId,
      receiptLineId: l.receiptLineId,
      inventoryItemId: l.inventoryItemId,
      description: l.description,
      hsnCode: l.hsnCode,
      unit: l.unit,
      qty: l.qty.toFixed(3),
      unitPrice: l.unitPrice.toFixed(4),
      taxableValue: l.taxable.toFixed(2),
      gstRate: l.gstRate.toFixed(2),
      cgstAmount: l.cgst.toFixed(2),
      sgstAmount: l.sgst.toFixed(2),
      igstAmount: l.igst.toFixed(2),
      itcReversed: l.itcReversed,
      stockValue: l.stockValue.toFixed(2),
      revaluationReversed: l.revaluationReversed.toFixed(2),
      varianceAccountAmount: l.varianceAccount.toFixed(2),
    };
  }

  private view(r: LoadedReturn): PurchaseReturnDto {
    return {
      id: r.id,
      kind: r.kind === 'bill' ? 'bill' : 'stock',
      debitNoteNumber: r.debitNoteNumber,
      debitNoteFinancialYear: r.debitNoteFinancialYear,
      debitNoteDate: dateKey(r.debitNoteDate),
      reasonCode: r.reasonCode as PurchaseReturnReason,
      note: r.note,
      supplier: { id: r.supplier.id, name: r.supplier.name },
      bill: r.bill
        ? {
            id: r.bill.id,
            billNumber: formatPurchaseBillNumber(r.bill.number),
          }
        : null,
      againstInvoiceNo: r.againstInvoiceNo,
      againstInvoiceDate: r.againstInvoiceDate
        ? dateKey(r.againstInvoiceDate)
        : null,
      supplierGstin: r.supplierGstin,
      supplierStateCode: r.supplierStateCode,
      placeOfSupply: r.placeOfSupply,
      supplyType:
        r.supplyType === 'intra' || r.supplyType === 'inter'
          ? r.supplyType
          : null,
      taxableAmount: money(r.taxableAmount),
      cgstAmount: money(r.cgstAmount),
      sgstAmount: money(r.sgstAmount),
      igstAmount: money(r.igstAmount),
      totalAmount: money(r.totalAmount),
      itcReversalCgst: money(r.itcReversalCgst),
      itcReversalSgst: money(r.itcReversalSgst),
      itcReversalIgst: money(r.itcReversalIgst),
      stockValue: money(r.stockValue),
      revaluationReversed: money(r.revaluationReversed),
      varianceAccountAmount: money(r.varianceAccountAmount),
      createdBy: r.createdByName ?? 'Unknown',
      createdAt: r.createdAt.toISOString(),
      lines: r.lines.map((l) => ({
        id: l.id,
        source: l.source as PurchaseReturnSource,
        billLineId: l.billLineId,
        receiptLineId: l.receiptLineId,
        inventoryItemId: l.inventoryItemId,
        description: l.description,
        hsnCode: l.hsnCode,
        unit: l.unit,
        qty: dec(l.qty).toFixed(3),
        unitPrice: dec(l.unitPrice).toFixed(4),
        taxableValue: money(l.taxableValue),
        gstRate: dec(l.gstRate).toFixed(2),
        cgstAmount: money(l.cgstAmount),
        sgstAmount: money(l.sgstAmount),
        igstAmount: money(l.igstAmount),
        itcReversed: l.itcReversed,
        stockValue: money(l.stockValue),
        revaluationReversed: money(l.revaluationReversed),
        varianceAccountAmount: money(l.varianceAccountAmount),
      })),
    };
  }
}
