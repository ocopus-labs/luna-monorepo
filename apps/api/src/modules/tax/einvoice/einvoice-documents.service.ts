import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  PayloadTooLargeException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  EINVOICE_BULK_FILE_MAX_DOCS,
  EINVOICE_CANCEL_REASONS,
  EINVOICE_CANCEL_WINDOW_HOURS,
  EINVOICE_DOC_TYPE_OF,
  EINVOICE_IMPORT_MAX_BYTES,
  EINVOICE_OPEN_STATUSES,
  EINVOICE_RANGE_MAX_DAYS,
  checkGstin,
  defaultHsnFor,
  einvoiceCancellable,
  isEinvoiceIrn,
  registeredGstinOf,
  type EinvoiceCancelReasonCode,
  type EinvoiceDocType,
  type EinvoiceDocumentStatus,
  type EinvoiceImportOutcome,
  type EinvoiceImportRowError,
  type EinvoiceProblem,
  type EinvoiceSourceKind,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { INVOICED_PAYMENT_STATUSES } from 'src/lib/payments';
import { sealText } from 'src/lib/crypto/contact-seal';
import { formatAckDate } from 'src/lib/einvoice';
import { TenantContext } from 'src/lib/tenant';
import { decryptCustomerPii } from 'src/lib/crypto/customer-pii';
import {
  formatDateOnlyInTz,
  parseDateOnlyInTz,
} from 'src/lib/common/utils/date.util';
import { TaxService } from '../tax.service';
import { sameGstinBusinesses } from '../utils/gstin-registry';
import { invoiceWindowWhere } from '../utils/return-data';
import { creditNoteFor } from '../utils/credit-notes';
import { dec, type Dec } from '../utils/tax-value';
import {
  loadTransferTaxDocs,
  transferBuyers,
} from '../utils/transfer-tax-docs';
import {
  buildIrpDocument,
  creditNoteLines,
  invoiceLines,
  invoiceOtherCharges,
  type IrpBuildResult,
  type IrpDocument,
  type IrpParty,
  type ReturnedLine,
} from './irp/irp-payload';
import {
  IrpResponseUnreadable,
  decodeIrpJwt,
  parseIrpResponse,
  type IrpResponseRow,
} from './irp/irp-response';
import {
  EINVOICE_IRP_PROVIDER,
  MANUAL_UPLOAD_PROVIDER,
  type EinvoiceIrpProvider,
} from './irp/irp-provider';
import {
  irpEwbDetailsFor,
  markIrpEwbExported,
  recordIrpEwayBill,
} from '../eway-bill/eway-bill-shared';

/**
 * RX-24: e-invoice by manual bulk upload (docs/tax/einvoice-bulk.md).
 *
 *  1. **Documents**: the B2B tax invoices (orders with an invoice number
 *     whose customer has a valid GSTIN; app orders under s.9(5) excluded)
 *     and their credit notes in a date range, for every outlet on the
 *     caller's GSTIN that the caller manages (`sameGstinBusinesses`, then
 *     the caller's own membership), each with its status and what blocks
 *     it from the IRP file.
 *  2. **Export**: the IRP bulk-upload JSON (an array of INV-01 documents)
 *     for up to {@link EINVOICE_BULK_FILE_MAX_DOCS} ready documents, each
 *     recorded `exported` with its payload encrypted.
 *  3. **Import**: the portal's response file; each row is matched to a
 *     document of this GSTIN by IRN, else number + type (+ date), and its
 *     IRN, acknowledgement and signed QR stored (encrypted). The order's
 *     `einvoice_status` becomes `generated`, which clears TAX-3. Re-importing
 *     the same file changes nothing (`unchanged`). Refusals are kept as
 *     `failed` with the portal's reason; cancellations as `cancelled`.
 *  4. **Cancel**: within 24 h of the acknowledgement a document can be
 *     marked for cancellation; the cancel list is the IRP cancel body per
 *     IRN; the portal's cancellation imported back makes it `cancelled`.
 *  5. **Manual IRN** (TAX-3's paste, kept): one order's IRN typed in,
 *     stored on the same table.
 *
 * Never logs a payload, a row or a buyer: logs carry counts and ids only.
 * `orders` rows are written with raw SQL so `updated_at` (the till's
 * `expectedUpdatedAt` token) doesn't move under a cashier, as TAX-3 does.
 */

/**
 * Who runs the bulk e-invoice files (documents, IRP JSON, response import,
 * cancel list), here and on a sibling outlet: MANAGER and above plus
 * ACCOUNTANT (QA-F3 ACC-2: bookkeeping, retail-erp-plan lane D). STAFF never.
 */
export const EINVOICE_BULK_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.ACCOUNTANT,
];

/** Who marks an IRN for cancellation: MANAGER and above. */
export const EINVOICE_CANCEL_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
];

const LIST_LIMIT = 2000;

export interface EinvoiceRange {
  from: string;
  to: string;
}

interface Outlet {
  id: string;
  name: string;
  type: string;
  timezone: string;
  ownerId: string;
  address: unknown;
  legalName: string;
}

interface Ctx {
  businessId: string;
  gstin: string;
  stateCode: string;
  outlets: Outlet[];
  /**
   * QA-F3: outlets where the caller may cancel (owner or MANAGER+). An
   * ACCOUNTANT's import elsewhere only confirms a cancellation a manager
   * already asked for (`cancel_requested`); a caller with no membership row
   * here (a platform admin) counts as a manager of this business.
   */
  cancelOutlets: Set<string>;
}

interface Buyer {
  name: string;
  gstin: string;
  address: unknown;
}

export interface EinvoiceCandidate {
  outletId: string;
  outletName: string;
  sourceKind: EinvoiceSourceKind;
  sourceId: string;
  /** The order of an invoice / credit note; null for a transfer (RX-11). */
  orderId: string | null;
  docType: EinvoiceDocType;
  docNumber: string;
  docDate: string;
  value: number;
  status: 'pending' | EinvoiceDocumentStatus;
  documentId: string | null;
  irn: string | null;
  ackNo: string | null;
  ackDate: Date | null;
  lastError: string | null;
  problems: EinvoiceProblem[];
  /** Not returned to clients. */
  build: IrpBuildResult;
  valueDec: Dec;
}

export interface EinvoiceDocumentsView {
  gstin: string;
  outlets: Array<{ id: string; name: string }>;
  from: string;
  to: string;
  documents: Array<Omit<EinvoiceCandidate, 'build' | 'valueDec'>>;
  counts: Record<'pending' | EinvoiceDocumentStatus, number> & {
    ready: number;
    blocked: number;
  };
}

export interface EinvoiceExportResult {
  fileName: string;
  documentCount: number;
  /** Ready documents left for another file. */
  remaining: number;
  /** Documents held back by a problem. */
  blocked: number;
  documentIds: string[];
  file: IrpDocument[];
}

export interface EinvoiceImportRowResult {
  row: number;
  docNumber: string | null;
  docType: EinvoiceDocType | null;
  outcome: EinvoiceImportOutcome;
  error: EinvoiceImportRowError | null;
  documentId: string | null;
}

