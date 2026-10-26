import { Injectable, Logger } from '@nestjs/common';
import { itcClaimDeadline } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { TenantContext } from 'src/lib/tenant';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { parseFinanceRange } from 'src/lib/common/utils/finance-range.util';
import { recordExportAudit } from 'src/lib/common/utils/export-audit.util';
import { generateCsv } from 'src/lib/common/utils/csv.util';
import { Gstr1Service, type Gstr1Scope } from '../gstr1';
import { ZERO, dec, money } from '../utils/tax-value';
import {
  GSTR3B_FORMAT,
  buildGstr3b,
  gstr3bReferenceJson,
  itcTreatmentOf,
  zeroTax,
  type Gstr3bResult,
  type ItcDoc,
  type ItcDocPart,
  type ItcTreatment,
  type TaxD,
} from './gstr3b-builder';

/**
 * RX-27: GSTR-3B for one GSTIN and one month (docs/tax/gstr3b.md), with the
 * month's purchase / ITC register.
 *
 * **Scope** is GSTR-1's (RX-26): the acting business's GSTIN and the
 * caller's outlets on it (`Gstr1Service.build`), so both returns read the
 * same outlets. Outlets on the GSTIN the caller can't read are only counted.
 * Each outlet's input-tax documents are read inside
 * `TenantContext.runCrossTenant`, every query filtered on that outlet's id.
 *
 * **Which month a document counts in:**
 *  - a posted purchase bill: the later of its supplier invoice date and the
 *    day it was posted (business time zone). ITC can't be taken before the
 *    invoice exists or before Luna holds it (goods received, s.16(2)), and a
 *    bill entered late never lands in a month already filed;
 *  - a debit note (purchase return): its issue date;
 *  - a transfer invoice received (RX-11): the day its ITC was booked (on
 *    receipt, net of the short credit note).
 *
 * **Never plan-gated** (retail-erp-plan §8 Q8). Luna generates; the CA
 * files (APPROVED note).
 *
 * **PII.** Suppliers' names and GSTINs appear only in the register CSV. The
 * summary carries counts and totals; logs carry counts only.
 */

export interface Gstr3bSummary extends Gstr3bResult {
  gstin: string;
  /** `YYYY-MM`. */
  period: string;
  /** `MMYYYY`. */
  fp: string;
  /** `luna-gstr3b-reference-v1`. */
  format: string;
  outlets: Array<{
    id: string;
    name: string;
    bills: number;
    debitNotes: number;
    transfersIn: number;
  }>;
  outletsNotIncluded: number;
}

/** A bill line as the 3B reads it. */
interface BillLineRow {
  gstRate: { toString(): string };
  taxableValue: { toString(): string };
  cgstAmount: { toString(): string };
  sgstAmount: { toString(): string };
  igstAmount: { toString(): string };
  itcEligible: boolean;
  itcBlockReason: string | null;
}

/** A purchase bill's lines → its tax split by GSTR-3B treatment. */
export function billParts(lines: readonly BillLineRow[]): {
  parts: ItcDocPart[];
  nilInward: ReturnType<typeof ZERO>;
} {
  const byKey = new Map<string, ItcDocPart>();
  let nil = ZERO();
  for (const l of lines) {
    if (dec(l.gstRate.toString()).isZero()) {
      nil = nil.plus(dec(l.taxableValue.toString()));
    }
    const reason = l.itcEligible ? null : (l.itcBlockReason ?? 'other');
    const treatment = itcTreatmentOf(reason);
    const key = `${treatment}|${reason ?? ''}`;
    const part = byKey.get(key) ?? { treatment, reason, tax: zeroTax() };
    part.tax.cgst = part.tax.cgst.plus(dec(l.cgstAmount.toString()));
    part.tax.sgst = part.tax.sgst.plus(dec(l.sgstAmount.toString()));
    part.tax.igst = part.tax.igst.plus(dec(l.igstAmount.toString()));
    byKey.set(key, part);
  }
  return { parts: [...byKey.values()], nilInward: nil };
}

/**
 * s.16(4): input tax on an invoice can't be taken after 30 November
 * following the end of its financial year. A month's GSTR-3B is filed by the
 * 20th of the next month, so a bill that counts in November of that year or
 * later is filed after the deadline: its credit (eligible or blocked) has
 * lapsed and goes to 4D(2). RX-05 judges the bill on the day it is entered;
 * this judges the return it lands in.
 */
