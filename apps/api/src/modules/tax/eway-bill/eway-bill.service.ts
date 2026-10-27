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
  EWAY_BILL_BULK_FILE_MAX_DOCS,
  EWAY_BILL_CANCEL_REASONS,
  EWAY_BILL_CANCEL_WINDOW_HOURS,
  EWAY_BILL_IMPORT_MAX_BYTES,
  EWAY_BILL_PART_B_REASONS,
  EWAY_BILL_RANGE_MAX_DAYS,
  EWAY_BILL_SUB_SUPPLY,
  checkGstin,
  defaultHsnFor,
  ewayBillCancellable,
  ewayBillHasPartB,
  ewayBillRequirement,
  ewayBillTransportProblems,
  ewayBillValidUntil,
  isEwayBillNumber,
  registeredGstinOf,
  type EwayBillCancelReasonCode,
  type EwayBillChannel,
  type EwayBillDocType,
  type EwayBillDocumentStatus,
  type EwayBillImportOutcome,
  type EwayBillImportRowError,
  type EwayBillPartBReason,
  type EwayBillProblem,
  type EwayBillSourceKind,
  type EwayBillTransport,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { openText, sealText } from 'src/lib/crypto/contact-seal';
import { decryptCustomerPii } from 'src/lib/crypto/customer-pii';
import { TenantContext } from 'src/lib/tenant';
import {
  formatDateOnlyInTz,
  parseDateOnlyInTz,
} from 'src/lib/common/utils/date.util';
import { TaxService } from '../tax.service';
import { sameGstinBusinesses } from '../utils/gstin-registry';
import { invoiceWindowWhere } from '../utils/return-data';
import { dec, type Dec } from '../utils/tax-value';
import { transferBuyers } from '../utils/transfer-tax-docs';
import { invoiceLines, invoiceOtherCharges } from '../einvoice/irp/irp-payload';
import {
  addressOf,
  scrubPortalError,
} from '../einvoice/einvoice-documents.service';
import {
  buildEwbBill,
  buildEwbVehicleUpdate,
  ewbBulkFile,
  ewbExtraValue,
  ewbValueLines,
  ewbVehicleFile,
  type EwbBill,
  type EwbBuildResult,
  type EwbBulkFile,
  type EwbParty,
  type EwbVehicleFile,
} from './ewb/ewb-payload';
import {
  EwbResponseUnreadable,
  parseEwbResponse,
  type EwbResponseRow,
} from './ewb/ewb-response';
import {
  EWAY_BILL_PROVIDER,
  MANUAL_EWB_PROVIDER,
  type EwayBillProvider,
} from './ewb/ewb-provider';
import {
  cleanTransport,
  openTransport,
  realEwayBillNumber,
  sealTransport,
} from './eway-bill-shared';

/**
 * RX-25: e-way bill by manual bulk upload (docs/tax/eway-bill-bulk.md).
 *
 *  1. **Documents**: the invoices that move goods above the state threshold
 *     (B2B tax invoices today: an invoice number, a customer with a valid
 *     GSTIN, app orders under s.9(5) excluded), for every outlet on the
 *     caller's GSTIN that the caller manages (`sameGstinBusinesses`, then the
 *     caller's own membership), with the threshold applied, status, transport
 *     and what blocks each from the file. Transfers (RX-09/RX-11) plug in as
 *     the `transfer` source.
 *  2. **Transport**: Part-B (vehicle, mode, transport document) and the
 *     transporter, saved per document (encrypted). After the number exists, a
 *     vehicle change waits for the Part-B file.
 *  3. **Export**: the portal's bulk-generation JSON for up to
 *     {@link EWAY_BILL_BULK_FILE_MAX_DOCS} ready documents (`ewb_portal`
 *     channel; a supplier on e-invoicing sends them with the IRN instead),
 *     each recorded `exported` with its value (no copy of the buyer); and the bulk
 *     vehicle-update JSON for the Part-B changes.
 *  4. **Import**: the portal's result; each row is matched to a document of
 *     this GSTIN by e-way bill number, else number + type (+ date). The
 *     number, date and validity are stored and the order's
 *     `eway_bill_number` set (it prints on the invoice). Re-importing changes
 *     nothing; refusals are `failed`; cancellations `cancelled`; a Part-B
 *     result updates the validity.
 *  5. **Cancel**: within 24 h of generation a bill can be marked for
 *     cancellation; the cancel list is the portal's cancel body per bill;
 *     the import (or the owner's confirmation) makes it `cancelled`.
 *  6. **Manual**: one number keyed on the portal, recorded by hand.
 *
 * Never logs a payload, a row, a buyer or a vehicle: logs carry counts and
 * ids only. `orders` rows are written with raw SQL so `updated_at` (the
 * till's `expectedUpdatedAt` token) doesn't move under a cashier.
 */

/**
 * Who changes an e-way bill (transport details, a hand-keyed number, a
 * cancellation), here and on a sibling outlet: MANAGER and above.
 */
export const EWAY_BILL_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
];

/**
 * QA-F3 (ACC-2): who reads the documents, downloads the portal files
 * (generation, Part-B, cancel list) and imports the portal result: the
 * managers plus ACCOUNTANT (bookkeeping, retail-erp-plan lane D). STAFF never.
 */
export const EWAY_BILL_FILE_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.ACCOUNTANT,
];

const LIST_LIMIT = 2000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface EwayBillRange {
  from: string;
  to: string;
}

interface Outlet {
  id: string;
  name: string;
  type: string;
  timezone: string;
  address: unknown;
  legalName: string;
}

