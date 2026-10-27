import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import {
  aggregatorSettingsOf,
  checkGstin,
  defaultHsnFor,
  isEinvoiceAatoBand,
  type EinvoiceAatoBand,
  registeredGstinOf,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { TenantContext } from 'src/lib/tenant';
import { isValidTimeZone } from 'src/lib/common/utils/date.util';
import {
  parseFinanceRange,
  type FinanceRange,
} from 'src/lib/common/utils/finance-range.util';
import { recordExportAudit } from 'src/lib/common/utils/export-audit.util';
import {
  isBusinessBlocked,
  isBusinessClosing,
} from 'src/lib/common/utils/access-cache.util';
import { TaxService } from '../tax.service';
import { sameGstinBusinesses } from '../utils/gstin-registry';
import { loadBuyers, loadReturnInvoices } from '../utils/return-data';
import {
  CREDIT_NOTE_REFUND_SELECT,
  creditNoteFor,
  creditNoteWhere,
  loadCreditNotes,
  summariseCreditNotes,
} from '../utils/credit-notes';
import { buildGstReturn } from '../utils/gst-return';
import {
  loadTransferTaxDocs,
  transferTaxNet,
  type TransferTaxDoc,
} from '../utils/transfer-tax-docs';
import { dec, orderTaxableValue } from '../utils/tax-value';
import type { ReturnedLine } from '../einvoice/irp/irp-payload';
import {
  GSTR1_FILE_VERSION,
  GSTR1_SCHEMA_VERSION,
  buildGstr1,
  type Gstr1CreditNote,
  type Gstr1File,
  type Gstr1Heads,
  type Gstr1Outlet,
  type Gstr1Problem,
  type Gstr1SectionTotal,
} from './gstr1-builder';
import type { Gstr1DocRow, IssuedDocument } from './gstr1-doc-issue';

/**
 * RX-26: GSTR-1 for one GSTIN and one month (docs/tax/gstr1.md).
 *
 * **Scope.** The acting business's GSTIN, and the outlets on it that
 * `sameGstinBusinesses` returns (same owner, or the same franchise company)
 * **and** the caller may read the GST report of: the owner, or an active
 * member with a tax-report role. Outlets on the GSTIN the caller can't read
 * are left out and only counted (`outletsNotIncluded`, never named), so the
 * screen can say the file is incomplete. Cross-outlet reads run inside
 * `TenantContext.runCrossTenant`, every query filtered on those ids.
 *
 * **Never plan-gated** (retail-erp-plan §8 Q8): GST exports need only GST on
 * with a valid GSTIN. Luna generates; the CA files (APPROVED note).
 *
 * **PII.** The file carries buyers' GSTINs (B2B, CDNR) by necessity: it is
 * returned only by the download route, with `no-store`. The summary carries
 * none. Logs carry counts only, never a GSTIN, a buyer or a document.
 */

/** Who reads GSTR-1 here and on a sibling outlet (the GST report roles). */
export const GSTR1_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.ACCOUNTANT,
];

const PERIOD = /^(\d{4})-(0[1-9]|1[0-2])$/;

export interface Gstr1Reconciliation {
  /** The GST summary's net for the same outlets and month, summed. */
  summary: Gstr1Heads;
  /** GSTR-1's invoices − credit notes. */
  gstr1: Gstr1Heads;
  /** Equal to the paisa on taxable value, IGST and total tax. */
  matches: boolean;
}

export interface Gstr1Summary {
  gstin: string;
  /** `YYYY-MM`. */
  period: string;
  /** `MMYYYY`, the return period in the file. */
  fp: string;
  schemaVersion: string;
  fileVersion: string;
  outlets: Array<{
    id: string;
    name: string;
    invoiceCount: number;
    creditNoteCount: number;
  }>;
  /** Outlets on this GSTIN the caller can't read (left out of the file). */
  outletsNotIncluded: number;
  hsnMinDigits: 4 | 6;
  sections: Gstr1SectionTotal[];
  invoices: Gstr1Heads & { count: number };
  creditNotes: Gstr1Heads & { count: number };
  net: Gstr1Heads;
  ecoNetValue: number;
  documents: Gstr1DocRow[];
  problems: Gstr1Problem[];
  reconciliation: Gstr1Reconciliation;
}