export function lapseAfterDeadline(
  bill: { parts: ItcDocPart[]; nilInward: ReturnType<typeof ZERO> },
  invoiceDay: string,
  claimDate: string,
): { parts: ItcDocPart[]; nilInward: ReturnType<typeof ZERO> } {
  if (claimDate.slice(0, 7) < itcClaimDeadline(invoiceDay).slice(0, 7)) {
    return bill;
  }
  return {
    nilInward: bill.nilInward,
    parts: bill.parts.map((p) =>
      p.treatment === 'eligible' ||
      p.treatment === 'blocked_17_5' ||
      p.treatment === 'blocked_other'
        ? { ...p, treatment: 'lapsed_16_4', reason: 'time_barred' }
        : p,
    ),
  };
}

const heads = (r: {
  cgst: { toString(): string };
  sgst: { toString(): string };
  igst: { toString(): string };
}): TaxD => ({
  igst: dec(r.igst.toString()),
  cgst: dec(r.cgst.toString()),
  sgst: dec(r.sgst.toString()),
  cess: ZERO(),
});

const day = (d: Date) => d.toISOString().slice(0, 10);

@Injectable()
export class Gstr3bService {
  private readonly logger = new Logger(Gstr3bService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gstr1: Gstr1Service,
  ) {}

  async summary(
    businessId: string,
    userId: string,
    period: string | undefined,
  ): Promise<Gstr3bSummary> {
    return (await this.build(businessId, userId, period)).summary;
  }

  /** The reference JSON (GSTN key names), with an export audit row. */
  async file(
    businessId: string,
    userId: string,
    period: string | undefined,
    actor: { ipAddress?: string; userAgent?: string } = {},
  ): Promise<{ file: Record<string, unknown>; filename: string }> {
    const { summary } = await this.build(businessId, userId, period);
    await this.audit(summary, userId, 'gstr3b', 'json', actor, () => 1);
    return {
      file: gstr3bReferenceJson(summary.gstin, summary.fp, summary),
      filename: `GSTR3B_${summary.gstin}_${summary.fp}_reference.json`,
    };
  }

  /** The month's purchase / ITC register, document-wise, as CSV. */
  async registerCsv(
    businessId: string,
    userId: string,
    period: string | undefined,
    actor: { ipAddress?: string; userAgent?: string } = {},
  ): Promise<{ csv: string; filename: string }> {
    const { summary, docs } = await this.build(businessId, userId, period);
    await this.audit(
      summary,
      userId,
      'itc_register',
      'csv',
      actor,
      (o) => o.bills + o.debitNotes + o.transfersIn,
    );
    return {
      csv: itcRegisterCsv(docs),
      filename: `ITC_REGISTER_${summary.gstin}_${summary.fp}.csv`,
    };
  }

  private async audit(
    summary: Gstr3bSummary,
    userId: string,
    kind: 'gstr3b' | 'itc_register',
    format: string,
    actor: { ipAddress?: string; userAgent?: string },
    rows: (o: Gstr3bSummary['outlets'][number]) => number,
  ): Promise<void> {
    const [y, mo] = summary.period.split('-').map(Number);
    const lastDay = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    await crossOutlet(async () => {
      for (const o of summary.outlets) {
        await recordExportAudit(this.prisma, {
          businessId: o.id,
          userId,
          kind,
          from: `${summary.period}-01`,
          to: `${summary.period}-${String(lastDay).padStart(2, '0')}`,
          format,
          rows: rows(o),
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        });
      }
    });
  }

  // ── Build ────────────────────────────────────────────────────────────

