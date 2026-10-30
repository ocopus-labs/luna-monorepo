import {
  BadGatewayException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  formatPurchaseBillNumber,
  formatVendorPaymentNumber,
  PAYABLE_AGEING_BUCKETS,
  payableAgeingBucket,
  registeredGstinOf,
  SUPPLIER_STATEMENT_MAX_DAYS,
} from '@ocopus/domain';
import {
  formatDateOnlyInTz,
  isValidTimeZone,
} from 'src/lib/common/utils/date.util';
import { PdfService } from 'src/lib/common/services/pdf.service';
import { maskEmail } from 'src/lib/common/utils/pii-mask';
import { dec, ZERO, type Decimal } from 'src/lib/inventory';
import { MailService } from 'src/modules/mail';
import { PrismaService } from 'src/modules/prisma';
import { addressLinesOf } from './purchase-order-pdf';
import { supplierStatementPdfDoc } from './supplier-statement-pdf';
import {
  foldToBill,
  toBillSql,
  type ToBillContext,
  type ToBillRow,
} from './payables-to-bill';
import {
  billOutstanding,
  buildStatement,
  daysBetween,
  emptyBuckets,
  openingEntry,
  openingOutstanding,
  payableSummary,
  type AgeingBuckets,
  type PayableBill,
  type PayableSummary,
  type StatementEntry,
} from './vendor-payment-core';
import type {
  PayableAgeingDto,
  PayableFilter,
  PayableOpenItemDto,
  PayablesResponseDto,
  PayableTotalsDto,
  SupplierPayableDetailDto,
  SupplierPayableDto,
  SupplierStatementDto,
} from './dto';
import type { PurchaseActor } from './purchase-order.service';

const dateKey = (d: Date) => d.toISOString().slice(0, 10);
const money = (v: Decimal) => v.toFixed(2);

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

interface SupplierRow {
  id: string;
  name: string;
  code: string | null;
  creditDays: number | null;
  status: string;
  openingBalance: Prisma.Decimal;
  openingPaid: Prisma.Decimal;
  openingBalanceOn: Date | null;
  createdAt: Date;
}

interface Aggregates {
  billed: Map<string, Decimal>;
  notes: Map<string, Decimal>;
  unbilledNotes: Map<string, Decimal>;
  paid: Map<string, Decimal>;
  advances: Map<string, Decimal>;
  openBills: Map<string, PayableBill[]>;
  billMeta: Map<string, { supplierInvoiceNo: string }>;
}

function ageingDto(b: AgeingBuckets): PayableAgeingDto {
  return {
    not_due: money(b.not_due),
    d0_30: money(b.d0_30),
    d31_60: money(b.d31_60),
    d61_90: money(b.d61_90),
    d90_plus: money(b.d90_plus),
  };
}

/**
 * Payables (RX-07, retail-erp-plan §6 lane A): what the business owes each
 * supplier, its ageing and the supplier statement. Reads only; amounts come
 * from the documents (`vendor-payment-core.ts`): payable = opening + posted
 * bills − debit notes − payments. Every query is scoped by `businessId`.
 * Ageing is by days past the due date in the business's time zone. Bills
 * carry no currency column, so every figure is in the business currency
 * (`totals` keeps the per-currency shape the dashboards expect). Never the
 * supplier's bank details on a statement, PDF or email (the detail view has
 * the last 4 digits only, for cost roles).
 */
@Injectable()
export class PayablesService {
  private readonly logger = new Logger(PayablesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pdf: PdfService,
    private readonly mail: MailService,
  ) {}

  // ── Payables list ────────────────────────────────────────────────────