/** The GSTIN and the caller's outlets on it (RX-26 scope rule). */
export interface Gstr1Scope {
  gstin: string;
  aatoBand: EinvoiceAatoBand | null;
  outlets: Array<{
    id: string;
    name: string;
    type: string;
    timeZone: string;
    currency: string;
    settings: unknown;
  }>;
  notIncluded: number;
}

@Injectable()
export class Gstr1Service {
  private readonly logger = new Logger(Gstr1Service.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly taxService: TaxService,
  ) {}

  /** The month's GSTR-1 in brief: totals, Table 13, problems. No buyers. */
  async summary(
    businessId: string,
    userId: string,
    period: string | undefined,
  ): Promise<Gstr1Summary> {
    return (await this.build(businessId, userId, period)).summary;
  }

  /** The offline-tool JSON file, with an export audit row. */
  async file(
    businessId: string,
    userId: string,
    period: string | undefined,
    actor: { ipAddress?: string; userAgent?: string } = {},
  ): Promise<{ file: Gstr1File; filename: string; summary: Gstr1Summary }> {
    const { file, summary } = await this.build(businessId, userId, period);
    // One row on every outlet whose sales leave in the file (counts only).
    const [y, mo] = summary.period.split('-').map(Number);
    const lastDay = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    await crossOutlet(async () => {
      for (const o of summary.outlets) {
        await recordExportAudit(this.prisma, {
          businessId: o.id,
          userId,
          kind: 'gstr1',
          from: `${summary.period}-01`,
          to: `${summary.period}-${String(lastDay).padStart(2, '0')}`,
          format: 'json',
          rows: o.invoiceCount + o.creditNoteCount,
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        });
      }
    });
    return {
      file,
      // From the parsed period and the validated GSTIN only.
      filename: `GSTR1_${summary.gstin}_${summary.fp}.json`,
      summary,
    };
  }

  // ── Scope ────────────────────────────────────────────────────────────

  /**
   * The acting business's GSTIN and the caller's outlets on it. Public for
   * RX-50 (GSTR-2B reads the same outlets as GSTR-1/3B without building the
   * return).
   */
  async scope(businessId: string, userId: string): Promise<Gstr1Scope> {
    const settings = await this.taxService.getSettings(businessId);
    const check =
      settings.enabled && settings.regime === 'gst_india'
        ? checkGstin(settings.registrationNumber)
        : null;
    if (!check || !check.valid) {
      throw new ConflictException({
        code: 'GSTR1_NO_GSTIN',
        message:
          'GSTR-1 needs GST turned on with a valid GSTIN in Settings › Tax.',
      });
    }
    const gstin = check.gstin;
    const siblings = await sameGstinBusinesses(this.prisma, businessId, gstin);
    const siblingIds = siblings.map((s) => s.id);
    const memberships = siblingIds.length
      ? await this.prisma.businessUser.findMany({
          where: {
            userId,
            businessId: { in: siblingIds },
            status: 'active',
            role: { in: GSTR1_ROLES },
          },
          select: { businessId: true },
        })
      : [];
    const allowed = new Set(memberships.map((m) => m.businessId));
    for (const s of siblings) if (s.ownerId === userId) allowed.add(s.id);
    const ids = [businessId, ...siblingIds.filter((id) => allowed.has(id))];
    const rows = await crossOutlet(() =>
      this.prisma.business.findMany({
        where: { id: { in: ids } },
        select: {
          id: true,
          name: true,
          type: true,
          timezone: true,
          currency: true,
          settings: true,
          status: true,
          closingPurgeAfter: true,
          piiErasedAt: true,
        },
      }),
    );
    const outlets = ids
      .map((id) => rows.find((r) => r.id === id))
      .filter((r): r is NonNullable<typeof r> => !!r)
      // A sibling joins only while still on this GSTIN and usable as the
      // access guard would let this route use it: active, or deleted but
      // still closing (exports stay open, compliance PR-3). A suspended
      // outlet is never read through a sibling. The acting business
      // passed the guard already.
      .filter(
        (r) =>
          r.id === businessId ||
          (registeredGstinOf(r.settings) === gstin &&
            (!isBusinessBlocked(r.status) || isBusinessClosing(r))),
      )
      .map((r) => ({
        id: r.id,
        name: r.name,
        type: r.type,
        // As the GST summary reads them (`businessFinanceContext`), so the
        // month and the currency are the summary's.
        timeZone:
          r.timezone && isValidTimeZone(r.timezone) ? r.timezone : 'UTC',
        currency: r.currency || 'INR',
        settings: r.settings,
      }));
    const band = settings.gstConfig?.einvoice?.aatoBand;
    return {
      gstin,
      // Settings › Tax AATO band (TAX-3); unset = the stricter 6 digits.
      aatoBand: isEinvoiceAatoBand(band) ? band : null,
      outlets,
      notIncluded: siblings.length - (outlets.length - 1),
    };
  }

