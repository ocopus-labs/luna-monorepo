import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import {
  canEnterPurchaseBill,
  canReleasePurchaseBill,
  checkGstin,
  claimsInputTaxCredit,
  formatGoodsReceiptNumber,
  formatPurchaseBillNumber,
  inventorySettingsOf,
  PURCHASE_REGISTER_MAX_DAYS,
  PURCHASE_REGISTER_MAX_ROWS,
  supplierInvoiceKey,
  type ItcBlockReason,
  type PurchaseBillLineKind,
  type PurchaseBillMatchStatus,
  type PurchaseBillStatus,
} from '@ocopus/domain';
import { assertBooksOpen, enqueueAccounting } from 'src/lib/accounting';
import { generateCsv } from 'src/lib/common';
import {
  isUniqueViolation,
  requestFingerprint,
} from 'src/lib/common/utils/idempotency.util';
import { isValidTimeZone } from 'src/lib/common/utils/date.util';
import { dec, ZERO, type Decimal } from 'src/lib/inventory';
import {
  lockItemsForRevaluation,
  postRevaluations,
} from 'src/modules/inventory';
import { PrismaService } from 'src/modules/prisma';
import {
  billInvoiceDateOf,
  computeBill,
  dueDateOf,
  indianFinancialYearOf,
  invoiceNoOf,
  itcTimeBarredOn,
  refUnitPriceOf,
  splitVariance,
  type BillContext,
  type BillLineInput,
  type ChargesSource,
  type ComputedBill,
  type GoodsSource,
} from './purchase-bill-core';
import {
  purchaseSupplyType,
  purchaseTaxContextOf,
  rateOf,
} from './purchase-tax';
import { billOutstanding } from './vendor-payment-core';
import type {
  CreatePurchaseBillDto,
  PurchaseBillBillableResponseDto,
  PurchaseBillDto,
  PurchaseBillLineDto,
  PurchaseBillPreviewDto,
} from './dto';
import type { PurchaseActor } from './purchase-order.service';

type Db = Prisma.TransactionClient | PrismaService;

const BILL_INCLUDE = {
  supplier: { select: { id: true, name: true } },
  lines: {
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    include: { receipt: { select: { number: true } } },
  },
  // UI-4c: what it still owes (the business is the bill's, so its returns are too).
  returns: { select: { totalAmount: true } },
} satisfies Prisma.PurchaseBillInclude;

type LoadedBill = Prisma.PurchaseBillGetPayload<{
  include: typeof BILL_INCLUDE;
}>;

const RECEIPT_LINE_SELECT = {
  id: true,
  receiptId: true,
  inventoryItemId: true,
  qty: true,
  qtyBase: true,
  unitCost: true,
  unit: true,
  description: true,
  billedQty: true,
  inventoryItem: { select: { name: true, displayUnit: true } },
  purchaseOrderItem: {
    select: {
      unitPrice: true,
      unit: true,
      description: true,
      gstRate: true,
      hsnCode: true,
    },
  },
  receipt: {
    select: {
      id: true,
      number: true,
      supplierId: true,
      costOverrideBy: true,
    },
  },
} satisfies Prisma.PurchaseReceiptLineSelect;

type ReceiptLineRow = Prisma.PurchaseReceiptLineGetPayload<{
  select: typeof RECEIPT_LINE_SELECT;
}>;

const money = (v: Prisma.Decimal | string | number) => dec(v).toFixed(2);
const dateKey = (d: Date) => d.toISOString().slice(0, 10);

function goodsSourceOf(l: ReceiptLineRow, excludeQty: Decimal): GoodsSource {
  const grnUnitCost = dec(l.unitCost);
  const po = l.purchaseOrderItem;
  return {
    receiptId: l.receiptId,
    receiptLineId: l.id,
    inventoryItemId: l.inventoryItemId,
    description: l.description ?? po?.description ?? l.inventoryItem.name,
    unit: l.unit ?? po?.unit ?? l.inventoryItem.displayUnit,
    qty: dec(l.qty),
    qtyBase: dec(l.qtyBase),
    billedQty: dec(l.billedQty).sub(excludeQty),
    grnUnitCost,
    refUnitPrice: refUnitPriceOf(
      grnUnitCost,
      po ? dec(po.unitPrice) : null,
      !!l.receipt.costOverrideBy,
    ),
    gstRate: po ? rateOf(po.gstRate) : null,
    hsnCode: po?.hsnCode ?? null,
  };
}

/**
 * Purchase bills (RX-05, retail-erp-plan §6 lane A): a supplier's tax invoice
 * entered against its goods receipts, matched three ways (PO ↔ GRN ↔ bill),
 * taxed (CGST + SGST or IGST) and ITC-flagged on the server, due after the
 * supplier's credit days. The arithmetic is `purchase-bill-core.ts`.
 *
 * Every query is scoped by `businessId`. Create is one transaction: a
 * per-business advisory lock (the `PB-` number and the duplicate-invoice
 * check), the receipts and receipt lines locked `FOR UPDATE` in id order,
 * the bill and its lines, the billed quantities reserved on the receipt
 * lines (and the charges on the receipt), and, when every line matched, the
 * posting: the items locked, the price variance split between stock value
 * (`postRevaluations`) and the variance account, and the accounting outbox
 * row (`purchase_bill`). A held bill posts the same way when an owner
 * releases it; a cancelled one gives its quantities back.
 */
