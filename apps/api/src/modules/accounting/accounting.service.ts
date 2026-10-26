import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  ACCOUNTING_PROVIDER_IDS,
  EXPENSE_STATUSES,
  FINANCE_EXPORT_MAX_ROWS,
  RECEIVED_PAYMENT_STATUSES,
  type AccountingExportStatus,
  type AccountingProviderId,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  assertStaffPlanFeature,
  loadGuestFeatureState,
  type GuestFeatureState,
} from 'src/lib/billing';
import {
  assertWithinExportLimit,
  invoiceWindowWhere,
  orderTaxableValue,
} from 'src/modules/tax';
import {
  businessFinanceContext,
  parseFinanceRange,
  type FinanceRange,
} from 'src/lib/common/utils/finance-range.util';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { recordExportAudit } from 'src/lib/common/utils/export-audit.util';
import type {
  AccountingProvider,
  AccountingExportData,
  AccountingOrder,
  AccountingPayment,
  AccountingExpense,
  AccountingRefund,
} from './providers/accounting-provider.interface';
import { GenericCsvProvider } from './providers/generic-csv.provider';
import { QuickBooksProvider } from './providers/quickbooks.provider';
import { XeroProvider } from './providers/xero.provider';
import { ZohoProvider } from './providers/zoho.provider';
import { TallyJournalExport } from './tally/tally-export';

/**
 * Pricing v3 §3.10: the generic CSV is on every plan; a provider file
 * (Tally, Zoho Books, QuickBooks, Xero) needs `accounting-integrations`
 * (PRO, plan-only). A body-dependent check, so not the decorator; exports
 * already made stay downloadable.
 */
export function assertAccountingProviderAllowed(
  access: GuestFeatureState | null | undefined,
  provider: string,
): void {
  if (provider === 'generic') return;
  assertStaffPlanFeature(access, 'accounting-integrations', { provider });
}

/** The providers the API builds files for (`ACCOUNTING_PROVIDERS` in @ocopus/domain). */
export const SUPPORTED_PROVIDERS = ACCOUNTING_PROVIDER_IDS;

const D = (v: unknown): Prisma.Decimal => {
  const n = Number(v);
  return new Prisma.Decimal(Number.isFinite(n) ? String(n) : '0');
};
const money = (d: Prisma.Decimal): number =>
  d.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toNumber();

/** A calendar date key as the `@db.Date` value Prisma stores (UTC midnight). */
const dateOfKey = (key: string): Date => new Date(`${key}T00:00:00.000Z`);
const keyOfDate = (d: Date): string => d.toISOString().slice(0, 10);

export interface AccountingExportRow {
  id: string;
  provider: string;
  format: string;
  /** First and last day, inclusive (`YYYY-MM-DD`, business timezone). */
  from: string;
  to: string;
  /** Legacy: the same dates as stored (`@db.Date`). */
  startDate: Date;
  endDate: Date;
  status: AccountingExportStatus;
  recordCount: number | null;
  error: string | null;
  createdBy: string;
  createdByName: string | null;
  createdAt: Date;
  downloadedAt: Date | null;
  downloadCount: number;
}

export interface AccountingActor {
  userId: string;
  ipAddress?: string;
  userAgent?: string;
}

/**
 * Accounting-software exports (finance-brief §5.5, BE-FIN-05/-07/-18/-19/-30).
 *
 *  - The range is two calendar dates in the business timezone, inclusive;
 *    one day is fine (BE-FIN-18).
 *  - Sales are invoiced orders only, dated by their invoice date, with tax,
 *    discount, service charge and the CGST/SGST/IGST split from the stored
 *    pricing keys (BE-FIN-07). Payments are the ones that took money;
 *    expenses approved and paid only; refunds completed only, on the day
 *    they were made.
 *  - A ready file downloads any number of times; each download is counted
 *    and audited (BE-FIN-19, -30).
 */