  // ── Build ────────────────────────────────────────────────────────────

  /**
   * The month's GSTR-1 for the caller's outlets on this GSTIN, with the
   * scope it was built over. RX-27 builds GSTR-3B on it, so both returns
   * read the same outlets and the same outward rows.
   */
  async build(
    businessId: string,
    userId: string,
    period: string | undefined,
  ): Promise<{ file: Gstr1File; summary: Gstr1Summary; scope: Gstr1Scope }> {
    const p = (period ?? '').trim();
    const m = PERIOD.exec(p);
    if (!m) {
      throw new BadRequestException({
        code: 'GSTR1_PERIOD_INVALID',
        message: 'Pick a month, written as YYYY-MM.',
      });
    }
    const scope = await this.scope(businessId, userId);
    const lastDay = new Date(
      Date.UTC(Number(m[1]), Number(m[2]), 0),
    ).getUTCDate();
    const from = `${p}-01`;
    const to = `${p}-${String(lastDay).padStart(2, '0')}`;

    const loaded: Array<{
      outlet: Gstr1Outlet;
      name: string;
      summaryNet: Gstr1Heads;
    }> = [];
    // One outlet at a time: a GSTIN has a handful, and each loads a month.
    for (const o of scope.outlets) {
      const range = parseFinanceRange(from, to, o.timeZone);
      loaded.push(await crossOutlet(() => this.loadOutlet(o, range)));
    }

    const result = buildGstr1({
      gstin: scope.gstin,
      period: p,
      aatoBand: scope.aatoBand,
      outlets: loaded.map((l) => l.outlet),
    });

    const summaryNet = sumHeads(loaded.map((l) => l.summaryNet));
    const g = result.net;
    const reconciliation: Gstr1Reconciliation = {
      summary: summaryNet,
      gstr1: g,
      // Taxable value, IGST and total tax: CGST/SGST may differ where a
      // legacy row had no split and GSTR-1 derived one (`tax_split_derived`).
      matches:
        eq(summaryNet.taxableValue, g.taxableValue) &&
        eq(summaryNet.igst, g.igst) &&
        eq(summaryNet.totalTax, g.totalTax),
    };
    const problems = [...result.problems];
    if (!reconciliation.matches) {
      problems.push({
        code: 'reconciliation_mismatch',
        blocking: true,
        count: 1,
        examples: [],
      });
      // Counts and ids only: never a figure tied to a buyer.
      this.logger.warn(
        `GSTR-1 does not reconcile with the GST summary for business ${businessId} (${p}, ${scope.outlets.length} outlets)`,
      );
    }

    return {
      file: result.file,
      scope,
      summary: {
        gstin: scope.gstin,
        period: p,
        fp: result.file.fp,
        schemaVersion: GSTR1_SCHEMA_VERSION,
        fileVersion: GSTR1_FILE_VERSION,
        outlets: loaded.map((l) => ({
          id: l.outlet.outletId,
          name: l.name,
          invoiceCount:
            l.outlet.invoices.filter((i) => i.taxRegime !== 'ecom_9_5').length +
            (l.outlet.transferDocs ?? []).filter((t) => t.kind === 'invoice')
              .length,
          creditNoteCount:
            l.outlet.creditNotes.length +
            (l.outlet.transferDocs ?? []).filter(
              (t) => t.kind === 'credit_note',
            ).length,
        })),
        outletsNotIncluded: Math.max(0, scope.notIncluded),
        hsnMinDigits: result.hsnMinDigits,
        sections: result.sections,
        invoices: result.invoices,
        creditNotes: result.creditNotes,
        net: result.net,
        ecoNetValue: result.ecoNetValue,
        documents: result.documents,
        problems,
        reconciliation,
      },
    };
  }