  async list(
    businessId: string,
    options: {
      q?: string;
      filter?: PayableFilter;
      limit: number;
      offset: number;
    },
  ): Promise<PayablesResponseDto> {
    const { timeZone, currency } = await this.businessOf(businessId);
    const today = formatDateOnlyInTz(new Date(), timeZone);
    const q = options.q?.trim();
    const suppliers = await this.prisma.supplier.findMany({
      where: {
        businessId,
        ...(q && {
          OR: [
            { name: { contains: q, mode: 'insensitive' } },
            { code: { contains: q, mode: 'insensitive' } },
          ],
        }),
      },
      select: SUPPLIER_SELECT,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    const ctx = { businessId, supplierId: null, today, timeZone, currency };
    const [agg, toBill] = await Promise.all([
      this.aggregates(businessId, null),
      this.toBill(ctx),
    ]);
    const filter = options.filter ?? 'all';
    const rows: Array<{ row: SupplierRow; s: PayableSummary }> = [];
    for (const row of suppliers) {
      const s = this.summaryOf(row, agg, today, timeZone);
      const active =
        !s.balance.isZero() ||
        !s.billed.isZero() ||
        !s.paid.isZero() ||
        !s.returned.isZero() ||
        !s.opening.isZero();
      if (!active) continue;
      if (filter === 'owing' && !s.balance.gt(0)) continue;
      if (filter === 'overdue' && !s.overdue.gt(0)) continue;
      if (filter === 'credit' && !s.balance.lt(0)) continue;
      rows.push({ row, s });
    }
    // Most overdue first, then the biggest balance, then by name.
    rows.sort(
      (a, b) =>
        b.s.overdue.cmp(a.s.overdue) ||
        b.s.balance.cmp(a.s.balance) ||
        a.row.name.localeCompare(b.row.name),
    );
    return {
      suppliers: rows
        .slice(options.offset, options.offset + options.limit)
        .map((r) => this.payableDto(r.row, r.s, currency)),
      total: rows.length,
      totals: rows.length ? [totalsOf(rows, currency)] : [],
      asOf: today,
      toBill,
    };
  }

  // ── One supplier ─────────────────────────────────────────────────────

  async supplierDetail(
    businessId: string,
    supplierId: string,
  ): Promise<SupplierPayableDetailDto> {
    const { timeZone, currency } = await this.businessOf(businessId);
    const today = formatDateOnlyInTz(new Date(), timeZone);
    const row = await this.supplierRow(businessId, supplierId);
    const last4 = await this.prisma.supplier.findFirst({
      where: { id: supplierId, businessId },
      select: { bankAccountLast4: true },
    });
    const ctx = { businessId, supplierId, today, timeZone, currency };
    const [agg, toBill] = await Promise.all([
      this.aggregates(businessId, supplierId),
      this.toBill(ctx),
    ]);
    const s = this.summaryOf(row, agg, today, timeZone);
    const openItems = this.openItemsOf(row, agg, today, timeZone);
    const advances = await this.prisma.$queryRaw<
      Array<{
        id: string;
        number: number;
        paid_on: Date;
        amount: Prisma.Decimal;
        allocated_amount: Prisma.Decimal;
      }>
    >`SELECT "id", "number", "paid_on", "amount", "allocated_amount"
        FROM "vendor_payments"
       WHERE "business_id" = ${businessId} AND "supplier_id" = ${supplierId}
         AND "voided_at" IS NULL AND "allocated_amount" < "amount"
       ORDER BY "paid_on", "number"`;
    return {
      payable: this.payableDto(row, s, currency),
      bankAccountLast4: last4?.bankAccountLast4 ?? null,
      openItems,
      advances: advances.map((a) => ({
        paymentId: a.id,
        paymentNumber: formatVendorPaymentNumber(a.number),
        paidOn: dateKey(a.paid_on),
        amount: money(dec(a.amount)),
        unallocated: money(dec(a.amount).sub(dec(a.allocated_amount))),
      })),
      asOf: today,
      toBill,
    };
  }

  // ── Statement ────────────────────────────────────────────────────────

  async statement(
    businessId: string,
    supplierId: string,
    range: { from?: string; to?: string },
  ): Promise<SupplierStatementDto> {
    const { timeZone, currency } = await this.businessOf(businessId);
    const today = formatDateOnlyInTz(new Date(), timeZone);
    const from = range.from ?? null;
    const to = range.to ?? today;
    checkRange(from, to);
    const row = await this.supplierRow(businessId, supplierId);
    const [bills, notes, payments] = await Promise.all([
      this.prisma.purchaseBill.findMany({
        where: { businessId, supplierId, status: 'posted' },
        select: {
          id: true,
          number: true,
          supplierInvoiceNo: true,
          supplierInvoiceDate: true,
          totalAmount: true,
          createdAt: true,
        },
      }),
      this.prisma.purchaseReturn.findMany({
        where: { businessId, supplierId },
        select: {
          id: true,
          debitNoteNumber: true,
          debitNoteDate: true,
          againstInvoiceNo: true,
          totalAmount: true,
          createdAt: true,
        },
      }),
      // A voided payment (RX-07b) is off the statement, as its reversal
      // takes it off the books.
      this.prisma.vendorPayment.findMany({
        where: { businessId, supplierId, voidedAt: null },
        select: {
          id: true,
          number: true,
          paidOn: true,
          method: true,
          reference: true,
          amount: true,
          createdAt: true,
        },
      }),
    ]);
    const entries: StatementEntry[] = [];
    const open = openingEntry(
      dec(row.openingBalance),
      this.openingOn(row, timeZone),
      row.createdAt.getTime(),
    );
    if (open) entries.push(open);
    for (const b of bills) {
      entries.push({
        kind: 'bill',
        date: dateKey(b.supplierInvoiceDate),
        id: b.id,
        reference: `${formatPurchaseBillNumber(b.number)} · ${b.supplierInvoiceNo}`,
        credit: dec(b.totalAmount),
        debit: ZERO,
        at: b.createdAt.getTime(),
      });
    }
    for (const n of notes) {
      entries.push({
        kind: 'debit_note',
        date: dateKey(n.debitNoteDate),
        id: n.id,
        reference: n.againstInvoiceNo
          ? `${n.debitNoteNumber} · ${n.againstInvoiceNo}`
          : n.debitNoteNumber,
        credit: ZERO,
        debit: dec(n.totalAmount),
        at: n.createdAt.getTime(),
      });
    }
    for (const p of payments) {
      entries.push({
        kind: 'payment',
        date: dateKey(p.paidOn),
        id: p.id,
        reference: [
          formatVendorPaymentNumber(p.number),
          METHOD_LABELS[p.method] ?? p.method,
          p.reference,
        ]
          .filter(Boolean)
          .join(' · '),
        credit: ZERO,
        debit: dec(p.amount),
        at: p.createdAt.getTime(),
      });
    }
    const st = buildStatement(entries, from, to);
    return {
      supplier: { id: row.id, name: row.name },
      currency,
      from,
      to,
      broughtForward: money(st.broughtForward),
      rows: st.rows.map((r) => ({
        kind: r.kind,
        date: r.date,
        id: r.id,
        reference: r.reference,
        credit: money(r.credit),
        debit: money(r.debit),
        balance: money(r.balance),
      })),
      totalCredit: money(st.totalCredit),
      totalDebit: money(st.totalDebit),
      closing: money(st.closing),
    };
  }

  /** The statement as a PDF. Never bank details. */
  async statementPdf(
    businessId: string,
    supplierId: string,
    range: { from?: string; to?: string },
  ): Promise<{
    buffer: Buffer;
    filename: string;
    supplierEmail: string | null;
  }> {
    const statement = await this.statement(businessId, supplierId, range);
    const [business, supplier] = await Promise.all([
      this.prisma.business.findUnique({
        where: { id: businessId },
        select: { name: true, address: true, settings: true, timezone: true },
      }),
      this.prisma.supplier.findFirst({
        where: { id: supplierId, businessId },
        select: {
          name: true,
          address: true,
          city: true,
          pincode: true,
          stateCode: true,
          taxId: true,
          email: true,
        },
      }),
    ]);
    if (!business || !supplier) throw this.supplierNotFound();
    const gstin = registeredGstinOf(business.settings);
    const now = new Date();
    const buffer = await this.pdf.render(
      supplierStatementPdfDoc({
        statement,
        business: {
          name: business.name,
          addressLines: addressLinesOf(business.address),
          gstin,
          stateCode: gstin ? gstin.slice(0, 2) : null,
        },
        supplier: {
          name: supplier.name,
          addressLines: [
            supplier.address ?? '',
            [supplier.city, supplier.pincode].filter(Boolean).join(' '),
          ].filter((l) => l.trim()),
          gstin: supplier.taxId ?? null,
          stateCode: supplier.stateCode ?? null,
        },
        renderedAt: now,
        asOf: formatDateOnlyInTz(now, tzOf(business.timezone)),
      }),
    );
    const slug =
      supplier.name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') ||
      'supplier';
    return {
      buffer,
      filename: `Statement-${slug}-${statement.to}.pdf`,
      supplierEmail: supplier.email ?? null,
    };
  }

  /** Email the statement PDF to the supplier (audited, address masked). */
  async emailStatement(
    businessId: string,
    supplierId: string,
    input: { email?: string; message?: string; from?: string; to?: string },
    actor: PurchaseActor,
  ): Promise<{ sentTo: string }> {
    const { buffer, filename, supplierEmail } = await this.statementPdf(
      businessId,
      supplierId,
      { from: input.from, to: input.to },
    );
    const to = input.email?.trim() || supplierEmail;
    if (!to) {
      throw new UnprocessableEntityException({
        code: 'PO_EMAIL_REQUIRED',
        message: 'This supplier has no email. Enter one to send it to.',
        details: { field: 'email' },
      });
    }
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { name: true },
    });
    const from = business?.name ?? 'Your customer';
    const note = input.message?.trim();
    try {
      await this.mail.send({
        to,
        fromName: from,
        subject: `Account statement from ${from}`,
        text: `${note ? `${note}\n\n` : ''}Please find your account statement attached. Tell us of any difference.\n\n${from}`,
        html: `${note ? `<p>${escapeHtml(note)}</p>` : ''}<p>Please find your account statement attached. Tell us of any difference.</p><p>${escapeHtml(from)}</p>`,
        attachments: [
          { filename, content: buffer, contentType: 'application/pdf' },
        ],
      });
    } catch (err) {
      this.logger.warn(
        `Statement email failed: ${err instanceof Error ? err.name : 'error'}`,
      );
      throw new BadGatewayException({
        code: 'PO_EMAIL_FAILED',
        message:
          'The email couldn’t be sent just now. Try again, or download the PDF and send it yourself.',
      });
    }
    await this.prisma.auditLog.create({
      data: {
        businessId,
        userId: actor.userId,
        action: 'UPDATE',
        resource: 'supplier',
        resourceId: supplierId,
        details: {
          action: 'statement_emailed',
          toSupplierOnFile: !input.email?.trim(),
          withNote: !!note,
          from: input.from ?? null,
          to: input.to ?? null,
        } as object,
        ipAddress: actor.context?.ipAddress,
        userAgent: actor.context?.userAgent,
      },
    });
    return { sentTo: maskEmail(to) };
  }