  private async build(
    businessId: string,
    userId: string,
    period: string | undefined,
  ): Promise<{ summary: Gstr3bSummary; docs: ItcDoc[] }> {
    // Validates the period and the GSTIN (GSTR1_* errors) and fixes the scope.
    const g1 = await this.gstr1.build(businessId, userId, period);
    const p = g1.summary.period;
    const [y, mo] = p.split('-').map(Number);
    const lastDay = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    const from = `${p}-01`;
    const to = `${p}-${String(lastDay).padStart(2, '0')}`;

    const docs: ItcDoc[] = [];
    const outlets: Gstr3bSummary['outlets'] = [];
    for (const o of g1.scope.outlets) {
      const mine = await crossOutlet(() =>
        this.loadOutlet(o, g1.scope.gstin, from, to),
      );
      docs.push(...mine);
      outlets.push({
        id: o.id,
        name: o.name,
        bills: mine.filter((d) => d.kind === 'bill').length,
        debitNotes: mine.filter((d) => d.kind === 'debit_note').length,
        transfersIn: mine.filter((d) => d.kind === 'transfer_invoice').length,
      });
    }

    const result = buildGstr3b({
      gstin: g1.scope.gstin,
      gstr1: {
        file: g1.file,
        net: g1.summary.net,
        ecoNetValue: g1.summary.ecoNetValue,
        blocking: g1.summary.problems
          .filter((x) => x.blocking)
          .map((x) => ({ code: x.code, count: x.count })),
      },
      itcDocs: docs,
    });
    if (!result.reconciliation.matches) {
      // Counts and ids only.
      this.logger.warn(
        `GSTR-3B outward does not equal GSTR-1 for business ${businessId} (${p}, ${outlets.length} outlets)`,
      );
    }
    return {
      docs,
      summary: {
        gstin: g1.scope.gstin,
        period: p,
        fp: g1.summary.fp,
        format: GSTR3B_FORMAT,
        outlets,
        outletsNotIncluded: g1.summary.outletsNotIncluded,
        ...result,
      },
    };
  }

