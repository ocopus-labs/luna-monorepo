import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import {
  GSTR2B_DEFAULT_TOLERANCE,
  GSTR2B_MAX_TOLERANCE,
  formatPurchaseBillNumber,
  gstr2bInvoiceKey,
  type Gstr2bDocType,
  type Gstr2bItcReason,
  type Gstr2bSection,
} from '@ocopus/domain';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma';
import { TenantContext } from 'src/lib/tenant';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { parseFinanceRange } from 'src/lib/common/utils/finance-range.util';
import { recordExportAudit } from 'src/lib/common/utils/export-audit.util';
import { generateCsv } from 'src/lib/common/utils/csv.util';
import { Gstr1Service, type Gstr1Scope } from '../gstr1';
import { money } from '../utils/tax-value';
import {
  GSTR2B_PARSER_VERSION,
  Gstr2bParseError,
  mergeGstr2bParts,
  parseGstr2b,
  type Gstr2bParsed,
} from './gstr2b-parser';
import {
  docKeyOf,
  reconTotals,
  reconcileGstr2b,
  statementItc,
  type BooksDoc,
  type ReconHeads,
  type ReconRow,
  type StatementDoc,
} from './gstr2b-reconcile';

/**
 * RX-50: GSTR-2B import and ITC reconciliation for one GSTIN and month
 * (docs/tax/gstr2b.md).
 *
 * **Scope** is GSTR-1/3B's (`Gstr1Service.scope`): the acting business's
 * GSTIN and the caller's outlets on it (owner, or an active GST-report
 * member). Every read of another outlet runs inside
 * `TenantContext.runCrossTenant`, each query filtered on that outlet's id;
 * outlets on the GSTIN the caller can't read are counted, never read.
 *
 * **Import** writes only the acting business's rows: the statement is kept
 * under the outlet that imported it, and its re-import replaces it. The
 * reconciliation reads the newest import of the GSTIN and month among the
 * scope's outlets, so any outlet on the GSTIN may import it once.
 *
 * **Never plan-gated** (retail-erp-plan §8 Q8). Supplier GSTINs and trade
 * names are business data; audit rows and logs carry counts only.
 */

export interface Gstr2bImportResult {
  importId: string;
  gstin: string;
  period: string;
  version: string | null;
  generatedOn: string | null;
  rowCount: number;
  skippedCount: number;
  fileCount: number;
  /** The same files were imported already (nothing rewritten). */
  unchanged: boolean;
  /** A previous import of this month by this outlet was replaced. */
  replaced: boolean;
  sections: Array<{ section: Gstr2bSection; count: number }>;
}

export interface Gstr2bImportInfo {
  id: string;
  outletId: string;
  outletName: string;
  period: string;
  version: string | null;
  generatedOn: string | null;
  importedAt: string;
  rowCount: number;
  skippedCount: number;
  fileCount: number;
}

export interface Gstr2bSummary {
  gstin: string;
  period: string;
  tolerance: number;
  /** A books query hit its cap (BOOKS_CAP): some documents were not compared. */
  booksTruncated: boolean;
  imported: Gstr2bImportInfo | null;
  outlets: Array<{ id: string; name: string }>;
  outletsNotIncluded: number;
  rows: ReconRow[];
  totals: ReturnType<typeof reconTotals>;
  /** ITC the statement's documents make available (heads only). */
  statementItc: ReconHeads;
}

export interface UploadedGstr2bFile {
  buffer: Buffer;
  originalname?: string;
  size?: number;
}

const PERIOD = /^(\d{4})-(0[1-9]|1[0-2])$/;
/** Per outlet and kind: past it the summary says `booksTruncated`. */
const BOOKS_CAP = 20_000;
const day = (d: Date) => d.toISOString().slice(0, 10);
const dateOf = (s: string) => new Date(`${s}T00:00:00.000Z`);
const heads = (r: {
  taxable: Prisma.Decimal.Value;
  igst: Prisma.Decimal.Value;
  cgst: Prisma.Decimal.Value;
  sgst: Prisma.Decimal.Value;
  cess?: Prisma.Decimal.Value;
}): ReconHeads => ({
  taxable: new Prisma.Decimal(r.taxable),
  igst: new Prisma.Decimal(r.igst),
  cgst: new Prisma.Decimal(r.cgst),
  sgst: new Prisma.Decimal(r.sgst),
  cess: new Prisma.Decimal(r.cess ?? 0),
});
const dstr = (d: { toString(): string }) => d.toString();