@Injectable()
export class AccountingService {
  private readonly logger = new Logger(AccountingService.name);
  private readonly providers: Map<string, AccountingProvider>;
  /** RX-32: Tally is built from the journal, not from the documents. */
  private readonly tally: TallyJournalExport;

  constructor(private readonly prisma: PrismaService) {
    // Document-based CSV/IIF files (their importers want invoices, payments
    // and expenses as such). Tally (`tally`) reads the journal instead.
    this.providers = new Map<string, AccountingProvider>();
    this.providers.set('generic', new GenericCsvProvider());
    this.providers.set('quickbooks', new QuickBooksProvider());
    this.providers.set('xero', new XeroProvider());
    this.providers.set('zoho', new ZohoProvider());
    this.tally = new TallyJournalExport(prisma);
  }

  /**
   * `opts.planChecked`: the caller's route already gates the plan (Books ›
   * Export to Tally is behind `accounting-ledgers`, PRO), so the provider's
   * `accounting-integrations` check is not repeated.
   */
  async createExport(
    businessId: string,
    providerName: string,
    from: string,
    to: string,
    actor: AccountingActor,
    opts: { planChecked?: boolean } = {},
  ): Promise<AccountingExportRow> {
    if (!SUPPORTED_PROVIDERS.includes(providerName as AccountingProviderId)) {
      throw new BadRequestException({
        code: 'ACCOUNTING_PROVIDER_UNSUPPORTED',
        message: `Unsupported provider: ${providerName}. Supported: ${SUPPORTED_PROVIDERS.join(', ')}`,
        details: { supported: [...SUPPORTED_PROVIDERS] },
      });
    }
    // Pricing v3 §3.10: REST and the assistant / MCP tool both land here.
    if (!opts.planChecked) {
      assertAccountingProviderAllowed(
        providerName === 'generic'
          ? null
          : await loadGuestFeatureState(null, this.prisma, businessId),
        providerName,
      );
    }
    const context = await businessFinanceContext(this.prisma, businessId);
    const range = parseFinanceRange(from, to, context.timeZone);
    const provider = this.providers.get(providerName);
    const format = providerName === 'tally' ? 'xml' : provider.format;

    const exportRecord = await this.prisma.accountingExport.create({
      data: {
        businessId,
        provider: providerName,
        format,
        startDate: dateOfKey(range.from),
        endDate: dateOfKey(range.to),
        status: 'generating',
        createdBy: actor.userId,
      },
    });

    let recordCount: number;
    let fileUrl: string;
    try {
      let buffer: Buffer;
      if (providerName === 'tally') {
        // RX-32: vouchers and masters from the journal (INR only).
        const out = await this.tally.build(businessId, range);
        buffer = Buffer.from(out.xml, 'utf-8');
        recordCount = out.vouchers;
      } else {
        const data = await this.fetchFinancialData(
          businessId,
          range,
          context.currency,
        );
        buffer = await provider.generateExport(data);
        recordCount =
          data.orders.length +
          data.payments.length +
          data.expenses.length +
          data.refunds.length;
      }
      // The file is stored in the row as a data URL (object storage later).
      fileUrl = `data:${this.getMimeType(format)};base64,${buffer.toString('base64')}`;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      await this.prisma.accountingExport.updateMany({
        where: { id: exportRecord.id, businessId },
        data: { status: 'failed', error: reason.slice(0, 500) },
      });
      this.logger.error(
        `Accounting export ${exportRecord.id} failed: ${reason}`,
      );
      // A refusal the caller can act on (too many rows) keeps its own code.
      if (err instanceof HttpException && err.getStatus() < 500) throw err;
      throw new InternalServerErrorException({
        code: 'ACCOUNTING_EXPORT_FAILED',
        message: 'The export file could not be built. Try again.',
        details: { exportId: exportRecord.id },
      });
    }

    await this.prisma.accountingExport.updateMany({
      where: { id: exportRecord.id, businessId },
      data: { status: 'ready', fileUrl, recordCount },
    });
    await recordExportAudit(this.prisma, {
      businessId,
      userId: actor.userId,
      kind: 'accounting',
      from: range.from,
      to: range.to,
      format,
      provider: providerName,
      rows: recordCount,
      exportId: exportRecord.id,
      ipAddress: actor.ipAddress,
      userAgent: actor.userAgent,
    });
    this.logger.log(
      `Accounting export ${exportRecord.id} generated for business ${businessId} (${providerName}, ${recordCount} records)`,
    );

    const [row] = await this.listRows(businessId, { id: exportRecord.id });
    return row;
  }