@Injectable()
export class PurchaseBillService {
  private readonly logger = new Logger(PurchaseBillService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ── Reads ────────────────────────────────────────────────────────────

  async list(
    businessId: string,
    options: {
      status?: string;
      supplierId?: string;
      q?: string;
      limit: number;
      offset: number;
    },
  ): Promise<{ bills: PurchaseBillDto[]; total: number }> {
    const q = options.q?.trim();
    const pb = q ? /^(?:pb-?)?0*(\d{1,9})$/i.exec(q) : null;
    const where: Prisma.PurchaseBillWhereInput = {
      businessId,
      ...(options.status && { status: options.status }),
      ...(options.supplierId && { supplierId: options.supplierId }),
      ...(q && {
        OR: [
          ...(pb ? [{ number: Number(pb[1]) }] : []),
          { supplierInvoiceNo: { contains: q, mode: 'insensitive' } },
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
      this.prisma.purchaseBill.findMany({
        where,
        include: BILL_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { number: 'desc' }],
        take: options.limit,
        skip: options.offset,
      }),
      this.prisma.purchaseBill.count({ where }),
    ]);
    return { bills: rows.map((r) => this.view(r)), total };
  }

  async findById(businessId: string, id: string): Promise<PurchaseBillDto> {
    const row = await this.prisma.purchaseBill.findFirst({
      where: { id, businessId },
      include: BILL_INCLUDE,
    });
    if (!row) throw this.notFound();
    return this.view(row);
  }

  /**
   * A supplier's receipts with something left to bill: lines with unbilled
   * quantity, and charges not on a held or posted bill. Newest first.
   */
  async billable(
    businessId: string,
    supplierId: string,
    receiptId?: string,
  ): Promise<PurchaseBillBillableResponseDto> {
    const receipts = await this.prisma.purchaseReceipt.findMany({
      where: {
        businessId,
        supplierId,
        ...(receiptId && { id: receiptId }),
      },
      orderBy: [{ receivedAt: 'desc' }, { number: 'desc' }],
      take: 100,
      select: {
        id: true,
        number: true,
        receivedAt: true,
        supplierInvoiceNo: true,
        supplierInvoiceDate: true,
        freightAmount: true,
        otherCharges: true,
        chargesBillId: true,
        purchaseOrder: { select: { orderNumber: true } },
        lines: {
          select: RECEIPT_LINE_SELECT,
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
      },
    });
    const out: PurchaseBillBillableResponseDto['receipts'] = [];
    for (const r of receipts) {
      const charges = dec(r.freightAmount).add(dec(r.otherCharges));
      const lines = r.lines
        .map((l) => ({ l, src: goodsSourceOf(l, ZERO) }))
        .filter(({ src }) => src.qty.gt(src.billedQty))
        .map(({ l, src }) => ({
          receiptLineId: l.id,
          inventoryItemId: l.inventoryItemId,
          name: l.inventoryItem.name,
          description:
            l.description ?? l.purchaseOrderItem?.description ?? null,
          unit: src.unit,
          qty: src.qty.toFixed(3),
          billedQty: src.billedQty.toFixed(3),
          unbilledQty: src.qty.sub(src.billedQty).toFixed(3),
          grnUnitCost: src.grnUnitCost.toFixed(4),
          refUnitPrice: src.refUnitPrice.toFixed(4),
          gstRate: src.gstRate ? src.gstRate.toFixed(2) : null,
          hsnCode: src.hsnCode,
        }));
      const chargesOpen = charges.gt(0) && !r.chargesBillId;
      if (lines.length === 0 && !chargesOpen) continue;
      out.push({
        receiptId: r.id,
        grnNumber: formatGoodsReceiptNumber(r.number),
        receivedAt: r.receivedAt.toISOString(),
        orderNumber: r.purchaseOrder?.orderNumber ?? null,
        supplierInvoiceNo: r.supplierInvoiceNo,
        supplierInvoiceDate: r.supplierInvoiceDate
          ? dateKey(r.supplierInvoiceDate)
          : null,
        charges: charges.toFixed(2),
        chargesBilled: !!r.chargesBillId,
        lines,
      });
    }
    return { receipts: out };
  }

  // ── Preview and create ───────────────────────────────────────────────

  /** What the bill would be (match, tax, ITC), without writing anything. */
  async preview(
    businessId: string,
    dto: CreatePurchaseBillDto,
    actor: PurchaseActor,
  ): Promise<PurchaseBillPreviewDto> {
    this.assertCanEnter(actor);
    const prep = await this.prepare(this.prisma, businessId, dto);
    const computed = await this.compute(
      this.prisma,
      businessId,
      dto,
      prep,
      false,
    );
    const dup = await this.findDuplicate(this.prisma, businessId, prep);
    return {
      matchStatus: computed.bill.matchStatus,
      supplyType: prep.ctx.supplyType,
      financialYear: prep.financialYear,
      dueDate: dateKey(prep.dueDate),
      ...this.totalsData(computed.bill),
      duplicateOf: dup
        ? { id: dup.id, billNumber: formatPurchaseBillNumber(dup.number) }
        : null,
      lines: computed.bill.lines.map((l) => ({
        id: null,
        kind: l.kind,
        receiptId: l.receiptId,
        receiptLineId: l.receiptLineId,
        grnNumber: computed.grnNumbers.get(l.receiptId) ?? null,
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
        itcEligible: l.itcEligible,
        itcBlockReason: l.itcBlockReason,
        refUnitPrice: l.refUnitPrice.toFixed(4),
        grnUnitCost: l.grnUnitCost ? l.grnUnitCost.toFixed(4) : null,
        matchedQty: l.matchedQty.toFixed(3),
        grnValue: l.grnValue.toFixed(2),
        matchStatus: l.matchStatus,
        varianceAmount: l.variance.toFixed(2),
        revaluedAmount: '0.00',
        varianceAccountAmount: '0.00',
      })),
    };
  }

  async create(
    businessId: string,
    dto: CreatePurchaseBillDto,
    actor: PurchaseActor,
  ): Promise<{ bill: PurchaseBillDto; idempotentReplay?: boolean }> {
    this.assertCanEnter(actor);
    const { idempotencyKey, ...body } = dto;
    const requestHash = requestFingerprint({ bill: body });
    if (idempotencyKey) {
      const prior = await this.replayOf(
        businessId,
        idempotencyKey,
        requestHash,
      );
      if (prior) return prior;
    }
    const prep = await this.prepare(this.prisma, businessId, dto);

    let billId: string;
    try {
      billId = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pbill:${businessId}`}))`;
        // RX-45: a bill dated in a closed month is refused (409 PERIOD_CLOSED).
        await assertBooksOpen(tx, businessId, prep.invoiceDate);
        // RX-07: hold the supplier's opening payable still (its edit locks once
        // a bill exists; payments take this row FOR UPDATE first).
        await tx.$queryRaw`SELECT "id" FROM "suppliers"
          WHERE "business_id" = ${businessId} AND "id" = ${prep.supplier.id} FOR SHARE`;
        const dup = await this.findDuplicate(tx, businessId, prep);
        if (dup) throw this.duplicate(dup, prep.financialYear);
        const { bill } = await this.compute(tx, businessId, dto, prep, true);
        const matched = bill.matchStatus === 'matched';
        const lineIds = bill.lines.map(() => randomUUID());
        const split = matched
          ? await this.split(tx, businessId, bill.lines)
          : null;
        const [{ next }] = await tx.$queryRaw<{ next: number }[]>`
          SELECT coalesce(max("number"), 0)::int + 1 AS next
            FROM "purchase_bills" WHERE "business_id" = ${businessId}`;
        const number = Number(next);
        const now = new Date();
        const created = await tx.purchaseBill.create({
          select: { id: true },
          data: {
            businessId,
            number,
            supplierId: prep.supplier.id,
            supplierInvoiceNo: prep.invoiceNo,
            supplierInvoiceKey: prep.invoiceKey,
            supplierInvoiceDate: prep.invoiceDate,
            financialYear: prep.financialYear,
            dueDate: prep.dueDate,
            creditDays: prep.creditDays,
            supplierGstin: prep.supplierGstin,
            supplierStateCode: prep.supplier.stateCode,
            placeOfSupply: prep.placeOfSupply,
            supplyType: prep.ctx.supplyType,
            status: matched ? 'posted' : 'held',
            matchStatus: bill.matchStatus,
            ...this.totalsData(bill),
            revaluedAmount: (split?.revalued ?? ZERO).toFixed(2),
            varianceAccountAmount: (split?.varianceAccount ?? ZERO).toFixed(2),
            note: dto.note?.trim() || null,
            idempotencyKey: idempotencyKey ?? null,
            requestHash,
            createdBy: actor.userId,
            createdByName: actor.name,
            postedAt: matched ? now : null,
            postedBy: matched ? actor.userId : null,
          },
        });
        await tx.purchaseBillLine.createMany({
          data: bill.lines.map((l, i) => ({
            id: lineIds[i],
            businessId,
            billId: created.id,
            sortOrder: i,
            kind: l.kind,
            receiptId: l.receiptId,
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
            itcEligible: l.itcEligible,
            itcBlockReason: l.itcBlockReason,
            refUnitPrice: l.refUnitPrice.toFixed(4),
            grnUnitCost: l.grnUnitCost ? l.grnUnitCost.toFixed(4) : null,
            matchedQty: l.matchedQty.toFixed(3),
            matchedQtyBase: l.matchedQtyBase.toFixed(3),
            grnValue: l.grnValue.toFixed(2),
            matchStatus: l.matchStatus,
            varianceAmount: l.variance.toFixed(2),
            revaluedAmount: (split?.lines[i].revalued ?? ZERO).toFixed(2),
            varianceAccountAmount: (
              split?.lines[i].varianceAccount ?? ZERO
            ).toFixed(2),
          })),
        });
        // Reserve what this bill bills (held or posted), under the row locks.
        for (const l of bill.lines) {
          if (l.kind === 'goods') {
            await tx.$executeRaw`UPDATE "purchase_receipt_lines"
              SET "billed_qty" = "billed_qty" + ${l.qty.toFixed(3)}::numeric
              WHERE "business_id" = ${businessId} AND "id" = ${l.receiptLineId}`;
          } else {
            await tx.$executeRaw`UPDATE "purchase_receipts"
              SET "charges_bill_id" = ${created.id}
              WHERE "business_id" = ${businessId} AND "id" = ${l.receiptId}`;
          }
        }
        const billNumber = formatPurchaseBillNumber(number);
        if (split) {
          await this.postSplit(tx, businessId, bill.lines, lineIds, split, {
            billNumber,
            actor,
          });
          await enqueueAccounting(tx, {
            businessId,
            docType: 'purchase_bill',
            docId: created.id,
          });
        }
        await tx.auditLog.create({
          data: {
            businessId,
            userId: actor.userId,
            action: 'CREATE',
            resource: 'purchase_bill',
            resourceId: created.id,
            details: {
              action: matched ? 'bill_posted' : 'bill_held',
              billNumber,
              supplierId: prep.supplier.id,
              financialYear: prep.financialYear,
              lineCount: bill.lines.length,
              totalAmount: bill.totals.total.toFixed(2),
              varianceAmount: bill.totals.variance.toFixed(2),
              mismatched: bill.lines
                .filter((l) => l.matchStatus !== 'matched')
                .map((l) => l.index),
            } as object,
            ipAddress: actor.context?.ipAddress,
            userAgent: actor.context?.userAgent,
          },
        });
        return created.id;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        // The same key twice at once, or the same invoice raced past the
        // check (the partial unique index holds the line).
        if (idempotencyKey) {
          const prior = await this.replayOf(
            businessId,
            idempotencyKey,
            requestHash,
          );
          if (prior) return prior;
        }
        const dup = await this.findDuplicate(this.prisma, businessId, prep);
        if (dup) throw this.duplicate(dup, prep.financialYear);
      }
      throw err;
    }
    const bill = await this.findById(businessId, billId);
    this.logger.log(
      `Purchase bill ${bill.billNumber} (${bill.status}) for ${businessId}`,
    );
    return { bill };
  }

  // ── Release and cancel ───────────────────────────────────────────────

  /** An owner accepts a held bill's mismatch: it posts now. */
  async release(
    businessId: string,
    id: string,
    note: string,
    actor: PurchaseActor,
  ): Promise<{ bill: PurchaseBillDto }> {
    if (!canReleasePurchaseBill(actor.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Only an owner can accept a bill that doesn’t match.',
        details: { required: 'owner' },
      });
    }
    const why = note?.trim();
    if (!why) {
      throw new UnprocessableEntityException({
        code: 'PURCHASE_BILL_RELEASE_NOTE_REQUIRED',
        message: 'Say why the bill is accepted as it is.',
        details: { field: 'note' },
      });
    }
    await this.prisma.$transaction(async (tx) => {
      const bill = await this.lockBill(tx, businessId, id);
      if (bill.status !== 'held') throw this.notHeld(bill.status);
      const lines = await tx.purchaseBillLine.findMany({
        where: { businessId, billId: id },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      });
      const asComputed = lines.map((l) => ({
        kind: l.kind as PurchaseBillLineKind,
        inventoryItemId: l.inventoryItemId,
        variance: dec(l.varianceAmount),
        qtyVariance: dec(l.taxableValue).sub(
          dec(l.matchedQty)
            .mul(dec(l.unitPrice))
            .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP),
        ),
        // As stored at create, so a released bill splits as a matched one.
        matchedQtyBase: dec(l.matchedQtyBase),
      }));
      // s.16(4): the claim deadline may have passed while the bill was held.
      const biz = await tx.business.findUnique({
        where: { id: businessId },
        select: { timezone: true },
      });
      const timeZone =
        biz?.timezone && isValidTimeZone(biz.timezone) ? biz.timezone : 'UTC';
      const itcFix =
        itcTimeBarredOn(dateKey(bill.supplierInvoiceDate), timeZone) &&
        lines.some((l) => l.itcEligible);
      if (itcFix) {
        await tx.purchaseBillLine.updateMany({
          where: { businessId, billId: id, itcEligible: true },
          data: { itcEligible: false, itcBlockReason: 'time_barred' },
        });
      }
      const split = await this.split(tx, businessId, asComputed);
      const billNumber = formatPurchaseBillNumber(bill.number);
      for (const [i, l] of lines.entries()) {
        await tx.purchaseBillLine.updateMany({
          where: { id: l.id, businessId },
          data: {
            revaluedAmount: split.lines[i].revalued.toFixed(2),
            varianceAccountAmount: split.lines[i].varianceAccount.toFixed(2),
          },
        });
      }
      await tx.purchaseBill.updateMany({
        where: { id, businessId },
        data: {
          status: 'posted',
          postedAt: new Date(),
          postedBy: actor.userId,
          releasedBy: actor.userId,
          releaseNote: why,
          revaluedAmount: split.revalued.toFixed(2),
          varianceAccountAmount: split.varianceAccount.toFixed(2),
          ...(itcFix && {
            itcCgst: '0',
            itcSgst: '0',
            itcIgst: '0',
            itcBlocked: bill.cgst.add(bill.sgst).add(bill.igst).toFixed(2),
          }),
        },
      });
      await this.postSplit(
        tx,
        businessId,
        asComputed,
        lines.map((l) => l.id),
        split,
        { billNumber, actor },
      );
      await enqueueAccounting(tx, {
        businessId,
        docType: 'purchase_bill',
        docId: id,
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'UPDATE',
          resource: 'purchase_bill',
          resourceId: id,
          details: {
            action: 'bill_released',
            billNumber,
            varianceAmount: dec(bill.varianceAmount).toFixed(2),
            revaluedAmount: split.revalued.toFixed(2),
          } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
    });
    return { bill: await this.findById(businessId, id) };
  }

  /** Withdraw a held bill: its receipt quantities and charges are billable again. */
  async cancel(
    businessId: string,
    id: string,
    reason: string | undefined,
    actor: PurchaseActor,
  ): Promise<{ bill: PurchaseBillDto }> {
    this.assertCanEnter(actor);
    await this.prisma.$transaction(async (tx) => {
      const bill = await this.lockBill(tx, businessId, id);
      if (bill.status !== 'held') throw this.notHeld(bill.status);
      const lines = await tx.purchaseBillLine.findMany({
        where: { businessId, billId: id },
        select: { kind: true, receiptId: true, receiptLineId: true, qty: true },
      });
      // Receipts, then receipt lines, in id order: the order create takes.
      const receiptIds = [...new Set(lines.map((l) => l.receiptId))].sort();
      if (receiptIds.length) {
        await tx.$queryRaw`SELECT "id" FROM "purchase_receipts"
          WHERE "business_id" = ${businessId} AND "id" IN (${Prisma.join(receiptIds)})
          ORDER BY "id" FOR UPDATE`;
      }
      const lineIds = [
        ...new Set(
          lines.flatMap((l) => (l.receiptLineId ? [l.receiptLineId] : [])),
        ),
      ].sort();
      if (lineIds.length) {
        await tx.$queryRaw`SELECT "id" FROM "purchase_receipt_lines"
          WHERE "business_id" = ${businessId} AND "id" IN (${Prisma.join(lineIds)})
          ORDER BY "id" FOR UPDATE`;
      }
      for (const l of lines) {
        if (l.kind === 'goods' && l.receiptLineId) {
          await tx.$executeRaw`UPDATE "purchase_receipt_lines"
            SET "billed_qty" = greatest("billed_qty" - ${dec(l.qty).toFixed(3)}::numeric, 0)
            WHERE "business_id" = ${businessId} AND "id" = ${l.receiptLineId}`;
        }
      }
      await tx.$executeRaw`UPDATE "purchase_receipts" SET "charges_bill_id" = NULL
        WHERE "business_id" = ${businessId} AND "charges_bill_id" = ${id}`;
      await tx.purchaseBill.updateMany({
        where: { id, businessId },
        data: {
          status: 'cancelled',
          cancelledAt: new Date(),
          cancelledBy: actor.userId,
          cancelReason: reason?.trim() || null,
        },
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'UPDATE',
          resource: 'purchase_bill',
          resourceId: id,
          details: {
            action: 'bill_cancelled',
            billNumber: formatPurchaseBillNumber(bill.number),
          } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
    });
    return { bill: await this.findById(businessId, id) };
  }

  // ── Purchase register ────────────────────────────────────────────────

  /**
   * The purchase register as CSV (MANAGER+ and ACCOUNTANT, controller): one
   * row per bill by supplier invoice date, with the tax heads and claimable
   * ITC. Supplier name, GSTIN and state only: no contact or bank details.
   * More rows than the cap is a 413, never a silent cut. Audited, counts only.
   */
  async registerCsv(
    businessId: string,
    opts: { from: string; to: string; status?: string },
    actor: PurchaseActor,
  ): Promise<{ csv: string; rows: number }> {
    const from = new Date(`${opts.from}T00:00:00.000Z`);
    const to = new Date(`${opts.to}T00:00:00.000Z`);
    const days = (to.getTime() - from.getTime()) / 86_400_000;
    if (
      Number.isNaN(from.getTime()) ||
      Number.isNaN(to.getTime()) ||
      dateKey(from) !== opts.from ||
      dateKey(to) !== opts.to ||
      days < 0 ||
      days > PURCHASE_REGISTER_MAX_DAYS
    ) {
      throw new UnprocessableEntityException({
        code: 'PURCHASE_BILL_RANGE_INVALID',
        message: `Pick a range of at most ${PURCHASE_REGISTER_MAX_DAYS} days, the first date first.`,
        details: { maxDays: PURCHASE_REGISTER_MAX_DAYS },
      });
    }
    const statuses =
      opts.status === 'held'
        ? ['held']
        : opts.status === 'all'
          ? ['held', 'posted']
          : ['posted'];
    const where: Prisma.PurchaseBillWhereInput = {
      businessId,
      status: { in: statuses },
      supplierInvoiceDate: { gte: from, lte: to },
    };
    const rows = await this.prisma.purchaseBill.findMany({
      where,
      orderBy: [{ supplierInvoiceDate: 'asc' }, { number: 'asc' }],
      take: PURCHASE_REGISTER_MAX_ROWS + 1,
      select: {
        number: true,
        status: true,
        matchStatus: true,
        supplierInvoiceNo: true,
        supplierInvoiceDate: true,
        financialYear: true,
        supplierGstin: true,
        supplierStateCode: true,
        placeOfSupply: true,
        supplyType: true,
        taxableAmount: true,
        cgstAmount: true,
        sgstAmount: true,
        igstAmount: true,
        roundOff: true,
        totalAmount: true,
        itcCgst: true,
        itcSgst: true,
        itcIgst: true,
        itcBlocked: true,
        varianceAmount: true,
        dueDate: true,
        supplier: { select: { name: true } },
        lines: {
          select: { receipt: { select: { number: true } } },
        },
      },
    });
    if (rows.length > PURCHASE_REGISTER_MAX_ROWS) {
      const total = await this.prisma.purchaseBill.count({ where });
      throw new PayloadTooLargeException({
        code: 'EXPORT_TOO_LARGE',
        message: `That's ${total} bills, more than the ${PURCHASE_REGISTER_MAX_ROWS} one export holds. Pick a shorter range.`,
        details: { limit: PURCHASE_REGISTER_MAX_ROWS, rows: total },
      });
    }
    const headers = [
      'Bill no',
      'Status',
      'Match',
      'Supplier invoice no',
      'Invoice date',
      'Financial year',
      'Supplier',
      'Supplier GSTIN',
      'Supplier state code',
      'Place of supply',
      'Supply type',
      'Taxable value',
      'CGST',
      'SGST',
      'IGST',
      'Round off',
      'Invoice total',
      'ITC CGST',
      'ITC SGST',
      'ITC IGST',
      'ITC blocked',
      'Price variance',
      'Due date',
      'GRNs',
    ];
    const body = rows.map((b) => [
      formatPurchaseBillNumber(b.number),
      b.status,
      b.matchStatus,
      b.supplierInvoiceNo,
      dateKey(b.supplierInvoiceDate),
      b.financialYear,
      b.supplier.name,
      b.supplierGstin ?? '',
      b.supplierStateCode ?? '',
      b.placeOfSupply ?? '',
      b.supplyType ?? '',
      money(b.taxableAmount),
      money(b.cgstAmount),
      money(b.sgstAmount),
      money(b.igstAmount),
      money(b.roundOff),
      money(b.totalAmount),
      money(b.itcCgst),
      money(b.itcSgst),
      money(b.itcIgst),
      money(b.itcBlocked),
      money(b.varianceAmount),
      dateKey(b.dueDate),
      [...new Set(b.lines.map((l) => l.receipt.number))]
        .sort((x, y) => x - y)
        .map(formatGoodsReceiptNumber)
        .join(' '),
    ]);
    await this.prisma.auditLog.create({
      data: {
        businessId,
        userId: actor.userId,
        action: 'purchase_register.export',
        resource: 'purchase_register',
        details: {
          rows: body.length,
          from: opts.from,
          to: opts.to,
          status: opts.status ?? 'posted',
        } as object,
        ipAddress: actor.context?.ipAddress,
        userAgent: actor.context?.userAgent,
      },
    });
    return { csv: generateCsv(headers, body), rows: body.length };
  }

  // ── Internals ────────────────────────────────────────────────────────

  private assertCanEnter(actor: PurchaseActor): void {
    // No role = the system or an owner-scoped agent.
    if (actor.role != null && !canEnterPurchaseBill(actor.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Only a manager can enter purchase bills.',
        details: { required: 'manager' },
      });
    }
  }

  /** Everything about the bill that doesn't depend on locked rows. */
  private async prepare(
    db: Db,
    businessId: string,
    dto: CreatePurchaseBillDto,
  ) {
    const [biz, supplier] = await Promise.all([
      db.business.findUnique({
        where: { id: businessId },
        select: { timezone: true, settings: true, type: true },
      }),
      db.supplier.findFirst({
        where: { id: dto.supplierId, businessId },
        select: {
          id: true,
          name: true,
          stateCode: true,
          taxId: true,
          creditDays: true,
        },
      }),
    ]);
    if (!supplier) {
      throw new UnprocessableEntityException({
        code: 'SUPPLIER_INVALID',
        message: 'That supplier is not on this business. Pick another.',
        details: { field: 'supplierId' },
      });
    }
    const timeZone =
      biz?.timezone && isValidTimeZone(biz.timezone) ? biz.timezone : 'UTC';
    const invoiceNo = invoiceNoOf(dto.supplierInvoiceNo);
    const { date: invoiceDate, key } = billInvoiceDateOf(
      dto.supplierInvoiceDate,
      timeZone,
    );
    const tax = purchaseTaxContextOf(biz?.settings);
    const inv = inventorySettingsOf(biz?.settings);
    const gstin = checkGstin(supplier.taxId);
    const creditDays = supplier.creditDays ?? 0;
    const ctx: BillContext = {
      gst: tax.gst,
      claimsItc: claimsInputTaxCredit(
        (biz?.settings as { tax?: unknown } | null)?.tax,
        biz?.type,
      ),
      supplyType: purchaseSupplyType(tax, supplier.stateCode),
      supplierRegistered: gstin.valid,
      itcTimeBarred: itcTimeBarredOn(key, timeZone),
      qtyTolerancePct: dec(inv.billQtyTolerancePct),
      priceTolerancePct: dec(inv.billPriceTolerancePct),
      defaultTaxRate: tax.defaultTaxRate,
    };
    return {
      ctx,
      supplier,
      supplierGstin: gstin.valid ? gstin.gstin : null,
      placeOfSupply: tax.placeOfSupply,
      invoiceNo,
      invoiceKey: supplierInvoiceKey(invoiceNo),
      invoiceDate,
      financialYear: indianFinancialYearOf(key),
      creditDays,
      dueDate: dueDateOf(invoiceDate, creditDays),
    };
  }

  /**
   * Read the receipts and lines the bill names (locked `FOR UPDATE` in id
   * order when `lock`), check they are the supplier's, and compute the bill.
   */
  private async compute(
    db: Db,
    businessId: string,
    dto: CreatePurchaseBillDto,
    prep: Awaited<ReturnType<PurchaseBillService['prepare']>>,
    lock: boolean,
  ): Promise<{ bill: ComputedBill; grnNumbers: Map<string, string> }> {
    const lineIds = [
      ...new Set(
        dto.lines.flatMap((l) => (l.receiptLineId ? [l.receiptLineId] : [])),
      ),
    ].sort();
    const chargeReceiptIds = [
      ...new Set(
        dto.lines.flatMap((l) =>
          l.kind === 'charges' && l.receiptId ? [l.receiptId] : [],
        ),
      ),
    ];
    const lineRows = lineIds.length
      ? await db.purchaseReceiptLine.findMany({
          where: { businessId, id: { in: lineIds } },
          select: { id: true, receiptId: true },
        })
      : [];
    const receiptIds = [
      ...new Set([...chargeReceiptIds, ...lineRows.map((l) => l.receiptId)]),
    ].sort();
    if (lock && receiptIds.length) {
      await db.$queryRaw`SELECT "id" FROM "purchase_receipts"
        WHERE "business_id" = ${businessId} AND "id" IN (${Prisma.join(receiptIds)})
        ORDER BY "id" FOR UPDATE`;
    }
    if (lock && lineRows.length) {
      await db.$queryRaw`SELECT "id" FROM "purchase_receipt_lines"
        WHERE "business_id" = ${businessId}
          AND "id" IN (${Prisma.join(lineRows.map((l) => l.id).sort())})
        ORDER BY "id" FOR UPDATE`;
    }
    // Sequential: inside a transaction one connection runs one statement.
    const goodsRows: ReceiptLineRow[] = lineIds.length
      ? await db.purchaseReceiptLine.findMany({
          where: { businessId, id: { in: lineIds } },
          select: RECEIPT_LINE_SELECT,
        })
      : [];
    const receipts = receiptIds.length
      ? await db.purchaseReceipt.findMany({
          where: { businessId, id: { in: receiptIds } },
          select: {
            id: true,
            number: true,
            supplierId: true,
            freightAmount: true,
            otherCharges: true,
            chargesBillId: true,
          },
        })
      : [];
    const grnNumbers = new Map(
      receipts.map((r) => [r.id, formatGoodsReceiptNumber(r.number)]),
    );
    // Only the bill's supplier's receipts are visible to it: another
    // supplier's line reads as unknown (422), never billed.
    const goods = new Map<string, GoodsSource>();
    for (const l of goodsRows) {
      if (l.receipt.supplierId !== prep.supplier.id) continue;
      goods.set(l.id, goodsSourceOf(l, ZERO));
    }
    const charges = new Map<string, ChargesSource>();
    for (const r of receipts) {
      if (r.supplierId !== prep.supplier.id) continue;
      charges.set(r.id, {
        receiptId: r.id,
        grnNumber: formatGoodsReceiptNumber(r.number),
        charges: dec(r.freightAmount).add(dec(r.otherCharges)),
        billed: !!r.chargesBillId,
      });
    }
    const inputs: BillLineInput[] = dto.lines.map((l) => ({ ...l }));
    return {
      bill: computeBill(prep.ctx, inputs, goods, charges, dto.roundOff),
      grnNumbers,
    };
  }

  /** Lock the bill's items and split its variance on their numbers now. */
  private async split(
    tx: Prisma.TransactionClient,
    businessId: string,
    lines: Parameters<typeof splitVariance>[0],
  ) {
    const ids = lines.flatMap((l) =>
      l.kind === 'goods' && l.inventoryItemId ? [l.inventoryItemId] : [],
    );
    const items = await lockItemsForRevaluation(tx, businessId, ids);
    return splitVariance(lines, items);
  }

  private async postSplit(
    tx: Prisma.TransactionClient,
    businessId: string,
    lines: ReadonlyArray<{ inventoryItemId: string | null }>,
    lineIds: readonly string[],
    split: ReturnType<typeof splitVariance>,
    ctx: { billNumber: string; actor: PurchaseActor },
  ): Promise<void> {
    // One row per item: the split capped each item's credits against its
    // exact stock value, so the item moves once by the sum (several rows
    // would round the average in between and could trip the zero floor).
    const byItem = new Map<string, { amount: Decimal; sourceId: string }>();
    lines.forEach((l, i) => {
      const amount = split.lines[i].revalued;
      if (!l.inventoryItemId || amount.isZero()) return;
      const prior = byItem.get(l.inventoryItemId);
      byItem.set(l.inventoryItemId, {
        amount: (prior?.amount ?? ZERO).add(amount),
        sourceId: prior?.sourceId ?? lineIds[i],
      });
    });
    await postRevaluations(
      tx,
      businessId,
      [...byItem].map(([inventoryItemId, r]) => ({
        inventoryItemId,
        amount: r.amount,
        sourceType: 'purchase_bill_line' as const,
        sourceId: r.sourceId,
        reason: `Bill price on ${ctx.billNumber}`,
        reference: ctx.billNumber,
        performedById: ctx.actor.userId,
        performedBy: ctx.actor.name,
      })),
    );
  }

  private async lockBill(
    tx: Prisma.TransactionClient,
    businessId: string,
    id: string,
  ) {
    const rows = await tx.$queryRaw<
      Array<{
        id: string;
        status: string;
        number: number;
        variance_amount: Prisma.Decimal;
        supplier_invoice_date: Date;
        cgst_amount: Prisma.Decimal;
        sgst_amount: Prisma.Decimal;
        igst_amount: Prisma.Decimal;
      }>
    >`SELECT "id", "status", "number", "variance_amount", "supplier_invoice_date",
             "cgst_amount", "sgst_amount", "igst_amount" FROM "purchase_bills"
       WHERE "business_id" = ${businessId} AND "id" = ${id} FOR UPDATE`;
    const row = rows[0];
    if (!row) throw this.notFound();
    return {
      id: row.id,
      status: row.status as PurchaseBillStatus,
      number: Number(row.number),
      varianceAmount: row.variance_amount,
      supplierInvoiceDate: row.supplier_invoice_date,
      cgst: dec(row.cgst_amount),
      sgst: dec(row.sgst_amount),
      igst: dec(row.igst_amount),
    };
  }

  private findDuplicate(
    db: Db,
    businessId: string,
    prep: {
      supplier: { id: string };
      financialYear: string;
      invoiceKey: string;
    },
  ) {
    return db.purchaseBill.findFirst({
      where: {
        businessId,
        supplierId: prep.supplier.id,
        financialYear: prep.financialYear,
        supplierInvoiceKey: prep.invoiceKey,
        status: { not: 'cancelled' },
      },
      select: { id: true, number: true },
    });
  }

  private duplicate(
    dup: { id: string; number: number },
    financialYear: string,
  ) {
    const billNumber = formatPurchaseBillNumber(dup.number);
    return new ConflictException({
      code: 'PURCHASE_BILL_DUPLICATE_INVOICE',
      message: `This supplier’s invoice is already entered as ${billNumber} for ${financialYear}. Open that bill instead.`,
      details: { billId: dup.id, billNumber, financialYear },
    });
  }

  private notFound() {
    return new NotFoundException({
      code: 'PURCHASE_BILL_NOT_FOUND',
      message: 'That bill isn’t on this business.',
    });
  }

  private notHeld(status: string) {
    return new ConflictException({
      code: 'PURCHASE_BILL_NOT_HELD',
      message:
        status === 'posted'
          ? 'This bill is already posted. Correct it with a debit note.'
          : 'This bill is cancelled.',
      details: { status },
    });
  }

  private async replayOf(
    businessId: string,
    key: string,
    requestHash: string,
  ): Promise<{ bill: PurchaseBillDto; idempotentReplay: true } | null> {
    const prior = await this.prisma.purchaseBill.findFirst({
      where: { businessId, idempotencyKey: key },
      select: { id: true, requestHash: true },
    });
    if (!prior) return null;
    if (prior.requestHash !== requestHash) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message:
          'This key was already used for a different bill. Start a new bill.',
      });
    }
    return {
      bill: await this.findById(businessId, prior.id),
      idempotentReplay: true,
    };
  }

