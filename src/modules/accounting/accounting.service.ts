import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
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
import { TallyProvider } from './providers/tally.provider';
import { XeroProvider } from './providers/xero.provider';
import { ZohoProvider } from './providers/zoho.provider';

const SUPPORTED_PROVIDERS = [
  'generic',
  'quickbooks',
  'tally',
  'xero',
  'zoho',
] as const;
type ProviderName = (typeof SUPPORTED_PROVIDERS)[number];

@Injectable()
export class AccountingService {
  private readonly logger = new Logger(AccountingService.name);
  private readonly providers: Map<string, AccountingProvider>;

  constructor(private readonly prisma: PrismaService) {
    this.providers = new Map<string, AccountingProvider>();
    this.providers.set('generic', new GenericCsvProvider());
    this.providers.set('quickbooks', new QuickBooksProvider());
    this.providers.set('tally', new TallyProvider());
    this.providers.set('xero', new XeroProvider());
    this.providers.set('zoho', new ZohoProvider());
  }

  async createExport(
    businessId: string,
    providerName: string,
    startDate: Date,
    endDate: Date,
    userId: string,
  ) {
    if (!SUPPORTED_PROVIDERS.includes(providerName as ProviderName)) {
      throw new BadRequestException(
        `Unsupported provider: ${providerName}. Supported: ${SUPPORTED_PROVIDERS.join(', ')}`,
      );
    }

    if (startDate >= endDate) {
      throw new BadRequestException('Start date must be before end date');
    }

    const provider = this.providers.get(providerName);

    // Create the export record in "generating" status
    const exportRecord = await this.prisma.accountingExport.create({
      data: {
        restaurantId: businessId,
        provider: providerName,
        format: provider.format,
        startDate,
        endDate,
        status: 'generating',
        createdBy: userId,
      },
    });

    // Generate the export (synchronous for now; can be moved to a queue later)
    try {
      const data = await this.fetchFinancialData(
        businessId,
        startDate,
        endDate,
      );
      const buffer = await provider.generateExport(data);

      const recordCount =
        data.orders.length +
        data.payments.length +
        data.expenses.length +
        data.refunds.length;

      // Store the file content as a base64 data URL (in production, upload to object storage)
      const mimeType = this.getMimeType(provider.format);
      const fileUrl = `data:${mimeType};base64,${buffer.toString('base64')}`;

      const updated = await this.prisma.accountingExport.update({
        where: { id: exportRecord.id },
        data: {
          status: 'ready',
          fileUrl,
          recordCount,
        },
      });

      this.logger.log(
        `Accounting export ${updated.id} generated for business ${businessId} (${providerName}, ${recordCount} records)`,
      );

      return updated;
    } catch (err) {
      await this.prisma.accountingExport.update({
        where: { id: exportRecord.id },
        data: {
          status: 'failed',
          error: err instanceof Error ? err.message : String(err),
        },
      });

      this.logger.error(
        `Accounting export ${exportRecord.id} failed: ${err instanceof Error ? err.message : String(err)}`,
      );

      throw new BadRequestException(
        `Export generation failed: ${err instanceof Error ? err.message : 'Unknown error'}`,
      );
    }
  }

  async getExports(businessId: string, limit: number = 20, offset: number = 0) {
    const [exports, total] = await this.prisma.$transaction([
      this.prisma.accountingExport.findMany({
        where: { restaurantId: businessId },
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
        },
      }),
      this.prisma.accountingExport.count({
        where: { restaurantId: businessId },
      }),
    ]);