  /** One outlet's input-tax documents in the month (every query on `o.id`). */
  private async loadOutlet(
    o: Gstr1Scope['outlets'][number],
    gstin: string,
    from: string,
    to: string,
  ): Promise<ItcDoc[]> {
    const businessId = o.id;
    const range = parseFinanceRange(from, to, o.timeZone);
    const fromDay = new Date(`${from}T00:00:00.000Z`);
    const toDay = new Date(`${to}T00:00:00.000Z`);

    const [bills, notes, transfers] = await Promise.all([
      this.prisma.purchaseBill.findMany({
        where: {
          businessId,
          status: 'posted',
          supplierInvoiceDate: { lte: toDay },
          createdAt: { lt: range.end },
          OR: [
            { supplierInvoiceDate: { gte: fromDay } },
            { postedAt: { gte: range.start } },
            { postedAt: null, createdAt: { gte: range.start } },
          ],
        },
        orderBy: [{ supplierInvoiceDate: 'asc' }, { number: 'asc' }],
        select: {
          number: true,
          supplierInvoiceNo: true,
          supplierInvoiceDate: true,
          supplierGstin: true,
          supplierStateCode: true,
          supplyType: true,
          taxableAmount: true,
          cgstAmount: true,
          sgstAmount: true,
          igstAmount: true,
          postedAt: true,
          createdAt: true,
          supplier: { select: { name: true } },
          lines: {
            select: {
              gstRate: true,
              taxableValue: true,
              cgstAmount: true,
              sgstAmount: true,
              igstAmount: true,
              itcEligible: true,
              itcBlockReason: true,
            },
          },
        },
      }),
      this.prisma.purchaseReturn.findMany({
        where: { businessId, debitNoteDate: { gte: fromDay, lte: toDay } },
        orderBy: [{ debitNoteDate: 'asc' }, { debitNoteNumber: 'asc' }],
        select: {
          debitNoteNumber: true,
          debitNoteDate: true,
          supplierGstin: true,
          supplierStateCode: true,
          supplyType: true,
          againstInvoiceNo: true,
          againstInvoiceDate: true,
          taxableAmount: true,
          cgstAmount: true,
          sgstAmount: true,
          igstAmount: true,
          itcReversalCgst: true,
          itcReversalSgst: true,
          itcReversalIgst: true,
          supplier: { select: { name: true } },
        },
      }),
      this.prisma.stockTransfer.findMany({
        where: {
          toBusinessId: businessId,
          // Addressed to this registration (not an outlet's earlier GSTIN).
          toGstin: gstin,
          documentKind: 'invoice',
          invoiceNumber: { not: null },
          itcBookedAt: { gte: range.start, lt: range.end },
        },
        orderBy: [{ itcBookedAt: 'asc' }, { invoiceNumber: 'asc' }],
        select: {
          businessId: true,
          invoiceNumber: true,
          invoiceDate: true,
          gstin: true,
          supplyType: true,
          taxableValue: true,
          cgstAmount: true,
          sgstAmount: true,
          igstAmount: true,
          creditNoteTaxable: true,
          itcCgst: true,
          itcSgst: true,
          itcIgst: true,
          itcBookedAt: true,
        },
      }),
    ]);

    // The sending outlets' names (the same entity's other registrations).
    const sourceIds = [...new Set(transfers.map((t) => t.businessId))];
    const sources = sourceIds.length
      ? await this.prisma.business.findMany({
          where: { id: { in: sourceIds } },
          select: { id: true, name: true },
        })
      : [];

    const docs: ItcDoc[] = [];
    for (const b of bills) {
      const invoiceDay = day(b.supplierInvoiceDate);
      const postedDay = formatDateOnlyInTz(
        b.postedAt ?? b.createdAt,
        o.timeZone,
      );
      const claimDate = invoiceDay > postedDay ? invoiceDay : postedDay;
      if (claimDate < from || claimDate > to) continue;
      const { parts, nilInward } = lapseAfterDeadline(
        billParts(b.lines),
        invoiceDay,
        claimDate,
      );
      docs.push({
        kind: 'bill',
        outletId: businessId,
        outletName: o.name,
        reference: `PB-${String(b.number).padStart(4, '0')}`,
        documentNo: b.supplierInvoiceNo,
        documentDate: invoiceDay,
        claimDate,
        supplierName: b.supplier.name,
        supplierGstin: b.supplierGstin,
        supplierState: b.supplierStateCode,
        supplyType: supplyTypeOf(b.supplyType),
        against: null,
        taxable: dec(b.taxableAmount.toString()),
        tax: heads({
          cgst: b.cgstAmount,
          sgst: b.sgstAmount,
          igst: b.igstAmount,
        }),
        parts,
        reversal: zeroTax(),
        nilInward,
      });
    }
    for (const n of notes) {
      const d = day(n.debitNoteDate);
      docs.push({
        kind: 'debit_note',
        outletId: businessId,
        outletName: o.name,
        reference: n.debitNoteNumber,
        documentNo: n.debitNoteNumber,
        documentDate: d,
        claimDate: d,
        supplierName: n.supplier.name,
        supplierGstin: n.supplierGstin,
        supplierState: n.supplierStateCode,
        supplyType: supplyTypeOf(n.supplyType),
        against: n.againstInvoiceNo
          ? {
              number: n.againstInvoiceNo,
              date: n.againstInvoiceDate ? day(n.againstInvoiceDate) : '',
            }
          : null,
        taxable: dec(n.taxableAmount.toString()),
        tax: heads({
          cgst: n.cgstAmount,
          sgst: n.sgstAmount,
          igst: n.igstAmount,
        }),
        parts: [],
        reversal: heads({
          cgst: n.itcReversalCgst,
          sgst: n.itcReversalSgst,
          igst: n.itcReversalIgst,
        }),
        nilInward: ZERO(),
      });
    }
    for (const t of transfers) {
      const number = t.invoiceNumber ?? '';
      docs.push({
        kind: 'transfer_invoice',
        outletId: businessId,
        outletName: o.name,
        reference: number,
        documentNo: number,
        documentDate: t.invoiceDate ? day(t.invoiceDate) : '',
        claimDate: t.itcBookedAt
          ? formatDateOnlyInTz(t.itcBookedAt, o.timeZone)
          : from,
        supplierName: sources.find((s) => s.id === t.businessId)?.name ?? '',
        supplierGstin: t.gstin,
        supplierState: t.gstin ? t.gstin.slice(0, 2) : null,
        supplyType: supplyTypeOf(t.supplyType),
        against: null,
        // What was received: the invoice less the short credit note.
        taxable: dec(t.taxableValue.toString()).minus(
          dec(t.creditNoteTaxable.toString()),
        ),
        tax: heads({ cgst: t.itcCgst, sgst: t.itcSgst, igst: t.itcIgst }),
        parts: [
          {
            treatment: 'eligible',
            reason: null,
            tax: heads({ cgst: t.itcCgst, sgst: t.itcSgst, igst: t.itcIgst }),
          },
        ],
        reversal: zeroTax(),
        nilInward: ZERO(),
      });
    }
    return docs;
  }
}