  async getExports(
    businessId: string,
    limit: number = 20,
    offset: number = 0,
    provider?: AccountingProviderId,
  ): Promise<{ exports: AccountingExportRow[]; total: number }> {
    const where = provider ? { provider } : {};
    const [exports, total] = await Promise.all([
      this.listRows(businessId, where, limit, offset),
      this.prisma.accountingExport.count({
        where: { businessId, ...where },
      }),
    ]);
    return { exports, total };
  }

  private async listRows(
    businessId: string,
    where: { id?: string; provider?: string },
    limit = 1,
    offset = 0,
  ): Promise<AccountingExportRow[]> {
    const rows = await this.prisma.accountingExport.findMany({
      where: { businessId, ...where },
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: offset,
      select: {
        id: true,
        provider: true,
        format: true,
        startDate: true,
        endDate: true,
        status: true,
        recordCount: true,
        error: true,
        createdBy: true,
        createdAt: true,
        downloadedAt: true,
        downloadCount: true,
      },
    });
    const userIds = [...new Set(rows.map((r) => r.createdBy))];
    const users =
      userIds.length > 0
        ? await this.prisma.user.findMany({
            where: {
              id: { in: userIds },
              // Only names of people in this business.
              businessUsers: { some: { businessId } },
            },
            select: { id: true, name: true },
          })
        : [];
    const names = new Map(users.map((u) => [u.id, u.name] as const));
    return rows.map((r) => ({
      ...r,
      status: r.status as AccountingExportStatus,
      from: keyOfDate(r.startDate),
      to: keyOfDate(r.endDate),
      createdByName: names.get(r.createdBy) ?? null,
    }));
  }

  async downloadExport(
    businessId: string,
    exportId: string,
    actor?: AccountingActor,
    opts: { provider?: AccountingProviderId } = {},
  ) {
    const exportRecord = await this.prisma.accountingExport.findFirst({
      where: {
        id: exportId,
        businessId,
        ...(opts.provider ? { provider: opts.provider } : {}),
      },
    });

    if (!exportRecord) {
      throw new NotFoundException('Export not found');
    }

    // `downloaded` is only on rows from before BE-FIN-19; both serve the file.
    if (
      !['ready', 'downloaded'].includes(exportRecord.status) ||
      !exportRecord.fileUrl
    ) {
      throw new ConflictException({
        code: 'ACCOUNTING_EXPORT_NOT_READY',
        message:
          exportRecord.status === 'failed'
            ? 'This export failed. Generate it again.'
            : 'This export is still being generated.',
        details: { status: exportRecord.status },
      });
    }

    const matches = exportRecord.fileUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (!matches) {
      throw new ConflictException({
        code: 'ACCOUNTING_EXPORT_NOT_READY',
        message: 'This export has no file. Generate it again.',
        details: { status: exportRecord.status },
      });
    }

    await this.prisma.accountingExport.updateMany({
      where: { id: exportId, businessId },
      data: { downloadedAt: new Date(), downloadCount: { increment: 1 } },
    });
    if (actor) {
      await recordExportAudit(this.prisma, {
        businessId,
        userId: actor.userId,
        kind: 'accounting',
        action: 'download',
        from: keyOfDate(exportRecord.startDate),
        to: keyOfDate(exportRecord.endDate),
        format: exportRecord.format,
        provider: exportRecord.provider,
        rows: exportRecord.recordCount ?? 0,
        exportId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });
    }

    const mimeType = matches[1];
    const buffer = Buffer.from(matches[2], 'base64');
    const extension = this.getExtension(exportRecord.format);
    const filename = `accounting-${exportRecord.provider}-${keyOfDate(exportRecord.startDate)}-to-${keyOfDate(exportRecord.endDate)}.${extension}`;

    return { buffer, mimeType, filename };
  }