interface Ctx {
  businessId: string;
  gstin: string;
  stateCode: string;
  /** The GSTIN is on e-invoicing: B2B invoices take the IRP channel. */
  einvoicing: boolean;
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

interface StoredDoc {
  id: string;
  businessId: string;
  sourceKind: string;
  sourceId: string;
  status: string;
  channel: string;
  ewbNo: string | null;
  ewbDate: Date | null;
  validUntil: Date | null;
  distanceKm: number | null;
  transport: string | null;
  partBPending: boolean;
  partBReason: string | null;
  lastError: string | null;
}

export interface EwayBillCandidate {
  outletId: string;
  outletName: string;
  sourceKind: EwayBillSourceKind;
  sourceId: string;
  orderId: string | null;
  docType: EwayBillDocType;
  docNumber: string;
  docDate: string;
  value: number;
  consignmentValue: number;
  required: boolean;
  interState: boolean;
  threshold: number | null;
  checkNotifiedGoods: boolean;
  ruleNote: string | null;
  channel: EwayBillChannel;
  /** IRP channel: the invoice already has its IRN (generate by IRN on the portal). */
  byIrn: boolean;
  /** The order was cancelled after its e-way bill: cancel the bill too. */
  orderCancelled: boolean;
  status: 'pending' | EwayBillDocumentStatus;
  documentId: string | null;
  ewbNo: string | null;
  ewbDate: Date | null;
  validUntil: Date | null;
  distanceKm: number | null;
  transport: EwayBillTransport | null;
  partBPending: boolean;
  partBReason: string | null;
  lastError: string | null;
  cancellable: boolean;
  problems: EwayBillProblem[];
  /** Not returned to clients. */
  build: EwbBuildResult;
  valueDec: Dec;
}

export type PublicEwayBillCandidate = Omit<
  EwayBillCandidate,
  'build' | 'valueDec'
>;

export interface EwayBillDocumentsView {
  gstin: string;
  einvoicing: boolean;
  outlets: Array<{ id: string; name: string }>;
  from: string;
  to: string;
  documents: PublicEwayBillCandidate[];
  counts: Record<'pending' | EwayBillDocumentStatus, number> & {
    ready: number;
    blocked: number;
    partB: number;
  };
}

export interface EwayBillExportResult {
  fileName: string;
  documentCount: number;
  remaining: number;
  blocked: number;
  documentIds: string[];
  file: EwbBulkFile;
}

export interface EwayBillPartBExportResult {
  fileName: string;
  documentCount: number;
  documentIds: string[];
  file: EwbVehicleFile;
}

export interface EwayBillImportRowResult {
  row: number;
  docNumber: string | null;
  docType: EwayBillDocType | null;
  outcome: EwayBillImportOutcome;
  error: EwayBillImportRowError | null;
  documentId: string | null;
}

export interface EwayBillImportResult {
  rows: number;
  counts: Record<EwayBillImportOutcome, number>;
  results: EwayBillImportRowResult[];
}

export interface EwayBillTransportInput {
  distanceKm: number;
  mode: EwayBillTransport['mode'];
  vehicleNo?: string | null;
  vehicleType?: EwayBillTransport['vehicleType'];
  transporterId?: string | null;
  transporterName?: string | null;
  transDocNo?: string | null;
  transDocDate?: string | null;
  /** After the number exists: why the vehicle changed (`1`..`4`). */
  partBReason?: string | null;
}

function daysBetween(from: string, to: string): number {
  return (
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
    86_400_000
  );
}

/** Free text for a stored remark: no phone or email, the portal's 50 characters. */
function scrubRemark(text: string): string {
  return text
    .replace(/"/g, "'")
    .replace(/\S+@\S+/g, '[email]')
    .replace(/\+?\d[\d\s().-]{5,}\d/g, '[number]')
    .trim()
    .slice(0, 50);
}

function sameTransport(
  a: EwayBillTransport | null,
  b: EwayBillTransport | null,
): boolean {
  const k = (t: EwayBillTransport | null) =>
    t
      ? [t.mode, t.vehicleNo, t.vehicleType, t.transDocNo, t.transDocDate]
          .map((v) => v ?? '')
          .join('|')
      : '';
  return k(a) === k(b);
}

@Injectable()
export class EwayBillService {
  private readonly logger = new Logger(EwayBillService.name);
  private readonly provider: EwayBillProvider;

  constructor(
    private readonly prisma: PrismaService,
    private readonly taxService: TaxService,
    @Optional()
    @Inject(EWAY_BILL_PROVIDER)
    provider?: EwayBillProvider,
  ) {
    this.provider = provider ?? MANUAL_EWB_PROVIDER;
  }

  /** `manual_upload` today; a bound GSP says `gsp`. */
  get mode(): EwayBillProvider['mode'] {
    return this.provider.mode;
  }

  // ── Scope ────────────────────────────────────────────────────────────

  /**
   * The caller's GSTIN and the outlets on it they manage: this business,
   * plus the `sameGstinBusinesses` siblings (same owner / same franchise
   * company) where the caller is the owner or an active member in one of
   * `roles` (MANAGER+ by default; the file flow passes
   * `EWAY_BILL_FILE_ROLES`), still on this GSTIN, active and with the
   * `einvoice` feature on.
   */
  private async context(
    businessId: string,
    userId: string,
    roles: readonly string[] = EWAY_BILL_ROLES,
  ): Promise<Ctx> {
    const settings = await this.taxService.getSettings(businessId);
    const gstin =
      settings.enabled && settings.regime === 'gst_india'
        ? checkGstin(settings.registrationNumber)
        : null;
    if (!gstin || !gstin.valid) {
      throw new ConflictException({
        code: 'EWAY_BILL_NO_GSTIN',
        message:
          'E-way bill files need GST turned on with a valid GSTIN in Settings › Tax.',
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
            role: { in: [...roles] },
          },
          select: { businessId: true },
        })
      : [];
    const allowed = new Set(managed.map((m) => m.businessId));
    for (const s of siblings) if (s.ownerId === userId) allowed.add(s.id);
    const ids = [businessId, ...siblingIds.filter((id) => allowed.has(id))];
    // QA-F3: where this caller may cancel (owner or MANAGER+).
    const memberRows = await this.prisma.businessUser.findMany({
      where: { userId, businessId: { in: ids }, status: 'active' },
      select: { businessId: true, role: true },
    });
    const cancelOutlets = new Set(
      memberRows
        .filter((m) => (EWAY_BILL_ROLES as readonly string[]).includes(m.role))
        .map((m) => m.businessId),
    );
    if (!memberRows.some((m) => m.businessId === businessId)) {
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
    for (const r of rows) if (r.ownerId === userId) cancelOutlets.add(r.id);
    const outlets = ids
      .map((id) => rows.find((r) => r.id === id))
      .filter((r): r is NonNullable<typeof r> => !!r)
      .filter(
        (r) =>
          r.id === businessId ||
          (registeredGstinOf(r.settings) === gstin.gstin &&
            r.status === 'active' &&
            r.enabledFeatures.includes('einvoice')),
      )
      .map((r) => {
        const tax = ((r.settings as Record<string, unknown> | null)?.tax ??
          {}) as { legalName?: unknown };
        return {
          id: r.id,
          name: r.name,
          type: r.type,
          timezone: r.timezone || 'Asia/Kolkata',
          address: r.address,
          legalName:
            typeof tax.legalName === 'string' && tax.legalName.trim()
              ? tax.legalName.trim()
              : r.name,
        };
      });
    return {
      businessId,
      gstin: gstin.gstin,
      stateCode: gstin.stateCode,
      einvoicing: settings.gstConfig?.eInvoiceEnabled === true,
      outlets,
      cancelOutlets,
    };
  }

  private assertRange(range: EwayBillRange): void {
    const ok =
      DAY.test(range.from ?? '') &&
      DAY.test(range.to ?? '') &&
      range.from <= range.to &&
      daysBetween(range.from, range.to) < EWAY_BILL_RANGE_MAX_DAYS;
    if (!ok) {
      throw new BadRequestException({
        code: 'EWAY_BILL_RANGE_INVALID',
        message: `Pick a range of up to ${EWAY_BILL_RANGE_MAX_DAYS} days.`,
        details: { maxDays: EWAY_BILL_RANGE_MAX_DAYS },
      });
    }
  }

  // ── 1. Documents ─────────────────────────────────────────────────────

  private sellerOf(ctx: Ctx, outlet: Outlet): EwbParty {
    const a = addressOf(outlet.address);
    return {
      gstin: ctx.gstin,
      legalName: outlet.legalName,
      address1: a.street,
      place: a.city,
      pin: a.postalCode,
      stateCode: ctx.stateCode,
    };
  }

  private buyerOf(b: Buyer): EwbParty {
    const a = addressOf(b.address);
    return {
      gstin: b.gstin,
      legalName: b.name,
      address1: a.street,
      place: a.city,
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

  /**
   * The `order` source: one outlet's B2B tax invoices in the range (or the
   * given orders), each with its e-way bill requirement and row. Other
   * sources (`transfer`, RX-09/RX-11) add their own method and join
   * {@link candidates}; the file, import, cancel and print don't change.
   */
  private async orderCandidates(
    ctx: Ctx,
    outlet: Outlet,
    scope: { range: EwayBillRange } | { orderIds: string[] },
  ): Promise<EwayBillCandidate[]> {
    const tz = outlet.timezone;
    const where =
      'range' in scope
        ? invoiceWindowWhere(
            outlet.id,
            {
              start: parseDateOnlyInTz(scope.range.from, tz),
              end: new Date(
                parseDateOnlyInTz(scope.range.to, tz).getTime() + 86_400_000,
              ),
            },
            'INR',
          )
        : {
            businessId: outlet.id,
            deletedAt: null,
            id: { in: scope.orderIds },
          };
    const orders = await this.prisma.order.findMany({
      where: {
        ...where,
        invoiceNumber: { not: null },
        customerId: { not: null },
        taxRegime: { not: 'ecom_9_5' },
      },
      select: {
        id: true,
        status: true,
        invoiceNumber: true,
        invoicedAt: true,
        createdAt: true,
        customerId: true,
        pricing: true,
        items: true,
        irn: true,
      },
      orderBy: [{ invoicedAt: 'asc' }, { createdAt: 'asc' }],
      take: LIST_LIMIT,
    });
    if (orders.length === 0) return [];
    const buyers = await this.buyersOf(
      outlet.id,
      orders.map((o) => o.customerId),
    );
    const docs = await this.prisma.ewayBillDocument.findMany({
      where: {
        businessId: outlet.id,
        sourceKind: 'order',
        sourceId: { in: orders.map((o) => o.id) },
      },
      select: STORED_SELECT,
    });
    const docOf = (id: string) => docs.find((d) => d.sourceId === id) ?? null;
    const seller = this.sellerOf(ctx, outlet);
    const defaultHsn = defaultHsnFor(outlet.type);
    const out: EwayBillCandidate[] = [];
    for (const o of orders) {
      const buyer = o.customerId ? buyers.get(o.customerId) : undefined;
      if (!buyer || !o.invoiceNumber) continue;
      // A cancelled order is listed only while its e-way bill stands (to be
      // cancelled on the portal within 24 hours).
      const cancelledOrder = o.status === 'cancelled';
      const live = docOf(o.id);
      if (
        cancelledOrder &&
        !(live?.status === 'generated' || live?.status === 'cancel_requested')
      ) {
        continue;
      }
      const lines = invoiceLines(o.pricing, o.items, defaultHsn);
      const party = this.buyerOf(buyer);
      const value = dec((o.pricing as { total?: unknown } | null)?.total);
      const need = ewayBillRequirement(
        ewbValueLines(lines),
        seller.stateCode,
        party.stateCode,
        ewbExtraValue(lines, value),
      );
      const docDate = formatDateOnlyInTz(o.invoicedAt ?? o.createdAt, tz);
      const doc = docOf(o.id);
      const transport = openTransport(doc?.transport);
      const channel: EwayBillChannel = ctx.einvoicing ? 'irp' : 'ewb_portal';
      const build = buildEwbBill({
        docType: 'INV',
        subSupplyType: EWAY_BILL_SUB_SUPPLY.supply,
        docNumber: o.invoiceNumber,
        docDate,
        seller,
        buyer: party,
        lines,
        otherCharges: invoiceOtherCharges(o.pricing),
        value,
        distanceKm: doc?.distanceKm ?? null,
        transport,
      });
      // The IRP checks the invoice itself (RX-24); only the transport
      // details are this screen's to fix.
      const problems =
        channel === 'irp'
          ? ewayBillTransportProblems(doc?.distanceKm ?? null, transport)
          : build.problems;
      out.push(
        this.candidate(ctx, outlet, {
          sourceKind: 'order',
          sourceId: o.id,
          orderId: o.id,
          docType: 'INV',
          docNumber: o.invoiceNumber,
          docDate,
          value,
          need,
          channel,
          byIrn: channel === 'irp' && !!o.irn,
          orderCancelled: cancelledOrder,
          doc,
          transport,
          problems,
          build,
        }),
      );
    }
    return out;
  }

  /**
   * RX-09/RX-11 `transfer` source: one outlet's dispatched transfers in the
   * range (or the given ones). A same-GSTIN delivery challan moves goods for
   * own use (`CHL`, sub-supply 5, value at cost, no tax); an inter-GSTIN
   * transfer invoice is a supply (`INV`, sub-supply 1, its rates and heads)
   * and, on e-invoicing, goes with its IRN (the `irp` channel) like any B2B
   * invoice. The buyer is the receiving outlet of the same entity.
   */
  private async transferCandidates(
    ctx: Ctx,
    outlet: Outlet,
    scope: { range: EwayBillRange } | { transferIds: string[] },
  ): Promise<EwayBillCandidate[]> {
    const days =
      'range' in scope
        ? {
            gte: new Date(`${scope.range.from}T00:00:00.000Z`),
            lte: new Date(`${scope.range.to}T00:00:00.000Z`),
          }
        : null;
    const rows = await this.prisma.stockTransfer.findMany({
      where: {
        businessId: outlet.id,
        ...(days
          ? {}
          : { id: { in: (scope as { transferIds: string[] }).transferIds } }),
        OR: [
          {
            documentKind: 'challan',
            challanNumber: { not: null },
            ...(days ? { challanDate: days } : {}),
          },
          {
            documentKind: 'invoice',
            invoiceNumber: { not: null },
            ...(days ? { invoiceDate: days } : {}),
          },
        ],
      },
      select: {
        id: true,
        toBusinessId: true,
        documentKind: true,
        gstin: true,
        toGstin: true,
        challanNumber: true,
        challanDate: true,
        invoiceNumber: true,
        invoiceDate: true,
        valueSent: true,
        invoiceTotal: true,
        lines: {
          select: {
            id: true,
            name: true,
            hsnCode: true,
            qtySentBase: true,
            valueSent: true,
            gstRate: true,
            taxableValue: true,
            cgstAmount: true,
            sgstAmount: true,
            igstAmount: true,
          },
          orderBy: { lineNo: 'asc' },
        },
      },
      orderBy: { createdAt: 'asc' },
      take: LIST_LIMIT,
    });
    if (rows.length === 0) return [];
    const buyers = await transferBuyers(
      this.prisma,
      rows.map((r) => r.toBusinessId),
    );
    const docs = await this.prisma.ewayBillDocument.findMany({
      where: {
        businessId: outlet.id,
        sourceKind: 'transfer',
        sourceId: { in: rows.map((r) => r.id) },
      },
      select: STORED_SELECT,
    });
    const seller = this.sellerOf(ctx, outlet);
    const out: EwayBillCandidate[] = [];
    const zero = new Prisma.Decimal(0);
    for (const r of rows) {
      const invoice = r.documentKind === 'invoice';
      const number = invoice ? r.invoiceNumber : r.challanNumber;
      const date = invoice ? r.invoiceDate : r.challanDate;
      const buyerGstin = invoice ? r.toGstin : (r.gstin ?? ctx.gstin);
      if (!number || !date || !buyerGstin) continue;
      const b = buyers.get(r.toBusinessId);
      const a = addressOf(b?.address);
      const party: EwbParty = {
        gstin: buyerGstin,
        legalName: b?.name ?? '',
        address1: a.street,
        place: a.city,
        pin: a.postalCode,
        stateCode: buyerGstin.slice(0, 2),
      };
      const lines = r.lines
        .filter((l) => (invoice ? l.taxableValue.gt(0) : l.valueSent.gt(0)))
        .map((l) => ({
          itemId: l.id,
          name: l.name,
          hsn: l.hsnCode,
          quantity: (l.qtySentBase ?? zero).toNumber(),
          taxableValue: invoice ? l.taxableValue : l.valueSent,
          rate: invoice ? l.gstRate.toNumber() : 0,
          cgst: invoice ? l.cgstAmount : zero,
          sgst: invoice ? l.sgstAmount : zero,
          igst: invoice ? l.igstAmount : zero,
          cess: zero,
        }));
      const value = invoice ? r.invoiceTotal : r.valueSent;
      const need = ewayBillRequirement(
        ewbValueLines(lines),
        seller.stateCode,
        party.stateCode,
        ewbExtraValue(lines, value),
      );
      const docDate = date.toISOString().slice(0, 10);
      const doc = docs.find((d) => d.sourceId === r.id) ?? null;
      const transport = openTransport(doc?.transport);
      const channel: EwayBillChannel =
        invoice && ctx.einvoicing ? 'irp' : 'ewb_portal';
      const docType: EwayBillDocType = invoice ? 'INV' : 'CHL';
      const build = buildEwbBill({
        docType,
        subSupplyType: invoice
          ? EWAY_BILL_SUB_SUPPLY.supply
          : EWAY_BILL_SUB_SUPPLY.ownUse,
        docNumber: number,
        docDate,
        seller,
        buyer: party,
        lines,
        otherCharges: zero,
        value,
        distanceKm: doc?.distanceKm ?? null,
        transport,
      });
      out.push(
        this.candidate(ctx, outlet, {
          sourceKind: 'transfer',
          sourceId: r.id,
          orderId: null,
          docType,
          docNumber: number,
          docDate,
          value,
          need,
          channel,
          byIrn: false,
          orderCancelled: false,
          doc,
          transport,
          problems:
            channel === 'irp'
              ? ewayBillTransportProblems(doc?.distanceKm ?? null, transport)
              : build.problems,
          build,
        }),
      );
    }
    return out;
  }

  private candidate(
    _ctx: Ctx,
    outlet: Outlet,
    c: {
      sourceKind: EwayBillSourceKind;
      sourceId: string;
      orderId: string | null;
      docType: EwayBillDocType;
      docNumber: string;
      docDate: string;
      value: Dec;
      need: ReturnType<typeof ewayBillRequirement>;
      channel: EwayBillChannel;
      byIrn: boolean;
      orderCancelled: boolean;
      doc: StoredDoc | null;
      transport: EwayBillTransport | null;
      problems: EwayBillProblem[];
      build: EwbBuildResult;
    },
    now: Date = new Date(),
  ): EwayBillCandidate {
    const doc = c.doc;
    const status =
      (doc?.status as EwayBillDocumentStatus | undefined) ?? 'pending';
    return {
      outletId: outlet.id,
      outletName: outlet.name,
      sourceKind: c.sourceKind,
      sourceId: c.sourceId,
      orderId: c.orderId,
      docType: c.docType,
      docNumber: c.docNumber,
      docDate: c.docDate,
      value: c.value.toDecimalPlaces(2).toNumber(),
      consignmentValue: c.need.consignmentValue,
      required: c.need.required,
      interState: c.need.interState,
      threshold: c.need.threshold,
      checkNotifiedGoods: c.need.checkNotifiedGoods,
      ruleNote: c.need.note,
      channel:
        (doc?.ewbNo ? (doc.channel as EwayBillChannel) : null) ?? c.channel,
      byIrn: c.byIrn,
      orderCancelled: c.orderCancelled,
      status,
      documentId: doc?.id ?? null,
      ewbNo: doc?.ewbNo ?? null,
      ewbDate: doc?.ewbDate ?? null,
      validUntil: doc?.validUntil ?? null,
      distanceKm: doc?.distanceKm ?? null,
      transport: c.transport,
      partBPending: doc?.partBPending ?? false,
      partBReason: doc?.partBReason ?? null,
      lastError: doc?.lastError ?? null,
      cancellable:
        status === 'generated' && ewayBillCancellable(doc?.ewbDate, now),
      problems: c.problems,
      build: c.build,
      valueDec: c.value,
    };
  }

  private async candidates(
    ctx: Ctx,
    range: EwayBillRange,
    all = false,
  ): Promise<EwayBillCandidate[]> {
    const out: EwayBillCandidate[] = [];
    for (const outlet of ctx.outlets) {
      const rows = [
        ...(await this.orderCandidates(ctx, outlet, { range })),
        ...(await this.transferCandidates(ctx, outlet, { range })),
      ];
      // Below the threshold an invoice is listed only when asked for, or
      // once the owner has opted it in (a row exists).
      out.push(...rows.filter((c) => all || c.required || c.documentId));
    }
    return out.sort(
      (a, b) =>
        a.docDate.localeCompare(b.docDate) ||
        a.docType.localeCompare(b.docType) ||
        a.docNumber.localeCompare(b.docNumber),
    );
  }

  async documents(
    businessId: string,
    userId: string,
    range: EwayBillRange & { all?: boolean },
  ): Promise<EwayBillDocumentsView> {
    this.assertRange(range);
    const ctx = await this.context(businessId, userId, EWAY_BILL_FILE_ROLES);
    const all = await crossOutlet(() =>
      this.candidates(ctx, range, !!range.all),
    );
    const counts = {
      pending: 0,
      draft: 0,
      exported: 0,
      generated: 0,
      failed: 0,
      cancel_requested: 0,
      cancelled: 0,
      ready: 0,
      blocked: 0,
      partB: 0,
    };
    for (const c of all) {
      counts[c.status] += 1;
      if (c.partBPending && c.status === 'generated') counts.partB += 1;
      if (this.waiting(c, true) && c.channel === 'ewb_portal') {
        if (c.problems.length) counts.blocked += 1;
        else counts.ready += 1;
      }
    }
    return {
      gstin: ctx.gstin,
      einvoicing: ctx.einvoicing,
      outlets: ctx.outlets.map((o) => ({ id: o.id, name: o.name })),
      from: range.from,
      to: range.to,
      documents: all.map(publicCandidate),
      counts,
    };
  }

  /** Waiting for a number: never exported, refused, or (on request) exported. */
  private waiting(c: EwayBillCandidate, includeExported: boolean): boolean {
    return (
      c.status === 'pending' ||
      c.status === 'draft' ||
      c.status === 'failed' ||
      (includeExported && c.status === 'exported')
    );
  }

  /** One source of an outlet on the caller's GSTIN, or 404. */
  private async findSource(
    ctx: Ctx,
    sourceKind: string,
    sourceId: string,
  ): Promise<EwayBillCandidate> {
    if (sourceKind === 'order') {
      const order = await this.prisma.order.findFirst({
        where: {
          id: sourceId,
          businessId: { in: ctx.outlets.map((o) => o.id) },
          deletedAt: null,
        },
        select: { id: true, businessId: true },
      });
      const outlet = order
        ? ctx.outlets.find((o) => o.id === order.businessId)
        : undefined;
      if (order && outlet) {
        const [found] = await this.orderCandidates(ctx, outlet, {
          orderIds: [order.id],
        });
        if (found) return found;
      }
    }
    if (sourceKind === 'transfer') {
      const t = await this.prisma.stockTransfer.findFirst({
        where: {
          id: sourceId,
          businessId: { in: ctx.outlets.map((o) => o.id) },
        },
        select: { id: true, businessId: true },
      });
      const outlet = t
        ? ctx.outlets.find((o) => o.id === t.businessId)
        : undefined;
      if (t && outlet) {
        const [found] = await this.transferCandidates(ctx, outlet, {
          transferIds: [t.id],
        });
        if (found) return found;
      }
    }
    throw new NotFoundException({
      code: 'EWAY_BILL_DOCUMENT_NOT_FOUND',
      message:
        'This is not an invoice that moves goods on this GSTIN (an issued B2B tax invoice).',
    });
  }

  // ── 2. Transport ─────────────────────────────────────────────────────

  /**
   * Save one document's transport details (Part-B and transporter). Before
   * the number exists the document becomes `draft` (back from `exported`
   * or `failed`: the file must be made again). After, a vehicle change
   * waits for the Part-B file; the distance and Part-A stay as reported.
   */
  async saveTransport(
    businessId: string,
    userId: string,
    sourceKind: string,
    sourceId: string,
    input: EwayBillTransportInput,
  ) {
    const transport = cleanTransport({
      mode: input.mode,
      vehicleNo: input.vehicleNo,
      vehicleType: input.vehicleType ?? null,
      transporterId: input.transporterId,
      transporterName: input.transporterName,
      transDocNo: input.transDocNo,
      transDocDate: input.transDocDate,
    });
    const problems = ewayBillTransportProblems(input.distanceKm, transport);
    if (problems.length) {
      throw new BadRequestException({
        code: 'EWAY_BILL_TRANSPORT_INVALID',
        message:
          'Check the transport details: the distance, the vehicle number or transporter GSTIN, and the transport document for rail or air.',
        details: { problems },
      });
    }
    const ctx = await this.context(businessId, userId);
    return crossOutlet(async () => {
      const c = await this.findSource(ctx, sourceKind, sourceId);
      const key = {
        businessId: c.outletId,
        sourceKind: c.sourceKind,
        sourceId: c.sourceId,
      };
      const existing = await this.prisma.ewayBillDocument.findUnique({
        where: { businessId_sourceKind_sourceId: key },
        select: STORED_SELECT,
      });
      if (existing?.status === 'cancel_requested') {
        throw new ConflictException({
          code: 'EWAY_BILL_LOCKED',
          message: 'This e-way bill is being cancelled.',
        });
      }
      // A cancelled bill is replaced by a new one: the row starts again as a
      // draft (the audit trail keeps the cancellation).
      const replacing = existing?.status === 'cancelled';
      const replacedNo = replacing ? (existing?.ewbNo ?? null) : null;
      let data: Prisma.EwayBillDocumentUncheckedUpdateInput;
      if (existing?.ewbNo && !replacing) {
        // Part-A is fixed once the number exists: only Part-B moves.
        const before = openTransport(existing.transport);
        const changed = !sameTransport(before, transport);
        const reason = String(
          input.partBReason ?? (ewayBillHasPartB(before) ? '1' : '4'),
        );
        if (!(reason in EWAY_BILL_PART_B_REASONS)) {
          throw new BadRequestException('partBReason must be 1, 2, 3 or 4');
        }
        if (changed && !ewayBillHasPartB(transport)) {
          throw new ConflictException({
            code: 'EWAY_BILL_LOCKED',
            message:
              'A vehicle change needs the new vehicle number or transport document.',
          });
        }
        data = {
          transport: sealTransport({
            ...transport,
            transporterId: before?.transporterId ?? transport.transporterId,
          }),
          ...(changed && {
            partBPending: true,
            partBReason: reason,
          }),
        };
      } else {
        data = {
          status: 'draft',
          channel: c.channel,
          distanceKm: input.distanceKm,
          transport: sealTransport(transport),
          lastError: null,
          sellerGstin: ctx.gstin,
          docType: c.docType,
          docNumber: c.docNumber,
          docDate: new Date(`${c.docDate}T00:00:00Z`),
          orderId: c.orderId,
          payloadTotal: c.valueDec.toDecimalPlaces(2),
          ...(replacing && {
            ewbNo: null,
            ewbDate: null,
            validUntil: null,
            origin: null,
            partBPending: false,
            partBReason: null,
            partBExportedAt: null,
            partBUpdatedAt: null,
            cancelReason: null,
            cancelRemark: null,
            cancelRequestedAt: null,
            cancelledAt: null,
          }),
        };
      }
      const row = await this.prisma.$transaction(async (tx) => {
        if (existing) {
          await this.writeDoc(
            tx,
            existing,
            data as Prisma.EwayBillDocumentUncheckedUpdateManyInput,
          );
        }
        const saved = existing
          ? await tx.ewayBillDocument.findFirstOrThrow({
              where: { id: existing.id, businessId: c.outletId },
              select: { id: true, status: true, partBPending: true },
            })
          : await tx.ewayBillDocument.create({
              data: {
                ...key,
                createdBy: userId,
                ...(data as Prisma.EwayBillDocumentUncheckedCreateInput),
              },
              select: { id: true, status: true, partBPending: true },
            });
        await tx.auditLog.create({
          data: {
            businessId: c.outletId,
            userId,
            action: 'tax.eway_bill_transport_saved',
            resource: 'eway_bill_document',
            resourceId: saved.id,
            details: {
              documentId: saved.id,
              orderId: c.orderId,
              partBPending: saved.partBPending,
              ...(replacing && { replaces: replacedNo }),
            } as object,
          },
        });
        return saved;
      });
      return {
        id: row.id,
        status: row.status as EwayBillDocumentStatus,
        partBPending: row.partBPending,
      };
    });
  }

  // ── 3. Export ────────────────────────────────────────────────────────

  async exportBulk(
    businessId: string,
    userId: string,
    input: EwayBillRange & { includeExported?: boolean },
  ): Promise<EwayBillExportResult> {
    this.assertRange(input);
    const ctx = await this.context(businessId, userId, EWAY_BILL_FILE_ROLES);
    return crossOutlet(() => this.exportFor(ctx, businessId, userId, input));
  }

  private async exportFor(
    ctx: Ctx,
    businessId: string,
    userId: string,
    input: EwayBillRange & { includeExported?: boolean },
  ): Promise<EwayBillExportResult> {
    const all = await this.candidates(ctx, input);
    const waiting = all.filter(
      (c) =>
        c.channel === 'ewb_portal' && this.waiting(c, !!input.includeExported),
    );
    const ready = waiting.filter(
      (c) => c.problems.length === 0 && c.build.bill && c.documentId,
    );
    const blocked = waiting.length - ready.length;
    if (ready.length === 0) {
      throw new ConflictException({
        code: 'EWAY_BILL_NOTHING_TO_EXPORT',
        message:
          blocked > 0
            ? 'Every waiting document needs its transport details or a fix before it can go in the file.'
            : 'No document in this range is waiting for an e-way bill.',
        details: { blocked },
      });
    }
    const batch = ready.slice(0, EWAY_BILL_BULK_FILE_MAX_DOCS);
    const now = new Date();
    const written = await this.prisma.$transaction(async (tx) => {
      const out: Array<{ id: string; bill: EwbBill; outletId: string }> = [];
      for (const c of batch) {
        const bill = c.build.bill!;
        // Only a document still waiting for a number is (re)written: an
        // import that committed since the list was read keeps its number.
        const moved = await tx.ewayBillDocument.updateMany({
          where: {
            id: c.documentId!,
            businessId: c.outletId,
            status: { in: ['draft', 'exported', 'failed'] },
            ewbNo: null,
          },
          data: {
            status: 'exported',
            // The entry is rebuilt from the invoice on every export: no
            // second copy of the buyer is kept (only its value, to match).
            payload: null,
            payloadTotal: new Prisma.Decimal(bill.totInvValue as number),
            exportedAt: now,
            lastError: null,
            exportCount: { increment: 1 },
          },
        });
        if (moved.count === 0) continue;
        out.push({ id: c.documentId!, bill, outletId: c.outletId });
      }
      const byOutlet = new Map<string, number>();
      for (const w of out) {
        byOutlet.set(w.outletId, (byOutlet.get(w.outletId) ?? 0) + 1);
      }
      for (const [outletId, documents] of byOutlet) {
        await tx.auditLog.create({
          data: {
            businessId: outletId,
            userId,
            action: 'tax.eway_bill_exported',
            resource: 'eway_bill_document',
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
        code: 'EWAY_BILL_NOTHING_TO_EXPORT',
        message:
          'These documents got their numbers meanwhile. Reload the list.',
        details: { blocked },
      });
    }
    this.logger.log(
      `e-way bill bulk file for ${businessId}: ${written.length} document(s), ${blocked} blocked`,
    );
    return {
      fileName: `ewaybill-${ctx.gstin}-${input.from}-to-${input.to}.json`,
      documentCount: written.length,
      remaining: ready.length - batch.length,
      blocked,
      documentIds: written.map((w) => w.id),
      file: ewbBulkFile(written.map((w) => w.bill)),
    };
  }

  /**
   * The portal's bulk vehicle-update JSON for every e-way bill on the
   * caller's GSTIN with a vehicle change waiting (re-export includes ones
   * already in a file until the portal's result is imported).
   */
  async exportPartB(
    businessId: string,
    userId: string,
  ): Promise<EwayBillPartBExportResult> {
    const ctx = await this.context(businessId, userId, EWAY_BILL_FILE_ROLES);
    return crossOutlet(async () => {
      const docs = await this.prisma.ewayBillDocument.findMany({
        where: {
          businessId: { in: ctx.outlets.map((o) => o.id) },
          sellerGstin: ctx.gstin,
          status: 'generated',
          partBPending: true,
          ewbNo: { not: null },
        },
        select: {
          id: true,
          businessId: true,
          ewbNo: true,
          transport: true,
          partBReason: true,
        },
        orderBy: { ewbDate: 'asc' },
        take: EWAY_BILL_BULK_FILE_MAX_DOCS,
      });
      const updates = docs.flatMap((d) => {
        const t = openTransport(d.transport);
        const outlet = ctx.outlets.find((o) => o.id === d.businessId);
        if (!t || !outlet || !ewayBillHasPartB(t)) return [];
        return [
          {
            id: d.id,
            outletId: d.businessId,
            update: buildEwbVehicleUpdate({
              ewbNo: d.ewbNo!,
              transport: t,
              fromPlace: addressOf(outlet.address).city,
              fromStateCode: ctx.stateCode,
              reason: (d.partBReason ?? '1') as EwayBillPartBReason,
            }),
          },
        ];
      });
      if (updates.length === 0) {
        throw new ConflictException({
          code: 'EWAY_BILL_NOTHING_TO_EXPORT',
          message: 'No e-way bill has a vehicle change waiting.',
          details: { blocked: docs.length },
        });
      }
      const now = new Date();
      await this.prisma.$transaction(async (tx) => {
        for (const u of updates) {
          await tx.ewayBillDocument.updateMany({
            where: { id: u.id, businessId: u.outletId },
            data: { partBExportedAt: now },
          });
        }
        await tx.auditLog.create({
          data: {
            businessId,
            userId,
            action: 'tax.eway_bill_part_b_exported',
            resource: 'eway_bill_document',
            details: { documents: updates.length } as object,
          },
        });
      });
      this.logger.log(
        `e-way bill Part-B file for ${businessId}: ${updates.length} update(s)`,
      );
      return {
        fileName: `ewaybill-partb-${ctx.gstin}-${now.toISOString().slice(0, 10)}.json`,
        documentCount: updates.length,
        documentIds: updates.map((u) => u.id),
        file: ewbVehicleFile(
          ctx.gstin,
          updates.map((u) => u.update),
        ),
      };
    });
  }

  // ── 4. Import ────────────────────────────────────────────────────────

  async importResponse(
    businessId: string,
    userId: string,
    file: { buffer: Buffer; originalname?: string; size?: number } | undefined,
  ): Promise<EwayBillImportResult> {
    if (!file?.buffer?.length) {
      throw new BadRequestException({
        code: 'EWAY_BILL_IMPORT_UNREADABLE',
        message:
          'Choose the result file you downloaded from the e-way bill portal.',
      });
    }
    if (file.buffer.length > EWAY_BILL_IMPORT_MAX_BYTES) {
      throw new PayloadTooLargeException({
        code: 'EWAY_BILL_IMPORT_TOO_LARGE',
        message:
          'This file is too large. Upload the portal’s result for one bulk file at a time.',
        details: { maxBytes: EWAY_BILL_IMPORT_MAX_BYTES },
      });
    }
    const ctx = await this.context(businessId, userId, EWAY_BILL_FILE_ROLES);
    let rows: EwbResponseRow[];
    try {
      rows = await parseEwbResponse(file.buffer, file.originalname ?? '');
    } catch (e) {
      if (e instanceof EwbResponseUnreadable) {
        throw new BadRequestException({
          code: 'EWAY_BILL_IMPORT_UNREADABLE',
          message:
            'Luna could not read e-way bill numbers from this file. Upload the JSON, CSV or Excel result the e-way bill portal gave for the bulk file.',
        });
      }
      throw e;
    }
    const results: EwayBillImportRowResult[] = [];
    for (const row of rows) {
      results.push(await crossOutlet(() => this.importRow(ctx, userId, row)));
    }
    const counts = {
      generated: 0,
      updated: 0,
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
        action: 'tax.eway_bill_imported',
        resource: 'eway_bill_document',
        details: { rows: rows.length, ...counts } as object,
      },
    });
    this.logger.log(
      `e-way bill import for ${businessId}: ${rows.length} row(s), ${counts.generated} generated, ${counts.updated} updated, ${counts.unchanged} unchanged, ${counts.cancelled} cancelled, ${counts.failed} failed, ${counts.error} error`,
    );
    return { rows: rows.length, counts, results };
  }

  private async findDocument(
    ctx: Ctx,
    row: EwbResponseRow,
  ): Promise<{
    doc: ImportDoc | null;
    adopt: EwayBillCandidate | null;
    ambiguous: boolean;
    byNumber: boolean;
  }> {
    const outletIds = ctx.outlets.map((o) => o.id);
    const none = { doc: null, adopt: null, ambiguous: false, byNumber: false };
    if (row.ewbNo && isEwayBillNumber(row.ewbNo)) {
      const byNo = await this.prisma.ewayBillDocument.findFirst({
        where: {
          businessId: { in: outletIds },
          sellerGstin: ctx.gstin,
          ewbNo: row.ewbNo,
        },
        select: IMPORT_SELECT,
      });
      if (byNo) return { ...none, doc: byNo, byNumber: true };
    }
    if (!row.docNumber) return none;
    const matches = await this.prisma.ewayBillDocument.findMany({
      where: {
        businessId: { in: outletIds },
        sellerGstin: ctx.gstin,
        docNumber: row.docNumber,
        ...(row.docType ? { docType: row.docType } : {}),
        ...(row.docDate
          ? { docDate: new Date(`${row.docDate}T00:00:00Z`) }
          : {}),
      },
      select: IMPORT_SELECT,
      take: 2,
    });
    if (matches.length > 1) return { ...none, ambiguous: true };
    if (matches.length === 1) return { ...none, doc: matches[0] };
    // Keyed on the portal by hand (never in a Luna file): the invoice itself,
    // given a row only once the row's checks pass.
    return { ...none, adopt: await this.adoptable(ctx, row) };
  }

  /** The one invoice of the caller's GSTIN a portal row names, with no row yet. */
  private async adoptable(
    ctx: Ctx,
    row: EwbResponseRow,
  ): Promise<EwayBillCandidate | null> {
    if (row.docType && row.docType !== 'INV') return null;
    const orders = await this.prisma.order.findMany({
      where: {
        businessId: { in: ctx.outlets.map((o) => o.id) },
        invoiceNumber: row.docNumber,
        deletedAt: null,
      },
      select: { id: true, businessId: true },
      take: 2,
    });
    if (orders.length !== 1) return null;
    const outlet = ctx.outlets.find((o) => o.id === orders[0].businessId);
    if (!outlet) return null;
    const [found] = await this.orderCandidates(ctx, outlet, {
      orderIds: [orders[0].id],
    });
    if (!found || found.documentId) return null;
    if (row.docDate && row.docDate !== found.docDate) return null;
    return found;
  }

  private async importRow(
    ctx: Ctx,
    userId: string,
    row: EwbResponseRow,
  ): Promise<EwayBillImportRowResult> {
    const base = {
      row: row.row,
      docNumber: row.docNumber,
      docType: row.docType,
    };
    const fail = (
      error: EwayBillImportRowError,
      documentId: string | null = null,
    ) => ({ ...base, outcome: 'error' as const, error, documentId });
    const cancel = row.status === 'CNL' || !!row.cancelDate;
    if (!row.ewbNo && !row.error) return fail('missing_fields');
    if (row.ewbNo && !isEwayBillNumber(row.ewbNo)) return fail('ewb_invalid');
    if (row.sellerGstin && row.sellerGstin !== ctx.gstin)
      return fail('gstin_mismatch');

    const { doc, adopt, ambiguous, byNumber } = await this.findDocument(
      ctx,
      row,
    );
    if (ambiguous) return fail('ambiguous');
    if (!doc && !adopt) return fail('not_found');
    const target = doc ?? adoptedDoc(adopt!);
    const result = (outcome: EwayBillImportOutcome, id: string) => ({
      ...base,
      docNumber: target.docNumber,
      docType: target.docType as EwayBillDocType,
      outcome,
      error: null,
      documentId: id,
    });

    // The portal refused the document.
    if (!row.ewbNo) {
      if (
        doc &&
        (doc.status === 'generated' ||
          doc.status === 'cancelled' ||
          doc.status === 'cancel_requested')
      ) {
        return result('unchanged', doc.id);
      }
      const data = {
        status: 'failed',
        // The portal's text can quote the buyer's GSTIN: masked.
        lastError: scrubPortalError(row.error ?? 'Refused by the portal'),
        importedAt: new Date(),
      };
      const id = doc
        ? (await this.writeDoc(this.prisma, doc, data), doc.id)
        : (
            await this.prisma.ewayBillDocument.create({
              data: { ...adoptCreate(adopt!, ctx, userId), ...data },
              select: { id: true },
            })
          ).id;
      return result('failed', id);
    }

    const ewbNo = row.ewbNo;
    if (cancel) {
      if (!doc) return fail('not_found');
      if (doc.ewbNo !== ewbNo)
        return fail(doc.ewbNo ? 'ewb_conflict' : 'not_found', doc.id);
      if (doc.status === 'cancelled') return result('unchanged', doc.id);
      // QA-F3: cancelling is MANAGER+; an accountant's file only confirms one
      // a manager marked for cancellation.
      if (
        doc.status !== 'cancel_requested' &&
        !ctx.cancelOutlets.has(doc.businessId)
      ) {
        return fail('cancel_not_requested', doc.id);
      }
      await this.markCancelled(doc, userId, row.cancelDate ?? new Date());
      return result('cancelled', doc.id);
    }

    // A Part-B result (or the same file again) on a bill that has its number.
    // A cancelled bill takes a new number: its replacement.
    if (doc?.ewbNo && doc.status !== 'cancelled') {
      if (doc.ewbNo !== ewbNo) return fail('ewb_conflict', doc.id);
      if (doc.status !== 'generated') return result('unchanged', doc.id);
      const newer =
        row.validUntil &&
        (!doc.validUntil ||
          row.validUntil.getTime() !== doc.validUntil.getTime());
      if (!newer && !(doc.partBPending && row.vehicleUpdatedAt)) {
        return result('unchanged', doc.id);
      }
      await this.prisma.$transaction(async (tx) => {
        await this.writeDoc(tx, doc, {
          validUntil: row.validUntil ?? doc.validUntil,
          partBPending: false,
          partBUpdatedAt: row.vehicleUpdatedAt ?? new Date(),
          importedAt: new Date(),
        });
        await tx.auditLog.create({
          data: {
            businessId: doc.businessId,
            userId,
            action: 'tax.eway_bill_part_b_recorded',
            resource: 'eway_bill_document',
            resourceId: doc.id,
            details: { documentId: doc.id, orderId: doc.orderId } as object,
          },
        });
      });
      return result('updated', doc.id);
    }
    if (doc?.ewbNo === ewbNo) return result('unchanged', doc.id);

    // Matched by document number alone: the row must also say the value or
    // the date, or a sorted sheet could put one invoice's number on another.
    if (!byNumber && row.value == null && !row.docDate) {
      return fail('missing_fields', doc?.id ?? null);
    }
    // The number the portal issued is for this document's value (to the paisa).
    const expected = doc
      ? doc.payloadTotal
      : adopt!.valueDec.toDecimalPlaces(2);
    if (row.value != null && expected != null) {
      if (
        new Prisma.Decimal(row.value).minus(expected).abs().greaterThan(0.005)
      ) {
        return fail('value_mismatch', doc?.id ?? null);
      }
    }
    // One number, one document, across the GSTIN's outlets.
    const taken = await this.prisma.ewayBillDocument.findFirst({
      where: {
        businessId: { in: ctx.outlets.map((o) => o.id) },
        ewbNo,
        ...(doc ? { id: { not: doc.id } } : {}),
      },
      select: { id: true },
    });
    if (taken) return fail('ewb_conflict', doc?.id ?? null);

    const transport = openTransport(target.transport);
    const validUntil =
      row.validUntil ??
      (row.ewbDate && ewayBillHasPartB(transport) && target.distanceKm != null
        ? ewayBillValidUntil(
            row.ewbDate,
            target.distanceKm,
            transport?.vehicleType ?? 'R',
          )
        : null);
    const fields = {
      status: 'generated',
      origin: 'bulk_import',
      ewbNo,
      ewbDate: row.ewbDate ?? new Date(),
      validUntil,
      partBPending: false,
      importedAt: new Date(),
      lastError: null,
    };
    // Read before the write: a replacement names the cancelled bill.
    const replaces = doc?.status === 'cancelled' ? doc.ewbNo : null;
    const applied = await this.prisma
      .$transaction(async (tx) => {
        if (target.sourceKind === 'order') {
          const n = await tx.$executeRaw(Prisma.sql`
            UPDATE orders SET eway_bill_number = ${ewbNo}
            WHERE id = ${target.sourceId} AND business_id = ${target.businessId}
              AND (eway_bill_number IS NULL OR eway_bill_number = ${ewbNo}
                   OR eway_bill_number LIKE 'SIMULATED-%')`);
          // The order carries another number (keyed by hand): leave both alone.
          if (n === 0) throw new EwbConflict();
        }
        let id: string;
        if (doc) {
          await this.writeDoc(tx, doc, {
            ...fields,
            ...(replaces && {
              cancelReason: null,
              cancelRemark: null,
              cancelRequestedAt: null,
              cancelledAt: null,
            }),
          });
          id = doc.id;
        } else {
          id = (
            await tx.ewayBillDocument.create({
              data: { ...adoptCreate(adopt!, ctx, userId), ...fields },
              select: { id: true },
            })
          ).id;
        }
        await tx.auditLog.create({
          data: {
            businessId: target.businessId,
            userId,
            action: 'tax.eway_bill_recorded',
            resource: 'eway_bill_document',
            resourceId: id,
            details: {
              documentId: id,
              orderId: target.orderId,
              origin: 'bulk_import',
              // A replacement names the cancelled bill it replaces.
              ...(replaces && { replaces }),
            } as object,
          },
        });
        return id;
      })
      .catch((e) => {
        if (e instanceof EwbConflict) return null;
        if (
          e instanceof Prisma.PrismaClientKnownRequestError &&
          (e.code === 'P2002' || e.code === 'P2034')
        ) {
          return null;
        }
        throw e;
      });
    if (!applied) return fail('ewb_conflict', doc?.id ?? null);
    return result('generated', applied);
  }

  /** Update one row, named by id and its outlet (never by id alone). */
  private async writeDoc(
    client: Pick<Prisma.TransactionClient, 'ewayBillDocument'>,
    doc: { id: string; businessId: string },
    data: Prisma.EwayBillDocumentUncheckedUpdateManyInput,
  ): Promise<void> {
    const n = await client.ewayBillDocument.updateMany({
      where: { id: doc.id, businessId: doc.businessId },
      data,
    });
    if (n.count === 0) {
      throw new NotFoundException({
        code: 'EWAY_BILL_DOCUMENT_NOT_FOUND',
        message: 'This e-way bill document was not found.',
      });
    }
  }

  private async markCancelled(
    doc: {
      id: string;
      businessId: string;
      sourceKind: string;
      sourceId: string;
      orderId: string | null;
      ewbNo: string | null;
    },
    userId: string,
    at: Date,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      if (doc.sourceKind === 'order' && doc.ewbNo) {
        await tx.$executeRaw(Prisma.sql`
          UPDATE orders SET eway_bill_number = NULL
          WHERE id = ${doc.sourceId} AND business_id = ${doc.businessId}
            AND eway_bill_number = ${doc.ewbNo}`);
      }
      await this.writeDoc(tx, doc, {
        status: 'cancelled',
        cancelledAt: at,
        partBPending: false,
        importedAt: new Date(),
      });
      await tx.auditLog.create({
        data: {
          businessId: doc.businessId,
          userId,
          action: 'tax.eway_bill_cancelled',
          resource: 'eway_bill_document',
          resourceId: doc.id,
          details: { documentId: doc.id, orderId: doc.orderId } as object,
        },
      });
    });
  }

  // ── 5. Cancel ────────────────────────────────────────────────────────

  private async ownDocument(businessId: string, documentId: string) {
    const doc = await this.prisma.ewayBillDocument.findFirst({
      where: { id: documentId, businessId },
      select: {
        id: true,
        businessId: true,
        sourceKind: true,
        sourceId: true,
        orderId: true,
        status: true,
        ewbNo: true,
        ewbDate: true,
      },
    });
    if (!doc) {
      throw new NotFoundException({
        code: 'EWAY_BILL_DOCUMENT_NOT_FOUND',
        message: 'This e-way bill document was not found.',
      });
    }
    return doc;
  }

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
    const doc = await this.ownDocument(businessId, documentId);
    if (doc.status !== 'generated' && doc.status !== 'cancel_requested') {
      throw new ConflictException({
        code: 'EWAY_BILL_NOT_CANCELLABLE',
        message: 'Only an e-way bill with a number can be cancelled.',
      });
    }
    if (!ewayBillCancellable(doc.ewbDate, now)) {
      throw new ConflictException({
        code: 'EWAY_BILL_CANCEL_WINDOW_CLOSED',
        message:
          'The e-way bill portal cancels a bill only within 24 hours of its generation.',
        details: { ewbDate: doc.ewbDate?.toISOString() ?? null },
      });
    }
    const reason = String(input.reason) as EwayBillCancelReasonCode;
    if (!(reason in EWAY_BILL_CANCEL_REASONS)) {
      throw new BadRequestException('reason must be 1, 2, 3 or 4');
    }
    await this.prisma.$transaction(async (tx) => {
      await this.writeDoc(tx, doc, {
        status: 'cancel_requested',
        cancelReason: reason,
        cancelRemark: sealText(scrubRemark(input.remark ?? '') || null),
        cancelRequestedAt: now,
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId,
          action: 'tax.eway_bill_cancel_requested',
          resource: 'eway_bill_document',
          resourceId: doc.id,
          details: {
            documentId: doc.id,
            orderId: doc.orderId,
            reason,
          } as object,
        },
      });
    });
    return {
      id: doc.id,
      status: 'cancel_requested',
      cancellableUntil: new Date(
        doc.ewbDate!.getTime() + EWAY_BILL_CANCEL_WINDOW_HOURS * 3600_000,
      ).toISOString(),
    };
  }

  /** The owner cancelled it on the portal: the bill is `cancelled`. */
  async confirmCancelled(
    businessId: string,
    userId: string,
    documentId: string,
  ): Promise<{ id: string; status: 'cancelled' }> {
    const doc = await this.ownDocument(businessId, documentId);
    if (doc.status === 'cancelled') return { id: doc.id, status: 'cancelled' };
    if (doc.status !== 'cancel_requested') {
      throw new ConflictException({
        code: 'EWAY_BILL_NOT_CANCELLABLE',
        message: 'Mark the e-way bill for cancellation first.',
      });
    }
    await this.markCancelled(doc, userId, new Date());
    return { id: doc.id, status: 'cancelled' };
  }

  /** The bills marked for cancellation on the caller's GSTIN, as the portal's cancel body. */
  async cancelList(businessId: string, userId: string, now: Date = new Date()) {
    const ctx = await this.context(businessId, userId, EWAY_BILL_FILE_ROLES);
    // `await` inside: a Prisma query is lazy and must run in the scope.
    const docs = await crossOutlet(
      async () =>
        await this.prisma.ewayBillDocument.findMany({
          where: {
            businessId: { in: ctx.outlets.map((o) => o.id) },
            status: 'cancel_requested',
          },
          select: {
            id: true,
            businessId: true,
            docType: true,
            docNumber: true,
            ewbNo: true,
            ewbDate: true,
            cancelReason: true,
            cancelRemark: true,
          },
          orderBy: { ewbDate: 'asc' },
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
        ewbNo: d.ewbNo ?? '',
        cancellableUntil: d.ewbDate
          ? new Date(
              d.ewbDate.getTime() + EWAY_BILL_CANCEL_WINDOW_HOURS * 3600_000,
            ).toISOString()
          : null,
        stillCancellable: ewayBillCancellable(d.ewbDate, now),
      })),
      file: docs.map((d) => ({
        ewbNo: Number(d.ewbNo ?? 0),
        cancelRsnCode: Number(d.cancelReason ?? '4'),
        cancelRmrk:
          openText(d.cancelRemark) ||
          EWAY_BILL_CANCEL_REASONS[
            (d.cancelReason ?? '4') as EwayBillCancelReasonCode
          ],
      })),
    };
  }

  // ── 6. One document: manual number, status ──────────────────────────

  /**
   * The number the owner keyed on the portal for one document (with its date
   * and validity when at hand). Stored on the same table (origin `manual`);
   * the order's `eway_bill_number` is set and prints.
   */
  async recordManual(
    businessId: string,
    userId: string,
    sourceKind: string,
    sourceId: string,
    input: {
      ewbNo: string;
      ewbDate?: string | null;
      validUntil?: string | null;
    },
  ) {
    const ewbNo = String(input.ewbNo ?? '').replace(/[\s-]/g, '');
    if (!isEwayBillNumber(ewbNo)) {
      throw new BadRequestException({
        code: 'EWAY_BILL_NUMBER_INVALID',
        message:
          'An e-way bill number is the 12-digit number the portal issues. Copy it from the portal.',
      });
    }
    const ctx = await this.context(businessId, userId);
    return crossOutlet(async () => {
      const c = await this.findSource(ctx, sourceKind, sourceId);
      if (c.outletId !== businessId) {
        // The order page records for its own outlet only.
        throw new NotFoundException({
          code: 'EWAY_BILL_DOCUMENT_NOT_FOUND',
          message: 'This invoice is not in this business.',
        });
      }
      if (c.ewbNo === ewbNo) {
        return { id: c.documentId!, ewbNo, status: 'generated' as const };
      }
      if (
        (c.ewbNo && c.status !== 'cancelled') ||
        c.status === 'cancel_requested'
      ) {
        throw new ConflictException({
          code: 'EWAY_BILL_NUMBER_TAKEN',
          message:
            'This invoice already has an e-way bill number. Cancel it first.',
        });
      }
      const taken = await this.prisma.ewayBillDocument.findFirst({
        where: { businessId: { in: ctx.outlets.map((o) => o.id) }, ewbNo },
        select: { id: true },
      });
      if (taken) {
        throw new ConflictException({
          code: 'EWAY_BILL_NUMBER_TAKEN',
          message:
            'This e-way bill number is already recorded on another document. Check you copied the right one.',
        });
      }
      const at = (v: string | null | undefined) => {
        const d = v ? new Date(v) : null;
        return d && Number.isFinite(d.getTime()) ? d : null;
      };
      const ewbDate = at(input.ewbDate) ?? new Date();
      const key = {
        businessId: c.outletId,
        sourceKind: c.sourceKind,
        sourceId: c.sourceId,
      };
      const fields = {
        status: 'generated',
        origin: 'manual',
        ewbNo,
        ewbDate,
        validUntil: at(input.validUntil),
        importedAt: new Date(),
        lastError: null,
        payload: null,
        partBPending: false,
        cancelReason: null,
        cancelRemark: null,
        cancelRequestedAt: null,
        cancelledAt: null,
      };
      const id = await this.prisma.$transaction(async (tx) => {
        const n = await tx.$executeRaw(Prisma.sql`
          UPDATE orders SET eway_bill_number = ${ewbNo}
          WHERE id = ${c.sourceId} AND business_id = ${c.outletId}
            AND (eway_bill_number IS NULL OR eway_bill_number = ${ewbNo}
                 OR eway_bill_number LIKE 'SIMULATED-%')`);
        if (n === 0) return null;
        const row = await tx.ewayBillDocument.upsert({
          where: { businessId_sourceKind_sourceId: key },
          create: {
            ...key,
            sellerGstin: ctx.gstin,
            docType: c.docType,
            docNumber: c.docNumber,
            docDate: new Date(`${c.docDate}T00:00:00Z`),
            orderId: c.orderId,
            channel: c.channel,
            payloadTotal: c.valueDec.toDecimalPlaces(2),
            createdBy: userId,
            ...fields,
          },
          update: fields,
          select: { id: true },
        });
        await tx.auditLog.create({
          data: {
            businessId: c.outletId,
            userId,
            action: 'tax.eway_bill_recorded',
            resource: 'eway_bill_document',
            resourceId: row.id,
            details: {
              documentId: row.id,
              orderId: c.orderId,
              origin: 'manual',
            } as object,
          },
        });
        return row.id;
      });
      if (!id) {
        throw new ConflictException({
          code: 'EWAY_BILL_NUMBER_TAKEN',
          message: 'This invoice has another e-way bill number. Reload.',
        });
      }
      return { id, ewbNo, status: 'generated' as const };
    });
  }

  /** The e-way bill of one order (the order page). Tenant-scoped. */
  async orderStatus(businessId: string, orderId: string, now = new Date()) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, businessId, deletedAt: null },
      select: { id: true, ewayBillNumber: true },
    });
    if (!order) throw new NotFoundException('Order not found');
    const doc = await this.prisma.ewayBillDocument.findFirst({
      where: { businessId, sourceKind: 'order', sourceId: orderId },
      select: {
        id: true,
        status: true,
        channel: true,
        ewbNo: true,
        ewbDate: true,
        validUntil: true,
        distanceKm: true,
        partBPending: true,
        lastError: true,
      },
    });
    return {
      id: order.id,
      ewayBillNumber: realEwayBillNumber(order.ewayBillNumber),
      document: doc
        ? {
            id: doc.id,
            status: doc.status,
            channel: doc.channel,
            ewbNo: doc.ewbNo,
            ewbDate: doc.ewbDate,
            validUntil: doc.validUntil,
            distanceKm: doc.distanceKm,
            partBPending: doc.partBPending,
            lastError: doc.lastError,
            cancellable:
              doc.status === 'generated' &&
              ewayBillCancellable(doc.ewbDate, now),
          }
        : null,
    };
  }
}