  private totalsData(bill: ComputedBill) {
    const t = bill.totals;
    return {
      taxableAmount: t.taxable.toFixed(2),
      cgstAmount: t.cgst.toFixed(2),
      sgstAmount: t.sgst.toFixed(2),
      igstAmount: t.igst.toFixed(2),
      roundOff: t.roundOff.toFixed(2),
      totalAmount: t.total.toFixed(2),
      itcCgst: t.itcCgst.toFixed(2),
      itcSgst: t.itcSgst.toFixed(2),
      itcIgst: t.itcIgst.toFixed(2),
      itcBlocked: t.itcBlocked.toFixed(2),
      grnValue: t.grnValue.toFixed(2),
      varianceAmount: t.variance.toFixed(2),
    };
  }

  private view(r: LoadedBill): PurchaseBillDto {
    const lines: PurchaseBillLineDto[] = r.lines.map((l) => ({
      id: l.id,
      kind: l.kind as PurchaseBillLineKind,
      receiptId: l.receiptId,
      receiptLineId: l.receiptLineId,
      grnNumber: formatGoodsReceiptNumber(l.receipt.number),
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
      itcEligible: l.itcEligible,
      itcBlockReason: (l.itcBlockReason as ItcBlockReason | null) ?? null,
      refUnitPrice: dec(l.refUnitPrice).toFixed(4),
      grnUnitCost: l.grnUnitCost == null ? null : dec(l.grnUnitCost).toFixed(4),
      matchedQty: dec(l.matchedQty).toFixed(3),
      grnValue: money(l.grnValue),
      matchStatus: l.matchStatus as PurchaseBillMatchStatus,
      varianceAmount: money(l.varianceAmount),
      revaluedAmount: money(l.revaluedAmount),
      varianceAccountAmount: money(l.varianceAccountAmount),
    }));
    return {
      id: r.id,
      number: r.number,
      billNumber: formatPurchaseBillNumber(r.number),
      status: r.status as PurchaseBillStatus,
      matchStatus: r.matchStatus === 'matched' ? 'matched' : 'mismatch',
      supplier: { id: r.supplier.id, name: r.supplier.name },
      supplierInvoiceNo: r.supplierInvoiceNo,
      supplierInvoiceDate: dateKey(r.supplierInvoiceDate),
      financialYear: r.financialYear,
      dueDate: dateKey(r.dueDate),
      creditDays: r.creditDays,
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
      roundOff: money(r.roundOff),
      totalAmount: money(r.totalAmount),
      itcCgst: money(r.itcCgst),
      itcSgst: money(r.itcSgst),
      itcIgst: money(r.itcIgst),
      itcBlocked: money(r.itcBlocked),
      grnValue: money(r.grnValue),
      varianceAmount: money(r.varianceAmount),
      revaluedAmount: money(r.revaluedAmount),
      varianceAccountAmount: money(r.varianceAccountAmount),
      note: r.note,
      createdBy: r.createdByName ?? 'Unknown',
      createdAt: r.createdAt.toISOString(),
      postedAt: r.postedAt ? r.postedAt.toISOString() : null,
      release: r.releasedBy ? { by: r.releasedBy, note: r.releaseNote } : null,
      cancelledAt: r.cancelledAt ? r.cancelledAt.toISOString() : null,
      cancelReason: r.cancelReason,
      ...billSettlement(r),
      grnNumbers: grnNumbersOf(r.lines),
      lines,
    };
  }
}

/** UI-4c: paid, returned and still owed on a bill (RX-07 rules; owed only while posted). */
export function billSettlement(
  r: Pick<LoadedBill, 'status' | 'totalAmount' | 'paidAmount' | 'returns'>,
): Pick<PurchaseBillDto, 'paidAmount' | 'returnedAmount' | 'outstanding'> {
  const returned = r.returns.reduce((t, x) => t.add(dec(x.totalAmount)), ZERO);
  const paid = dec(r.paidAmount);
  return {
    paidAmount: money(paid),
    returnedAmount: money(returned),
    outstanding:
      r.status === 'posted'
        ? money(billOutstanding(dec(r.totalAmount), returned, paid))
        : null,
  };
}

/** The bill's receipts, `GRN-0001`, in order, once each. */
function grnNumbersOf(lines: Array<{ receipt: { number: number } }>): string[] {
  return [...new Set(lines.map((l) => l.receipt.number))]
    .sort((a, b) => a - b)
    .map(formatGoodsReceiptNumber);
}
