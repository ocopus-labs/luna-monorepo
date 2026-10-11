import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import type { PlatformInvoice, Prisma } from '@prisma/client';
import {
  LIVE_STATUSES,
  PlaceOfSupplyError,
  PLATFORM_TIME_ZONE,
  amountInWordsInr,
  billingConfig,
  formatPaiseInr,
  gstStateName,
  openBillingField,
  platformInvoiceBootProblems,
  platformInvoiceConfig,
  platformPlaceOfSupply,
  proRataCreditNote,
  sealBillingField,
  splitPlatformTax,
  stateTaxHead,
  writePlatformAudit,
  type PlatformPlaceOfSupply,
  type PlatformSellerSnapshot,
  type PlatformTaxSplit,
} from 'src/lib/billing';
import {
  PdfService,
  type TaxInvoicePdfData,
} from 'src/lib/common/services/pdf.service';
import { startOfDayInTz } from 'src/lib/common/utils/date.util';
import {
  column,
  flag,
  istDateRange,
  searchText,
  sortOrderBy,
} from 'src/lib/admin-list';
import { isCiphertextEnvelope } from 'src/lib/crypto/field-encryption';
import { PrismaService } from '../prisma/prisma.service';
import {
  EINVOICE_PROVIDER,
  initialEinvoiceStatus,
  type EinvoiceProvider,
} from './einvoice-provider';
import { allocatePlatformNumber } from './platform-invoice-number';
import type {
  AdminPlatformInvoiceListDto,
  AdminPlatformInvoiceQueryDto,
  AdminPlatformInvoiceRowDto,
  PlatformInvoiceSummaryDto,
} from './dto/platform-invoice.dto';

type Tx = Prisma.TransactionClient;

/**
 * Why an invoice could not be issued for a captured payment. The webhook
 * turns it into `needs_attention` (the payment transaction rolls back, so no
 * number is used) and an admin retries once it's fixed.
 */
export class PlatformInvoiceIssueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlatformInvoiceIssueError';
  }
}

/**
 * Open a sealed billing field for a tax document, failing closed: a value
 * that is set but won't decrypt (wrong or missing key) must never become a
 * missing GSTIN on an immutable invoice. In production `decryptField` gives
 * '' on failure; elsewhere it hands back the ciphertext, so both are caught.
 */
function openStrict(
  value: string | null | undefined,
  what: string,
): string | null {
  if (!value) return null;
  const out = openBillingField(value);
  if (!out || isCiphertextEnvelope(out)) {
    throw new PlatformInvoiceIssueError(`${what} could not be decrypted`);
  }
  return out;
}

/** What the payment event knows that the row may not yet (§8.3). */
export interface InvoiceHint {
  planId?: string | null;
  interval?: 'month' | 'year' | null;
  supplyFrom?: Date | null;
  supplyTo?: Date | null;
  method?: string | null;
}

/** The buyer block stored on a document. Sealed fields are ciphertext. */
interface StoredBuyer {
  businessName: string;
  legalName: string | null;
  gstin: string | null;
  addressLine1: string | null;
  city: string | null;
  pincode: string | null;
  stateCode: string | null;
}