function unreadable(reason: string): BadRequestException {
  return new BadRequestException({
    code: 'GSTR_2B_IMPORT_UNREADABLE',
    message:
      'This is not a GSTR-2B JSON file Luna can read. Download it again from the GST portal (Returns › GSTR-2B › Download › Generate JSON file).',
    details: { reason },
  });
}

@Injectable()
export class Gstr2bService {
  private readonly logger = new Logger(Gstr2bService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gstr1: Gstr1Service,
  ) {}

  // ── Import ───────────────────────────────────────────────────────────

  async importFiles(
    businessId: string,
    userId: string,
    files: readonly UploadedGstr2bFile[] | undefined,
    expectedPeriod: string | undefined,
    actor: { ipAddress?: string; userAgent?: string } = {},
  ): Promise<Gstr2bImportResult> {
    if (!files?.length) throw unreadable('no_file');
    const want = (expectedPeriod ?? '').trim();
    if (want && !PERIOD.test(want)) {
      throw new BadRequestException({
        code: 'GSTR1_PERIOD_INVALID',
        message: 'Pick a month, written as YYYY-MM.',
      });
    }
    let parsed: Gstr2bParsed;
    try {
      parsed = mergeGstr2bParts(
        files.map((f) => parseGstr2b(f.buffer.toString('utf8'))),
      );
    } catch (err) {
      if (err instanceof Gstr2bParseError) throw unreadable(err.reason);
      throw err;
    }
    // The business's registry GSTIN (GSTR1_NO_GSTIN without one).
    const scope = await this.gstr1.scope(businessId, userId);
    if (parsed.gstin !== scope.gstin) {
      throw new ConflictException({
        code: 'GSTR_2B_GSTIN_MISMATCH',
        message: `This GSTR-2B is for another GSTIN (ending ${parsed.gstin.slice(-4)}). This business files under the GSTIN ending ${scope.gstin.slice(-4)}.`,
        details: {
          expectedLast4: scope.gstin.slice(-4),
          fileLast4: parsed.gstin.slice(-4),
        },
      });
    }
    if (want && parsed.period !== want) {
      throw new ConflictException({
        code: 'GSTR_2B_PERIOD_MISMATCH',
        message: `This GSTR-2B is for ${parsed.period}, not ${want}.`,
        details: { expected: want, file: parsed.period },
      });
    }

    // With the parser's version: a fixed parser re-reads the same files.
    const fileHash = createHash('sha256')
      .update(
        `${GSTR2B_PARSER_VERSION}:` +
          files
            .map((f) => createHash('sha256').update(f.buffer).digest('hex'))
            .sort()
            .join(','),
      )
      .digest('hex');
    const sections = countSections(parsed);

    const existing = await this.prisma.gstr2bImport.findFirst({
      where: { businessId, gstin: parsed.gstin, period: parsed.period },
      select: { id: true, fileHash: true },
    });
    if (existing && existing.fileHash === fileHash) {
      return {
        importId: existing.id,
        gstin: parsed.gstin,
        period: parsed.period,
        version: parsed.version,
        generatedOn: parsed.generatedOn,
        rowCount: parsed.rows.length,
        skippedCount: parsed.skipped,
        fileCount: files.length,
        unchanged: true,
        replaced: false,
        sections,
      };
    }

    const write = () =>
      this.prisma.$transaction(
        async (tx) => {
          // Cascades to its rows; only this business's import.
          await tx.gstr2bImport.deleteMany({
            where: { businessId, gstin: parsed.gstin, period: parsed.period },
          });
          const imp = await tx.gstr2bImport.create({
            data: {
              businessId,
              gstin: parsed.gstin,
              period: parsed.period,
              version: parsed.version,
              generatedOn: parsed.generatedOn
                ? dateOf(parsed.generatedOn)
                : null,
              fileCount: files.length,
              fileHash,
              rowCount: parsed.rows.length,
              skippedCount: parsed.skipped,
              importedBy: userId,
            },
            select: { id: true },
          });
          for (let i = 0; i < parsed.rows.length; i += 1000) {
            await tx.gstr2bRow.createMany({
              data: parsed.rows.slice(i, i + 1000).map((r) => ({
                businessId,
                importId: imp.id,
                section: r.section,
                rejected: r.rejected,
                supplierGstin: r.supplierGstin,
                supplierName: r.supplierName,
                supplierPeriod: r.supplierPeriod,
                supplierFiledOn: r.supplierFiledOn
                  ? dateOf(r.supplierFiledOn)
                  : null,
                docType: r.docType,
                invoiceType: r.invoiceType,
                docNumber: r.docNumber,
                docKey: r.docKey,
                docDate: dateOf(r.docDate),
                originalDocNumber: r.originalDocNumber,
                originalDocKey: r.originalDocKey,
                originalDocDate: r.originalDocDate
                  ? dateOf(r.originalDocDate)
                  : null,
                placeOfSupply: r.placeOfSupply,
                reverseCharge: r.reverseCharge,
                documentValue: r.documentValue,
                taxableValue: r.taxableValue,
                igst: r.igst,
                cgst: r.cgst,
                sgst: r.sgst,
                cess: r.cess,
                itcAvailable: r.itcAvailable,
                itcReason: r.itcReason,
                portCode: r.portCode,
              })),
            });
          }
          // Counts only: never a supplier or a figure.
          await recordExportAudit(tx, {
            businessId,
            userId,
            kind: 'gstr2b',
            action: 'import',
            from: `${parsed.period}-01`,
            to: lastDayOf(parsed.period),
            format: 'json',
            rows: parsed.rows.length,
            exportId: imp.id,
            filters: { files: String(files.length) },
            ipAddress: actor.ipAddress,
            userAgent: actor.userAgent,
          });
          return imp.id;
        },
        { timeout: 60_000, maxWait: 10_000 },
      );
    let importId: string;
    try {
      importId = await write();
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // A concurrent import of the same month by this outlet (a double
      // click) committed first: the same files are done; others replace it.
      const now = await this.prisma.gstr2bImport.findFirst({
        where: { businessId, gstin: parsed.gstin, period: parsed.period },
        select: { id: true, fileHash: true },
      });
      if (now && now.fileHash === fileHash) {
        return {
          importId: now.id,
          gstin: parsed.gstin,
          period: parsed.period,
          version: parsed.version,
          generatedOn: parsed.generatedOn,
          rowCount: parsed.rows.length,
          skippedCount: parsed.skipped,
          fileCount: files.length,
          unchanged: true,
          replaced: false,
          sections,
        };
      }
      importId = await write();
    }
    this.logger.log(
      `GSTR-2B imported for business ${businessId} (${parsed.period}, ${parsed.rows.length} documents, ${parsed.skipped} skipped)`,
    );
    return {
      importId,
      gstin: parsed.gstin,
      period: parsed.period,
      version: parsed.version,
      generatedOn: parsed.generatedOn,
      rowCount: parsed.rows.length,
      skippedCount: parsed.skipped,
      fileCount: files.length,
      unchanged: false,
      replaced: !!existing,
      sections,
    };
  }