  // ── Internals ────────────────────────────────────────────────────────

  private async businessOf(
    businessId: string,
  ): Promise<{ timeZone: string; currency: string }> {
    const biz = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { timezone: true, currency: true },
    });
    if (!biz) throw new NotFoundException('Business not found');
    return { timeZone: tzOf(biz.timezone), currency: biz.currency || 'INR' };
  }

  private async supplierRow(
    businessId: string,
    supplierId: string,
  ): Promise<SupplierRow> {
    const row = await this.prisma.supplier.findFirst({
      where: { id: supplierId, businessId },
      select: SUPPLIER_SELECT,
    });
    if (!row) throw this.supplierNotFound();
    return row;
  }

  private supplierNotFound() {
    return new NotFoundException({
      code: 'SUPPLIER_INVALID',
      message: 'That supplier is not on this business.',
    });
  }

  /** The opening balance (while it owes) and each posted bill that still owes, oldest due first. */
  private openItemsOf(
    row: SupplierRow,
    agg: Aggregates,
    today: string,
    timeZone: string,
  ): PayableOpenItemDto[] {
    const openItems: PayableOpenItemDto[] = [];
    const opening = openingOutstanding(
      dec(row.openingBalance),
      dec(row.openingPaid),
    );
    const openingOn = this.openingOn(row, timeZone);
    if (opening.gt(0)) {
      const days = daysBetween(openingOn, today);
      openItems.push({
        target: 'opening',
        billId: null,
        billNumber: null,
        supplierInvoiceNo: null,
        docDate: openingOn,
        dueDate: openingOn,
        total: money(dec(row.openingBalance)),
        returned: '0.00',
        paid: money(dec(row.openingPaid)),
        outstanding: money(opening),
        daysPastDue: days,
        bucket: payableAgeingBucket(days),
      });
    }
    for (const b of agg.openBills.get(row.id) ?? []) {
      const days = daysBetween(b.dueDate, today);
      openItems.push({
        target: 'bill',
        billId: b.billId,
        billNumber: formatPurchaseBillNumber(b.number),
        supplierInvoiceNo:
          agg.billMeta.get(b.billId)?.supplierInvoiceNo ?? null,
        docDate: b.docDate,
        dueDate: b.dueDate,
        total: money(b.total),
        returned: money(b.returned),
        paid: money(b.paid),
        outstanding: money(billOutstanding(b.total, b.returned, b.paid)),
        daysPastDue: days,
        bucket: payableAgeingBucket(days),
      });
    }
    openItems.sort(
      (a, b) =>
        a.dueDate.localeCompare(b.dueDate) ||
        a.docDate.localeCompare(b.docDate) ||
        (a.billNumber ?? '').localeCompare(b.billNumber ?? ''),
    );
    return openItems;
  }

  /** UI-4c: receipts still to bill (`payables-to-bill.ts`), one statement. */
  private async toBill(ctx: ToBillContext) {
    const rows = await this.prisma.$queryRaw<ToBillRow[]>(
      toBillSql(ctx.businessId, ctx.today, ctx.timeZone, ctx.supplierId),
    );
    return foldToBill(rows, ctx.currency, ctx.timeZone);
  }

  private openingOn(row: SupplierRow, timeZone: string): string {
    return row.openingBalanceOn
      ? dateKey(row.openingBalanceOn)
      : formatDateOnlyInTz(row.createdAt, timeZone);
  }

  /**
   * Per-supplier sums over the business (or one supplier): posted bills,
   * debit notes (all, and those without a bill), payments and what they
   * left unallocated, and every posted bill whose outstanding isn't zero.
   */
  private async aggregates(
    businessId: string,
    supplierId: string | null,
  ): Promise<Aggregates> {
    const sup = supplierId
      ? Prisma.sql`AND "supplier_id" = ${supplierId}`
      : Prisma.empty;
    const supB = supplierId
      ? Prisma.sql`AND b."supplier_id" = ${supplierId}`
      : Prisma.empty;
    const [billed, notes, paid, open] = await Promise.all([
      this.prisma.$queryRaw<
        Array<{ supplier_id: string; total: Prisma.Decimal }>
      >`
        SELECT "supplier_id", sum("total_amount") AS total FROM "purchase_bills"
         WHERE "business_id" = ${businessId} AND "status" = 'posted' ${sup}
         GROUP BY "supplier_id"`,
      this.prisma.$queryRaw<
        Array<{
          supplier_id: string;
          total: Prisma.Decimal;
          unbilled: Prisma.Decimal;
        }>
      >`SELECT "supplier_id", sum("total_amount") AS total,
               coalesce(sum("total_amount") FILTER (WHERE "bill_id" IS NULL), 0) AS unbilled
          FROM "purchase_returns"
         WHERE "business_id" = ${businessId} ${sup}
         GROUP BY "supplier_id"`,
      this.prisma.$queryRaw<
        Array<{
          supplier_id: string;
          total: Prisma.Decimal;
          advance: Prisma.Decimal;
        }>
      >`SELECT "supplier_id", sum("amount") AS total,
               sum("amount" - "allocated_amount") AS advance
          FROM "vendor_payments"
         WHERE "business_id" = ${businessId} AND "voided_at" IS NULL ${sup}
         GROUP BY "supplier_id"`,
      this.prisma.$queryRaw<
        Array<{
          id: string;
          supplier_id: string;
          number: number;
          supplier_invoice_no: string;
          supplier_invoice_date: Date;
          due_date: Date;
          total_amount: Prisma.Decimal;
          paid_amount: Prisma.Decimal;
          returned: Prisma.Decimal;
        }>
      >`SELECT b."id", b."supplier_id", b."number", b."supplier_invoice_no",
               b."supplier_invoice_date", b."due_date", b."total_amount", b."paid_amount",
               coalesce(r.total, 0) AS returned
          FROM "purchase_bills" b
          LEFT JOIN (
            SELECT "bill_id", sum("total_amount") AS total FROM "purchase_returns"
             WHERE "business_id" = ${businessId} AND "bill_id" IS NOT NULL ${sup}
             GROUP BY "bill_id"
          ) r ON r."bill_id" = b."id"
         WHERE b."business_id" = ${businessId} AND b."status" = 'posted' ${supB}
           AND b."total_amount" - coalesce(r.total, 0) - b."paid_amount" <> 0`,
    ]);
    const agg: Aggregates = {
      billed: new Map(billed.map((r) => [r.supplier_id, dec(r.total)])),
      notes: new Map(notes.map((r) => [r.supplier_id, dec(r.total)])),
      unbilledNotes: new Map(
        notes.map((r) => [r.supplier_id, dec(r.unbilled)]),
      ),
      paid: new Map(paid.map((r) => [r.supplier_id, dec(r.total)])),
      advances: new Map(paid.map((r) => [r.supplier_id, dec(r.advance)])),
      openBills: new Map(),
      billMeta: new Map(),
    };
    for (const b of open) {
      const list = agg.openBills.get(b.supplier_id) ?? [];
      list.push({
        billId: b.id,
        number: b.number,
        docDate: dateKey(b.supplier_invoice_date),
        dueDate: dateKey(b.due_date),
        total: dec(b.total_amount),
        returned: dec(b.returned),
        paid: dec(b.paid_amount),
      });
      agg.openBills.set(b.supplier_id, list);
      agg.billMeta.set(b.id, { supplierInvoiceNo: b.supplier_invoice_no });
    }
    return agg;
  }

  private summaryOf(
    row: SupplierRow,
    agg: Aggregates,
    today: string,
    timeZone: string,
  ): PayableSummary {
    return payableSummary({
      opening: dec(row.openingBalance),
      openingPaid: dec(row.openingPaid),
      openingOn: this.openingOn(row, timeZone),
      billed: agg.billed.get(row.id) ?? ZERO,
      bills: agg.openBills.get(row.id) ?? [],
      unbilledNotes: agg.unbilledNotes.get(row.id) ?? ZERO,
      advances: agg.advances.get(row.id) ?? ZERO,
      payments: agg.paid.get(row.id) ?? ZERO,
      notes: agg.notes.get(row.id) ?? ZERO,
      today,
    });
  }

  private payableDto(
    row: SupplierRow,
    s: PayableSummary,
    currency: string,
  ): SupplierPayableDto {
    return {
      supplier: {
        id: row.id,
        name: row.name,
        code: row.code,
        creditDays: row.creditDays,
        status: row.status === 'inactive' ? 'inactive' : 'active',
      },
      currency,
      opening: money(s.opening),
      billed: money(s.billed),
      returned: money(s.returned),
      paid: money(s.paid),
      balance: money(s.balance),
      open: money(s.open),
      credit: money(s.credit),
      overdue: money(s.overdue),
      oldestDue: s.oldestDue,
      ageing: ageingDto(s.buckets),
    };
  }
}