  /** Exposed for the provider specs: the export's rows for a range. */
  async fetchFinancialData(
    businessId: string,
    range: FinanceRange,
    currency: string,
  ): Promise<AccountingExportData> {
    const window = { gte: range.start, lt: range.end };
    const tz = range.timeZone;
    // One past the export row limit per table, to detect "over it".
    const CAP = FINANCE_EXPORT_MAX_ROWS + 1;

    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { name: true },
    });

    // Sales: invoiced orders in the business currency, by invoice date (D10).
    const orders = await this.prisma.order.findMany({
      where: invoiceWindowWhere(businessId, range, currency),
      orderBy: [{ invoicedAt: 'asc' }, { createdAt: 'asc' }],
      take: CAP,
      select: {
        orderNumber: true,
        invoiceNumber: true,
        invoicedAt: true,
        suppliedAt: true,
        createdAt: true,
        pricing: true,
        customerInfo: true,
        status: true,
        paymentStatus: true,
        orderType: true,
      },
    });

    // Payments that took money, taken in the range.
    const payments = await this.prisma.payment.findMany({
      where: {
        businessId,
        deletedAt: null,
        currency,
        status: { in: [...RECEIVED_PAYMENT_STATUSES] },
        createdAt: window,
        // OFF-06: a UPI payment marked not received took no money.
        OR: [{ verification: null }, { verification: { not: 'disputed' } }],
      },
      select: {
        paymentNumber: true,
        orderNumber: true,
        createdAt: true,
        amount: true,
        method: true,
        status: true,
        order: { select: { orderNumber: true, pricing: true } },
      },
      orderBy: { createdAt: 'asc' },
      take: CAP,
    });

    // Spend in the books: approved and paid, on the receipt's calendar date.
    const expenses = await this.prisma.expense.findMany({
      where: {
        businessId,
        currency,
        status: { in: [EXPENSE_STATUSES.APPROVED, EXPENSE_STATUSES.PAID] },
        expenseDate: { gte: dateOfKey(range.from), lte: dateOfKey(range.to) },
      },
      select: {
        expenseDate: true,
        title: true,
        vendorName: true,
        amount: true,
        taxAmount: true,
        paymentMethod: true,
        status: true,
        category: { select: { name: true } },
      },
      orderBy: { expenseDate: 'asc' },
      take: CAP,
    });

    // Money actually returned, on the day it was returned (D2).
    const refunds = await this.prisma.refund.findMany({
      where: {
        businessId,
        status: 'completed',
        refundedAt: window,
        payment: { businessId, currency },
      },
      select: {
        refundedAt: true,
        amount: true,
        reason: true,
        method: true,
        creditNoteNumber: true,
        payment: { select: { paymentNumber: true } },
      },
      orderBy: { refundedAt: 'asc' },
      take: CAP,
    });

    assertWithinExportLimit(
      orders.length + payments.length + expenses.length + refunds.length,
    );

    const mappedOrders: AccountingOrder[] = orders.map((o) => {
      const p = (o.pricing ?? {}) as Record<string, unknown> & {
        taxBreakdown?: { componentTotals?: Record<string, unknown> };
      };
      const c = p.taxBreakdown?.componentTotals ?? {};
      const subtotal = D(p.subtotal);
      const discount = D(p.discountAmount ?? p.discount);
      const serviceCharge = D(p.serviceCharge);
      // Only the name leaves the snapshot (it also holds phone and address).
      const info = (o.customerInfo ?? {}) as Record<string, unknown>;
      return {
        orderNumber: o.orderNumber,
        invoiceNumber: o.invoiceNumber ?? '',
        // The tax point: an offline sale's time of supply (OFF-05a).
        dateKey: formatDateOnlyInTz(
          o.suppliedAt ?? o.invoicedAt ?? o.createdAt,
          tz,
        ),
        subtotal: money(subtotal),
        discount: money(discount),
        serviceCharge: money(serviceCharge),
        // What the tax was computed on (BE-FIN-06), as the GST return says.
        taxableValue: money(orderTaxableValue(o.pricing)),
        tax: money(D(p.taxAmount)),
        cgst: money(D(c.CGST)),
        sgst: money(D(c.SGST)),
        igst: money(D(c.IGST)),
        total: money(D(p.total)),
        status: o.status,
        paymentStatus: o.paymentStatus,
        orderType: o.orderType,
        customerName:
          typeof info.name === 'string' && info.name
            ? info.name
            : typeof info.customerName === 'string' && info.customerName
              ? info.customerName
              : 'Walk-in',
      };
    });

    const mappedPayments: AccountingPayment[] = payments.map((p) => {
      const amount = D(p.amount);
      const pricing = (p.order?.pricing ?? {}) as Record<string, unknown>;
      const total = D(pricing.total);
      // The tax inside this payment: the order's tax pro-rata to the share of
      // the order it paid. Never `taxDetails`: that is a copy of the whole
      // order's pricing, so a split payment would carry the order's full tax
      // once per part.
      const tax = total.greaterThan(0)
        ? D(pricing.taxAmount).times(
            Prisma.Decimal.min(1, amount.dividedBy(total)),
          )
        : new Prisma.Decimal(0);
      return {
        paymentNumber: p.paymentNumber,
        dateKey: formatDateOnlyInTz(p.createdAt, tz),
        orderNumber: p.order?.orderNumber || p.orderNumber,
        amount: money(amount),
        method: p.method,
        status: p.status,
        taxAmount: money(tax),
      };
    });

    const mappedExpenses: AccountingExpense[] = expenses.map((e) => ({
      dateKey: keyOfDate(e.expenseDate),
      title: e.title,
      category: e.category?.name || 'Uncategorized',
      vendor: e.vendorName || '',
      amount: money(D(e.amount)),
      taxAmount: money(D(e.taxAmount ?? 0)),
      paymentMethod: e.paymentMethod,
      status: e.status,
    }));

    const mappedRefunds: AccountingRefund[] = refunds.map((r) => ({
      dateKey: formatDateOnlyInTz(r.refundedAt, tz),
      paymentNumber: r.payment?.paymentNumber || '',
      amount: money(D(r.amount)),
      reason: r.reason ?? '',
      method: r.method,
      creditNoteNumber: r.creditNoteNumber ?? null,
    }));

    return {
      businessName: business?.name || 'Unknown Business',
      currency,
      timeZone: tz,
      from: range.from,
      to: range.to,
      orders: mappedOrders,
      payments: mappedPayments,
      expenses: mappedExpenses,
      refunds: mappedRefunds,
    };
  }

  private getMimeType(format: string): string {
    switch (format) {
      case 'csv':
        return 'text/csv';
      case 'iif':
        return 'text/plain';
      case 'xml':
        return 'application/xml';
      case 'json':
        return 'application/json';
      default:
        return 'application/octet-stream';
    }
  }

  private getExtension(format: string): string {
    switch (format) {
      case 'csv':
        return 'csv';
      case 'iif':
        return 'iif';
      case 'xml':
        return 'xml';
      case 'json':
        return 'json';
      default:
        return 'dat';
    }
  }
}