  // ── Reads ────────────────────────────────────────────────────────────

  /** The GSTIN's imported months (newest import per month), newest first. */
  async listImports(
    businessId: string,
    userId: string,
  ): Promise<{ gstin: string; imports: Gstr2bImportInfo[] }> {
    const scope = await this.gstr1.scope(businessId, userId);
    const ids = scope.outlets.map((o) => o.id);
    const rows = await crossOutlet(() =>
      this.prisma.gstr2bImport.findMany({
        where: { businessId: { in: ids }, gstin: scope.gstin },
        orderBy: [{ period: 'desc' }, { createdAt: 'desc' }],
        take: 200,
      }),
    );
    const seen = new Set<string>();
    const imports: Gstr2bImportInfo[] = [];
    for (const r of rows) {
      if (seen.has(r.period)) continue;
      seen.add(r.period);
      imports.push(infoOf(r, scope));
    }
    return { gstin: scope.gstin, imports };
  }

  async summary(
    businessId: string,
    userId: string,
    period: string | undefined,
    tolerance: number | undefined,
  ): Promise<Gstr2bSummary> {
    return this.build(businessId, userId, period, tolerance);
  }

  /** The reconciliation as CSV, with an export audit row per outlet. */
  async csv(
    businessId: string,
    userId: string,
    period: string | undefined,
    tolerance: number | undefined,
    actor: { ipAddress?: string; userAgent?: string } = {},
  ): Promise<{ csv: string; filename: string }> {
    const s = await this.build(businessId, userId, period, tolerance);
    await crossOutlet(async () => {
      for (const o of s.outlets) {
        await recordExportAudit(this.prisma, {
          businessId: o.id,
          userId,
          kind: 'gstr2b_reconciliation',
          from: `${s.period}-01`,
          to: lastDayOf(s.period),
          format: 'csv',
          rows: s.rows.filter((r) => r.document?.outletId === o.id).length,
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        });
      }
    });
    const [y, mo] = s.period.split('-');
    return {
      csv: gstr2bReconCsv(s.rows),
      filename: `GSTR2B_RECON_${s.gstin}_${mo}${y}.csv`,
    };
  }

