import {
  BadGatewayException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
  BadRequestException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import {
  PAYABLE_AGEING_BUCKETS,
  USER_ROLES,
  canManageReceivables,
  canRecordReceivableReceipts,
  canSeeReceivables,
  canVoidCustomerReceipt,
  CUSTOMER_RECEIPT_VOID_REASON_MAX,
  checkGstin,
  formatCustomerReceiptNumber,
  payableAgeingBucket,
  redactFreeText,
  registeredGstinOf,
  type CustomerReceiptCashDestination,
  type CustomerReceiptMethod,
  type CustomerReceiptStatus,
} from '@ocopus/domain';
import {
  assertBooksOpen,
  enqueueAccounting,
  touchAccounting,
} from 'src/lib/accounting';
import { requestFingerprint } from 'src/lib/common/utils/idempotency.util';
import {
  formatDateOnlyInTz,
  isValidTimeZone,
} from 'src/lib/common/utils/date.util';
import { decryptCustomerPii } from 'src/lib/crypto/customer-pii';
import { PdfService } from 'src/lib/common/services/pdf.service';
import { maskEmail } from 'src/lib/common/utils/pii-mask';
import { dec, ZERO, type Decimal } from 'src/lib/inventory';
import {
  amountOf,
  availableCredit,
  buildReceivableStatement,
  daysBetween,
  emptyReceivableBuckets,
  invoiceOutstanding,
  loadReceiptTotals,
  loadReceivableInvoices,
  lockCustomerForCredit,
  NO_RECEIPTS,
  nothingToApply,
  planReceiptAllocations,
  RECEIVABLE_OPENING_ID,
  RECEIVABLE_OPENING_LABEL,
  receivableSummary,
  type OpenInvoice,
  type ReceiptAllocationPlan,
  type ReceiptAllocationRequest,
  type ReceivableBuckets,
  type ReceivableStatementEntry,
  type ReceivableSummary,
} from 'src/lib/receivables';
import { CashDrawerService } from 'src/modules/cash-drawer';
import { MailService } from 'src/modules/mail';
import { PrismaService } from 'src/modules/prisma';
import { addressLinesOf } from 'src/modules/purchase-order';
import { customerStatementPdfDoc } from './customer-statement-pdf';
import { customerReceiptPdfDoc } from './customer-receipt-pdf';
import type {
  ApplyCustomerReceiptDto,
  CreateCustomerReceiptDto,
  CustomerCreditCheckDto,
  CustomerReceiptDto,
  CustomerReceivableDetailDto,
  CustomerReceivableDto,
  ReceiptAllocationInputDto,
  ReceivableAgeingDto,
  ReceivableFilter,
  ReceivableStatementDto,
  ReceivablesResponseDto,
  UpdateCustomerCreditDto,
} from './dto/receivables.dto';

type Tx = Prisma.TransactionClient;

export interface ReceivableActor {
  userId: string;
  role: string | null;
  context?: { ipAddress?: string; userAgent?: string };
}

const RECEIPT_INCLUDE = {
  customer: { select: { id: true, name: true } },
  allocations: {
    orderBy: [{ createdAt: 'asc' }, { sortOrder: 'asc' }, { id: 'asc' }],
    include: {
      order: { select: { invoiceNumber: true, orderNumber: true } },
    },
  },
} satisfies Prisma.CustomerReceiptInclude;

type LoadedReceipt = Prisma.CustomerReceiptGetPayload<{
  include: typeof RECEIPT_INCLUDE;
}>;

const dateKey = (d: Date) => d.toISOString().slice(0, 10);
const money = (v: Decimal) => v.toFixed(2);

const METHOD_LABELS: Record<string, string> = {
  cash: 'Cash',
  upi: 'UPI',
  card: 'Card',
  bank_transfer: 'Bank transfer',
  cheque: 'Cheque',
};

/**
 * Receivables on account (RX-31, retail-erp-plan §6 lane E): customers' credit
 * terms, what each owes and its ageing, the customer statement, and customer
 * receipts allocated to on-account invoices. The arithmetic is
 * `lib/receivables/receivable-core.ts`; the till's `on_account` tender is
 * checked by `chargeOnAccountTx` inside the payment transaction.
 *
 * Every query is scoped by `businessId`. Recording a receipt is one
 * transaction: a per-business advisory lock (the `CR-` number), the
 * customer's row `FOR UPDATE` (every on-account charge and receipt of that
 * customer serialises there), what each invoice still owes read after it,
 * then, for drawer cash, the open drawer session, the receipt, its
 * allocations, the drawer `receipt` movement, `enqueueAccounting
 * (customer_receipt)` and the audit row (ids and amounts only). Idempotent on
 * its key; the same key with another body is a 409.
 *
 * Personal data: receipts hold ids and amounts; the customer's name is read
 * for a response and their GSTIN decrypted only to render a statement. Their
 * email is decrypted only to send the statement (QA ACC-5); it is never
 * returned unmasked, logged or audited.
 */
@Injectable()
export class ReceivablesService {
  private readonly logger = new Logger(ReceivablesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly drawers: CashDrawerService,
    private readonly pdf: PdfService,
    private readonly mail: MailService,
  ) {}

  // ── Credit terms ─────────────────────────────────────────────────────

  async updateCredit(
    businessId: string,
    customerId: string,
    dto: UpdateCustomerCreditDto,
    actor: ReceivableActor,
  ): Promise<{ creditLimit: string | null; creditDays: number }> {
    this.assertCanManage(actor);
    const row = await this.prisma.$transaction(async (tx) => {
      const locked = await lockCustomerForCredit(tx, businessId, customerId);
      if (!locked) throw customerNotFound();
      if (locked.status === 'erased' || locked.status === 'merged') {
        throw new UnprocessableEntityException({
          code: 'ON_ACCOUNT_NOT_ENABLED',
          message: 'An erased or merged customer can’t be given credit.',
        });
      }
      const data: Prisma.CustomerUpdateManyMutationInput = {};
      if (dto.creditLimit !== undefined) {
        data.creditLimit =
          dto.creditLimit === null
            ? null
            : amountOf(dto.creditLimit).toFixed(2);
      }
      if (dto.creditDays !== undefined) data.creditDays = dto.creditDays;
      await tx.customer.updateMany({
        where: { id: customerId, businessId },
        data,
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'customer.credit_terms',
          resource: 'customer',
          resourceId: customerId,
          details: {
            creditLimit:
              dto.creditLimit === undefined
                ? undefined
                : dto.creditLimit === null
                  ? null
                  : amountOf(dto.creditLimit).toFixed(2),
            creditDays: dto.creditDays,
          },
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
      return tx.customer.findFirst({
        where: { id: customerId, businessId },
        select: { creditLimit: true, creditDays: true },
      });
    });
    return {
      creditLimit:
        row?.creditLimit == null ? null : money(dec(row.creditLimit)),
      creditDays: row?.creditDays ?? 0,
    };
  }

  /** The till's check before offering "On account" (no lock: advisory). */
  async creditCheck(
    businessId: string,
    customerId: string,
    amount: number | undefined,
    role: string | null,
  ): Promise<CustomerCreditCheckDto> {
    const c = await this.prisma.customer.findFirst({
      where: { id: customerId, businessId },
      select: { id: true, status: true, creditLimit: true },
    });
    if (!c) throw customerNotFound();
    const limit = c.creditLimit == null ? null : dec(c.creditLimit);
    if (c.status !== 'active' || limit === null || !limit.gt(0)) {
      return { enabled: false, fits: false, available: null };
    }
    const { timeZone, currency } = await this.businessOf(businessId);
    const today = formatDateOnlyInTz(new Date(), timeZone);
    const s = await this.summaryFor(
      businessId,
      customerId,
      timeZone,
      currency,
      today,
    );
    const room = availableCredit(limit, s.balance);
    const fits = amount === undefined ? room.gt(0) : amountOf(amount).lte(room);
    return {
      enabled: true,
      fits,
      available: canSeeReceivables(role) ? money(room) : null,
    };
  }

  // ── Receivables list and one customer ────────────────────────────────

  async list(
    businessId: string,
    options: {
      q?: string;
      filter?: ReceivableFilter;
      limit: number;
      offset: number;
    },
  ): Promise<ReceivablesResponseDto> {
    const { timeZone, currency } = await this.businessOf(businessId);
    const today = formatDateOnlyInTz(new Date(), timeZone);
    const [invoices, receipts] = await Promise.all([
      loadReceivableInvoices(this.prisma, businessId, null, timeZone, currency),
      loadReceiptTotals(this.prisma, businessId, null, currency),
    ]);
    const credited = await this.prisma.customer.findMany({
      where: { businessId, creditLimit: { not: null } },
      select: { id: true },
    });
    const ids = [
      ...new Set([
        ...invoices.keys(),
        ...receipts.keys(),
        ...credited.map((c) => c.id),
      ]),
    ];
    const q = options.q?.trim();
    const customers = ids.length
      ? await this.prisma.customer.findMany({
          where: {
            businessId,
            id: { in: ids },
            ...(q && { name: { contains: q, mode: 'insensitive' } }),
          },
          select: { id: true, name: true, creditLimit: true, creditDays: true },
        })
      : [];
    const filter = options.filter ?? 'all';
    const rows: Array<{ dto: CustomerReceivableDto; s: ReceivableSummary }> =
      [];
    for (const c of customers) {
      const s = receivableSummary({
        invoices: invoices.get(c.id) ?? [],
        ...(receipts.get(c.id) ?? NO_RECEIPTS),
        today,
      });
      if (filter === 'owing' && !s.balance.gt(0)) continue;
      if (filter === 'overdue' && !s.overdue.gt(0)) continue;
      if (filter === 'credit' && !s.balance.lt(0)) continue;
      rows.push({ dto: this.receivableDto(c, s, currency), s });
    }
    rows.sort(
      (a, b) =>
        b.s.overdue.cmp(a.s.overdue) ||
        b.s.balance.cmp(a.s.balance) ||
        a.dto.name.localeCompare(b.dto.name),
    );
    const sum = (f: (s: ReceivableSummary) => Decimal) =>
      money(rows.reduce((t, r) => t.add(f(r.s)), ZERO));
    const buckets = rows.reduce((t, r) => {
      for (const b of PAYABLE_AGEING_BUCKETS) t[b] = t[b].add(r.s.buckets[b]);
      return t;
    }, emptyReceivableBuckets());
    return {
      customers: rows
        .slice(options.offset, options.offset + options.limit)
        .map((r) => r.dto),
      total: rows.length,
      totals: rows.length
        ? [
            {
              currency,
              customers: rows.length,
              balance: sum((s) => s.balance),
              open: sum((s) => s.open),
              credit: sum((s) => s.credit),
              overdue: sum((s) => s.overdue),
              ageing: ageingDto(buckets),
            },
          ]
        : [],
      asOf: today,
    };
  }

  async customerDetail(
    businessId: string,
    customerId: string,
  ): Promise<CustomerReceivableDetailDto> {
    const { timeZone, currency } = await this.businessOf(businessId);
    const today = formatDateOnlyInTz(new Date(), timeZone);
    const c = await this.prisma.customer.findFirst({
      where: { id: customerId, businessId },
      select: { id: true, name: true, creditLimit: true, creditDays: true },
    });
    if (!c) throw customerNotFound();
    const [invoices, receipts] = await Promise.all([
      loadReceivableInvoices(
        this.prisma,
        businessId,
        [customerId],
        timeZone,
        currency,
      ),
      loadReceiptTotals(this.prisma, businessId, [customerId], currency),
    ]);
    const list = invoices.get(customerId) ?? [];
    const s = receivableSummary({
      invoices: list,
      ...(receipts.get(customerId) ?? NO_RECEIPTS),
      today,
    });
    const openInvoices = list
      .filter((i) =>
        invoiceOutstanding(i.charged, i.refunded, i.allocated).gt(0),
      )
      .map((i) => {
        const days = daysBetween(i.dueDate, today);
        return {
          orderId: i.orderId,
          kind: i.kind ?? ('invoice' as const),
          label: i.label,
          docDate: i.docDate,
          dueDate: i.dueDate,
          charged: money(i.charged),
          refunded: money(i.refunded),
          allocated: money(i.allocated),
          outstanding: money(
            invoiceOutstanding(i.charged, i.refunded, i.allocated),
          ),
          daysPastDue: days,
          bucket: payableAgeingBucket(days),
        };
      })
      .sort(
        (a, b) =>
          a.dueDate.localeCompare(b.dueDate) ||
          a.docDate.localeCompare(b.docDate) ||
          a.label.localeCompare(b.label),
      );
    const advances = await this.prisma.$queryRaw<
      Array<{
        id: string;
        number: number;
        received_on: Date;
        amount: Prisma.Decimal;
        allocated_amount: Prisma.Decimal;
      }>
    >`SELECT "id", "number", "received_on", "amount", "allocated_amount"
        FROM "customer_receipts"
       WHERE "business_id" = ${businessId} AND "customer_id" = ${customerId}
         AND "allocated_amount" < "amount" AND "voided_at" IS NULL
       ORDER BY "received_on", "number"`;
    return {
      receivable: this.receivableDto(c, s, currency),
      openInvoices,
      advances: advances.map((a) => ({
        receiptId: a.id,
        receiptNumber: formatCustomerReceiptNumber(a.number),
        receivedOn: dateKey(a.received_on),
        amount: money(dec(a.amount)),
        unallocated: money(dec(a.amount).sub(dec(a.allocated_amount))),
      })),
      asOf: today,
    };
  }

  // ── Statement ────────────────────────────────────────────────────────

  async statement(
    businessId: string,
    customerId: string,
    range: { from?: string; to?: string },
  ): Promise<ReceivableStatementDto> {
    const { timeZone, currency } = await this.businessOf(businessId);
    const today = formatDateOnlyInTz(new Date(), timeZone);
    const from = range.from ?? null;
    const to = range.to ?? today;
    checkRange(from, to);
    const c = await this.prisma.customer.findFirst({
      where: { id: customerId, businessId },
      select: { id: true, name: true, taxId: true },
    });
    if (!c) throw customerNotFound();
    const [charges, refunds, opening, receipts] = await Promise.all([
      this.prisma.$queryRaw<
        Array<{
          id: string;
          at: Date;
          created_at: Date;
          label: string;
          amount: Prisma.Decimal;
        }>
      >`SELECT p.id, coalesce(p.client_captured_at, p.created_at) AS at,
               p.created_at, coalesce(o.invoice_number, o.order_number) AS label,
               p.amount
          FROM payments p
          JOIN orders o ON o.id = p.order_id AND o.business_id = p.business_id
         WHERE p.business_id = ${businessId} AND o.customer_id = ${customerId}
           AND p.method = 'on_account' AND p.deleted_at IS NULL
           AND o.deleted_at IS NULL
           AND p.status IN ('completed', 'partially_refunded', 'refunded')`,
      this.prisma.$queryRaw<
        Array<{
          id: string;
          refunded_at: Date;
          label: string;
          note: string | null;
          amount: Prisma.Decimal;
        }>
      >`SELECT r.id, r.refunded_at, coalesce(o.invoice_number, o.order_number) AS label,
               r.credit_note_number AS note, r.amount
          FROM refunds r
          JOIN payments p ON p.id = r.payment_id AND p.business_id = r.business_id
          JOIN orders o ON o.id = p.order_id AND o.business_id = p.business_id
         WHERE r.business_id = ${businessId} AND o.customer_id = ${customerId}
           AND r.status = 'completed' AND p.method = 'on_account'
           AND p.deleted_at IS NULL AND o.deleted_at IS NULL`,
      // RX-45: the opening balance from the old system, if any.
      this.prisma.customerOpeningBalance.findFirst({
        where: { businessId, customerId, currency },
        select: { id: true, amount: true, asOf: true, createdAt: true },
      }),
      // RX-31b: a voided receipt was never money received (the books reverse it).
      this.prisma.customerReceipt.findMany({
        where: { businessId, customerId, voidedAt: null },
        select: {
          id: true,
          number: true,
          receivedOn: true,
          method: true,
          reference: true,
          amount: true,
          createdAt: true,
        },
      }),
    ]);
    const entries: ReceivableStatementEntry[] = [
      ...(opening
        ? [
            {
              kind: 'opening' as const,
              date: dateKey(opening.asOf),
              id: opening.id,
              reference: RECEIVABLE_OPENING_LABEL,
              debit: dec(opening.amount),
              credit: ZERO,
              at: opening.createdAt.getTime(),
            },
          ]
        : []),
      ...charges.map((p) => ({
        kind: 'invoice' as const,
        date: formatDateOnlyInTz(p.at, timeZone),
        id: p.id,
        reference: p.label,
        debit: dec(p.amount),
        credit: ZERO,
        at: p.created_at.getTime(),
      })),
      ...refunds.map((r) => ({
        kind: 'credit_note' as const,
        date: formatDateOnlyInTz(r.refunded_at, timeZone),
        id: r.id,
        reference: [r.note, r.label].filter(Boolean).join(' · '),
        debit: ZERO,
        credit: dec(r.amount),
        at: r.refunded_at.getTime(),
      })),
      ...receipts.map((r) => ({
        kind: 'receipt' as const,
        date: dateKey(r.receivedOn),
        id: r.id,
        reference: [
          formatCustomerReceiptNumber(r.number),
          METHOD_LABELS[r.method] ?? r.method,
          r.reference,
        ]
          .filter(Boolean)
          .join(' · '),
        debit: ZERO,
        credit: dec(r.amount),
        at: r.createdAt.getTime(),
      })),
    ];
    const st = buildReceivableStatement(entries, from, to);
    // Decrypted here, for this response only: the GSTIN of a registered
    // buyer (phone, email and address are never read for a statement).
    const plain = decryptCustomerPii({ taxId: c.taxId });
    const gst = checkGstin(plain.taxId);
    return {
      customer: {
        id: c.id,
        name: c.name,
        gstin: gst.valid ? gst.gstin : null,
      },
      currency,
      from,
      to,
      broughtForward: money(st.broughtForward),
      rows: st.rows.map((r) => ({
        kind: r.kind,
        date: r.date,
        id: r.id,
        reference: r.reference,
        debit: money(r.debit),
        credit: money(r.credit),
        balance: money(r.balance),
      })),
      totalDebit: money(st.totalDebit),
      totalCredit: money(st.totalCredit),
      closing: money(st.closing),
    };
  }

  /**
   * QA ACC-5: the statement as a PDF (the supplier statement's twin). The
   * customer by name and, for a registered buyer, GSTIN; never their phone,
   * email or address.
   */
  async statementPdf(
    businessId: string,
    customerId: string,
    range: { from?: string; to?: string },
  ): Promise<{ buffer: Buffer; filename: string }> {
    const statement = await this.statement(businessId, customerId, range);
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { name: true, address: true, settings: true, timezone: true },
    });
    if (!business) throw new NotFoundException('Business not found');
    const gstin = registeredGstinOf(business.settings);
    const now = new Date();
    const buffer = await this.pdf.render(
      customerStatementPdfDoc({
        statement,
        business: {
          name: business.name,
          addressLines: addressLinesOf(business.address),
          gstin,
          stateCode: gstin ? gstin.slice(0, 2) : null,
        },
        renderedAt: now,
        asOf: formatDateOnlyInTz(now, tzOf(business.timezone)),
      }),
    );
    const slug =
      statement.customer.name
        .replace(/[^A-Za-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'customer';
    return { buffer, filename: `Statement-${slug}-${statement.to}.pdf` };
  }

  /**
   * QA ACC-5: email the statement PDF to the customer (their address on file,
   * decrypted only for this send, or one typed in). Audited with flags only;
   * the response masks the address.
   */
  async emailStatement(
    businessId: string,
    customerId: string,
    input: { email?: string; message?: string; from?: string; to?: string },
    actor: ReceivableActor,
  ): Promise<{ sentTo: string }> {
    const typed = input.email?.trim() || null;
    let to = typed;
    if (!to) {
      const c = await this.prisma.customer.findFirst({
        where: { id: customerId, businessId },
        select: { email: true },
      });
      if (!c) throw customerNotFound();
      to = decryptCustomerPii({ email: c.email }).email?.trim() || null;
    }
    if (!to) {
      throw new UnprocessableEntityException({
        code: 'RECEIVABLE_STATEMENT_EMAIL_REQUIRED',
        message: 'This customer has no email on file. Enter one to send it to.',
        details: { field: 'email' },
      });
    }
    const { buffer, filename } = await this.statementPdf(
      businessId,
      customerId,
      { from: input.from, to: input.to },
    );
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { name: true },
    });
    const from = business?.name ?? 'Your supplier';
    const note = input.message?.trim();
    try {
      await this.mail.send({
        to,
        fromName: from,
        subject: `Statement of account from ${from}`,
        text: `${note ? `${note}\n\n` : ''}Please find your statement of account attached. Tell us of any difference.\n\n${from}`,
        html: `${note ? `<p>${escapeHtml(note)}</p>` : ''}<p>Please find your statement of account attached. Tell us of any difference.</p><p>${escapeHtml(from)}</p>`,
        attachments: [
          { filename, content: buffer, contentType: 'application/pdf' },
        ],
      });
    } catch (err) {
      this.logger.warn(
        `Customer statement email failed: ${err instanceof Error ? err.name : 'error'}`,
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
        resource: 'customer',
        resourceId: customerId,
        details: {
          action: 'statement_emailed',
          toCustomerOnFile: !typed,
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

  // ── Receipts ─────────────────────────────────────────────────────────

  async listReceipts(
    businessId: string,
    options: {
      customerId?: string;
      from?: string;
      to?: string;
      method?: CustomerReceiptMethod;
      status?: CustomerReceiptStatus;
      advance?: boolean;
      limit: number;
      offset: number;
    },
  ): Promise<{ receipts: CustomerReceiptDto[]; total: number }> {
    if (options.from || options.to) {
      checkRange(options.from ?? null, options.to ?? options.from ?? '');
    }
    const where: Prisma.CustomerReceiptWhereInput = {
      businessId,
      ...(options.customerId && { customerId: options.customerId }),
      ...(options.method && { method: options.method }),
      ...((options.from || options.to) && {
        receivedOn: {
          ...(options.from && {
            gte: new Date(`${options.from}T00:00:00.000Z`),
          }),
          ...(options.to && { lte: new Date(`${options.to}T00:00:00.000Z`) }),
        },
      }),
      // "Advance left" wins over a status: a voided receipt has no advance.
      ...(!options.advance &&
        options.status === 'active' && { voidedAt: null }),
      ...(!options.advance &&
        options.status === 'voided' && { voidedAt: { not: null } }),
      ...(options.advance && {
        voidedAt: null,
        allocatedAmount: {
          lt: this.prisma.customerReceipt.fields.amount,
        },
      }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.customerReceipt.findMany({
        where,
        include: RECEIPT_INCLUDE,
        orderBy: [{ receivedOn: 'desc' }, { number: 'desc' }],
        take: options.limit,
        skip: options.offset,
      }),
      this.prisma.customerReceipt.count({ where }),
    ]);
    const names = await this.voiderNames(rows);
    return { receipts: rows.map((r) => this.receiptView(r, names)), total };
  }

  async findReceipt(
    businessId: string,
    id: string,
  ): Promise<CustomerReceiptDto> {
    const row = await this.prisma.customerReceipt.findFirst({
      where: { id, businessId },
      include: RECEIPT_INCLUDE,
    });
    if (!row) throw receiptNotFound();
    return this.receiptView(row, await this.voiderNames([row]));
  }

  async createReceipt(
    businessId: string,
    dto: CreateCustomerReceiptDto,
    actor: ReceivableActor,
  ): Promise<{ receipt: CustomerReceiptDto; idempotentReplay?: true }> {
    this.assertCanRecordReceipt(actor);
    // QA-F3: the accountant doesn't work the till, so their cash receipt
    // is office cash; only those who run the drawer put cash into it.
    if (
      actor.role === USER_ROLES.ACCOUNTANT &&
      dto.receivedInto === 'cash_drawer'
    ) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message:
          'Cash into the till’s drawer is recorded by the manager or cashier. Record it as cash in hand.',
        details: { required: 'manager' },
      });
    }
    const { idempotencyKey, ...body } = dto;
    const requestHash = requestFingerprint({ customerReceipt: body });
    if (idempotencyKey) {
      const prior = await this.replayOf(
        businessId,
        idempotencyKey,
        requestHash,
      );
      if (prior) return prior;
    }
    const prep = await this.prepare(businessId, dto);
    const requested = dto.allocations ? requestsOf(dto.allocations) : null;

    let id: string;
    try {
      id = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`creceipt:${businessId}`}))`;
        // RX-45: never dated into a closed month (409 PERIOD_CLOSED).
        await assertBooksOpen(tx, businessId, prep.receivedOn);
        const customer = await lockCustomerForCredit(
          tx,
          businessId,
          dto.customerId,
        );
        // An erased customer still owes: their receipt holds ids only.
        if (!customer || customer.status === 'merged') {
          throw invalidReceipt(
            'customerId',
            'That customer isn’t on this business.',
          );
        }
        const open = await this.openInvoices(
          tx,
          businessId,
          dto.customerId,
          prep.timeZone,
          prep.currency,
        );
        const plan = planReceiptAllocations(prep.amount, open, requested);
        const drawerSessionId =
          prep.receivedInto === 'cash_drawer'
            ? await this.lockOpenDrawer(tx, businessId)
            : null;
        const [{ next }] = await tx.$queryRaw<{ next: number }[]>`
          SELECT coalesce(max("number"), 0)::int + 1 AS next
            FROM "customer_receipts" WHERE "business_id" = ${businessId}`;
        const number = Number(next);
        const receiptId = randomUUID();
        await tx.customerReceipt.create({
          select: { id: true },
          data: {
            id: receiptId,
            businessId,
            number,
            customerId: dto.customerId,
            receivedOn: new Date(`${prep.receivedOn}T00:00:00.000Z`),
            method: prep.method,
            receivedInto: prep.receivedInto,
            reference: prep.reference,
            amount: prep.amount.toFixed(2),
            allocatedAmount: plan.allocated.toFixed(2),
            currency: prep.currency,
            drawerSessionId,
            note: prep.note,
            idempotencyKey: idempotencyKey ?? null,
            requestHash,
            createdBy: actor.userId,
          },
        });
        await this.writeAllocations(
          tx,
          businessId,
          dto.customerId,
          receiptId,
          plan,
          actor,
          null,
        );
        if (drawerSessionId) {
          const recorded = await this.drawers.recordTransaction(
            businessId,
            {
              id: randomUUID(),
              type: 'receipt',
              amount: Number(prep.amount.toFixed(2)),
              description: `Customer receipt ${formatCustomerReceiptNumber(number)}`,
              customerReceiptId: receiptId,
              performedBy: actor.userId,
              performedAt: new Date().toISOString(),
            },
            tx,
          );
          if (!recorded) throw drawerClosed();
        }
        await enqueueAccounting(tx, {
          businessId,
          docType: 'customer_receipt',
          docId: receiptId,
        });
        await tx.auditLog.create({
          data: {
            businessId,
            userId: actor.userId,
            action: 'customer_receipt.create',
            resource: 'customer_receipt',
            resourceId: receiptId,
            details: {
              receiptNumber: formatCustomerReceiptNumber(number),
              customerId: dto.customerId,
              method: prep.method,
              ...(prep.receivedInto && { receivedInto: prep.receivedInto }),
              amount: prep.amount.toFixed(2),
              allocated: plan.allocated.toFixed(2),
              allocations: plan.allocations.length,
              ...(drawerSessionId && { drawerSessionId }),
            },
            ipAddress: actor.context?.ipAddress,
            userAgent: actor.context?.userAgent,
          },
        });
        return receiptId;
      });
    } catch (err) {
      if (idempotencyKey) {
        const prior = await this.replayOf(
          businessId,
          idempotencyKey,
          requestHash,
        );
        if (prior) return prior;
      }
      throw err;
    }
    const receipt = await this.findReceipt(businessId, id);
    this.logger.log(
      `Customer receipt ${receipt.receiptNumber} (${receipt.method}) for ${businessId}`,
    );
    return { receipt };
  }

  /** Apply what is left of a receipt (its advance) to on-account bills. */
  async applyReceipt(
    businessId: string,
    receiptId: string,
    dto: ApplyCustomerReceiptDto,
    actor: ReceivableActor,
  ): Promise<{ receipt: CustomerReceiptDto; idempotentReplay?: true }> {
    this.assertCanRecordReceipt(actor);
    const { idempotencyKey, ...body } = dto;
    const requestHash = requestFingerprint({ apply: body, receiptId });
    const head = await this.prisma.customerReceipt.findFirst({
      where: { id: receiptId, businessId },
      select: { id: true, customerId: true },
    });
    if (!head) throw receiptNotFound();
    const { timeZone, currency } = await this.businessOf(businessId);
    const requested = dto.allocations ? requestsOf(dto.allocations) : null;
    const replayed = await this.prisma.$transaction(async (tx) => {
      await lockCustomerForCredit(tx, businessId, head.customerId);
      const [locked] = await tx.$queryRaw<
        Array<{
          amount: Prisma.Decimal;
          allocated_amount: Prisma.Decimal;
          voided_at: Date | null;
        }>
      >`SELECT "amount", "allocated_amount", "voided_at" FROM "customer_receipts"
         WHERE "business_id" = ${businessId} AND "id" = ${receiptId} FOR UPDATE`;
      if (!locked) throw receiptNotFound();
      if (idempotencyKey) {
        const prior = await tx.customerReceiptAllocation.findFirst({
          where: { businessId, receiptId, idempotencyKey },
          select: { requestHash: true },
        });
        if (prior) {
          if (prior.requestHash !== requestHash) throw keyReused();
          return true;
        }
      }
      // RX-31b: a voided receipt has no advance to apply (a replay above
      // still answers with what that apply did).
      if (locked.voided_at) throw alreadyVoided(locked.voided_at);
      const left = dec(locked.amount).sub(dec(locked.allocated_amount));
      if (left.lte(0)) throw nothingToApply();
      const open = await this.openInvoices(
        tx,
        businessId,
        head.customerId,
        timeZone,
        currency,
      );
      const plan = planReceiptAllocations(left, open, requested);
      if (plan.allocations.length === 0) throw nothingToApply();
      await this.writeAllocations(
        tx,
        businessId,
        head.customerId,
        receiptId,
        plan,
        actor,
        idempotencyKey ? { key: idempotencyKey, hash: requestHash } : null,
      );
      await tx.$executeRaw`UPDATE "customer_receipts" SET
          "allocated_amount" = "allocated_amount" + ${plan.allocated.toFixed(2)}::numeric,
          "updated_at" = now()
        WHERE "business_id" = ${businessId} AND "id" = ${receiptId}`;
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'customer_receipt.apply',
          resource: 'customer_receipt',
          resourceId: receiptId,
          details: {
            customerId: head.customerId,
            applied: plan.allocated.toFixed(2),
            allocations: plan.allocations.length,
          },
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
      return false;
    });
    const receipt = await this.findReceipt(businessId, receiptId);
    return replayed ? { receipt, idempotentReplay: true } : { receipt };
  }

  // ── Void a receipt (RX-31b) ──────────────────────────────────────────

  /**
   * Void a receipt entered by mistake (MANAGER+, reason required). One
   * transaction, in the order every receipt writer locks: the customer's row
   * `FOR UPDATE` (every on-account charge, refund, receipt and allocation of
   * the customer serialises there), the receipt row `FOR UPDATE` (already
   * voided = 409 `CUSTOMER_RECEIPT_ALREADY_VOIDED`, nothing written), the
   * customer's opening balance row (when the receipt paid it), then, for
   * drawer cash, the open drawer session (the order `createReceipt` takes
   * them in). Then:
   *
   * - its allocations stop counting: every read of what an invoice was paid
   *   (`loadReceivableInvoices`, the on-account payment delete guard) skips a
   *   voided receipt's allocations, so those bills owe again; the rows stay
   *   as history;
   * - the opening balance's `paid` gives back exactly what this receipt's
   *   stored allocations put there (summed from the rows, never from the
   *   request); a counter that would go below zero is an invariant break
   *   (500, rolled back), never clamped;
   * - its advance is gone with it (a voided receipt is never an advance);
   * - drawer cash comes back out as a `payout` of the **same** open session;
   *   if that session has closed its count is final and the void is refused
   *   (409 `CUSTOMER_RECEIPT_VOID_DRAWER_CLOSED`);
   * - the receipt is marked voided (who, when, why; the row stays);
   * - its `customer_receipt` outbox row re-armed (lane E, `touchAccounting`):
   *   the projector finds it voided,
   *   wants no entry and reverses the posted one (beside it while its period
   *   is open, on the first open day when it is locked: the RX-28 rule);
   * - an audit row (ids and amounts; the reason stays on the receipt).
   *
   * Nothing later depends on a receipt in a way a void can't undo, except
   * the closed drawer session: invoices it paid only owe again, a refund
   * onto the account after it is unaffected (it lowered the charge, not the
   * allocation), a merge moved it with its customer, and a closed month only
   * moves the reversal to the first open day.
   */
  async voidReceipt(
    businessId: string,
    receiptId: string,
    reason: string | undefined,
    actor: ReceivableActor,
  ): Promise<{ receipt: CustomerReceiptDto }> {
    if (actor.role != null && !canVoidCustomerReceipt(actor.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Only a manager can void a customer’s receipt.',
        details: { required: 'manager' },
      });
    }
    const why = reason?.trim()
      ? redactFreeText(reason.trim())
          .slice(0, CUSTOMER_RECEIPT_VOID_REASON_MAX)
          .trim()
      : '';
    if (!why) {
      throw new UnprocessableEntityException({
        code: 'CUSTOMER_RECEIPT_VOID_REASON_REQUIRED',
        message: 'Say why this receipt is being voided.',
        details: { field: 'reason' },
      });
    }
    const head = await this.prisma.customerReceipt.findFirst({
      where: { id: receiptId, businessId },
      select: { id: true, customerId: true },
    });
    if (!head) throw receiptNotFound();

    await this.prisma.$transaction(async (tx) => {
      // A merge moves receipts under the customers' locks: lock the owner
      // read first, then re-check it under the receipt's own row lock.
      let customerId = head.customerId;
      await lockCustomerForCredit(tx, businessId, customerId);
      const [r] = await tx.$queryRaw<
        Array<{
          number: number;
          customer_id: string;
          amount: Prisma.Decimal;
          received_into: string | null;
          drawer_session_id: string | null;
          voided_at: Date | null;
        }>
      >`SELECT "number", "customer_id", "amount", "received_into",
               "drawer_session_id", "voided_at"
          FROM "customer_receipts"
         WHERE "business_id" = ${businessId} AND "id" = ${receiptId} FOR UPDATE`;
      if (!r) throw receiptNotFound();
      if (r.customer_id !== customerId) {
        customerId = r.customer_id;
        await lockCustomerForCredit(tx, businessId, customerId);
      }
      if (r.voided_at) throw alreadyVoided(r.voided_at);

      const allocations = await tx.customerReceiptAllocation.findMany({
        where: { businessId, receiptId },
        select: { target: true, orderId: true, amount: true },
      });
      const release = receiptReleaseOf(allocations);
      const number = formatCustomerReceiptNumber(r.number);
      const amount = dec(r.amount);
      const fromDrawer = r.received_into === 'cash_drawer';
      if (release.opening.gt(0)) {
        const x = release.opening.toFixed(2);
        const n = await tx.$executeRaw`UPDATE "customer_opening_balances" SET
            "paid" = "paid" - ${x}::numeric, "updated_at" = now()
          WHERE "business_id" = ${businessId} AND "customer_id" = ${customerId}
            AND "paid" >= ${x}::numeric`;
        if (n !== 1) throw voidInvariant(receiptId);
      }
      if (fromDrawer) {
        const open = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "cash_drawer_sessions"
           WHERE "business_id" = ${businessId} AND "status" = 'open'
           ORDER BY "opened_at" DESC LIMIT 1 FOR UPDATE`;
        if (!open[0] || open[0].id !== r.drawer_session_id) {
          throw voidDrawerClosed();
        }
      }
      if (fromDrawer) {
        const recorded = await this.drawers.recordTransaction(
          businessId,
          {
            id: randomUUID(),
            type: 'payout',
            amount: Number(amount.toFixed(2)),
            description: `Customer receipt ${number} voided`,
            customerReceiptId: receiptId,
            performedBy: actor.userId,
            performedAt: new Date().toISOString(),
          },
          tx,
        );
        if (!recorded) throw voidDrawerClosed();
      }
      const marked = await tx.customerReceipt.updateMany({
        where: { id: receiptId, businessId, voidedAt: null },
        data: {
          voidedAt: new Date(),
          voidedBy: actor.userId,
          voidReason: why,
        },
      });
      if (marked.count !== 1) throw voidInvariant(receiptId);
      // Lane E: re-arm the receipt's outbox row; the projector reads it as
      // it is now (voided) and reverses the posting.
      await touchAccounting(tx, {
        businessId,
        docType: 'customer_receipt',
        docIds: [receiptId],
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'customer_receipt.void',
          resource: 'customer_receipt',
          resourceId: receiptId,
          details: {
            receiptNumber: number,
            customerId,
            amount: amount.toFixed(2),
            released: release.total.toFixed(2),
            invoices: release.invoices,
            opening: release.opening.toFixed(2),
            ...(fromDrawer &&
              r.drawer_session_id && { drawerSessionId: r.drawer_session_id }),
          },
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
    });
    const receipt = await this.findReceipt(businessId, receiptId);
    this.logger.log(
      `Customer receipt ${receipt.receiptNumber} voided for ${businessId}`,
    );
    return { receipt };
  }

  /**
   * RX-31b: one receipt as a printable PDF (the customer by name and, for a
   * registered buyer, GSTIN; never their phone, email or address). A voided
   * receipt prints marked VOID.
   */
  async receiptPdf(
    businessId: string,
    receiptId: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const receipt = await this.findReceipt(businessId, receiptId);
    const [business, c] = await Promise.all([
      this.prisma.business.findUnique({
        where: { id: businessId },
        select: { name: true, address: true, settings: true },
      }),
      this.prisma.customer.findFirst({
        where: { id: receipt.customerId, businessId },
        select: { taxId: true },
      }),
    ]);
    if (!business) throw new NotFoundException('Business not found');
    const gstin = registeredGstinOf(business.settings);
    // Decrypted here, for this PDF only: a registered buyer's GSTIN.
    const gst = checkGstin(
      decryptCustomerPii({ taxId: c?.taxId ?? null }).taxId,
    );
    const buffer = await this.pdf.render(
      customerReceiptPdfDoc({
        receipt,
        customerGstin: gst.valid ? gst.gstin : null,
        methodLabel: METHOD_LABELS[receipt.method] ?? receipt.method,
        business: {
          name: business.name,
          addressLines: addressLinesOf(business.address),
          gstin,
          stateCode: gstin ? gstin.slice(0, 2) : null,
        },
        renderedAt: new Date(),
      }),
    );
    return { buffer, filename: `Receipt-${receipt.receiptNumber}.pdf` };
  }

  // ── Internals ────────────────────────────────────────────────────────

  private assertCanManage(actor: ReceivableActor): void {
    if (actor.role != null && !canManageReceivables(actor.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Only a manager can change a customer’s credit.',
        details: { required: 'manager' },
      });
    }
  }

  /** Receipts and applying an advance: MANAGER+ and ACCOUNTANT (QA-F3 ACC-3). */
  private assertCanRecordReceipt(actor: ReceivableActor): void {
    if (actor.role != null && !canRecordReceivableReceipts(actor.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message:
          'Only a manager or the accountant can record a customer’s payment.',
        details: { required: 'manager' },
      });
    }
  }

  private async businessOf(
    businessId: string,
  ): Promise<{ timeZone: string; currency: string }> {
    const b = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { timezone: true, currency: true },
    });
    if (!b) throw new NotFoundException('Business not found');
    return { timeZone: tzOf(b.timezone), currency: b.currency || 'INR' };
  }

  private async summaryFor(
    businessId: string,
    customerId: string,
    timeZone: string,
    currency: string,
    today: string,
  ): Promise<ReceivableSummary> {
    const [invoices, receipts] = await Promise.all([
      loadReceivableInvoices(
        this.prisma,
        businessId,
        [customerId],
        timeZone,
        currency,
      ),
      loadReceiptTotals(this.prisma, businessId, [customerId], currency),
    ]);
    return receivableSummary({
      invoices: invoices.get(customerId) ?? [],
      ...(receipts.get(customerId) ?? NO_RECEIPTS),
      today,
    });
  }

  /** The customer's invoices that still owe, read after the customer's lock. */
  private async openInvoices(
    tx: Tx,
    businessId: string,
    customerId: string,
    timeZone: string,
    currency: string,
  ): Promise<OpenInvoice[]> {
    const invoices = await loadReceivableInvoices(
      tx,
      businessId,
      [customerId],
      timeZone,
      currency,
    );
    return (invoices.get(customerId) ?? []).map((i) => ({
      orderId: i.orderId,
      dueDate: i.dueDate,
      docDate: i.docDate,
      label: i.label,
      outstanding: invoiceOutstanding(i.charged, i.refunded, i.allocated),
    }));
  }

  private async prepare(
    businessId: string,
    dto: CreateCustomerReceiptDto,
  ): Promise<{
    amount: Decimal;
    method: CustomerReceiptMethod;
    receivedInto: CustomerReceiptCashDestination | null;
    reference: string | null;
    receivedOn: string;
    note: string | null;
    currency: string;
    timeZone: string;
  }> {
    const { timeZone, currency } = await this.businessOf(businessId);
    const customer = await this.prisma.customer.findFirst({
      where: { id: dto.customerId, businessId },
      select: { id: true },
    });
    if (!customer) {
      throw invalidReceipt(
        'customerId',
        'That customer isn’t on this business.',
      );
    }
    const today = formatDateOnlyInTz(new Date(), timeZone);
    const method = dto.method;
    if (method !== 'cash' && dto.receivedInto) {
      throw invalidReceipt(
        'receivedInto',
        'Only cash goes into the drawer or cash in hand.',
      );
    }
    const receivedInto =
      method === 'cash' ? (dto.receivedInto ?? 'cash_in_hand') : null;
    const reference = dto.reference?.trim() || null;
    if (reference && !/^[A-Za-z0-9/-]{1,64}$/.test(reference)) {
      throw invalidReceipt(
        'reference',
        'Enter the UTR or cheque number only (letters and digits).',
      );
    }
    if (method === 'cheque' && !reference) {
      throw invalidReceipt('reference', 'Enter the cheque number.');
    }
    const receivedOn = dto.receivedOn ?? today;
    const asDate = new Date(`${receivedOn}T00:00:00.000Z`);
    if (Number.isNaN(asDate.getTime()) || dateKey(asDate) !== receivedOn) {
      throw invalidReceipt('receivedOn', 'Use a real date like 2026-04-01.');
    }
    if (receivedOn > today) {
      throw invalidReceipt(
        'receivedOn',
        'A receipt can’t be dated in the future.',
      );
    }
    if (receivedInto === 'cash_drawer' && receivedOn !== today) {
      throw invalidReceipt(
        'receivedOn',
        'Cash into the drawer is received today. Pick cash in hand for an earlier receipt.',
      );
    }
    const note = dto.note?.trim()
      ? redactFreeText(dto.note.trim()).slice(0, 500)
      : null;
    return {
      amount: amountOf(dto.amount),
      method,
      receivedInto,
      reference,
      receivedOn,
      note,
      currency,
      timeZone,
    };
  }

  private async lockOpenDrawer(tx: Tx, businessId: string): Promise<string> {
    const [row] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "cash_drawer_sessions"
       WHERE "business_id" = ${businessId} AND "status" = 'open'
       ORDER BY "opened_at" DESC LIMIT 1 FOR UPDATE`;
    if (!row) throw drawerClosed();
    return row.id;
  }

  private async writeAllocations(
    tx: Tx,
    businessId: string,
    customerId: string,
    receiptId: string,
    plan: ReceiptAllocationPlan,
    actor: ReceivableActor,
    key: { key: string; hash: string } | null,
  ): Promise<void> {
    if (!plan.allocations.length) return;
    // RX-45: the part paying the customer's opening balance raises its
    // `paid` (under the customer's row lock, never past the amount).
    for (const a of plan.allocations) {
      if (a.orderId !== RECEIVABLE_OPENING_ID) continue;
      const updated =
        await tx.$executeRaw`UPDATE "customer_opening_balances" SET
          "paid" = "paid" + ${a.amount.toFixed(2)}::numeric, "updated_at" = now()
        WHERE "business_id" = ${businessId} AND "customer_id" = ${customerId}
          AND "paid" + ${a.amount.toFixed(2)}::numeric <= "amount"`;
      if (updated !== 1) {
        throw new ConflictException({
          code: 'RECEIVABLE_OVER_ALLOCATED',
          message: 'Nothing is left to pay on the opening balance.',
          details: { outstanding: '0.00' },
        });
      }
    }
    await tx.customerReceiptAllocation.createMany({
      data: plan.allocations.map((a, i) => ({
        businessId,
        sortOrder: i,
        receiptId,
        customerId,
        target: a.orderId === RECEIVABLE_OPENING_ID ? 'opening' : 'invoice',
        orderId: a.orderId === RECEIVABLE_OPENING_ID ? null : a.orderId,
        amount: a.amount.toFixed(2),
        idempotencyKey: key?.key ?? null,
        requestHash: key?.hash ?? null,
        createdBy: actor.userId,
      })),
    });
  }

  private async replayOf(
    businessId: string,
    key: string,
    requestHash: string,
  ): Promise<{ receipt: CustomerReceiptDto; idempotentReplay: true } | null> {
    const prior = await this.prisma.customerReceipt.findFirst({
      where: { businessId, idempotencyKey: key },
      select: { id: true, requestHash: true },
    });
    if (!prior) return null;
    if (prior.requestHash !== requestHash) throw keyReused();
    return {
      receipt: await this.findReceipt(businessId, prior.id),
      idempotentReplay: true,
    };
  }

  private receivableDto(
    c: {
      id: string;
      name: string;
      creditLimit: Prisma.Decimal | null;
      creditDays: number;
    },
    s: ReceivableSummary,
    currency: string,
  ): CustomerReceivableDto {
    const limit = c.creditLimit == null ? null : dec(c.creditLimit);
    return {
      customerId: c.id,
      name: c.name,
      currency,
      creditLimit: limit === null ? null : money(limit),
      creditDays: c.creditDays,
      available:
        limit === null ? null : money(availableCredit(limit, s.balance)),
      charged: money(s.charged),
      refunded: money(s.refunded),
      received: money(s.received),
      balance: money(s.balance),
      open: money(s.open),
      credit: money(s.credit),
      overdue: money(s.overdue),
      oldestDue: s.oldestDue,
      ageing: ageingDto(s.buckets),
    };
  }

  /** Display names of who voided these receipts (ids only are stored). */
  private async voiderNames(
    rows: ReadonlyArray<{ voidedBy: string | null }>,
  ): Promise<Map<string, string | null>> {
    const ids = [
      ...new Set(rows.map((r) => r.voidedBy).filter((v): v is string => !!v)),
    ];
    if (!ids.length) return new Map();
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
    });
    return new Map(users.map((u) => [u.id, u.name]));
  }

  private receiptView(
    r: LoadedReceipt,
    names: ReadonlyMap<string, string | null> = new Map(),
  ): CustomerReceiptDto {
    const amount = dec(r.amount);
    const allocated = dec(r.allocatedAmount);
    return {
      id: r.id,
      receiptNumber: formatCustomerReceiptNumber(r.number),
      customerId: r.customerId,
      customerName: r.customer.name,
      receivedOn: dateKey(r.receivedOn),
      method: r.method as CustomerReceiptMethod,
      receivedInto:
        (r.receivedInto as CustomerReceiptCashDestination | null) ?? null,
      reference: r.reference,
      amount: money(amount),
      allocatedAmount: money(allocated),
      // A voided receipt leaves no advance.
      unallocatedAmount: money(r.voidedAt ? ZERO : amount.sub(allocated)),
      currency: r.currency,
      note: r.note,
      allocations: r.allocations.map((a) => ({
        id: a.id,
        orderId: a.orderId,
        label: a.order
          ? (a.order.invoiceNumber ?? a.order.orderNumber)
          : RECEIVABLE_OPENING_LABEL,
        amount: money(dec(a.amount)),
        createdAt: a.createdAt.toISOString(),
      })),
      createdAt: r.createdAt.toISOString(),
      status: r.voidedAt ? 'voided' : 'active',
      voidedAt: r.voidedAt?.toISOString() ?? null,
      voidedByName: r.voidedBy ? (names.get(r.voidedBy) ?? null) : null,
      voidReason: r.voidReason,
    };
  }
}

/**
 * RX-31b: what a receipt's stored allocations put on invoices and on the
 * customer's opening balance (what a void gives back).
 */
export function receiptReleaseOf(
  allocations: ReadonlyArray<{
    target: string;
    orderId: string | null;
    amount: Decimal | string | number;
  }>,
): { invoices: number; opening: Decimal; total: Decimal } {
  const orders = new Set<string>();
  let opening: Decimal = ZERO;
  let total: Decimal = ZERO;
  for (const a of allocations) {
    const x = dec(a.amount);
    total = total.add(x);
    if (a.target === 'opening' || !a.orderId) opening = opening.add(x);
    else orders.add(a.orderId);
  }
  return { invoices: orders.size, opening, total };
}

function alreadyVoided(at: Date) {
  return new ConflictException({
    code: 'CUSTOMER_RECEIPT_ALREADY_VOIDED',
    message: 'This receipt is already voided.',
    details: { voidedAt: at.toISOString() },
  });
}

function voidDrawerClosed() {
  return new ConflictException({
    code: 'CUSTOMER_RECEIPT_VOID_DRAWER_CLOSED',
    message:
      'This cash went into a drawer session that has since closed, so the receipt can’t be voided. Record the cash going back instead.',
  });
}

/** A counter can't give back what it never got: a bug, never clamped. */
function voidInvariant(receiptId: string) {
  return new Error(
    `CUSTOMER_RECEIPT_VOID_INVARIANT: receipt ${receiptId} allocations don't match the counters`,
  );
}

