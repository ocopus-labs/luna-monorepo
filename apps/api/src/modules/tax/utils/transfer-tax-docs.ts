import { Prisma } from '@prisma/client';
import type { PrismaService } from 'src/modules/prisma';
import type { IrpLine } from '../einvoice/irp/irp-payload';

/**
 * RX-11: the tax documents of inter-GSTIN stock transfers, as the GST
 * returns and the IRP / e-way bill files read them. A transfer between two
 * GSTINs of one entity is a supply (Schedule I para 2) on a tax invoice
 * from the source's `transfer_invoice` series; pieces that never arrived
 * are credited by a credit note from its `credit_note` series. The source
 * outlet (`stock_transfers.business_id`) issues both; the buyer is the
 * destination's GSTIN, snapshotted at dispatch (`to_gstin`).
 *
 * Reads only the given outlet's rows (`business_id = outletId`). The caller
 * has authorised that outlet (same GSTIN, caller's membership) and runs the
 * read inside its own cross-outlet scope. No person data: the buyer is an
 * outlet of the same entity (name, address, GSTIN are business data).
 */

export type TransferTaxDocKind = 'invoice' | 'credit_note';

export interface TransferTaxDoc {
  kind: TransferTaxDocKind;
  transferId: string;
  /** The e-invoice / e-way bill source kind of this document. */
  sourceKind: 'transfer' | 'transfer_credit_note';
  number: string;
  /** `YYYY-MM-DD`, the source's business calendar. */
  date: string;
  /** The invoice a credit note is against. */
  against: { number: string; date: string } | null;
  sellerGstin: string;
  buyerGstin: string;
  buyerBusinessId: string;
  inter: boolean;
  lines: IrpLine[];
  taxable: Prisma.Decimal;
  cgst: Prisma.Decimal;
  sgst: Prisma.Decimal;
  igst: Prisma.Decimal;
  /** taxable + heads: the document's value. */
  value: Prisma.Decimal;
}

const LINE_SELECT = {
  id: true,
  lineNo: true,
  name: true,
  hsnCode: true,
  qtySentBase: true,
  qtyShortBase: true,
  gstRate: true,
  taxableValue: true,
  cgstAmount: true,
  sgstAmount: true,
  igstAmount: true,
  cnTaxable: true,
  cnCgst: true,
  cnSgst: true,
  cnIgst: true,
} as const;

const TRANSFER_SELECT = {
  id: true,
  toBusinessId: true,
  gstin: true,
  toGstin: true,
  supplyType: true,
  invoiceNumber: true,
  invoiceDate: true,
  taxableValue: true,
  cgstAmount: true,
  sgstAmount: true,
  igstAmount: true,
  invoiceTotal: true,
  creditNoteNumber: true,
  creditNoteDate: true,
  creditNoteTaxable: true,
  creditNoteCgst: true,
  creditNoteSgst: true,
  creditNoteIgst: true,
  creditNoteTotal: true,
  lines: { select: LINE_SELECT, orderBy: { lineNo: 'asc' as const } },
} as const;

type Row = Prisma.StockTransferGetPayload<{ select: typeof TRANSFER_SELECT }>;

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const ZERO = new Prisma.Decimal(0);

function invoiceDoc(r: Row): TransferTaxDoc | null {
  if (!r.invoiceNumber || !r.invoiceDate || !r.gstin || !r.toGstin) return null;
  return {
    kind: 'invoice',
    transferId: r.id,
    sourceKind: 'transfer',
    number: r.invoiceNumber,
    date: ymd(r.invoiceDate),
    against: null,
    sellerGstin: r.gstin,
    buyerGstin: r.toGstin,
    buyerBusinessId: r.toBusinessId,
    inter: r.supplyType === 'inter',
    lines: r.lines
      .filter((l) => l.taxableValue.gt(0))
      .map((l) => ({
        itemId: l.id,
        name: l.name,
        hsn: l.hsnCode,
        quantity: (l.qtySentBase ?? ZERO).toNumber(),
        taxableValue: l.taxableValue,
        rate: l.gstRate.toNumber(),
        cgst: l.cgstAmount,
        sgst: l.sgstAmount,
        igst: l.igstAmount,
        cess: ZERO,
      })),
    taxable: r.taxableValue,
    cgst: r.cgstAmount,
    sgst: r.sgstAmount,
    igst: r.igstAmount,
    value: r.invoiceTotal,
  };
}