  private async build(
    businessId: string,
    userId: string,
    period: string | undefined,
    toleranceIn: number | undefined,
  ): Promise<Gstr2bSummary> {
    const p = (period ?? '').trim();
    if (!PERIOD.test(p)) {
      throw new BadRequestException({
        code: 'GSTR1_PERIOD_INVALID',
        message: 'Pick a month, written as YYYY-MM.',
      });
    }
    const tolerance = clampTolerance(toleranceIn);
    const scope = await this.gstr1.scope(businessId, userId);
    const ids = scope.outlets.map((o) => o.id);

    const imp = await crossOutlet(() =>
      this.prisma.gstr2bImport.findFirst({
        where: { businessId: { in: ids }, gstin: scope.gstin, period: p },
        orderBy: { createdAt: 'desc' },
      }),
    );
    const statement: StatementDoc[] = imp
      ? (
          await crossOutlet(() =>
            this.prisma.gstr2bRow.findMany({
              where: { businessId: imp.businessId, importId: imp.id },
              orderBy: [{ docDate: 'asc' }, { docNumber: 'asc' }],
            }),
          )
        ).map((r) => ({
          id: r.id,
          section: r.section as Gstr2bSection,
          rejected: r.rejected,
          supplierGstin: r.supplierGstin,
          supplierName: r.supplierName,
          supplierPeriod: r.supplierPeriod,
          supplierFiledOn: r.supplierFiledOn ? day(r.supplierFiledOn) : null,
          docType: r.docType as Gstr2bDocType,
          docNumber: r.docNumber,
          docKey: r.docKey,
          docDate: day(r.docDate),
          originalDocNumber: r.originalDocNumber,
          originalDocKey: r.originalDocKey,
          originalDocDate: r.originalDocDate ? day(r.originalDocDate) : null,
          heads: heads({
            taxable: dstr(r.taxableValue),
            igst: dstr(r.igst),
            cgst: dstr(r.cgst),
            sgst: dstr(r.sgst),
            cess: dstr(r.cess),
          }),
          itcAvailable: r.itcAvailable,
          itcReason: r.itcReason as Gstr2bItcReason | null,
        }))
      : [];

    // Nothing to compare before a statement is imported: Luna's side alone
    // would read as all missing, so it isn't loaded.
    const books: BooksDoc[] = [];
    let booksTruncated = false;
    for (const o of imp ? scope.outlets : []) {
      const loaded = await crossOutlet(() =>
        this.loadBooks(o, scope.gstin, p, statement),
      );
      books.push(...loaded.docs);
      booksTruncated ||= loaded.truncated;
    }
    if (booksTruncated) {
      // Counts and ids only.
      this.logger.warn(
        `GSTR-2B reconciliation hit the document cap for business ${businessId} (${p})`,
      );
    }

    let rows = reconcileGstr2b({ period: p, tolerance, statement, books });
    const missing = rows.filter((r) => r.status === 'missing_in_2b');
    if (missing.length && imp) {
      const otherPeriods = await this.otherPeriods(
        ids,
        scope.gstin,
        p,
        missing,
      );
      if (otherPeriods.size) {
        rows = reconcileGstr2b({
          period: p,
          tolerance,
          statement,
          books,
          otherPeriods,
        });
      }
    }
    return {
      gstin: scope.gstin,
      period: p,
      tolerance,
      booksTruncated,
      imported: imp ? infoOf(imp, scope) : null,
      outlets: scope.outlets.map((o) => ({ id: o.id, name: o.name })),
      outletsNotIncluded: Math.max(0, scope.notIncluded),
      rows,
      totals: reconTotals(rows),
      statementItc: statementItc(rows),
    };
  }