class EwbConflict extends Error {}

const STORED_SELECT = {
  id: true,
  businessId: true,
  sourceKind: true,
  sourceId: true,
  status: true,
  channel: true,
  ewbNo: true,
  ewbDate: true,
  validUntil: true,
  distanceKm: true,
  transport: true,
  partBPending: true,
  partBReason: true,
  lastError: true,
} as const;

type ImportDoc = {
  id: string;
  businessId: string;
  sourceKind: string;
  sourceId: string;
  orderId: string | null;
  docType: string;
  docNumber: string;
  status: string;
  ewbNo: string | null;
  validUntil: Date | null;
  distanceKm: number | null;
  transport: string | null;
  partBPending: boolean;
  payloadTotal: Prisma.Decimal | null;
};

/** An invoice with no row yet, read as the row it will get. */
function adoptedDoc(c: EwayBillCandidate): Omit<ImportDoc, 'id'> {
  return {
    businessId: c.outletId,
    sourceKind: c.sourceKind,
    sourceId: c.sourceId,
    orderId: c.orderId,
    docType: c.docType,
    docNumber: c.docNumber,
    status: 'pending',
    ewbNo: null,
    validUntil: null,
    distanceKm: null,
    transport: null,
    partBPending: false,
    payloadTotal: c.valueDec.toDecimalPlaces(2),
  };
}

