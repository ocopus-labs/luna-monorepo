import { Prisma, type PrismaClient } from '@prisma/client';
import type { DesiredEntry } from './journal-math';
import {
  grniShares,
  projectDebitNote,
  projectGoodsReceipt,
  projectPurchaseBill,
  projectSupplierOpening,
  projectVendorPayment,
} from './projections/purchase-projection';
import {
  projectStockCount,
  projectStockMovement,
} from './projections/stock-projection';
import { projectTransfer } from './projections/transfer-projection';
import { projectCustomerReceipt } from './projections/receipt-projection';
import {
  projectGiftVoucher,
  projectWalletEntry,
} from './projections/stored-value-projection';
import { projectOpening } from './projections/opening-projection';
import type { Dec } from './journal-math';

/**
 * RX-29: reads one purchase / stock document (and the stock ledger rows it
 * wrote) for the projector and hands it to its pure projection. Every read
 * is scoped by the projecting business; a transfer is read by either of its
 * two outlets (it names both), and each outlet reads only its own stock
 * rows and outbox rows.
 */

type Db = PrismaClient | Prisma.TransactionClient;

export interface DocumentUnit {
  kind:
    | 'goods_receipt'
    | 'purchase_bill'
    | 'debit_note'
    | 'vendor_payment'
    | 'supplier_opening'
    | 'transfer'
    | 'stock_count'
    | 'stock_movement'
    | 'customer_receipt'
    | 'wallet_entry'
    | 'gift_voucher'
    | 'opening';
  id: string;
}

interface Ctx {
  businessId: string;
  timeZone: string;
  currency: string;
}

const ROW_SELECT = {
  id: true,
  kind: true,
  value: true,
  reasonCode: true,
  performedAt: true,
  sourceType: true,
  sourceId: true,
  orderId: true,
} as const;

export async function desiredForDocument(
  tx: Db,
  businessId: string,
  unit: DocumentUnit,
  ctx: Ctx,
): Promise<DesiredEntry[]> {
  switch (unit.kind) {
    case 'goods_receipt':
      return goodsReceipt(tx, businessId, unit.id, ctx);
    case 'purchase_bill':
      return purchaseBill(tx, businessId, unit.id, ctx);
    case 'debit_note':
      return debitNote(tx, businessId, unit.id, ctx);
    case 'vendor_payment': {
      const p = await tx.vendorPayment.findFirst({
        where: { id: unit.id, businessId },
        select: {
          id: true,
          number: true,
          supplierId: true,
          paidOn: true,
          paidFrom: true,
          amount: true,
          currency: true,
          voidedAt: true,
        },
      });
      return projectVendorPayment(p, ctx);
    }
    case 'supplier_opening': {
      const s = await tx.supplier.findFirst({
        where: { id: unit.id, businessId },
        select: {
          id: true,
          openingBalance: true,
          openingBalanceOn: true,
          openingBalanceCurrency: true,
          createdAt: true,
        },
      });
      return projectSupplierOpening(s, ctx);
    }
    case 'opening': {
      // RX-45: the opening balances; the debtors are the customers' posted
      // opening receivables (the rows receivables read too).
      const o = await tx.ledgerOpening.findFirst({
        where: { id: unit.id, businessId },
        select: {
          id: true,
          status: true,
          currency: true,
          goLiveDate: true,
          cash: true,
          bank: true,
          capital: true,
          balancingTo: true,
          stockSuspense: true,
          openingAdjustment: true,
          balancingAmount: true,
        },
      });
      if (!o) return [];
      const debtors = await tx.customerOpeningBalance.findMany({
        where: { businessId, currency: o.currency },
        orderBy: { customerId: 'asc' },
        select: { customerId: true, amount: true },
      });
      return projectOpening({ ...o, debtors }, ctx);
    }
    case 'customer_receipt': {
      const r = await tx.customerReceipt.findFirst({
        where: { id: unit.id, businessId },
        select: {
          id: true,
          number: true,
          customerId: true,
          receivedOn: true,
          method: true,
          amount: true,
          currency: true,
          voidedAt: true,
        },
      });
      return projectCustomerReceipt(r, ctx);
    }
    case 'wallet_entry': {
      const e = await tx.walletEntry.findFirst({
        where: { id: unit.id, businessId },
        select: {
          id: true,
          kind: true,
          amount: true,
          method: true,
          currency: true,
          createdAt: true,
        },
      });
      return projectWalletEntry(e, ctx);
    }
    case 'gift_voucher': {
      const v = await tx.giftVoucher.findFirst({
        where: { id: unit.id, businessId },
        select: {
          id: true,
          number: true,
          currency: true,
          faceValue: true,
          status: true,
          method: true,
          replacedFromId: true,
          issuedAt: true,
          voidSettlement: true,
          closedAmount: true,
          closedAt: true,
        },
      });
      return projectGiftVoucher(v, ctx);
    }
    case 'transfer':
      return transfer(tx, businessId, unit.id, ctx);
    case 'stock_count': {
      const c = await tx.stockCount.findFirst({
        where: { id: unit.id, businessId },
        select: { id: true, number: true, lines: { select: { id: true } } },
      });
      if (!c || !c.lines.length) return [];
      const rows = await tx.stockTransaction.findMany({
        where: {
          businessId,
          sourceType: 'count_line',
          sourceId: { in: c.lines.map((l) => l.id) },
        },
        orderBy: [{ performedAt: 'asc' }, { id: 'asc' }],
        select: ROW_SELECT,
      });
      return projectStockCount({ id: c.id, label: `#${c.number}`, rows }, ctx);
    }
    case 'stock_movement': {
      // A manual row (doc id = its id), a production batch or an import
      // batch (RX-16: opening stock; their rows share the batch id as
      // source id).
      const rows = await tx.stockTransaction.findMany({
        where: {
          businessId,
          OR: [
            { id: unit.id },
            ...BATCHED_STOCK_SOURCES.map((sourceType) => ({
              sourceType,
              sourceId: unit.id,
            })),
          ],
        },
        orderBy: [{ performedAt: 'asc' }, { id: 'asc' }],
        select: ROW_SELECT,
      });
      return projectStockMovement(
        {
          docId: unit.id,
          rows: rows.filter((r) => r.orderId === null && isOwnedByMovement(r)),
        },
        ctx,
      );
    }
  }
}