export interface AdminInvoiceActor {
  adminId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

const dayFmt = new Intl.DateTimeFormat('en-IN', {
  timeZone: PLATFORM_TIME_ZONE,
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const dayMonthFmt = new Intl.DateTimeFormat('en-IN', {
  timeZone: PLATFORM_TIME_ZONE,
  day: 'numeric',
  month: 'short',
});
const istDay = (d: Date) => dayFmt.format(d);

/**
 * "12 Oct – 11 Nov 2026": the period end is exclusive, so the last day
 * printed is the IST day before the one the period ends on.
 */
export function supplyPeriodLabel(from: Date, to: Date): string {
  const last = new Date(startOfDayInTz(to, PLATFORM_TIME_ZONE).getTime() - 1);
  return `${dayMonthFmt.format(from)} – ${istDay(last)}`;
}

function taxOf(
  s: Pick<PlatformInvoice, 'cgstPaise' | 'sgstPaise' | 'igstPaise'>,
) {
  return s.cgstPaise + s.sgstPaise + s.igstPaise;
}

/** "29 – Karnataka". */
export function stateLine(code: string): string {
  return `${code} – ${gstStateName(code) ?? 'Unknown state'}`;
}

function rateLabel(bp: number): string {
  const pct = bp / 100;
  return `${Number.isInteger(pct) ? pct : pct.toFixed(2)}%`;
}

/**
 * The PDF view of a stored document, opening the sealed buyer fields. Pure
 * over the snapshot: the same row always renders the same document.
 */
export function taxInvoiceView(
  doc: PlatformInvoice,
  original: Pick<PlatformInvoice, 'number' | 'issuedAt'> | null,
): TaxInvoicePdfData {
  const seller = doc.seller as unknown as PlatformSellerSnapshot;
  const buyer = doc.buyer as unknown as StoredBuyer;
  const legalName =
    openStrict(buyer.legalName, 'buyer legal name') ?? buyer.businessName;
  const gstin = openStrict(buyer.gstin, 'buyer GSTIN');
  const address = openStrict(buyer.addressLine1, 'buyer address');
  if (doc.b2b && !gstin) {
    throw new PlatformInvoiceIssueError('B2B document without a buyer GSTIN');
  }
  const cityLine = [buyer.city, buyer.pincode].filter(Boolean).join(' ');
  const half = rateLabel(doc.rateBp / 2);
  const taxes =
    doc.supplyType === 'inter'
      ? [
          {
            label: `IGST @ ${rateLabel(doc.rateBp)}`,
            amount: formatPaiseInr(doc.igstPaise),
          },
        ]
      : [
          { label: `CGST @ ${half}`, amount: formatPaiseInr(doc.cgstPaise) },
          {
            label: `${stateTaxHead(doc.placeOfSupplyState)} @ ${half}`,
            amount: formatPaiseInr(doc.sgstPaise),
          },
        ];
  return {
    kind: doc.kind === 'credit_note' ? 'credit_note' : 'invoice',
    number: doc.number,
    issuedOn: istDay(doc.issuedAt),
    issuedAt: doc.issuedAt,
    seller: {
      legalName: seller.legalName,
      tradeName: seller.tradeName,
      address: seller.address,
      gstin: seller.gstin,
      pan: seller.pan,
      stateLine: `State: ${stateLine(seller.stateCode)}`,
      cin: seller.cin,
      email: seller.email,
      signatory: seller.signatory,
    },
    buyer: {
      legalName,
      gstin,
      addressLines: [address, cityLine].filter((l): l is string => !!l),
      stateLine: buyer.stateCode
        ? `State: ${stateLine(buyer.stateCode)}`
        : null,
    },
    placeOfSupply: stateLine(doc.placeOfSupplyState),
    against: original
      ? `${original.number} of ${istDay(original.issuedAt)}`
      : null,
    line: {
      description: doc.description,
      sac: doc.sac,
      taxable: formatPaiseInr(doc.taxablePaise),
    },
    taxes,
    taxable: formatPaiseInr(doc.taxablePaise),
    total: formatPaiseInr(doc.totalPaise),
    totalInWords: amountInWordsInr(doc.totalPaise),
    currency: doc.currency,
    paymentRef: doc.paymentRef
      ? [doc.paymentRef, doc.paymentMethod?.toUpperCase()]
          .filter(Boolean)
          .join(' · ')
      : null,
    irn: doc.irn,
  };
}

export function documentFilename(number: string): string {
  return `${number.replace(/\//g, '-')}.pdf`;
}

/**
 * ocopus's own GST invoices and credit notes (Razorpay brief §8, BE-INV-05..09).
 *
 * - Issued inside the caller's transaction (the one recording the payment or
 *   refund), so a rollback never uses a number and never leaves a payment
 *   without its invoice.
 * - Idempotent: one invoice per payment, one credit note per refund (partial
 *   unique indexes back the lookups).
 * - Immutable: nothing here updates an issued document's tax fields.
 * - Every business-scoped read is filtered by the business id the guards
 *   verified; admin reads are SUPER_ADMIN and the PDF is audited.
 */
@Injectable()
export class PlatformInvoiceService implements OnModuleInit {
  private readonly logger = new Logger(PlatformInvoiceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pdf: PdfService,
    @Optional()
    @Inject(EINVOICE_PROVIDER)
    private readonly einvoice?: EinvoiceProvider,
  ) {}

  /** BE-INV-02 / BE-INV-11 boot checks. */
  onModuleInit() {
    const billing = billingConfig();
    // Razorpay (and its fake) is never merchant of record: we invoice every
    // charge, so production refuses to boot without the seller config.
    // Required when something can actually charge without Dodo invoicing:
    // the fake, Razorpay keys, or Dodo not merchant of record. Razorpay by
    // default without keys sells nothing, so it needs no seller yet.
    const ownInvoicesRequired =
      billing.gateway === 'fake' ||
      !!billing.rzp.keyId ||
      (billing.gateway === 'dodo' && !billing.merchantOfRecord);
    const problems = platformInvoiceBootProblems({
      ownInvoicesRequired,
      production: process.env.NODE_ENV === 'production',
      einvoiceProviderAvailable: !!this.einvoice,
    });
    if (problems.length > 0) {
      throw new Error(
        `Platform invoicing misconfigured: ${problems.join('; ')}`,
      );
    }
    if (ownInvoicesRequired) {
      const cfg = platformInvoiceConfig();
      if (cfg.problems.length > 0) {
        this.logger.warn(
          `Own GST invoices are required but the seller config is incomplete; payments will need attention until it is set: ${cfg.problems.join('; ')}`,
        );
      }
    }
  }

  /** A full series (or a bad prefix) parks the payment with a clear reason. */
  private async allocate(
    tx: Tx,
    series: 'invoice' | 'credit_note',
    prefix: string,
    issuedAt: Date,
  ) {
    try {
      return await allocatePlatformNumber(tx, series, prefix, issuedAt);
    } catch (err) {
      if (err instanceof RangeError) {
        throw new PlatformInvoiceIssueError(`${series} series: ${err.message}`);
      }
      throw err;
    }
  }

  // ── Issue (BE-INV-06) ──────────────────────────────────────────────────

  /**
   * The invoice for a captured subscription payment, issued in `tx`. Returns
   * the existing one on a replay, and null when there is nothing to invoice
   * (failed, ₹0, or collected by a merchant of record).
   */
  async issueInvoiceForPayment(
    tx: Tx,
    paymentId: string,
    hint: InvoiceHint = {},
  ): Promise<PlatformInvoice | null> {
    const payment = await tx.subscriptionPayment.findUnique({
      where: { id: paymentId },
    });
    if (!payment || !payment.restaurantId) return null;
    if (payment.status !== 'succeeded' || payment.amountPaise <= 0) return null;
    // Decided at capture: the gateway (Dodo as merchant of record) invoiced it.
    if (payment.invoicedBy !== 'ocopus') return null;
    if (payment.currency !== 'INR') {
      // Exports (LUT, OIDAR) aren't modelled; never print rupees for them.
      throw new PlatformInvoiceIssueError(
        `charge in ${payment.currency}; only INR is invoiced`,
      );
    }
    const restaurantId = payment.restaurantId;
    const existing = await tx.platformInvoice.findFirst({
      where: { paymentId: payment.id, restaurantId, kind: 'invoice' },
    });
    if (existing) return existing;

    const cfg = platformInvoiceConfig();
    if (!cfg.seller) {
      throw new PlatformInvoiceIssueError(
        `seller config incomplete (${cfg.problems.join('; ')})`,
      );
    }

    const [business, linked] = await Promise.all([
      tx.restaurant.findUnique({
        where: { id: restaurantId },
        select: { name: true },
      }),
      payment.subscriptionId
        ? tx.subscription.findFirst({
            where: { id: payment.subscriptionId, restaurantId },
            include: { plan: { select: { displayName: true } } },
          })
        : null,
    ]);
    if (!business) throw new PlatformInvoiceIssueError('business not found');
    const row =
      linked ??
      (await tx.subscription.findFirst({
        where: { restaurantId, status: { in: [...LIVE_STATUSES] } },
        include: { plan: { select: { displayName: true } } },
      }));

    // Fail closed on an unreadable GSTIN, name or address (rolls back, no number).
    const gstin = openStrict(row?.taxId, 'billing GSTIN');
    const legalName = openStrict(row?.billingLegalName, 'billing legal name');
    const addressLine1 = openStrict(
      row?.billingAddressLine1,
      'billing address',
    );
    let pos: PlatformPlaceOfSupply;
    try {
      pos = platformPlaceOfSupply({
        buyerGstin: gstin,
        buyerStateCode: row?.billingStateCode,
        sellerStateCode: cfg.seller.stateCode,
      });
    } catch (err) {
      if (err instanceof PlaceOfSupplyError) {
        throw new PlatformInvoiceIssueError(
          `billing details unusable for an invoice (${err.field}); the owner must correct them`,
        );
      }
      throw err;
    }

    const plan =
      hint.planId && hint.planId !== row?.planId
        ? await tx.subscriptionPlan.findUnique({
            where: { id: hint.planId },
            select: { displayName: true },
          })
        : (row?.plan ?? null);
    const interval =
      hint.interval ?? (row?.billingInterval === 'year' ? 'year' : 'month');
    const supplyFrom = hint.supplyFrom ?? row?.currentPeriodStart ?? null;
    const supplyTo = hint.supplyTo ?? row?.currentPeriodEnd ?? null;
    const description = [
      `${cfg.seller.tradeName} ${plan?.displayName ?? 'subscription'} plan`,
      interval === 'year' ? 'yearly' : 'monthly',
      supplyFrom && supplyTo ? supplyPeriodLabel(supplyFrom, supplyTo) : null,
    ]
      .filter(Boolean)
      .join(', ');

    const issuedAt = payment.paidAt ?? payment.createdAt;
    const split = splitPlatformTax(
      payment.amountPaise,
      cfg.rateBp,
      pos.supplyType,
    );
    const allocated = await this.allocate(
      tx,
      'invoice',
      cfg.invoicePrefix,
      issuedAt,
    );
    const buyer: StoredBuyer = {
      businessName: business.name,
      legalName: sealBillingField(legalName ?? business.name),
      gstin: sealBillingField(gstin),
      addressLine1: sealBillingField(addressLine1),
      city: row?.billingCity ?? null,
      pincode: row?.billingPincode ?? null,
      stateCode: row?.billingStateCode ?? (gstin ? gstin.slice(0, 2) : null),
    };
    const created = await tx.platformInvoice.create({
      data: {
        kind: 'invoice',
        series: 'invoice',
        number: allocated.number,
        financialYear: allocated.financialYear,
        restaurantId,
        subscriptionId: row?.id ?? payment.subscriptionId,
        paymentId: payment.id,
        issuedAt,
        supplyFrom,
        supplyTo,
        seller: cfg.seller as unknown as Prisma.InputJsonValue,
        buyer: buyer as unknown as Prisma.InputJsonValue,
        buyerGstinState: pos.b2b ? pos.stateCode : null,
        placeOfSupplyState: pos.stateCode,
        supplyType: pos.supplyType,
        b2b: pos.b2b,
        sac: cfg.sac,
        description,
        ...split,
        rateBp: cfg.rateBp,
        currency: payment.currency,
        paymentRef: payment.gatewayPaymentId ?? payment.dodoPaymentId,
        paymentMethod: payment.method ?? hint.method ?? null,
        einvoiceStatus: initialEinvoiceStatus(cfg.einvoiceEnabled, pos.b2b),
      },
    });
    // Ids and the series only: never the buyer's name or GSTIN.
    this.logger.log(
      `Issued ${created.number} business=${restaurantId} payment=${payment.id} supply=${pos.supplyType} b2b=${pos.b2b}`,
    );
    return created;
  }

  // ── Credit notes (BE-INV-07) ───────────────────────────────────────────

  /**
   * The credit note for a refund of an invoiced payment, issued in `tx` and
   * dated the refund's date. Null when the payment has no invoice of ours
   * (a Dodo merchant-of-record charge). Throws `CreditNoteError` (before any
   * write) when the D11 window has closed or the credit would exceed what is
   * left on the invoice; the caller books the refund without one.
   */
  async issueCreditNoteForRefund(
    tx: Tx,
    refundId: string,
  ): Promise<PlatformInvoice | null> {
    const refund = await tx.subscriptionRefund.findUnique({
      where: { id: refundId },
    });
    if (!refund?.paymentId || !refund.restaurantId) return null;
    const restaurantId = refund.restaurantId;
    const existing = await tx.platformInvoice.findFirst({
      where: { refundId: refund.id, restaurantId, kind: 'credit_note' },
    });
    if (existing) return existing;
    const invoice = await tx.platformInvoice.findFirst({
      where: { paymentId: refund.paymentId, restaurantId, kind: 'invoice' },
    });
    if (!invoice) return null;

    // Credit notes against one invoice apply one at a time.
    await tx.$queryRaw`SELECT "id" FROM "platform_invoices" WHERE "id" = ${invoice.id} FOR UPDATE`;
    const sums = await tx.platformInvoice.aggregate({
      where: {
        originalInvoiceId: invoice.id,
        kind: 'credit_note',
        restaurantId,
      },
      _sum: {
        taxablePaise: true,
        cgstPaise: true,
        sgstPaise: true,
        igstPaise: true,
        totalPaise: true,
      },
    });
    const credited: PlatformTaxSplit = {
      taxablePaise: sums._sum.taxablePaise ?? 0,
      cgstPaise: sums._sum.cgstPaise ?? 0,
      sgstPaise: sums._sum.sgstPaise ?? 0,
      igstPaise: sums._sum.igstPaise ?? 0,
      totalPaise: sums._sum.totalPaise ?? 0,
    };
    const issuedAt = refund.refundedAt;
    const split = proRataCreditNote({
      invoice,
      credited,
      refundPaise: refund.amountPaise,
      supplyType: invoice.supplyType === 'inter' ? 'inter' : 'intra',
      invoiceIssuedAt: invoice.issuedAt,
      now: issuedAt,
    });

    const cfg = platformInvoiceConfig();
    const allocated = await this.allocate(
      tx,
      'credit_note',
      cfg.creditNotePrefix,
      issuedAt,
    );
    const created = await tx.platformInvoice.create({
      data: {
        kind: 'credit_note',
        series: 'credit_note',
        number: allocated.number,
        financialYear: allocated.financialYear,
        originalInvoiceId: invoice.id,
        restaurantId,
        subscriptionId: invoice.subscriptionId,
        paymentId: invoice.paymentId,
        refundId: refund.id,
        issuedAt,
        supplyFrom: invoice.supplyFrom,
        supplyTo: invoice.supplyTo,
        // The parties as invoiced: a credit note corrects that document.
        seller: invoice.seller ?? {},
        buyer: invoice.buyer ?? {},
        buyerGstinState: invoice.buyerGstinState,
        placeOfSupplyState: invoice.placeOfSupplyState,
        supplyType: invoice.supplyType,
        b2b: invoice.b2b,
        sac: invoice.sac,
        description: `Refund against ${invoice.number}: ${invoice.description}`,
        ...split,
        rateBp: invoice.rateBp,
        currency: invoice.currency,
        paymentRef: invoice.paymentRef,
        paymentMethod: invoice.paymentMethod,
        einvoiceStatus: initialEinvoiceStatus(cfg.einvoiceEnabled, invoice.b2b),
      },
    });
    this.logger.log(
      `Issued ${created.number} against ${invoice.number} business=${restaurantId} refund=${refund.id}`,
    );
    return created;
  }

  // ── Reads ──────────────────────────────────────────────────────────────

  static summary(doc: PlatformInvoice): PlatformInvoiceSummaryDto {
    return {
      id: doc.id,
      kind: doc.kind === 'credit_note' ? 'credit_note' : 'invoice',
      number: doc.number,
      issuedAt: doc.issuedAt,
      supplyFrom: doc.supplyFrom,
      supplyTo: doc.supplyTo,
      description: doc.description,
      taxablePaise: doc.taxablePaise,
      taxPaise: taxOf(doc),
      totalPaise: doc.totalPaise,
      currency: doc.currency,
    };
  }

  async renderPdf(doc: PlatformInvoice): Promise<Buffer> {
    const original = doc.originalInvoiceId
      ? await this.prisma.platformInvoice.findFirst({
          where: { id: doc.originalInvoiceId, restaurantId: doc.restaurantId },
          select: { number: true, issuedAt: true },
        })
      : null;
    return this.pdf.generateTaxInvoice(taxInvoiceView(doc, original));
  }

  /** Owner/accountant download, scoped to the business the guards verified. */
  async pdfForBusiness(
    businessId: string,
    invoiceId: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const doc = await this.prisma.platformInvoice.findFirst({
      where: { id: invoiceId, restaurantId: businessId },
    });
    if (!doc) throw new NotFoundException('Invoice not found');
    return {
      buffer: await this.renderPdf(doc),
      filename: documentFilename(doc.number),
    };
  }

  /** For the invoice email: the document and who pays for it. */
  async forEmail(invoiceId: string) {
    // Internal (the webhook's own new document id); everything after this is
    // scoped by the document's business.
    const doc = await this.prisma.platformInvoice.findUnique({
      where: { id: invoiceId },
      include: {
        restaurant: { select: { name: true, type: true, slug: true } },
      },
    });
    if (!doc) return null;
    const sub = doc.subscriptionId
      ? await this.prisma.subscription.findFirst({
          where: { id: doc.subscriptionId, restaurantId: doc.restaurantId },
          select: { billingUserId: true },
        })
      : null;
    const billingUserId =
      sub?.billingUserId ??
      (
        await this.prisma.subscription.findFirst({
          where: {
            restaurantId: doc.restaurantId,
            status: { in: [...LIVE_STATUSES] },
          },
          select: { billingUserId: true },
        })
      )?.billingUserId ??
      null;
    return { doc, billingUserId };
  }

  async markEmailed(invoiceId: string, restaurantId: string, at = new Date()) {
    await this.prisma.platformInvoice.updateMany({
      where: { id: invoiceId, restaurantId, emailedAt: null },
      data: { emailedAt: at },
    });
  }

  // ── Admin (BE-INV-09) ──────────────────────────────────────────────────

  private adminWhere(
    q: AdminPlatformInvoiceQueryDto,
  ): Prisma.PlatformInvoiceWhereInput {
    const issuedAt = istDateRange(q.from, q.to);
    const search = searchText(q.search);
    const b2b = flag(q.b2b);
    return {
      ...(q.kind ? { kind: q.kind } : {}),
      ...(q.businessId ? { restaurantId: q.businessId } : {}),
      ...(q.number
        ? { number: { startsWith: q.number.trim().toUpperCase() } }
        : {}),
      ...(q.einvoiceStatus ? { einvoiceStatus: q.einvoiceStatus } : {}),
      ...(q.supplyType ? { supplyType: q.supplyType } : {}),
      ...(b2b !== undefined ? { b2b } : {}),
      ...(issuedAt ? { issuedAt } : {}),
      ...(search
        ? {
            OR: [
              { number: { startsWith: search.toUpperCase() } },
              {
                restaurant: {
                  name: { contains: search, mode: 'insensitive' },
                },
              },
            ],
          }
        : {}),
    };
  }

  async adminList(
    q: AdminPlatformInvoiceQueryDto,
  ): Promise<AdminPlatformInvoiceListDto> {
    const limit = q.limit ?? 50;
    const where = this.adminWhere(q);
    const sum = {
      _count: { _all: true },
      _sum: {
        taxablePaise: true,
        cgstPaise: true,
        sgstPaise: true,
        igstPaise: true,
        totalPaise: true,
      },
    } as const;
    const [rows, invoices, credits] = await Promise.all([
      this.prisma.platformInvoice.findMany({
        where,
        orderBy: sortOrderBy(
          q.sortBy,
          q.sortOrder,
          {
            issuedAt: column('issuedAt'),
            totalPaise: column('totalPaise'),
            number: column('number'),
          },
          'issuedAt',
        ),
        take: limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
        include: {
          restaurant: { select: { name: true, slug: true, type: true } },
          originalInvoice: { select: { number: true } },
        },
      }),
      this.prisma.platformInvoice.aggregate({
        where: { AND: [where, { kind: 'invoice' }] },
        ...sum,
      }),
      this.prisma.platformInvoice.aggregate({
        where: { AND: [where, { kind: 'credit_note' }] },
        ...sum,
      }),
    ]);
    const page = rows.slice(0, limit);
    const net = (k: keyof typeof sum._sum) =>
      (invoices._sum[k] ?? 0) - (credits._sum[k] ?? 0);
    return {
      invoices: page.map((r): AdminPlatformInvoiceRowDto => ({
        id: r.id,
        kind: r.kind === 'credit_note' ? 'credit_note' : 'invoice',
        number: r.number,
        financialYear: r.financialYear,
        issuedAt: r.issuedAt,
        businessId: r.restaurantId,
        businessName: r.restaurant.name,
        businessSlug: r.restaurant.slug,
        businessType: r.restaurant.type,
        originalNumber: r.originalInvoice?.number ?? null,
        b2b: r.b2b,
        supplyType: r.supplyType === 'inter' ? 'inter' : 'intra',
        placeOfSupplyState: r.placeOfSupplyState,
        placeOfSupplyName:
          gstStateName(r.placeOfSupplyState) ?? r.placeOfSupplyState,
        taxablePaise: r.taxablePaise,
        cgstPaise: r.cgstPaise,
        sgstPaise: r.sgstPaise,
        igstPaise: r.igstPaise,
        totalPaise: r.totalPaise,
        currency: r.currency,
        einvoiceStatus:
          r.einvoiceStatus as AdminPlatformInvoiceRowDto['einvoiceStatus'],
        emailedAt: r.emailedAt,
      })),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
      totals: {
        count: (invoices._count._all ?? 0) + (credits._count._all ?? 0),
        taxablePaise: net('taxablePaise'),
        cgstPaise: net('cgstPaise'),
        sgstPaise: net('sgstPaise'),
        igstPaise: net('igstPaise'),
        totalPaise: net('totalPaise'),
      },
    };
  }

  /** SUPER_ADMIN download; the read is audited (§10, BE-PA-01). */
  async adminPdf(
    id: string,
    actor: AdminInvoiceActor,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const doc = await this.prisma.platformInvoice.findUnique({ where: { id } });
    if (!doc) throw new NotFoundException('Invoice not found');
    const buffer = await this.renderPdf(doc);
    await writePlatformAudit(this.prisma, {
      actorUserId: actor.adminId,
      action: 'platform_invoice.pdf_viewed',
      targetType: 'platform_invoice',
      targetId: doc.id,
      restaurantId: doc.restaurantId,
      after: { number: doc.number, kind: doc.kind },
      ip: actor.ipAddress ?? null,
      userAgent: actor.userAgent ?? null,
    });
    return { buffer, filename: documentFilename(doc.number) };
  }
}