  /** One outlet's month (run inside `crossOutlet`; every query on `o.id`). */
  private async loadOutlet(
    o: Gstr1Scope['outlets'][number],
    range: FinanceRange,
  ): Promise<{ outlet: Gstr1Outlet; name: string; summaryNet: Gstr1Heads }> {
    const businessId = o.id;
    const window = {
      start: range.start,
      end: range.end,
      timeZone: range.timeZone,
      currency: o.currency,
    };
    const invoices = await loadReturnInvoices(
      this.prisma,
      businessId,
      range,
      o.currency,
    );
    const refunds = await this.prisma.refund.findMany({
      where: creditNoteWhere(businessId, window),
      orderBy: { refundedAt: 'asc' },
      select: {
        ...CREDIT_NOTE_REFUND_SELECT,
        payment: {
          select: {
            order: {
              select: {
                id: true,
                orderNumber: true,
                invoiceNumber: true,
                pricing: true,
                channel: true,
                customerId: true,
                items: true,
              },
            },
          },
        },
      },
    });
    const ecoRefunds = await loadCreditNotes(this.prisma, businessId, {
      ...window,
      taxRegime: 'ecom_9_5',
    });
    const buyers = await loadBuyers(this.prisma, businessId, [
      ...invoices.map((i) => i.customerId),
      ...refunds.map((r) => r.payment.order.customerId),
    ]);

    // ORD-4: what each line-return refund gave back, per order line.
    const lineReturnIds = refunds
      .filter((r) => r.creditNoteTaxable != null && r.creditNoteTax != null)
      .map((r) => r.id);
    const returned = new Map<string, ReturnedLine[]>();
    const secondary = new Set<string>();
    if (lineReturnIds.length) {
      const returns = await this.prisma.salesReturn.findMany({
        where: { businessId, refundIds: { hasSome: lineReturnIds } },
        select: {
          refundIds: true,
          lines: {
            select: { orderLineId: true, quantity: true, lineQuantity: true },
          },
        },
      });
      for (const ret of returns) {
        // Split tenders: since QA-F1 (RCP-5) one note per return, on its
        // first refund (the others carry no note). Older returns had one
        // note per refund, each with the whole return's lines; the first one
        // in the period carries the units.
        const mine = ret.refundIds.filter((id) => lineReturnIds.includes(id));
        mine.forEach((id, i) => {
          returned.set(id, ret.lines);
          if (i > 0) secondary.add(id);
        });
      }
    }

    // RX-24: IRNs the portal issued (imported), for B2B and CDNR rows.
    const irnDocs = await this.prisma.einvoiceDocument.findMany({
      where: {
        businessId,
        status: 'generated',
        irn: { not: null },
        ackDate: { not: null },
        OR: [
          { sourceKind: 'order', sourceId: { in: invoices.map((i) => i.id) } },
          { sourceKind: 'refund', sourceId: { in: refunds.map((r) => r.id) } },
        ],
      },
      select: { sourceKind: true, sourceId: true, irn: true, ackDate: true },
    });
    const irnOf = (kind: string, id: string) => {
      const d = irnDocs.find((x) => x.sourceKind === kind && x.sourceId === id);
      return d?.irn && d.ackDate ? { irn: d.irn, ackDate: d.ackDate } : null;
    };

    const creditNotes: Gstr1CreditNote[] = [];
    for (const r of refunds) {
      const note = creditNoteFor(r, range.timeZone);
      if (!note) continue;
      const lineReturn = r.creditNoteTaxable != null && r.creditNoteTax != null;
      creditNotes.push({
        note,
        order: {
          customerId: r.payment.order.customerId,
          pricing: r.payment.order.pricing,
          items: r.payment.order.items,
        },
        returned: lineReturn ? (returned.get(r.id) ?? []) : null,
        countsQuantity: !secondary.has(r.id),
        einvoice: irnOf('refund', r.id),
      });
    }

    const operatorGstins = new Map(
      aggregatorSettingsOf(o.settings).channels.map((c) => [
        c.channel as string,
        c.operatorGstin,
      ]),
    );
    const ecoSupplies = [
      ...invoices
        .filter((i) => i.taxRegime === 'ecom_9_5')
        .map((i) => ({
          channel: i.channel || 'other',
          value: orderTaxableValue(i.pricing),
        })),
      ...ecoRefunds.notes.map((n) => ({
        channel: n.channel || 'other',
        value: dec(n.taxableValue).negated(),
      })),
    ];

    const documents = await this.issuedDocuments(businessId, range);
    const defaultHsn = defaultHsnFor(o.type);

    // RX-11: transfer invoices / credit notes to the entity's other GSTINs.
    // The GST summary has no transfers, so the reconciliation adds them to
    // its side from the same rows.
    const transfers = await loadTransferTaxDocs(this.prisma, businessId, {
      from: range.from,
      to: range.to,
    });
    const transferIrns = transfers.length
      ? await this.prisma.einvoiceDocument.findMany({
          where: {
            businessId,
            status: 'generated',
            irn: { not: null },
            ackDate: { not: null },
            sourceKind: { in: ['transfer', 'transfer_credit_note'] },
            sourceId: { in: transfers.map((t) => t.transferId) },
          },
          select: {
            sourceKind: true,
            sourceId: true,
            irn: true,
            ackDate: true,
          },
        })
      : [];
    const transferIrnOf = (t: TransferTaxDoc) => {
      const d = transferIrns.find(
        (x) => x.sourceKind === t.sourceKind && x.sourceId === t.transferId,
      );
      return d?.irn && d.ackDate ? { irn: d.irn, ackDate: d.ackDate } : null;
    };
    const tNet = transferTaxNet(transfers);

    // The GST summary's own fold of the same rows, for the reconciliation.
    const summary = buildGstReturn({
      invoices,
      creditNotes: summariseCreditNotes(refunds, range.timeZone),
      buyers,
      timeZone: range.timeZone,
      placeOfSupply: '',
      defaultHsn,
    });

    return {
      name: o.name,
      summaryNet: {
        taxableValue: dec(summary.net.taxableValue)
          .plus(tNet.taxable)
          .toNumber(),
        igst: dec(summary.net.igst).plus(tNet.igst).toNumber(),
        cgst: dec(summary.net.cgst).plus(tNet.cgst).toNumber(),
        sgst: dec(summary.net.sgst).plus(tNet.sgst).toNumber(),
        cess: summary.net.otherTax,
        totalTax: dec(summary.net.totalTax)
          .plus(tNet.cgst)
          .plus(tNet.sgst)
          .plus(tNet.igst)
          .toNumber(),
      },
      outlet: {
        outletId: businessId,
        timeZone: range.timeZone,
        defaultHsn,
        // Dated by the invoice date, as the summary and the IRP file are.
        invoices: invoices.map((i) => ({
          ...i,
          einvoice: irnOf('order', i.id),
        })),
        creditNotes,
        buyers,
        operatorGstins,
        ecoSupplies,
        documents,
        transferDocs: transfers.map((t) => ({
          kind: t.kind,
          number: t.number,
          date: t.date,
          ctin: t.buyerGstin,
          inter: t.inter,
          value: t.value,
          lines: t.lines,
          einvoice: transferIrnOf(t),
        })),
      },
    };
  }