/**
 * Rows a `stock_movement` unit owns: everything no document unit owns
 * (orders, GRNs, bills, returns, transfers and counts post their own rows).
 * A row with an `order_id` is always its order's (legacy sale rows may have
 * no source type), so no row is ever counted twice or left out.
 */
/**
 * Stock rows that reach the books as one `stock_movement` per batch (doc id
 * = the source id their rows share): a production batch, and an import batch
 * of opening stock (RX-16). The stock ledger, this loader and the rebuild's
 * enumeration (`ledger-projector.ts`) all read this list, so a batch is
 * never also projected row by row.
 */
export const BATCHED_STOCK_SOURCES = ['production', 'import'] as const;

export const DOCUMENT_ROW_SOURCES = [
  'order_line',
  'po_receipt_line',
  'purchase_bill_line',
  'purchase_return_line',
  'transfer_line',
  'count_line',
] as const;

function isOwnedByMovement(r: { sourceType: string | null }) {
  return !(DOCUMENT_ROW_SOURCES as readonly string[]).includes(
    r.sourceType ?? '',
  );
}

async function goodsReceipt(
  tx: Db,
  businessId: string,
  id: string,
  ctx: Ctx,
): Promise<DesiredEntry[]> {
  const r = await tx.purchaseReceipt.findFirst({
    where: { id, businessId },
    select: {
      id: true,
      number: true,
      supplierId: true,
      receivedAt: true,
      landedValue: true,
      purchaseOrder: { select: { supplierId: true } },
      lines: {
        where: { businessId },
        select: { id: true, value: true, landedCost: true },
      },
    },
  });
  if (!r) return [];
  const stockRows = r.lines.length
    ? await tx.stockTransaction.findMany({
        where: {
          businessId,
          sourceType: 'po_receipt_line',
          sourceId: { in: r.lines.map((l) => l.id) },
        },
        select: { sourceId: true, value: true },
      })
    : [];
  return projectGoodsReceipt(
    {
      ...r,
      supplierId: r.supplierId ?? r.purchaseOrder?.supplierId ?? null,
      stockRows,
    },
    ctx,
  );
}