function creditDoc(r: Row): TransferTaxDoc | null {
  if (
    !r.creditNoteNumber ||
    !r.creditNoteDate ||
    !r.invoiceNumber ||
    !r.invoiceDate ||
    !r.gstin ||
    !r.toGstin
  ) {
    return null;
  }
  return {
    kind: 'credit_note',
    transferId: r.id,
    sourceKind: 'transfer_credit_note',
    number: r.creditNoteNumber,
    date: ymd(r.creditNoteDate),
    against: { number: r.invoiceNumber, date: ymd(r.invoiceDate) },
    sellerGstin: r.gstin,
    buyerGstin: r.toGstin,
    buyerBusinessId: r.toBusinessId,
    inter: r.supplyType === 'inter',
    lines: r.lines
      .filter((l) => l.cnTaxable.gt(0))
      .map((l) => ({
        itemId: l.id,
        name: l.name,
        hsn: l.hsnCode,
        quantity: l.qtyShortBase.toNumber(),
        taxableValue: l.cnTaxable,
        rate: l.gstRate.toNumber(),
        cgst: l.cnCgst,
        sgst: l.cnSgst,
        igst: l.cnIgst,
        cess: ZERO,
      })),
    taxable: r.creditNoteTaxable,
    cgst: r.creditNoteCgst,
    sgst: r.creditNoteSgst,
    igst: r.creditNoteIgst,
    value: r.creditNoteTotal,
  };
}

/**
 * One outlet's transfer invoices dated `from`..`to` (calendar days,
 * inclusive) and its transfer credit notes dated in the same days, or the
 * given transfers' documents.
 */
export async function loadTransferTaxDocs(
  prisma: Pick<PrismaService, 'stockTransfer'>,
  outletId: string,
  scope: { from: string; to: string } | { transferIds: string[] },
): Promise<TransferTaxDoc[]> {
  const base = {
    businessId: outletId,
    documentKind: 'invoice',
    invoiceNumber: { not: null },
  };
  let rows: Row[];
  if ('transferIds' in scope) {
    if (!scope.transferIds.length) return [];
    rows = await prisma.stockTransfer.findMany({
      where: { ...base, id: { in: scope.transferIds } },
      select: TRANSFER_SELECT,
    });
    return rows.flatMap((r) =>
      [invoiceDoc(r), creditDoc(r)].filter((d): d is TransferTaxDoc => !!d),
    );
  }
  const days = {
    gte: new Date(`${scope.from}T00:00:00.000Z`),
    lte: new Date(`${scope.to}T00:00:00.000Z`),
  };
  rows = await prisma.stockTransfer.findMany({
    where: {
      ...base,
      OR: [{ invoiceDate: days }, { creditNoteDate: days }],
    },
    select: TRANSFER_SELECT,
    orderBy: [{ invoiceDate: 'asc' }, { invoiceNumber: 'asc' }],
    take: 2000,
  });
  const inRange = (d: string) => d >= scope.from && d <= scope.to;
  return rows.flatMap((r) =>
    [invoiceDoc(r), creditDoc(r)].filter(
      (d): d is TransferTaxDoc => !!d && inRange(d.date),
    ),
  );
}

/** Invoices − credit notes, by head (for the GST summary reconciliation). */
export function transferTaxNet(docs: readonly TransferTaxDoc[]): {
  taxable: Prisma.Decimal;
  cgst: Prisma.Decimal;
  sgst: Prisma.Decimal;
  igst: Prisma.Decimal;
} {
  const out = { taxable: ZERO, cgst: ZERO, sgst: ZERO, igst: ZERO };
  for (const d of docs) {
    const sign = d.kind === 'invoice' ? 1 : -1;
    out.taxable = out.taxable.plus(d.taxable.times(sign));
    out.cgst = out.cgst.plus(d.cgst.times(sign));
    out.sgst = out.sgst.plus(d.sgst.times(sign));
    out.igst = out.igst.plus(d.igst.times(sign));
  }
  return out;
}

/**
 * The receiving outlets of transfer documents as invoice buyers: legal name
 * (Settings › Tax), else the outlet name, and the business address. One
 * read of `businesses` by the ids the caller's own transfer rows name.
 */
export async function transferBuyers(
  prisma: Pick<PrismaService, 'business'>,
  businessIds: readonly string[],
): Promise<Map<string, { name: string; address: unknown }>> {
  const ids = [...new Set(businessIds)];
  if (!ids.length) return new Map();
  const rows = await prisma.business.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, address: true, settings: true },
  });
  return new Map(
    rows.map((r) => {
      const legal = (r.settings as { tax?: { legalName?: unknown } } | null)
        ?.tax?.legalName;
      return [
        r.id,
        {
          name:
            typeof legal === 'string' && legal.trim() ? legal.trim() : r.name,
          address: r.address,
        },
      ];
    }),
  );
}