const SUPPLIER_SELECT = {
  id: true,
  name: true,
  code: true,
  creditDays: true,
  status: true,
  openingBalance: true,
  openingPaid: true,
  openingBalanceOn: true,
  createdAt: true,
} satisfies Prisma.SupplierSelect;

const METHOD_LABELS: Record<string, string> = {
  cash: 'Cash',
  bank_transfer: 'Bank transfer',
  upi: 'UPI',
  cheque: 'Cheque',
};

function tzOf(tz: string | null | undefined): string {
  return tz && isValidTimeZone(tz) ? tz : 'UTC';
}

function checkRange(from: string | null, to: string): void {
  const valid = (k: string) => {
    const d = new Date(`${k}T00:00:00.000Z`);
    return !Number.isNaN(d.getTime()) && dateKey(d) === k;
  };
  const bad =
    !valid(to) ||
    (from !== null &&
      (!valid(from) ||
        from > to ||
        daysBetween(from, to) > SUPPLIER_STATEMENT_MAX_DAYS));
  if (bad) {
    throw new UnprocessableEntityException({
      code: 'PAYABLE_RANGE_INVALID',
      message: `Pick a start on or before the end, at most ${SUPPLIER_STATEMENT_MAX_DAYS} days apart.`,
      details: { maxDays: SUPPLIER_STATEMENT_MAX_DAYS },
    });
  }
}

/** The list's totals over every matching supplier (one currency: the business's). */
function totalsOf(
  rows: Array<{ s: PayableSummary }>,
  currency: string,
): PayableTotalsDto {
  const sum = (pick: (s: PayableSummary) => Decimal) =>
    money(rows.reduce((t, r) => t.add(pick(r.s)), ZERO));
  const buckets = emptyBuckets();
  for (const r of rows)
    for (const b of PAYABLE_AGEING_BUCKETS)
      buckets[b] = buckets[b].add(r.s.buckets[b]);
  return {
    currency,
    suppliers: rows.length,
    suppliersOverdue: rows.filter((r) => r.s.overdue.gt(0)).length,
    balance: sum((s) => s.balance),
    open: sum((s) => s.open),
    credit: sum((s) => s.credit),
    overdue: sum((s) => s.overdue),
    ageing: ageingDto(buckets),
  };
}