export interface EinvoiceImportResult {
  rows: number;
  counts: Record<EinvoiceImportOutcome, number>;
  results: EinvoiceImportRowResult[];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function daysBetween(from: string, to: string): number {
  return (
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
    86_400_000
  );
}

/** Free text for a stored remark: no phone or email, IRP's 100 characters. */
function scrubRemark(text: string): string {
  return text
    .replace(/"/g, "'")
    .replace(/\S+@\S+/g, '[email]')
    .replace(/\+?\d[\d\s().-]{5,}\d/g, '[number]')
    .trim()
    .slice(0, 100);
}

/** Settings › Tax has e-invoicing on (`gstConfig.eInvoiceEnabled`). */
function einvoiceOn(settings: unknown): boolean {
  const tax = (
    settings as { tax?: { gstConfig?: { eInvoiceEnabled?: unknown } } } | null
  )?.tax;
  return tax?.gstConfig?.eInvoiceEnabled === true;
}

/** GSTINs, PANs, emails and phone numbers out of the portal's free text. */
export function scrubPortalError(text: string): string {
  return text
    .replace(/\b\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]\b/gi, '[gstin]')
    .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/gi, '[pan]')
    .replace(/\S+@\S+/g, '[email]')
    .replace(/\+?\d[\d\s().-]{8,}\d/g, '[number]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

export function addressOf(raw: unknown): {
  street: string | null;
  city: string | null;
  postalCode: string | null;
} {
  const a =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const s = (v: unknown) =>
    typeof v === 'string' && v.trim() ? v.trim() : null;
  return {
    street: s(a.street) ?? s(a.line1) ?? s(a.address),
    city: s(a.city) ?? s(a.locality),
    postalCode: s(a.postalCode) ?? s(a.pincode) ?? s(a.zip),
  };
}

@Injectable()
export class EinvoiceDocumentsService {
  private readonly logger = new Logger(EinvoiceDocumentsService.name);
  private readonly provider: EinvoiceIrpProvider;

  constructor(
    private readonly prisma: PrismaService,
    private readonly taxService: TaxService,
    @Optional()
    @Inject(EINVOICE_IRP_PROVIDER)
    provider?: EinvoiceIrpProvider,
  ) {
    this.provider = provider ?? MANUAL_UPLOAD_PROVIDER;
  }

  /** `manual_upload` today; a bound GSP says `gsp`. */
  get mode(): EinvoiceIrpProvider['mode'] {
    return this.provider.mode;
  }

  // ── Scope ────────────────────────────────────────────────────────────

  /**
   * The caller's GSTIN and the outlets on it they manage: this business,
   * plus the `sameGstinBusinesses` siblings (same owner / same franchise
   * company) where the caller is the owner or an active member in
   * `EINVOICE_BULK_ROLES` (MANAGER+ or ACCOUNTANT).
   */
  private async context(businessId: string, userId: string): Promise<Ctx> {
    const settings = await this.taxService.getSettings(businessId);
    const gstin =
      settings.enabled && settings.regime === 'gst_india'
        ? checkGstin(settings.registrationNumber)
        : null;
    if (!gstin || !gstin.valid || !settings.gstConfig?.eInvoiceEnabled) {
      throw new ConflictException({
        code: 'EINVOICE_NO_GSTIN',
        message:
          'E-invoice files need GST turned on with a valid GSTIN and e-invoicing switched on in Settings › Tax.',
      });
    }
    const siblings = await sameGstinBusinesses(
      this.prisma,
      businessId,
      gstin.gstin,
    );
    const siblingIds = siblings.map((s) => s.id);
    const managed = siblingIds.length
      ? await this.prisma.businessUser.findMany({
          where: {
            userId,
            businessId: { in: siblingIds },
            status: 'active',
            role: { in: EINVOICE_BULK_ROLES },
          },
          select: { businessId: true },
        })
      : [];
    const allowed = new Set(managed.map((m) => m.businessId));
    for (const s of siblings) if (s.ownerId === userId) allowed.add(s.id);
    const ids = [businessId, ...siblingIds.filter((id) => allowed.has(id))];
    // QA-F3: where this caller may cancel (owner or MANAGER+).
    const managerRows = await this.prisma.businessUser.findMany({
      where: { userId, businessId: { in: ids }, status: 'active' },
      select: { businessId: true, role: true },
    });
    const cancelOutlets = new Set(
      managerRows
        .filter((m) =>
          (EINVOICE_CANCEL_ROLES as readonly string[]).includes(m.role),
        )
        .map((m) => m.businessId),
    );
    if (!managerRows.some((m) => m.businessId === businessId)) {
      cancelOutlets.add(businessId);
    }
    const rows = await this.prisma.business.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        name: true,
        type: true,
        timezone: true,
        ownerId: true,
        address: true,
        settings: true,
        status: true,
        enabledFeatures: true,
      },
    });
    const outlets = ids
      .map((id) => rows.find((r) => r.id === id))
      .filter((r): r is NonNullable<typeof r> => !!r)
      // A sibling joins only on its own terms: still on this GSTIN, active
      // (not closing), e-invoicing on in its Settings › Tax, and the
      // `einvoice` feature on, as the guards check for this business.
      .filter(
        (r) =>
          r.id === businessId ||
          (registeredGstinOf(r.settings) === gstin.gstin &&
            r.status === 'active' &&
            r.enabledFeatures.includes('einvoice') &&
            einvoiceOn(r.settings)),
      )
      .map((r) => {
        const tax = ((r.settings as Record<string, unknown> | null)?.tax ??
          {}) as {
          legalName?: unknown;
        };
        return {
          id: r.id,
          name: r.name,
          type: r.type,
          timezone: r.timezone || 'Asia/Kolkata',
          ownerId: r.ownerId,
          address: r.address,
          legalName:
            typeof tax.legalName === 'string' && tax.legalName.trim()
              ? tax.legalName.trim()
              : r.name,
        };
      });
    for (const o of outlets) if (o.ownerId === userId) cancelOutlets.add(o.id);
    return {
      businessId,
      gstin: gstin.gstin,
      stateCode: gstin.stateCode,
      outlets,
      cancelOutlets,
    };
  }

  private assertRange(range: EinvoiceRange): void {
    const ok =
      DAY.test(range.from ?? '') &&
      DAY.test(range.to ?? '') &&
      range.from <= range.to &&
      daysBetween(range.from, range.to) < EINVOICE_RANGE_MAX_DAYS;
    if (!ok) {
      throw new BadRequestException({
        code: 'EINVOICE_RANGE_INVALID',
        message: `Pick a range of up to ${EINVOICE_RANGE_MAX_DAYS} days.`,
        details: { maxDays: EINVOICE_RANGE_MAX_DAYS },
      });
    }
  }

  // ── 1. Documents ─────────────────────────────────────────────────────

  private sellerOf(ctx: Ctx, outlet: Outlet): IrpParty {
    const a = addressOf(outlet.address);
    return {
      gstin: ctx.gstin,
      legalName: outlet.legalName,
      tradeName: outlet.name,
      address1: a.street,
      location: a.city,
      pin: a.postalCode,
      stateCode: ctx.stateCode,
    };
  }

  private buyerOf(b: Buyer): IrpParty {
    const a = addressOf(b.address);
    return {
      gstin: b.gstin,
      legalName: b.name,
      address1: a.street,
      location: a.city,
      pin: a.postalCode,
      stateCode: b.gstin.slice(0, 2),
    };
  }

  private async buyersOf(
    businessId: string,
    customerIds: readonly (string | null)[],
  ): Promise<Map<string, Buyer>> {
    const ids = [...new Set(customerIds.filter((v): v is string => !!v))];
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.customer.findMany({
      where: { id: { in: ids }, businessId },
      select: { id: true, name: true, taxId: true, address: true },
    });
    const out = new Map<string, Buyer>();
    for (const c of rows) {
      const plain = decryptCustomerPii(c);
      const check = checkGstin(plain.taxId);
      if (!check.valid) continue;
      out.set(c.id, {
        name: typeof plain.name === 'string' ? plain.name : '',
        gstin: check.gstin,
        address: plain.address,
      });
    }
    return out;
  }

  /** Every B2B document of one outlet in the range (or the given sources). */
  private async outletCandidates(
    ctx: Ctx,
    outlet: Outlet,
    scope:
      | { range: EinvoiceRange }
      | { orderIds?: string[]; refundIds?: string[]; transferIds?: string[] },
  ): Promise<EinvoiceCandidate[]> {
    const tz = outlet.timezone;
    const window =
      'range' in scope
        ? {
            start: parseDateOnlyInTz(scope.range.from, tz),
            end: new Date(
              parseDateOnlyInTz(scope.range.to, tz).getTime() + 86_400_000,
            ),
          }
        : null;
    const orderSelect = {
      id: true,
      orderNumber: true,
      invoiceNumber: true,
      invoicedAt: true,
      createdAt: true,
      customerId: true,
      pricing: true,
      items: true,
      irn: true,
      einvoiceStatus: true,
      taxRegime: true,
    } as const;
    const orders =
      window || ('orderIds' in scope && scope.orderIds?.length)
        ? await this.prisma.order.findMany({
            where: {
              ...(window
                ? invoiceWindowWhere(outlet.id, window, 'INR')
                : {
                    businessId: outlet.id,
                    deletedAt: null,
                    id: { in: (scope as { orderIds: string[] }).orderIds },
                  }),
              invoiceNumber: { not: null },
              customerId: { not: null },
              taxRegime: { not: 'ecom_9_5' },
            },
            select: orderSelect,
            orderBy: [{ invoicedAt: 'asc' }, { createdAt: 'asc' }],
            take: LIST_LIMIT,
          })
        : [];
    const refunds =
      window || ('refundIds' in scope && scope.refundIds?.length)
        ? await this.prisma.refund.findMany({
            where: {
              businessId: outlet.id,
              status: 'completed',
              creditNoteNumber: { not: null },
              ...(window
                ? { refundedAt: { gte: window.start, lt: window.end } }
                : { id: { in: (scope as { refundIds: string[] }).refundIds } }),
              payment: {
                order: {
                  businessId: outlet.id,
                  currency: 'INR',
                  invoiceNumber: { not: null },
                  customerId: { not: null },
                  taxRegime: { not: 'ecom_9_5' },
                },
              },
            },
            select: {
              id: true,
              amount: true,
              creditNoteAmount: true,
              creditNoteNumber: true,
              creditNoteTaxable: true,
              creditNoteTax: true,
              refundedAt: true,
              payment: { select: { order: { select: orderSelect } } },
            },
            orderBy: { refundedAt: 'asc' },
            take: LIST_LIMIT,
          })
        : [];
    // ORD-4: what each line-return refund gave back, per order line.
    const lineReturnIds = refunds
      .filter((r) => r.creditNoteTaxable != null && r.creditNoteTax != null)
      .map((r) => r.id);
    const returnedByRefund = new Map<string, ReturnedLine[]>();
    if (lineReturnIds.length) {
      const returns = await this.prisma.salesReturn.findMany({
        where: { businessId: outlet.id, refundIds: { hasSome: lineReturnIds } },
        select: {
          refundIds: true,
          lines: {
            select: { orderLineId: true, quantity: true, lineQuantity: true },
          },
        },
      });
      for (const ret of returns) {
        for (const id of ret.refundIds) returnedByRefund.set(id, ret.lines);
      }
    }
    const buyers = await this.buyersOf(outlet.id, [
      ...orders.map((o) => o.customerId),
      ...refunds.map((r) => r.payment.order.customerId),
    ]);
    // RX-11: transfer invoices (B2B to the entity's other GSTIN) and their
    // credit notes, issued by this outlet.
    const transfers =
      'range' in scope
        ? await loadTransferTaxDocs(this.prisma, outlet.id, scope.range)
        : scope.transferIds?.length
          ? await loadTransferTaxDocs(this.prisma, outlet.id, {
              transferIds: scope.transferIds,
            })
          : [];
    const transferBuyer = await transferBuyers(
      this.prisma,
      transfers.map((t) => t.buyerBusinessId),
    );
    const existing = await this.prisma.einvoiceDocument.findMany({
      where: {
        businessId: outlet.id,
        OR: [
          { sourceKind: 'order', sourceId: { in: orders.map((o) => o.id) } },
          { sourceKind: 'refund', sourceId: { in: refunds.map((r) => r.id) } },
          {
            sourceKind: { in: ['transfer', 'transfer_credit_note'] },
            sourceId: { in: transfers.map((t) => t.transferId) },
          },
        ],
      },
      select: {
        id: true,
        sourceKind: true,
        sourceId: true,
        status: true,
        irn: true,
        ackNo: true,
        ackDate: true,
        lastError: true,
      },
    });
    const docOf = (kind: string, id: string) =>
      existing.find((d) => d.sourceKind === kind && d.sourceId === id) ?? null;
    const seller = this.sellerOf(ctx, outlet);
    const defaultHsn = defaultHsnFor(outlet.type);
    const out: EinvoiceCandidate[] = [];

    const push = (
      kind: EinvoiceSourceKind,
      sourceId: string,
      order: { id: string; irn: string | null } | null,
      docNumber: string,
      docDate: string,
      value: Dec,
      build: IrpBuildResult,
    ) => {
      const doc = docOf(kind, sourceId);
      // An order whose IRN TAX-3 recorded before RX-24 has no row: it is done.
      const legacy = kind === 'order' && !doc && !!order?.irn;
      out.push({
        outletId: outlet.id,
        outletName: outlet.name,
        sourceKind: kind,
        sourceId,
        orderId: order?.id ?? null,
        docType: EINVOICE_DOC_TYPE_OF[kind],
        docNumber,
        docDate,
        value: value.toDecimalPlaces(2).toNumber(),
        status:
          (doc?.status as EinvoiceDocumentStatus | undefined) ??
          (legacy ? 'generated' : 'pending'),
        documentId: doc?.id ?? null,
        irn: doc?.irn ?? (legacy ? (order?.irn ?? null) : null),
        ackNo: doc?.ackNo ?? null,
        ackDate: doc?.ackDate ?? null,
        lastError: doc?.lastError ?? null,
        problems: build.problems,
        build,
        valueDec: value,
      });
    };

    for (const o of orders) {
      const buyer = o.customerId ? buyers.get(o.customerId) : undefined;
      if (!buyer || !o.invoiceNumber) continue;
      const docDate = formatDateOnlyInTz(o.invoicedAt ?? o.createdAt, tz);
      const value = dec((o.pricing as { total?: unknown } | null)?.total);
      const build = buildIrpDocument({
        docType: 'INV',
        docNumber: o.invoiceNumber,
        docDate,
        seller,
        buyer: this.buyerOf(buyer),
        lines: invoiceLines(o.pricing, o.items, defaultHsn),
        otherCharges: invoiceOtherCharges(o.pricing),
        value,
      });
      push('order', o.id, o, o.invoiceNumber, docDate, value, build);
    }
    for (const r of refunds) {
      const o = r.payment.order;
      const buyer = o.customerId ? buyers.get(o.customerId) : undefined;
      if (!buyer || !r.creditNoteNumber || !o.invoiceNumber) continue;
      const note = creditNoteFor(
        {
          id: r.id,
          amount: r.amount,
          creditNoteAmount: r.creditNoteAmount,
          creditNoteNumber: r.creditNoteNumber,
          creditNoteTaxable: r.creditNoteTaxable,
          creditNoteTax: r.creditNoteTax,
          refundedAt: r.refundedAt,
          payment: { order: o },
        },
        tz,
      );
      if (!note) continue;
      const value = dec(note.value);
      // ORD-4 line return: the note is the returned lines' own figures.
      const lineReturn = r.creditNoteTaxable != null && r.creditNoteTax != null;
      const lines = creditNoteLines(
        invoiceLines(o.pricing, o.items, defaultHsn),
        note,
        lineReturn ? (returnedByRefund.get(r.id) ?? []) : null,
      );
      // A pro-rata note carries its share of an untaxed delivery fee.
      const total = dec((o.pricing as { total?: unknown } | null)?.total);
      const ratio = total.greaterThan(0)
        ? Prisma.Decimal.min(1, value.dividedBy(total))
        : dec(0);
      const built = buildIrpDocument({
        docType: 'CRN',
        docNumber: r.creditNoteNumber,
        docDate: note.refundDate,
        seller,
        buyer: this.buyerOf(buyer),
        lines,
        otherCharges: lineReturn
          ? dec(0)
          : invoiceOtherCharges(o.pricing)
              .times(ratio)
              .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP),
        value,
        precedingInvoice: {
          number: o.invoiceNumber,
          date: formatDateOnlyInTz(o.invoicedAt ?? o.createdAt, tz),
        },
      });
      // A line return whose lines aren't on the invoice can't be itemised:
      // say so rather than spread it over lines it didn't return.
      const build: IrpBuildResult =
        lineReturn && lines.length === 0
          ? {
              document: null,
              problems: [
                ...built.problems.filter((x) => x !== 'no_lines'),
                'credit_note_lines',
              ],
            }
          : built;
      push(
        'refund',
        r.id,
        o,
        r.creditNoteNumber,
        note.refundDate,
        value,
        build,
      );
    }
    for (const t of transfers) {
      const b = transferBuyer.get(t.buyerBusinessId);
      const a = addressOf(b?.address);
      const build = buildIrpDocument({
        docType: t.kind === 'invoice' ? 'INV' : 'CRN',
        docNumber: t.number,
        docDate: t.date,
        seller,
        buyer: {
          gstin: t.buyerGstin,
          legalName: b?.name ?? '',
          address1: a.street,
          location: a.city,
          pin: a.postalCode,
          stateCode: t.buyerGstin.slice(0, 2),
        },
        lines: t.lines,
        otherCharges: dec(0),
        value: t.value,
        precedingInvoice: t.against,
      });
      push(t.sourceKind, t.transferId, null, t.number, t.date, t.value, build);
    }
    return out;
  }

  private async candidates(
    ctx: Ctx,
    range: EinvoiceRange,
  ): Promise<EinvoiceCandidate[]> {
    const all: EinvoiceCandidate[] = [];
    for (const outlet of ctx.outlets) {
      all.push(...(await this.outletCandidates(ctx, outlet, { range })));
    }
    return all.sort(
      (a, b) =>
        a.docDate.localeCompare(b.docDate) ||
        a.docType.localeCompare(b.docType) ||
        a.docNumber.localeCompare(b.docNumber),
    );
  }

  async documents(
    businessId: string,
    userId: string,
    range: EinvoiceRange,
  ): Promise<EinvoiceDocumentsView> {
    this.assertRange(range);
    const ctx = await this.context(businessId, userId);
    const all = await crossOutlet(() => this.candidates(ctx, range));
    const counts = {
      pending: 0,
      exported: 0,
      generated: 0,
      failed: 0,
      cancel_requested: 0,
      cancelled: 0,
      ready: 0,
      blocked: 0,
    };
    for (const c of all) {
      counts[c.status] += 1;
      if (this.exportable(c, true)) {
        if (c.problems.length) counts.blocked += 1;
        else counts.ready += 1;
      }
    }
    return {
      gstin: ctx.gstin,
      outlets: ctx.outlets.map((o) => ({ id: o.id, name: o.name })),
      from: range.from,
      to: range.to,
      documents: all.map(publicCandidate),
      counts,
    };
  }

  /** Waiting for an IRN: never exported, refused, or (on request) exported. */
  private exportable(c: EinvoiceCandidate, includeExported: boolean): boolean {
    return (
      c.status === 'pending' ||
      c.status === 'failed' ||
      (includeExported && c.status === 'exported')
    );
  }

  // ── 2. Export ────────────────────────────────────────────────────────

  async exportBulk(
    businessId: string,
    userId: string,
    input: EinvoiceRange & { includeExported?: boolean },
  ): Promise<EinvoiceExportResult> {
    this.assertRange(input);
    const ctx = await this.context(businessId, userId);
    return crossOutlet(() => this.exportFor(ctx, businessId, userId, input));
  }

  private async exportFor(
    ctx: Ctx,
    businessId: string,
    userId: string,
    input: EinvoiceRange & { includeExported?: boolean },
  ): Promise<EinvoiceExportResult> {
    const all = await this.candidates(ctx, input);
    const waiting = all.filter((c) =>
      this.exportable(c, !!input.includeExported),
    );
    const ready = waiting.filter(
      (c) => c.problems.length === 0 && c.build.document,
    );
    const blocked = waiting.length - ready.length;
    if (ready.length === 0) {
      throw new ConflictException({
        code: 'EINVOICE_NOTHING_TO_EXPORT',
        message:
          blocked > 0
            ? 'Every waiting document needs a fix before it can go in the file. Open the list to see what is missing.'
            : 'No B2B invoice or credit note in this range is waiting for an IRN.',
        details: { blocked },
      });
    }
    const batch = ready.slice(0, EINVOICE_BULK_FILE_MAX_DOCS);
    const now = new Date();
    // RX-25: an invoice whose e-way bill transport details are saved carries
    // them (`EwbDtls`), so the IRP makes the e-way bill with the IRN.
    // RX-11: a transfer invoice's too (keyed `transfer:<id>`).
    const ewbByOrder = new Map<string, Record<string, string | number>>();
    const ewbKind = (c: EinvoiceCandidate) =>
      c.sourceKind === 'order' || c.sourceKind === 'transfer'
        ? c.sourceKind
        : null;
    for (const outletId of new Set(batch.map((c) => c.outletId))) {
      for (const kind of ['order', 'transfer'] as const) {
        const ids = batch
          .filter((c) => c.outletId === outletId && ewbKind(c) === kind)
          .map((c) => c.sourceId);
        for (const [id, ewb] of await irpEwbDetailsFor(
          this.prisma,
          outletId,
          ids,
          kind,
        )) {
          ewbByOrder.set(kind === 'order' ? id : `transfer:${id}`, ewb);
        }
      }
    }
    const ewbKey = (c: EinvoiceCandidate) =>
      c.sourceKind === 'order' ? c.sourceId : `transfer:${c.sourceId}`;
    const documentOf = (c: EinvoiceCandidate): IrpDocument => {
      const ewb = ewbKind(c) ? ewbByOrder.get(ewbKey(c)) : undefined;
      return ewb ? { ...c.build.document!, EwbDtls: ewb } : c.build.document!;
    };
    const written = await this.prisma.$transaction(async (tx) => {
      const out: Array<{ id: string; c: EinvoiceCandidate; doc: IrpDocument }> =
        [];
      for (const c of batch) {
        const doc = documentOf(c);
        const data = {
          sellerGstin: ctx.gstin,
          docType: c.docType,
          docNumber: c.docNumber,
          docDate: new Date(`${c.docDate}T00:00:00Z`),
          orderId: c.orderId,
          status: 'exported',
          payload: sealText(JSON.stringify(doc)),
          payloadTotal: new Prisma.Decimal(doc.ValDtls.TotInvVal),
          exportedAt: now,
          lastError: null,
        };
        const key = {
          businessId: c.outletId,
          sourceKind: c.sourceKind,
          sourceId: c.sourceId,
        };
        // Only a document still waiting for an IRN is (re)written: an import
        // that committed since the list was read keeps its IRN, and the
        // document stays out of this file.
        const moved = await tx.einvoiceDocument.updateMany({
          where: { ...key, status: { in: ['exported', 'failed'] }, irn: null },
          data: { ...data, exportCount: { increment: 1 } },
        });
        if (moved.count === 0) {
          const existing = await tx.einvoiceDocument.findUnique({
            where: { businessId_sourceKind_sourceId: key },
            select: { id: true },
          });
          if (existing) continue;
          await tx.einvoiceDocument.create({
            data: { ...key, createdBy: userId, exportCount: 1, ...data },
          });
        }
        const row = await tx.einvoiceDocument.findUniqueOrThrow({
          where: { businessId_sourceKind_sourceId: key },
          select: { id: true },
        });
        out.push({ id: row.id, c, doc });
      }
      // RX-25: those e-way bills went in the file with their invoices.
      for (const outletId of new Set(out.map((w) => w.c.outletId))) {
        for (const kind of ['order', 'transfer'] as const) {
          await markIrpEwbExported(
            tx,
            outletId,
            out
              .filter(
                (w) =>
                  w.c.outletId === outletId &&
                  ewbKind(w.c) === kind &&
                  ewbByOrder.has(ewbKey(w.c)),
              )
              .map((w) => w.c.sourceId),
            now,
            kind,
          );
        }
      }
      // One audit row per outlet whose documents went in the file.
      const byOutlet = new Map<string, number>();
      for (const w of out) {
        byOutlet.set(w.c.outletId, (byOutlet.get(w.c.outletId) ?? 0) + 1);
      }
      for (const [outletId, documents] of byOutlet) {
        await tx.auditLog.create({
          data: {
            businessId: outletId,
            userId,
            action: 'tax.einvoice_exported',
            resource: 'einvoice_document',
            details: {
              documents,
              exportedFrom: businessId,
              from: input.from,
              to: input.to,
            } as object,
          },
        });
      }
      return out;
    });
    if (written.length === 0) {
      throw new ConflictException({
        code: 'EINVOICE_NOTHING_TO_EXPORT',
        message: 'These documents were reported meanwhile. Reload the list.',
        details: { blocked },
      });
    }
    this.logger.log(
      `e-invoice bulk file for ${businessId}: ${written.length} document(s), ${blocked} blocked`,
    );
    return {
      fileName: `einvoice-${ctx.gstin}-${input.from}-to-${input.to}.json`,
      documentCount: written.length,
      remaining: ready.length - batch.length,
      blocked,
      documentIds: written.map((w) => w.id),
      file: written.map((w) => w.doc),
    };
  }

  // ── 3. Import ────────────────────────────────────────────────────────

  async importResponse(
    businessId: string,
    userId: string,
    file: { buffer: Buffer; originalname?: string; size?: number } | undefined,
  ): Promise<EinvoiceImportResult> {
    if (!file?.buffer?.length) {
      throw new BadRequestException({
        code: 'EINVOICE_IMPORT_UNREADABLE',
        message:
          'Choose the response file you downloaded from the e-invoice portal.',
      });
    }
    if (file.buffer.length > EINVOICE_IMPORT_MAX_BYTES) {
      throw new PayloadTooLargeException({
        code: 'EINVOICE_IMPORT_TOO_LARGE',
        message:
          'This file is too large. Upload the portal’s response for one bulk file at a time.',
        details: { maxBytes: EINVOICE_IMPORT_MAX_BYTES },
      });
    }
    const ctx = await this.context(businessId, userId);
    let rows: IrpResponseRow[];
    try {
      rows = await parseIrpResponse(file.buffer, file.originalname ?? '');
    } catch (e) {
      if (e instanceof IrpResponseUnreadable) {
        throw new BadRequestException({
          code: 'EINVOICE_IMPORT_UNREADABLE',
          message:
            'Luna could not read IRNs from this file. Upload the JSON, CSV or Excel response the e-invoice portal gave for the bulk file.',
        });
      }
      throw e;
    }
    const results: EinvoiceImportRowResult[] = [];
    for (const row of rows) {
      results.push(await crossOutlet(() => this.importRow(ctx, userId, row)));
    }
    const counts = {
      generated: 0,
      unchanged: 0,
      cancelled: 0,
      failed: 0,
      error: 0,
    };
    for (const r of results) counts[r.outcome] += 1;
    await this.prisma.auditLog.create({
      data: {
        businessId,
        userId,
        action: 'tax.einvoice_imported',
        resource: 'einvoice_document',
        details: { rows: rows.length, ...counts } as object,
      },
    });
    this.logger.log(
      `e-invoice import for ${businessId}: ${rows.length} row(s), ${counts.generated} generated, ${counts.unchanged} unchanged, ${counts.cancelled} cancelled, ${counts.failed} failed, ${counts.error} error`,
    );
    return { rows: rows.length, counts, results };
  }

  private async findDocument(ctx: Ctx, row: IrpResponseRow) {
    const outletIds = ctx.outlets.map((o) => o.id);
    const select = {
      id: true,
      businessId: true,
      sourceKind: true,
      sourceId: true,
      orderId: true,
      docType: true,
      docNumber: true,
      docDate: true,
      status: true,
      irn: true,
      ackNo: true,
      ackDate: true,
      origin: true,
      signedQrCode: true,
      payloadTotal: true,
    } as const;
    if (row.irn && isEinvoiceIrn(row.irn)) {
      const byIrn = await this.prisma.einvoiceDocument.findFirst({
        where: {
          businessId: { in: outletIds },
          sellerGstin: ctx.gstin,
          irn: row.irn,
        },
        select,
      });
      if (byIrn) return { doc: byIrn, ambiguous: false };
    }
    if (!row.docNumber) return { doc: null, ambiguous: false };
    const matches = await this.prisma.einvoiceDocument.findMany({
      where: {
        businessId: { in: outletIds },
        sellerGstin: ctx.gstin,
        docNumber: row.docNumber,
        ...(row.docType ? { docType: row.docType } : {}),
        ...(row.docDate
          ? { docDate: new Date(`${row.docDate}T00:00:00Z`) }
          : {}),
      },
      select,
      take: 2,
    });
    if (matches.length > 1) return { doc: null, ambiguous: true };
    if (matches.length === 1) return { doc: matches[0], ambiguous: false };
    // Not exported from Luna (the owner keyed it on the portal): find the
    // document itself and give it a row.
    const created = await this.adoptSource(ctx, row);
    if (!created) return { doc: null, ambiguous: false };
    const doc = await this.prisma.einvoiceDocument.findFirst({
      where: { id: created.id, businessId: created.businessId },
      select,
    });
    return { doc, ambiguous: false };
  }

  /** A row for a document Luna has but never exported. */
  private async adoptSource(
    ctx: Ctx,
    row: IrpResponseRow,
  ): Promise<{ id: string; businessId: string } | null> {
    const outletIds = ctx.outlets.map((o) => o.id);
    const type = row.docType ?? 'INV';
    let found: EinvoiceCandidate | undefined;
    if (type === 'INV') {
      const orders = await this.prisma.order.findMany({
        where: {
          businessId: { in: outletIds },
          invoiceNumber: row.docNumber,
          deletedAt: null,
        },
        select: { id: true, businessId: true },
        take: 2,
      });
      if (orders.length > 1) return null;
      if (orders.length === 1) {
        const outlet = ctx.outlets.find((o) => o.id === orders[0].businessId);
        if (!outlet) return null;
        found = (
          await this.outletCandidates(ctx, outlet, {
            orderIds: [orders[0].id],
          })
        )[0];
      } else {
        // RX-11: else a transfer invoice of one of these outlets.
        found = await this.adoptTransfer(ctx, row, 'invoice');
      }
    } else if (type === 'CRN') {
      const refunds = await this.prisma.refund.findMany({
        where: {
          businessId: { in: outletIds },
          creditNoteNumber: row.docNumber,
        },
        select: { id: true, businessId: true },
        take: 2,
      });
      if (refunds.length > 1) return null;
      if (refunds.length === 1) {
        const outlet = ctx.outlets.find((o) => o.id === refunds[0].businessId);
        if (!outlet) return null;
        found = (
          await this.outletCandidates(ctx, outlet, {
            refundIds: [refunds[0].id],
          })
        )[0];
      } else {
        found = await this.adoptTransfer(ctx, row, 'credit_note');
      }
    }
    if (!found) return null;
    if (row.docDate && row.docDate !== found.docDate) return null;
    const doc = await this.prisma.einvoiceDocument.upsert({
      where: {
        businessId_sourceKind_sourceId: {
          businessId: found.outletId,
          sourceKind: found.sourceKind,
          sourceId: found.sourceId,
        },
      },
      create: {
        businessId: found.outletId,
        sourceKind: found.sourceKind,
        sourceId: found.sourceId,
        sellerGstin: ctx.gstin,
        docType: found.docType,
        docNumber: found.docNumber,
        docDate: new Date(`${found.docDate}T00:00:00Z`),
        orderId: found.orderId,
        status: 'exported',
        payloadTotal: found.valueDec.toDecimalPlaces(2),
      },
      update: {},
      select: { id: true, businessId: true },
    });
    return doc;
  }

  /** RX-11: a transfer invoice / credit note keyed on the portal by hand. */
  private async adoptTransfer(
    ctx: Ctx,
    row: IrpResponseRow,
    kind: 'invoice' | 'credit_note',
  ): Promise<EinvoiceCandidate | undefined> {
    const outletIds = ctx.outlets.map((o) => o.id);
    const rows = await this.prisma.stockTransfer.findMany({
      where: {
        businessId: { in: outletIds },
        documentKind: 'invoice',
        ...(kind === 'invoice'
          ? { invoiceNumber: row.docNumber }
          : { creditNoteNumber: row.docNumber }),
      },
      select: { id: true, businessId: true },
      take: 2,
    });
    if (rows.length !== 1) return undefined;
    const outlet = ctx.outlets.find((o) => o.id === rows[0].businessId);
    if (!outlet) return undefined;
    const want = kind === 'invoice' ? 'transfer' : 'transfer_credit_note';
    return (
      await this.outletCandidates(ctx, outlet, { transferIds: [rows[0].id] })
    ).find((c) => c.sourceKind === want);
  }

  private async importRow(
    ctx: Ctx,
    userId: string,
    row: IrpResponseRow,
  ): Promise<EinvoiceImportRowResult> {
    const base = {
      row: row.row,
      docNumber: row.docNumber,
      docType: row.docType,
    };
    const fail = (
      error: EinvoiceImportRowError,
      documentId: string | null = null,
    ) => ({ ...base, outcome: 'error' as const, error, documentId });
    const cancel = row.status === 'CNL' || !!row.cancelDate;
    if (!row.irn && !row.error) return fail('missing_fields');
    if (row.irn && !isEinvoiceIrn(row.irn)) return fail('irn_invalid');
    if (row.sellerGstin && row.sellerGstin !== ctx.gstin)
      return fail('gstin_mismatch');

    const { doc, ambiguous } = await this.findDocument(ctx, row);
    if (ambiguous) return fail('ambiguous');
    if (!doc) return fail('not_found');
    const result = (outcome: EinvoiceImportOutcome) => ({
      ...base,
      docNumber: doc.docNumber,
      docType: doc.docType as EinvoiceDocType,
      outcome,
      error: null,
      documentId: doc.id,
    });

    // The portal refused the document.
    if (!row.irn) {
      if (
        doc.status === 'generated' ||
        doc.status === 'cancelled' ||
        doc.status === 'cancel_requested'
      ) {
        return result('unchanged');
      }
      await this.prisma.$transaction(async (tx) => {
        if (doc.sourceKind === 'order') {
          await tx.$executeRaw(Prisma.sql`
            UPDATE orders SET einvoice_status = 'failed'
            WHERE id = ${doc.sourceId} AND business_id = ${doc.businessId}
              AND irn IS NULL
              AND (einvoice_status IS NULL OR einvoice_status IN (${Prisma.join([...EINVOICE_OPEN_STATUSES])}))`);
        }
        await tx.einvoiceDocument.update({
          where: { id: doc.id },
          data: {
            status: 'failed',
            // The portal's text often quotes the buyer's GSTIN: masked.
            lastError: scrubPortalError(row.error ?? 'Refused by the portal'),
            importedAt: new Date(),
          },
        });
      });
      return result('failed');
    }

    const irn = row.irn.toLowerCase();
    if (cancel) {
      if (doc.irn !== irn)
        return fail(doc.irn ? 'irn_conflict' : 'not_found', doc.id);
      if (doc.status === 'cancelled') return result('unchanged');
      // QA-F3: cancelling is MANAGER+; an accountant's file only confirms one
      // a manager marked for cancellation.
      if (
        doc.status !== 'cancel_requested' &&
        !ctx.cancelOutlets.has(doc.businessId)
      ) {
        return fail('cancel_not_requested', doc.id);
      }
      await this.prisma.$transaction(async (tx) => {
        if (doc.sourceKind === 'order') {
          await tx.$executeRaw(Prisma.sql`
            UPDATE orders SET einvoice_status = 'cancelled'
            WHERE id = ${doc.sourceId} AND business_id = ${doc.businessId}
              AND irn = ${irn}`);
        }
        await tx.einvoiceDocument.update({
          where: { id: doc.id },
          data: {
            status: 'cancelled',
            cancelledAt: row.cancelDate ?? new Date(),
            importedAt: new Date(),
          },
        });
        await tx.auditLog.create({
          data: {
            businessId: doc.businessId,
            userId,
            action: 'tax.einvoice_cancelled',
            resource: 'einvoice_document',
            resourceId: doc.id,
            details: { documentId: doc.id, orderId: doc.orderId } as object,
          },
        });
      });
      return result('cancelled');
    }

    // The IRN the portal issued is for this document's value (to the paisa).
    if (row.value != null && doc.payloadTotal != null) {
      if (
        new Prisma.Decimal(row.value)
          .minus(doc.payloadTotal)
          .abs()
          .greaterThan(0.005)
      ) {
        return fail('value_mismatch', doc.id);
      }
    }
    // The signed QR / invoice must be this document's: same IRN, number,
    // type, supplier and value (a sorted sheet must never print another
    // invoice's QR). A consistency check, not the NIC signature.
    for (const token of [row.signedQrCode, row.signedInvoice]) {
      if (!token) continue;
      const data = decodeIrpJwt(token);
      if (!data || !signedMatches(data, { ...doc, irn }, ctx.gstin)) {
        return fail('qr_mismatch', doc.id);
      }
    }
    if (doc.irn) {
      if (doc.irn !== irn) return fail('irn_conflict', doc.id);
      if (doc.status === 'cancelled' || doc.status === 'cancel_requested') {
        return result('unchanged');
      }
      if (doc.signedQrCode || !row.signedQrCode) {
        // RX-25: the same file again may still carry the e-way bill.
        await this.recordEwb(ctx, doc, row, userId);
        return result('unchanged');
      }
    }
    // One IRN, one document, across the GSTIN's outlets.
    const taken = await this.prisma.einvoiceDocument.findFirst({
      where: {
        businessId: { in: ctx.outlets.map((o) => o.id) },
        irn,
        id: { not: doc.id },
      },
      select: { id: true },
    });
    if (taken) return fail('irn_conflict', doc.id);

    const applied = await this.prisma
      .$transaction(async (tx) => {
        // The order first (the same lock order as the manual paste).
        if (doc.sourceKind === 'order') {
          const n = await tx.$executeRaw(Prisma.sql`
            UPDATE orders
            SET irn = ${irn}, irn_generated_at = ${row.ackDate ?? doc.ackDate ?? new Date()},
                einvoice_status = 'generated'
            WHERE id = ${doc.sourceId} AND business_id = ${doc.businessId}
              AND (irn IS NULL OR irn = ${irn})`);
          // The order carries another IRN (pasted by hand): leave both alone.
          if (n === 0) throw new IrnConflict();
        }
        await tx.einvoiceDocument.update({
          where: { id: doc.id },
          data: {
            status: 'generated',
            // A QR added to an IRN pasted by hand keeps its origin and ack.
            origin: doc.irn ? (doc.origin ?? 'bulk_import') : 'bulk_import',
            irn,
            ackNo: row.ackNo?.slice(0, 32) ?? doc.ackNo ?? null,
            ackDate: row.ackDate ?? doc.ackDate ?? null,
            // From an uploaded file: always encrypted, never trusted as an envelope.
            signedQrCode: sealText(row.signedQrCode, { untrusted: true }),
            signedInvoice: sealText(row.signedInvoice, { untrusted: true }),
            // The signed invoice is now the record: no second copy of the
            // buyer's details.
            payload: null,
            importedAt: new Date(),
            lastError: null,
          },
        });
        await tx.auditLog.create({
          data: {
            businessId: doc.businessId,
            userId,
            action: 'tax.einvoice_irn_recorded',
            resource: 'einvoice_document',
            resourceId: doc.id,
            details: {
              documentId: doc.id,
              orderId: doc.orderId,
              origin: 'bulk_import',
            } as object,
          },
        });
        return true;
      })
      .catch((e) => {
        if (e instanceof IrnConflict) return false;
        if (
          e instanceof Prisma.PrismaClientKnownRequestError &&
          (e.code === 'P2002' || e.code === 'P2034')
        ) {
          return false;
        }
        throw e;
      });
    if (!applied) return fail('irn_conflict', doc.id);
    // RX-25: the e-way bill the IRP made with the IRN, after the IRN has
    // committed (a clash on the e-way bill never costs the IRN).
    await this.recordEwb(ctx, doc, row, userId);
    return result(doc.irn === irn ? 'unchanged' : 'generated');
  }

  /**
   * RX-25: an IRP row's e-way bill (`EwbNo`) onto the invoice's e-way bill
   * row and the order, in its own transaction after the IRN's. A number
   * another document of the GSTIN holds is skipped (the IRN stands); the
   * e-way bill screen then shows the invoice as waiting.
   */
  private async recordEwb(
    ctx: Ctx,
    doc: {
      businessId: string;
      sourceKind: string;
      sourceId: string;
      docType: string;
      docNumber: string;
      docDate: Date;
      payloadTotal: Prisma.Decimal | null;
    },
    row: IrpResponseRow,
    userId: string,
  ): Promise<void> {
    if (
      !row.ewbNo ||
      (doc.sourceKind !== 'order' && doc.sourceKind !== 'transfer') ||
      doc.docType !== 'INV'
    ) {
      return;
    }
    const ewbNo = row.ewbNo;
    const recorded = await this.prisma
      .$transaction((tx) =>
        recordIrpEwayBill(tx, {
          outletId: doc.businessId,
          orderId: doc.sourceId,
          sellerGstin: ctx.gstin,
          docNumber: doc.docNumber,
          docDate: doc.docDate.toISOString().slice(0, 10),
          value: doc.payloadTotal,
          ewbNo,
          ewbDate: row.ewbDate,
          validUntil: row.ewbValidUntil,
          userId,
          gstinOutletIds: ctx.outlets.map((o) => o.id),
          sourceKind: doc.sourceKind === 'transfer' ? 'transfer' : 'order',
        }),
      )
      .catch((e) => {
        if (
          e instanceof Prisma.PrismaClientKnownRequestError &&
          (e.code === 'P2002' || e.code === 'P2034')
        ) {
          return false;
        }
        throw e;
      });
    if (!recorded) {
      this.logger.warn(
        `e-invoice import for ${doc.businessId}: an e-way bill number on the IRP response was not recorded (already on another document)`,
      );
    }
  }

  // ── 4. Cancel ────────────────────────────────────────────────────────

  async requestCancel(
    businessId: string,
    userId: string,
    documentId: string,
    input: { reason: string; remark?: string | null },
    now: Date = new Date(),
  ): Promise<{
    id: string;
    status: 'cancel_requested';
    cancellableUntil: string;
  }> {
    const doc = await this.prisma.einvoiceDocument.findFirst({
      where: { id: documentId, businessId },
      select: { id: true, status: true, ackDate: true, orderId: true },
    });
    if (!doc) {
      throw new NotFoundException({
        code: 'EINVOICE_DOCUMENT_NOT_FOUND',
        message: 'This e-invoice document was not found.',
      });
    }
    if (doc.status !== 'generated' && doc.status !== 'cancel_requested') {
      throw new ConflictException({
        code: 'EINVOICE_NOT_CANCELLABLE',
        message: 'Only a document with a generated IRN can be cancelled.',
      });
    }
    if (!einvoiceCancellable(doc.ackDate, now)) {
      throw new ConflictException({
        code: 'EINVOICE_CANCEL_WINDOW_CLOSED',
        message:
          'The e-invoice portal cancels an IRN only within 24 hours of its acknowledgement. Issue a credit note instead.',
        details: { ackDate: doc.ackDate?.toISOString() ?? null },
      });
    }
    const reason = String(input.reason) as EinvoiceCancelReasonCode;
    if (!(reason in EINVOICE_CANCEL_REASONS)) {
      throw new BadRequestException('reason must be 1, 2, 3 or 4');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.einvoiceDocument.update({
        where: { id: doc.id },
        data: {
          status: 'cancel_requested',
          cancelReason: reason,
          cancelRemark: scrubRemark(input.remark ?? '') || null,
          cancelRequestedAt: now,
        },
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId,
          action: 'tax.einvoice_cancel_requested',
          resource: 'einvoice_document',
          resourceId: doc.id,
          details: {
            documentId: doc.id,
            orderId: doc.orderId,
            reason,
          } as object,
        },
      });
    });
    const until = new Date(
      doc.ackDate!.getTime() + EINVOICE_CANCEL_WINDOW_HOURS * 3600_000,
    );
    return {
      id: doc.id,
      status: 'cancel_requested',
      cancellableUntil: until.toISOString(),
    };
  }

  /** The IRNs marked for cancellation on the caller's GSTIN, as the IRP cancel body. */
  async cancelList(businessId: string, userId: string, now: Date = new Date()) {
    const ctx = await this.context(businessId, userId);
    const docs = await crossOutlet(
      async () =>
        await this.prisma.einvoiceDocument.findMany({
          where: {
            businessId: { in: ctx.outlets.map((o) => o.id) },
            status: 'cancel_requested',
          },
          select: {
            id: true,
            businessId: true,
            docType: true,
            docNumber: true,
            irn: true,
            ackDate: true,
            cancelReason: true,
            cancelRemark: true,
          },
          orderBy: { ackDate: 'asc' },
          take: LIST_LIMIT,
        }),
    );
    return {
      gstin: ctx.gstin,
      documents: docs.map((d) => ({
        id: d.id,
        outletId: d.businessId,
        docType: d.docType,
        docNumber: d.docNumber,
        irn: d.irn ?? '',
        cancellableUntil: d.ackDate
          ? new Date(
              d.ackDate.getTime() + EINVOICE_CANCEL_WINDOW_HOURS * 3600_000,
            ).toISOString()
          : null,
        stillCancellable: einvoiceCancellable(d.ackDate, now),
      })),
      file: docs.map((d) => ({
        Irn: d.irn ?? '',
        CnlRsn: d.cancelReason ?? '4',
        CnlRem:
          d.cancelRemark ||
          EINVOICE_CANCEL_REASONS[
            (d.cancelReason ?? '4') as EinvoiceCancelReasonCode
          ],
      })),
    };
  }

  // ── 5. One order: status, manual IRN, print ─────────────────────────

  async orderStatus(
    businessId: string,
    orderId: string,
    now: Date = new Date(),
  ) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, businessId, deletedAt: null },
      select: {
        id: true,
        irn: true,
        irnGeneratedAt: true,
        ewayBillNumber: true,
        einvoiceStatus: true,
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    const doc = await this.prisma.einvoiceDocument.findFirst({
      where: { businessId, sourceKind: 'order', sourceId: orderId },
      select: {
        id: true,
        status: true,
        ackNo: true,
        ackDate: true,
        signedQrCode: true,
        lastError: true,
      },
    });
    return {
      ...order,
      document: doc
        ? {
            id: doc.id,
            status: doc.status,
            ackNo: doc.ackNo,
            ackDate: doc.ackDate,
            signedQr: !!doc.signedQrCode,
            lastError: doc.lastError,
            cancellable:
              doc.status === 'generated' &&
              einvoiceCancellable(doc.ackDate, now),
          }
        : null,
    };
  }

  /**
   * The IRN the owner copied from the portal for one invoice (TAX-3's
   * paste), with the acknowledgement and signed QR when they have them.
   * Stored on `einvoice_documents` (origin `manual`); the order becomes
   * `generated`, which clears its alert.
   */
  async recordIrn(
    businessId: string,
    orderId: string,
    input: {
      irn: string;
      ackNo?: string | null;
      ackDate?: string | null;
      signedQrCode?: string | null;
    },
    userId: string,
  ): Promise<{ id: string; irn: string; einvoiceStatus: 'generated' }> {
    const irn = String(input.irn ?? '')
      .trim()
      .toLowerCase();
    if (!isEinvoiceIrn(irn)) {
      throw new BadRequestException({
        code: 'EINVOICE_IRN_INVALID',
        message:
          'An IRN is the 64-character code the e-invoice portal returns. Copy it from the portal.',
      });
    }
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, businessId, deletedAt: null },
      select: {
        id: true,
        irn: true,
        einvoiceStatus: true,
        invoiceNumber: true,
        invoicedAt: true,
        createdAt: true,
        paymentStatus: true,
        customerId: true,
        taxRegime: true,
        pricing: true,
        business: { select: { timezone: true, settings: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (order.irn === irn && order.einvoiceStatus === 'generated') {
      return { id: orderId, irn, einvoiceStatus: 'generated' };
    }
    const invoiced =
      !!order.invoiceNumber ||
      (INVOICED_PAYMENT_STATUSES as readonly string[]).includes(
        order.paymentStatus,
      );
    const open =
      order.einvoiceStatus === null ||
      (EINVOICE_OPEN_STATUSES as readonly string[]).includes(
        order.einvoiceStatus,
      );
    const buyer = order.customerId
      ? (await this.buyersOf(businessId, [order.customerId])).get(
          order.customerId,
        )
      : undefined;
    const gstin = registeredGstinOf(order.business?.settings);
    if (
      !invoiced ||
      !order.invoiceNumber ||
      order.irn ||
      !open ||
      !buyer ||
      !gstin ||
      order.taxRegime === 'ecom_9_5'
    ) {
      throw new ConflictException({
        code: 'EINVOICE_NOT_B2B_INVOICE',
        message:
          'This order is not an invoice waiting for an IRN (not issued yet, already reported, or not a B2B invoice).',
      });
    }
    const total = dec((order.pricing as { total?: unknown } | null)?.total);
    // A pasted signed QR must be this invoice's (IRN, number, value).
    const qr = input.signedQrCode?.trim() || null;
    if (qr) {
      const data = decodeIrpJwt(qr);
      if (
        !data ||
        !signedMatches(
          data,
          {
            irn,
            docNumber: order.invoiceNumber,
            docType: 'INV',
            payloadTotal: total.toDecimalPlaces(2),
          },
          gstin,
        )
      ) {
        throw new BadRequestException({
          code: 'EINVOICE_QR_MISMATCH',
          message:
            'This signed QR is not the e-invoice portal’s QR for this invoice. Copy the QR of the same IRN.',
        });
      }
    }
    // One IRN, one document, across the outlets on this GSTIN.
    const siblingIds = (
      await sameGstinBusinesses(this.prisma, businessId, gstin)
    ).map((b) => b.id);
    const outletIds = [businessId, ...siblingIds];
    const taken = await crossOutlet(
      async () =>
        (await this.prisma.order.findFirst({
          where: { businessId: { in: outletIds }, irn, id: { not: orderId } },
          select: { id: true },
        })) ??
        (await this.prisma.einvoiceDocument.findFirst({
          where: {
            businessId: { in: outletIds },
            irn,
            NOT: { businessId, sourceKind: 'order', sourceId: orderId },
          },
          select: { id: true },
        })),
    );
    if (taken) {
      throw new ConflictException({
        code: 'EINVOICE_IRN_INVALID',
        message:
          'This IRN is already recorded on another invoice. Check you copied the right one.',
      });
    }
    const tz = order.business?.timezone || 'Asia/Kolkata';
    const ackDate = input.ackDate ? new Date(input.ackDate) : null;
    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const n = await tx.$executeRaw(Prisma.sql`
        UPDATE orders
        SET irn = ${irn}, irn_generated_at = ${ackDate && Number.isFinite(ackDate.getTime()) ? ackDate : now},
            einvoice_status = 'generated'
        WHERE id = ${orderId} AND business_id = ${businessId}
          AND irn IS NULL
          AND (einvoice_status IS NULL OR einvoice_status IN (${Prisma.join([...EINVOICE_OPEN_STATUSES])}))`);
      if (n === 0) return false;
      const fields = {
        status: 'generated',
        origin: 'manual',
        irn,
        ackNo: input.ackNo?.trim().slice(0, 32) || null,
        ackDate: ackDate && Number.isFinite(ackDate.getTime()) ? ackDate : null,
        signedQrCode: sealText(input.signedQrCode?.trim() || null, {
          untrusted: true,
        }),
        importedAt: now,
        lastError: null,
      };
      await tx.einvoiceDocument.upsert({
        where: {
          businessId_sourceKind_sourceId: {
            businessId,
            sourceKind: 'order',
            sourceId: orderId,
          },
        },
        create: {
          businessId,
          sourceKind: 'order',
          sourceId: orderId,
          orderId,
          sellerGstin: gstin,
          docType: 'INV',
          docNumber: order.invoiceNumber!,
          docDate: new Date(
            `${formatDateOnlyInTz(order.invoicedAt ?? order.createdAt, tz)}T00:00:00Z`,
          ),
          payloadTotal: dec(
            (order.pricing as { total?: unknown } | null)?.total,
          ).toDecimalPlaces(2),
          createdBy: userId,
          ...fields,
        },
        update: fields,
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId,
          action: 'tax.einvoice_irn_recorded',
          resource: 'order',
          resourceId: orderId,
          details: {
            orderId,
            origin: 'manual',
            ackNo: input.ackNo?.trim().slice(0, 32) || null,
          } as object,
        },
      });
      return true;
    });
    if (!updated) {
      throw new ConflictException({
        code: 'EINVOICE_NOT_B2B_INVOICE',
        message: 'This invoice was updated meanwhile. Reload and try again.',
      });
    }
    return { id: orderId, irn, einvoiceStatus: 'generated' };
  }
}