  /**
   * Table 13: every number this outlet issued in the month, by issue date,
   * whatever happened to it since. An invoice is cancelled when its order
   * was deleted or cancelled, or its IRN was cancelled on the portal; a
   * credit note when its refund isn't completed.
   *
   * RX-09 delivery challans (Rule 55, same-GSTIN transfers) are issued by
   * the source outlet on `challan_date` (its calendar date); one cancelled
   * after dispatch is counted as cancelled.
   *
   * RX-06 debit notes (purchase returns) are issued by the returning outlet
   * on `debit_note_date` (its calendar date); a debit note stands once
   * issued, so none is cancelled. **CA to confirm** that buyer-issued debit
   * notes belong in Table 13 (Tally lists them under nature 4).
   *
   * Seam: RX-11 transfer invoices add their series here when they land.
   */
  private async issuedDocuments(
    businessId: string,
    range: FinanceRange,
  ): Promise<IssuedDocument[]> {
    const window = { gte: range.start, lt: range.end };
    // `challan_date` is a calendar date: compare as UTC midnights.
    const days = {
      gte: new Date(`${range.from}T00:00:00Z`),
      lte: new Date(`${range.to}T00:00:00Z`),
    };
    const [
      orders,
      refunds,
      challans,
      debitNotes,
      transferInvoices,
      transferNotes,
    ] = await Promise.all([
      this.prisma.order.findMany({
        where: { businessId, invoiceNumber: { not: null }, invoicedAt: window },
        select: {
          invoiceNumber: true,
          status: true,
          deletedAt: true,
          einvoiceStatus: true,
        },
      }),
      this.prisma.refund.findMany({
        where: {
          businessId,
          creditNoteNumber: { not: null },
          refundedAt: window,
        },
        select: { creditNoteNumber: true, status: true },
      }),
      this.prisma.stockTransfer.findMany({
        where: { businessId, challanNumber: { not: null }, challanDate: days },
        select: { challanNumber: true, status: true },
      }),
      this.prisma.purchaseReturn.findMany({
        where: { businessId, debitNoteDate: days },
        select: { debitNoteNumber: true },
      }),
      // RX-11: a transfer invoice can't be cancelled after dispatch (the
      // goods moved), so each one stands; short pieces get a credit note.
      this.prisma.stockTransfer.findMany({
        where: { businessId, invoiceNumber: { not: null }, invoiceDate: days },
        select: { invoiceNumber: true },
      }),
      this.prisma.stockTransfer.findMany({
        where: {
          businessId,
          creditNoteNumber: { not: null },
          creditNoteDate: days,
        },
        select: { creditNoteNumber: true },
      }),
    ]);
    return [
      ...orders.map((o) => ({
        series: 'invoice' as const,
        number: o.invoiceNumber ?? '',
        cancelled:
          o.deletedAt !== null ||
          o.status === 'cancelled' ||
          o.einvoiceStatus === 'cancelled',
      })),
      ...refunds.map((r) => ({
        series: 'credit_note' as const,
        number: r.creditNoteNumber ?? '',
        cancelled: r.status !== 'completed',
      })),
      ...challans.map((t) => ({
        series: 'delivery_challan' as const,
        number: t.challanNumber ?? '',
        cancelled: t.status === 'cancelled',
      })),
      ...debitNotes.map((n) => ({
        series: 'debit_note' as const,
        number: n.debitNoteNumber,
        cancelled: false,
      })),
      ...transferInvoices.map((t) => ({
        series: 'transfer_invoice' as const,
        number: t.invoiceNumber ?? '',
        cancelled: false,
      })),
      ...transferNotes.map((t) => ({
        series: 'credit_note' as const,
        number: t.creditNoteNumber ?? '',
        cancelled: false,
      })),
    ];
  }
}

/** Reads of the caller's own outlets on this GSTIN (authorised by `scope`). */
function crossOutlet<T>(fn: () => Promise<T>): Promise<T> {
  return TenantContext.runCrossTenant(fn);
}

const eq = (a: number, b: number) => Math.abs(a - b) < 0.005;

function sumHeads(list: readonly Gstr1Heads[]): Gstr1Heads {
  const keys: Array<keyof Gstr1Heads> = [
    'taxableValue',
    'igst',
    'cgst',
    'sgst',
    'cess',
    'totalTax',
  ];
  const out = {} as Gstr1Heads;
  for (const k of keys) {
    out[k] = list
      .reduce((s, h) => s.plus(dec(h[k])), dec(0))
      .toDecimalPlaces(2)
      .toNumber();
  }
  return out;
}