async function purchaseBill(
  tx: Db,
  businessId: string,
  id: string,
  ctx: Ctx,
): Promise<DesiredEntry[]> {
  const b = await tx.purchaseBill.findFirst({
    where: { id, businessId },
    select: {
      id: true,
      number: true,
      supplierId: true,
      status: true,
      supplierInvoiceNo: true,
      supplierInvoiceDate: true,
      taxableAmount: true,
      roundOff: true,
      totalAmount: true,
      lines: {
        where: { businessId },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          kind: true,
          receiptLineId: true,
          taxableValue: true,
          gstRate: true,
          cgstAmount: true,
          sgstAmount: true,
          igstAmount: true,
          itcEligible: true,
          grnValue: true,
        },
      },
    },
  });
  if (!b || b.status !== 'posted') return [];
  // GRNI per goods line: the receipt line's posted bill lines in posting
  // order (`grniShares`), so the line billed last clears the paisa.
  const receiptLineIds = [
    ...new Set(
      b.lines
        .filter((l) => l.kind === 'goods' && l.receiptLineId)
        .map((l) => l.receiptLineId),
    ),
  ];
  const grni = new Map<string, Dec>();
  if (receiptLineIds.length) {
    const receiptLines = await tx.purchaseReceiptLine.findMany({
      where: { businessId, id: { in: receiptLineIds } },
      select: { id: true, qty: true, value: true },
    });
    const billed = await tx.purchaseBillLine.findMany({
      where: {
        businessId,
        receiptLineId: { in: receiptLineIds },
        kind: 'goods',
        bill: { businessId, status: 'posted' },
      },
      select: {
        id: true,
        receiptLineId: true,
        matchedQty: true,
        grnValue: true,
        sortOrder: true,
        bill: { select: { id: true, postedAt: true } },
      },
    });
    for (const rl of receiptLines) {
      const ordered = billed
        .filter((l) => l.receiptLineId === rl.id)
        .sort((x, y) => {
          const tx0 = x.bill.postedAt?.getTime() ?? 0;
          const ty0 = y.bill.postedAt?.getTime() ?? 0;
          if (tx0 !== ty0) return tx0 - ty0;
          if (x.bill.id !== y.bill.id) return x.bill.id < y.bill.id ? -1 : 1;
          if (x.sortOrder !== y.sortOrder) return x.sortOrder - y.sortOrder;
          return x.id < y.id ? -1 : x.id > y.id ? 1 : 0;
        });
      for (const [k, v] of grniShares(rl, ordered)) grni.set(k, v);
    }
  }
  const revalueRows = await tx.stockTransaction.findMany({
    where: {
      businessId,
      sourceType: 'purchase_bill_line',
      sourceId: { in: b.lines.map((l) => l.id) },
    },
    select: { value: true, performedAt: true },
  });
  return projectPurchaseBill({ ...b, grni, revalueRows }, ctx);
}

async function debitNote(
  tx: Db,
  businessId: string,
  id: string,
  ctx: Ctx,
): Promise<DesiredEntry[]> {
  const n = await tx.purchaseReturn.findFirst({
    where: { id, businessId },
    select: {
      id: true,
      supplierId: true,
      debitNoteNumber: true,
      debitNoteDate: true,
      totalAmount: true,
      lines: {
        where: { businessId },
        select: {
          id: true,
          gstRate: true,
          cgstAmount: true,
          sgstAmount: true,
          igstAmount: true,
          itcReversed: true,
        },
      },
    },
  });
  if (!n) return [];
  const stockRows = n.lines.length
    ? await tx.stockTransaction.findMany({
        where: {
          businessId,
          sourceType: 'purchase_return_line',
          sourceId: { in: n.lines.map((l) => l.id) },
        },
        select: { value: true },
      })
    : [];
  return projectDebitNote({ ...n, stockRows }, ctx);
}

async function transfer(
  tx: Db,
  businessId: string,
  id: string,
  ctx: Ctx,
): Promise<DesiredEntry[]> {
  const t = await tx.stockTransfer.findFirst({
    where: {
      id,
      OR: [{ businessId }, { toBusinessId: businessId }],
    },
    select: {
      id: true,
      businessId: true,
      toBusinessId: true,
      documentKind: true,
      challanNumber: true,
      challanDate: true,
      invoiceNumber: true,
      invoiceDate: true,
      dispatchedAt: true,
      closedAt: true,
      itcBookedAt: true,
      valueSent: true,
      taxableValue: true,
      invoiceTotal: true,
      creditNoteTaxable: true,
      creditNoteTotal: true,
      creditNoteNumber: true,
      creditNoteDate: true,
      valueDamaged: true,
      valueExcess: true,
      valueRounding: true,
      lines: {
        orderBy: { lineNo: 'asc' },
        select: {
          id: true,
          gstRate: true,
          cgstAmount: true,
          sgstAmount: true,
          igstAmount: true,
          cnCgst: true,
          cnSgst: true,
          cnIgst: true,
        },
      },
      // The destination's receipts, on purpose for both sides: the source
      // clears its stock in transit by them (part of the shared document,
      // which both outlets already read; `transfer.service.ts`).
      receipts: {
        orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
        select: { id: true, receivedAt: true, value: true },
      },
    },
  });
  if (!t) return [];
  const names = await tx.business.findMany({
    where: { id: { in: [t.businessId, t.toBusinessId] } },
    select: { id: true, name: true },
  });
  const nameOf = (bid: string) => names.find((n) => n.id === bid)?.name ?? null;
  // Only this outlet's own rows: the source's `transfer_out`, the
  // destination's `transfer_in`.
  const stockRows = t.lines.length
    ? await tx.stockTransaction.findMany({
        where: {
          businessId,
          sourceType: 'transfer_line',
          sourceId: { in: t.lines.map((l) => l.id) },
          kind: businessId === t.businessId ? 'transfer_out' : 'transfer_in',
        },
        select: { value: true },
      })
    : [];
  return projectTransfer(
    {
      ...t,
      fromName: nameOf(t.businessId),
      toName: nameOf(t.toBusinessId),
      stockRows,
    },
    ctx,
  );
}