    return { exports, total };
  }

  async downloadExport(businessId: string, exportId: string) {
    const exportRecord = await this.prisma.accountingExport.findFirst({
      where: { id: exportId, restaurantId: businessId },
    });

    if (!exportRecord) {
      throw new NotFoundException('Export not found');
    }

    if (exportRecord.status !== 'ready') {
      throw new BadRequestException(
        `Export is not ready for download (status: ${exportRecord.status})`,
      );
    }

    if (!exportRecord.fileUrl) {
      throw new BadRequestException('Export file is not available');
    }

    // Update status to downloaded
    await this.prisma.accountingExport.update({
      where: { id: exportId },
      data: { status: 'downloaded' },
    });

    // Parse the data URL
    const matches = exportRecord.fileUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (!matches) {
      throw new BadRequestException('Invalid file data');
    }

    const mimeType = matches[1];
    const buffer = Buffer.from(matches[2], 'base64');
    const extension = this.getExtension(exportRecord.format);
    const filename = `accounting-export-${exportRecord.provider}-${exportRecord.startDate.toISOString().split('T')[0]}-to-${exportRecord.endDate.toISOString().split('T')[0]}.${extension}`;

    return { buffer, mimeType, filename };
  }

  private async fetchFinancialData(
    businessId: string,
    startDate: Date,
    endDate: Date,
  ): Promise<AccountingExportData> {
    // Fetch business info
    const business = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { name: true },
    });

    // Fetch orders in date range
    const orders = await this.prisma.order.findMany({
      where: {
        restaurantId: businessId,
        deletedAt: null,
        createdAt: { gte: startDate, lte: endDate },
      },
      orderBy: { createdAt: 'asc' },
    });

    // Fetch payments in date range
    const payments = await this.prisma.payment.findMany({
      where: {
        restaurantId: businessId,
        deletedAt: null,
        createdAt: { gte: startDate, lte: endDate },
      },
      include: {
        order: { select: { orderNumber: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    // Fetch expenses in date range
    const expenses = await this.prisma.expense.findMany({
      where: {
        restaurantId: businessId,
        expenseDate: { gte: startDate, lte: endDate },
      },
      include: { category: true },
      orderBy: { expenseDate: 'asc' },
    });

    // Fetch refunds in date range
    const refunds = await this.prisma.refund.findMany({
      where: {
        restaurantId: businessId,
        // Only money actually returned: a gateway refund is `pending` until
        // the gateway confirms it, and may end `failed`.
        status: 'completed',
        refundedAt: { gte: startDate, lte: endDate },
      },
      include: {
        payment: { select: { paymentNumber: true } },
      },
      orderBy: { refundedAt: 'asc' },
    });

    // Map to export format
    const mappedOrders: AccountingOrder[] = orders.map((o) => {
      const pricing = o.pricing as Record<string, unknown> | null;
      const customerInfo = o.customerInfo as Record<string, unknown> | null;
      return {
        orderNumber: o.orderNumber,
        date: o.createdAt,
        subtotal: Number(pricing?.subtotal ?? 0),
        tax: Number(pricing?.tax ?? 0),
        discount: Number(pricing?.discount ?? 0),
        total: Number(pricing?.total ?? pricing?.grandTotal ?? 0),
        status: o.status,
        paymentStatus: o.paymentStatus,
        orderType: o.orderType,
        customerName:
          typeof customerInfo?.name === 'string'
            ? customerInfo.name
            : typeof customerInfo?.customerName === 'string'
              ? customerInfo.customerName
              : 'Walk-in',
      };
    });

    const mappedPayments: AccountingPayment[] = payments.map((p) => {
      const taxDetails = p.taxDetails as Record<string, unknown> | null;
      return {
        paymentNumber: p.paymentNumber,
        date: p.createdAt,
        orderNumber: p.order?.orderNumber || p.orderNumber,
        amount: Number(p.amount),
        method: p.method,
        status: p.status,
        taxAmount: Number(taxDetails?.totalTax ?? taxDetails?.taxAmount ?? 0),
      };
    });

    const mappedExpenses: AccountingExpense[] = expenses.map((e) => ({
      date: e.expenseDate,
      title: e.title,
      category: e.category?.name || 'Uncategorized',
      vendor: e.vendorName || '',
      amount: Number(e.amount),
      taxAmount: Number(e.taxAmount ?? 0),
      paymentMethod: e.paymentMethod,
      status: e.status,
    }));

    const mappedRefunds: AccountingRefund[] = refunds.map((r) => ({
      date: r.refundedAt,
      paymentNumber: r.payment?.paymentNumber || '',
      amount: Number(r.amount),
      reason: r.reason,
      method: r.method,
    }));

    return {
      businessName: business?.name || 'Unknown Business',
      startDate,
      endDate,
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