const supplyTypeOf = (v: string | null): 'intra' | 'inter' | null =>
  v === 'intra' || v === 'inter' ? v : null;

/** Reads of the caller's own outlets on this GSTIN (authorised by GSTR-1's scope). */
function crossOutlet<T>(fn: () => Promise<T>): Promise<T> {
  return TenantContext.runCrossTenant(fn);
}

const TABLE_OF: Record<ItcTreatment, string> = {
  eligible: '4A(5)',
  blocked_17_5: '4A(5) + 4B(1)',
  blocked_other: '4A(5) + 4B(2)',
  lapsed_16_4: '4D(2)',
  not_itc: '-',
};

/**
 * The register, one row per document (bill, debit note, transfer invoice
 * received). Supplier name, GSTIN and state only: no contact or bank data.
 */
export function itcRegisterCsv(docs: readonly ItcDoc[]): string {
  const sum = (parts: ItcDocPart[], t: ItcTreatment) =>
    parts
      .filter((p) => p.treatment === t)
      .reduce(
        (s, p) => s.plus(p.tax.igst).plus(p.tax.cgst).plus(p.tax.sgst),
        ZERO(),
      );
  const f = (d: ReturnType<typeof ZERO>) => money(d).toFixed(2);
  const kindLabel = {
    bill: 'Purchase bill',
    debit_note: 'Debit note (purchase return)',
    transfer_invoice: 'Transfer invoice received',
  } as const;
  const headers = [
    'Outlet',
    'Document',
    'Luna reference',
    'Supplier invoice / document no',
    'Document date',
    'Counted on',
    'Supplier',
    'Supplier GSTIN',
    'Supplier state',
    'Supply type',
    'Against invoice',
    'Against invoice date',
    'Taxable value',
    'IGST',
    'CGST',
    'SGST/UTGST',
    'ITC IGST',
    'ITC CGST',
    'ITC SGST/UTGST',
    'Blocked s.17(5)',
    'Blocked other',
    'Lapsed s.16(4)',
    'Not ITC (unregistered)',
    'Block reasons',
    'Reversed IGST',
    'Reversed CGST',
    'Reversed SGST/UTGST',
    'GSTR-3B table',
  ];
  const rows = docs.map((d) => {
    const eligible = zeroTax();
    for (const p of d.parts.filter((x) => x.treatment === 'eligible')) {
      eligible.igst = eligible.igst.plus(p.tax.igst);
      eligible.cgst = eligible.cgst.plus(p.tax.cgst);
      eligible.sgst = eligible.sgst.plus(p.tax.sgst);
    }
    const tables =
      d.kind === 'debit_note'
        ? d.reversal.igst.plus(d.reversal.cgst).plus(d.reversal.sgst).isZero()
          ? '-'
          : '4B(2)'
        : [
            ...new Set(
              d.parts
                .filter(
                  (p) =>
                    !p.tax.igst.plus(p.tax.cgst).plus(p.tax.sgst).isZero() ||
                    p.treatment === 'eligible',
                )
                .map((p) => TABLE_OF[p.treatment]),
            ),
          ].join('; ');
    return [
      d.outletName,
      kindLabel[d.kind],
      d.reference,
      d.documentNo,
      d.documentDate,
      d.claimDate,
      d.supplierName,
      d.supplierGstin ?? '',
      d.supplierState ?? '',
      d.supplyType ?? '',
      d.against?.number ?? '',
      d.against?.date ?? '',
      f(d.taxable),
      f(d.tax.igst),
      f(d.tax.cgst),
      f(d.tax.sgst),
      f(eligible.igst),
      f(eligible.cgst),
      f(eligible.sgst),
      f(sum(d.parts, 'blocked_17_5')),
      f(sum(d.parts, 'blocked_other')),
      f(sum(d.parts, 'lapsed_16_4')),
      f(sum(d.parts, 'not_itc')),
      d.parts
        .map((p) => p.reason)
        .filter((r): r is string => !!r)
        .join('; '),
      f(d.reversal.igst),
      f(d.reversal.cgst),
      f(d.reversal.sgst),
      tables,
    ];
  });
  return generateCsv(headers, rows);
}