  /**
   * One outlet's documents on this GSTIN that can meet the statement: the
   * ones GSTR-3B counts this month (RX-27's rule), and the ones of the
   * statement's suppliers dated within its documents' dates. Every query is
   * filtered on `o.id` (run inside `crossOutlet`).
   */
  private async loadBooks(
    o: Gstr1Scope['outlets'][number],
    gstin: string,
    period: string,
    statement: readonly StatementDoc[],
  ): Promise<{ docs: BooksDoc[]; truncated: boolean }> {
    const businessId = o.id;
    const from = `${period}-01`;
    const to = lastDayOf(period);
    const range = parseFinanceRange(from, to, o.timeZone);
    const fromDay = dateOf(from);
    const toDay = dateOf(to);

    const span = (docs: readonly StatementDoc[]) => {
      if (!docs.length) return null;
      const dates = docs.flatMap((d) =>
        d.originalDocDate ? [d.docDate, d.originalDocDate] : [d.docDate],
      );
      dates.sort();
      return {
        gstins: [...new Set(docs.map((d) => d.supplierGstin))],
        from: dateOf(dates[0]),
        to: dateOf(dates[dates.length - 1]),
      };
    };
    const withGstin = statement.filter((s) => s.supplierGstin);
    const inv = span(withGstin.filter((s) => s.docType === 'INV'));
    const cn = span(withGstin.filter((s) => s.docType === 'CN'));
    const anyDoc = span(withGstin);

    const [bills, notes, transfers] = await Promise.all([
      this.prisma.purchaseBill.findMany({
        where: {
          businessId,
          status: 'posted',
          supplierGstin: { not: null },
          OR: [
            // GSTR-3B's month window (gstr3b.service: later of invoice / posted).
            {
              supplierInvoiceDate: { lte: toDay },
              createdAt: { lt: range.end },
              OR: [
                { supplierInvoiceDate: { gte: fromDay } },
                { postedAt: { gte: range.start } },
                { postedAt: null, createdAt: { gte: range.start } },
              ],
            },
            ...(inv
              ? [
                  {
                    supplierGstin: { in: inv.gstins },
                    supplierInvoiceDate: { gte: inv.from, lte: inv.to },
                  },
                ]
              : []),
          ],
        },
        select: {
          id: true,
          number: true,
          supplierInvoiceNo: true,
          supplierInvoiceDate: true,
          supplierGstin: true,
          taxableAmount: true,
          cgstAmount: true,
          sgstAmount: true,
          igstAmount: true,
          postedAt: true,
          createdAt: true,
          supplier: { select: { name: true } },
        },
        orderBy: [{ supplierInvoiceDate: 'asc' }, { number: 'asc' }],
        take: BOOKS_CAP,
      }),
      this.prisma.purchaseReturn.findMany({
        where: {
          businessId,
          supplierGstin: { not: null },
          OR: [
            { debitNoteDate: { gte: fromDay, lte: toDay } },
            ...(cn
              ? [
                  {
                    supplierGstin: { in: cn.gstins },
                    debitNoteDate: { gte: cn.from, lte: cn.to },
                  },
                ]
              : []),
          ],
        },
        select: {
          id: true,
          debitNoteNumber: true,
          debitNoteDate: true,
          supplierGstin: true,
          taxableAmount: true,
          cgstAmount: true,
          sgstAmount: true,
          igstAmount: true,
          supplier: { select: { name: true } },
        },
        orderBy: [{ debitNoteDate: 'asc' }, { debitNoteNumber: 'asc' }],
        take: BOOKS_CAP,
      }),
      this.prisma.stockTransfer.findMany({
        where: {
          toBusinessId: businessId,
          // Addressed to this registration (RX-27).
          toGstin: gstin,
          documentKind: 'invoice',
          invoiceNumber: { not: null },
          gstin: { not: null },
          status: { not: 'cancelled' },
          OR: [
            { itcBookedAt: { gte: range.start, lt: range.end } },
            ...(anyDoc
              ? [
                  {
                    gstin: { in: anyDoc.gstins },
                    invoiceDate: { gte: anyDoc.from, lte: anyDoc.to },
                  },
                ]
              : []),
          ],
        },
        select: {
          id: true,
          businessId: true,
          gstin: true,
          invoiceNumber: true,
          invoiceDate: true,
          taxableValue: true,
          cgstAmount: true,
          sgstAmount: true,
          igstAmount: true,
          itcBookedAt: true,
          creditNoteNumber: true,
          creditNoteDate: true,
          creditNoteTaxable: true,
          creditNoteCgst: true,
          creditNoteSgst: true,
          creditNoteIgst: true,
        },
        orderBy: [{ invoiceDate: 'asc' }, { invoiceNumber: 'asc' }],
        take: BOOKS_CAP,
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

    const docs: BooksDoc[] = [];
    for (const b of bills) {
      const invoiceDay = day(b.supplierInvoiceDate);
      const postedDay = formatDateOnlyInTz(
        b.postedAt ?? b.createdAt,
        o.timeZone,
      );
      const claimDate = invoiceDay > postedDay ? invoiceDay : postedDay;
      docs.push({
        kind: 'bill',
        id: b.id,
        outletId: businessId,
        outletName: o.name,
        reference: formatPurchaseBillNumber(b.number),
        supplierGstin: b.supplierGstin,
        supplierName: b.supplier.name,
        docNumber: b.supplierInvoiceNo,
        docDate: invoiceDay,
        claimPeriod: claimDate.slice(0, 7),
        heads: heads({
          taxable: dstr(b.taxableAmount),
          igst: dstr(b.igstAmount),
          cgst: dstr(b.cgstAmount),
          sgst: dstr(b.sgstAmount),
        }),
      });
    }
    for (const n of notes) {
      const d = day(n.debitNoteDate);
      docs.push({
        kind: 'debit_note',
        id: n.id,
        outletId: businessId,
        outletName: o.name,
        reference: n.debitNoteNumber,
        supplierGstin: n.supplierGstin,
        supplierName: n.supplier.name,
        docNumber: n.debitNoteNumber,
        docDate: d,
        claimPeriod: d.slice(0, 7),
        heads: heads({
          taxable: dstr(n.taxableAmount),
          igst: dstr(n.igstAmount),
          cgst: dstr(n.cgstAmount),
          sgst: dstr(n.sgstAmount),
        }),
      });
    }
    for (const t of transfers) {
      if (!t.invoiceNumber || !t.invoiceDate || !t.gstin) continue;
      const claimPeriod = t.itcBookedAt
        ? formatDateOnlyInTz(t.itcBookedAt, o.timeZone).slice(0, 7)
        : null;
      const supplierName =
        sources.find((s) => s.id === t.businessId)?.name ?? '';
      docs.push({
        kind: 'transfer_invoice',
        id: t.id,
        outletId: businessId,
        outletName: o.name,
        reference: t.invoiceNumber,
        supplierGstin: t.gstin,
        supplierName,
        docNumber: t.invoiceNumber,
        docDate: day(t.invoiceDate),
        claimPeriod,
        heads: heads({
          taxable: dstr(t.taxableValue),
          igst: dstr(t.igstAmount),
          cgst: dstr(t.cgstAmount),
          sgst: dstr(t.sgstAmount),
        }),
      });
      if (t.creditNoteNumber && t.creditNoteDate) {
        docs.push({
          kind: 'transfer_credit_note',
          id: t.id,
          outletId: businessId,
          outletName: o.name,
          reference: t.creditNoteNumber,
          supplierGstin: t.gstin,
          supplierName,
          docNumber: t.creditNoteNumber,
          docDate: day(t.creditNoteDate),
          // Netted into the transfer's ITC on receipt (RX-27).
          claimPeriod,
          heads: heads({
            taxable: dstr(t.creditNoteTaxable),
            igst: dstr(t.creditNoteIgst),
            cgst: dstr(t.creditNoteCgst),
            sgst: dstr(t.creditNoteSgst),
          }),
        });
      }
    }
    return {
      docs,
      truncated: [bills, notes, transfers].some((x) => x.length >= BOOKS_CAP),
    };
  }

  /**
   * Luna documents missing from this month's statement that another
   * imported month of this GSTIN has (a timing difference).
   */
  private async otherPeriods(
    ids: readonly string[],
    gstin: string,
    period: string,
    missing: readonly ReconRow[],
  ): Promise<Map<string, string>> {
    const gstins = [
      ...new Set(missing.map((m) => m.supplierGstin).filter(Boolean)),
    ] as string[];
    const keys = [
      ...new Set(missing.map((m) => gstr2bInvoiceKey(m.docNumber))),
    ];
    if (!gstins.length || !keys.length) return new Map();
    // Only the newest import of each other month counts (as the summary).
    const imports = await crossOutlet(() =>
      this.prisma.gstr2bImport.findMany({
        where: { businessId: { in: [...ids] }, gstin, period: { not: period } },
        orderBy: [{ period: 'asc' }, { createdAt: 'desc' }],
        select: { id: true, period: true },
        take: 500,
      }),
    );
    const newest = new Map<string, string>();
    for (const i of imports)
      if (!newest.has(i.period)) newest.set(i.period, i.id);
    if (!newest.size) return new Map();
    const rows = await crossOutlet(() =>
      this.prisma.gstr2bRow.findMany({
        where: {
          businessId: { in: [...ids] },
          importId: { in: [...newest.values()] },
          supplierGstin: { in: gstins },
          docKey: { in: keys.slice(0, 5000) },
          docType: { in: ['INV', 'CN'] },
        },
        select: {
          supplierGstin: true,
          docType: true,
          docKey: true,
          docDate: true,
          import: { select: { period: true } },
        },
        take: 20_000,
      }),
    );
    const map = new Map<string, string>();
    for (const r of rows) {
      if (!r.supplierGstin) continue;
      const k = docKeyOf(
        r.supplierGstin,
        r.docType === 'CN' ? 'CN' : 'INV',
        day(r.docDate),
        r.docKey,
      );
      const prev = map.get(k);
      if (!prev || r.import.period < prev) map.set(k, r.import.period);
    }
    return map;
  }
}

/** Prisma's unique-constraint violation (P2002). */
function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
  );
}

function countSections(
  parsed: Gstr2bParsed,
): Array<{ section: Gstr2bSection; count: number }> {
  const m = new Map<Gstr2bSection, number>();
  for (const r of parsed.rows) m.set(r.section, (m.get(r.section) ?? 0) + 1);
  return [...m.entries()].map(([section, count]) => ({ section, count }));
}

function infoOf(
  r: {
    id: string;
    businessId: string;
    period: string;
    version: string | null;
    generatedOn: Date | null;
    createdAt: Date;
    rowCount: number;
    skippedCount: number;
    fileCount: number;
  },
  scope: Gstr1Scope,
): Gstr2bImportInfo {
  return {
    id: r.id,
    outletId: r.businessId,
    outletName: scope.outlets.find((o) => o.id === r.businessId)?.name ?? '',
    period: r.period,
    version: r.version,
    generatedOn: r.generatedOn ? day(r.generatedOn) : null,
    importedAt: r.createdAt.toISOString(),
    rowCount: r.rowCount,
    skippedCount: r.skippedCount,
    fileCount: r.fileCount,
  };
}

export function clampTolerance(v: number | undefined): number {
  if (v === undefined || v === null || !Number.isFinite(v)) {
    return GSTR2B_DEFAULT_TOLERANCE;
  }
  return Math.min(GSTR2B_MAX_TOLERANCE, Math.max(0, Math.round(v * 100) / 100));
}

function lastDayOf(period: string): string {
  const [y, mo] = period.split('-').map(Number);
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return `${period}-${String(last).padStart(2, '0')}`;
}

/**
 * Reads of the caller's own outlets on this GSTIN (authorised by the scope).
 * Awaited inside: a Prisma query is lazy and runs on `then`, so returning
 * the bare promise would run it after the cross-tenant context has ended.
 */
function crossOutlet<T>(fn: () => Promise<T>): Promise<T> {
  return TenantContext.runCrossTenant(async () => await fn());
}

const STATUS_LABEL: Record<ReconRow['status'], string> = {
  matched: 'Matched',
  mismatch: 'Amounts differ',
  missing_in_books: 'In GSTR-2B, not in Luna',
  missing_in_2b: 'In Luna, not in GSTR-2B',
  itc_not_available: 'ITC not available',
  not_tracked: 'ISD / import (not in Luna)',
};

const KIND_LABEL = {
  bill: 'Purchase bill',
  debit_note: 'Debit note (purchase return)',
  transfer_invoice: 'Transfer invoice received',
  transfer_credit_note: 'Transfer credit note',
} as const;

/**
 * The reconciliation, one row per statement document and per Luna-only
 * document. Supplier name and GSTIN only. Cells go through `generateCsv`
 * (formula injection).
 */
export function gstr2bReconCsv(rows: readonly ReconRow[]): string {
  const f = (d: Prisma.Decimal | undefined) =>
    d === undefined ? '' : money(d).toFixed(2);
  const headers = [
    'Status',
    'Differences',
    'Section',
    'Document type',
    'Supplier GSTIN',
    'Supplier',
    'Document no',
    'Document date',
    'Amends',
    'Supplier period',
    'Supplier filed on',
    'ITC available',
    'ITC reason',
    '2B taxable',
    '2B IGST',
    '2B CGST',
    '2B SGST/UTGST',
    '2B cess',
    'Luna taxable',
    'Luna IGST',
    'Luna CGST',
    'Luna SGST/UTGST',
    'Luna cess',
    'Luna document',
    'Luna reference',
    'Outlet',
    'Counted in GSTR-3B',
    'Matched by',
    'In GSTR-2B of',
  ];
  const data = rows.map((r) => [
    STATUS_LABEL[r.status],
    r.differences.join('; '),
    r.section ?? '',
    r.docType ?? '',
    r.supplierGstin ?? '',
    r.supplierName ?? '',
    r.docNumber,
    r.docDate,
    r.originalDocNumber ?? '',
    r.supplierPeriod ?? '',
    r.supplierFiledOn ?? '',
    r.itcAvailable === null ? '' : r.itcAvailable ? 'Yes' : 'No',
    r.itcReason ?? '',
    f(r.gstr2b?.taxable),
    f(r.gstr2b?.igst),
    f(r.gstr2b?.cgst),
    f(r.gstr2b?.sgst),
    f(r.gstr2b?.cess),
    f(r.books?.taxable),
    f(r.books?.igst),
    f(r.books?.cgst),
    f(r.books?.sgst),
    f(r.books?.cess),
    r.document ? KIND_LABEL[r.document.kind] : '',
    r.document?.reference ?? '',
    r.document?.outletName ?? '',
    r.document?.claimPeriod ?? '',
    r.matchedBy ?? '',
    r.otherPeriod ?? '',
  ]);
  return generateCsv(headers, data);
}