class IrnConflict extends Error {}

/**
 * Cross-outlet work on the caller's own outlets (already authorised by
 * `context()`): the tenant extension lets these queries name a sibling's
 * `businessId`. Every query still filters on those ids.
 */
function crossOutlet<T>(fn: () => Promise<T>): Promise<T> {
  return TenantContext.runCrossTenant(fn);
}

/**
 * The decoded signed QR / signed invoice is this document's: whatever it
 * states (IRN, number, type, supplier GSTIN, value) equals the document.
 * A field it doesn't carry is not compared.
 */
export function signedMatches(
  data: Record<string, unknown>,
  doc: {
    irn: string;
    docNumber: string;
    docType: string;
    payloadTotal: Prisma.Decimal | null;
  },
  gstin: string,
): boolean {
  const docDtls = (data.DocDtls ?? {}) as Record<string, unknown>;
  const seller = (data.SellerDtls ?? {}) as Record<string, unknown>;
  const val = (data.ValDtls ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (v == null ? null : String(v).trim());
  const irn = str(data.Irn)?.toLowerCase();
  if (irn && irn !== doc.irn) return false;
  const no = str(data.DocNo ?? docDtls.No);
  if (no && no !== doc.docNumber) return false;
  const typ = str(data.DocTyp ?? docDtls.Typ)?.toUpperCase();
  if (typ && typ !== doc.docType) return false;
  const g = str(data.SellerGstin ?? seller.Gstin)?.toUpperCase();
  if (g && g !== gstin) return false;
  const total = data.TotInvVal ?? val.TotInvVal;
  if (total != null && doc.payloadTotal != null) {
    const n = Number(total);
    if (
      !Number.isFinite(n) ||
      new Prisma.Decimal(n).minus(doc.payloadTotal).abs().greaterThan(0.005)
    ) {
      return false;
    }
  }
  return true;
}

/** A candidate without its server-only parts (the payload, the Decimal). */
function publicCandidate(
  c: EinvoiceCandidate,
): Omit<EinvoiceCandidate, 'build' | 'valueDec'> {
  const out: Partial<EinvoiceCandidate> = { ...c };
  delete out.build;
  delete out.valueDec;
  return out as Omit<EinvoiceCandidate, 'build' | 'valueDec'>;
}