/** The row an adopted invoice gets (created only once its row's checks pass). */
function adoptCreate(c: EwayBillCandidate, ctx: Ctx, userId: string) {
  return {
    businessId: c.outletId,
    sourceKind: c.sourceKind,
    sourceId: c.sourceId,
    sellerGstin: ctx.gstin,
    docType: c.docType,
    docNumber: c.docNumber,
    docDate: new Date(`${c.docDate}T00:00:00Z`),
    orderId: c.orderId,
    channel: c.channel,
    payloadTotal: c.valueDec.toDecimalPlaces(2),
    createdBy: userId,
  };
}

const IMPORT_SELECT = {
  id: true,
  businessId: true,
  sourceKind: true,
  sourceId: true,
  orderId: true,
  docType: true,
  docNumber: true,
  status: true,
  ewbNo: true,
  validUntil: true,
  distanceKm: true,
  transport: true,
  partBPending: true,
  payloadTotal: true,
} as const;

/**
 * Cross-outlet work on the caller's own outlets (already authorised by
 * `context()`): the tenant extension lets these queries name a sibling's
 * `businessId`. Every query still filters on those ids.
 */
function crossOutlet<T>(fn: () => Promise<T>): Promise<T> {
  return TenantContext.runCrossTenant(fn);
}

/** A candidate without its server-only parts. */
function publicCandidate(c: EwayBillCandidate): PublicEwayBillCandidate {
  const out: Partial<EwayBillCandidate> = { ...c };
  delete out.build;
  delete out.valueDec;
  return out as PublicEwayBillCandidate;
}