function ageingDto(b: ReceivableBuckets): ReceivableAgeingDto {
  return {
    not_due: money(b.not_due),
    d0_30: money(b.d0_30),
    d31_60: money(b.d31_60),
    d61_90: money(b.d61_90),
    d90_plus: money(b.d90_plus),
  };
}

function tzOf(tz: string | null | undefined): string {
  return tz && isValidTimeZone(tz) ? tz : 'UTC';
}

function requestsOf(
  input: readonly ReceiptAllocationInputDto[],
): ReceiptAllocationRequest[] {
  return input.map((a) => ({ orderId: a.orderId, amount: amountOf(a.amount) }));
}

function checkRange(from: string | null, to: string): void {
  const real = (k: string) => {
    const d = new Date(`${k}T00:00:00.000Z`);
    return !Number.isNaN(d.getTime()) && dateKey(d) === k;
  };
  if ((from && !real(from)) || !real(to) || (from && from > to)) {
    throw new BadRequestException({
      code: 'RECEIVABLE_RANGE_INVALID',
      message: 'Pick a start date on or before the end date.',
      details: { from, to },
    });
  }
}

const escapeHtml = (v: string) =>
  v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function customerNotFound() {
  return new NotFoundException({
    code: 'CUSTOMER_NOT_FOUND',
    message: 'Customer not found',
  });
}

function receiptNotFound() {
  return new NotFoundException({
    code: 'CUSTOMER_RECEIPT_NOT_FOUND',
    message: 'That receipt isn’t on this business.',
  });
}

function invalidReceipt(field: string, message: string) {
  return new UnprocessableEntityException({
    code: 'CUSTOMER_RECEIPT_INVALID',
    message,
    details: { field },
  });
}

function drawerClosed() {
  return new ConflictException({
    code: 'CUSTOMER_RECEIPT_DRAWER_CLOSED',
    message:
      'The cash drawer isn’t open. Open it, or record this into cash in hand.',
  });
}

function keyReused() {
  return new ConflictException({
    code: 'IDEMPOTENCY_KEY_REUSED',
    message:
      'This key was already used for a different receipt. Start a new one.',
  });
}
