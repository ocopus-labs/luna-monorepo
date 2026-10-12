import { Prisma } from '@prisma/client';
import type {
  AccountingProvider,
  AccountingExportData,
} from './accounting-provider.interface';

export class GenericCsvProvider implements AccountingProvider {
  readonly name = 'generic';
  readonly format = 'csv';

  generateExport(data: AccountingExportData): Promise<Buffer> {
    const lines: string[] = [];

    // Header section
    lines.push(`# Accounting Export - ${data.businessName}`);
    lines.push(
      `# Period: ${data.from} to ${data.to} (${data.timeZone}, ${data.currency})`,
    );
    lines.push('');

    // Orders section
    lines.push('## ORDERS');
    lines.push(
      this.csvRow([
        'Order Number',
        'Invoice Number',
        'Invoice Date',
        'Type',
        'Customer',
        'Subtotal',
        'Discount',
        'Service Charge',
        'Taxable Value',
        'CGST',
        'SGST',
        'IGST',
        'Tax',
        'Total',
        'Status',
        'Payment Status',
      ]),
    );
    for (const order of data.orders) {
      lines.push(
        this.csvRow([
          order.orderNumber,
          order.invoiceNumber,
          this.formatDate(order.dateKey),
          order.orderType,
          order.customerName,
          order.subtotal.toFixed(2),
          order.discount.toFixed(2),
          order.serviceCharge.toFixed(2),
          order.taxableValue.toFixed(2),
          order.cgst.toFixed(2),
          order.sgst.toFixed(2),
          order.igst.toFixed(2),
          order.tax.toFixed(2),
          order.total.toFixed(2),
          order.status,
          order.paymentStatus,
        ]),
      );
    }
    lines.push('');

    // Payments section
    lines.push('## PAYMENTS');
    lines.push(
      this.csvRow([
        'Payment Number',
        'Date',
        'Order Number',
        'Amount',
        'Method',
        'Tax',
        'Status',
      ]),
    );
    for (const payment of data.payments) {
      lines.push(
        this.csvRow([
          payment.paymentNumber,
          this.formatDate(payment.dateKey),
          payment.orderNumber,
          payment.amount.toFixed(2),
          payment.method,
          payment.taxAmount.toFixed(2),
          payment.status,
        ]),
      );
    }
    lines.push('');

    // Expenses section
    lines.push('## EXPENSES');
    lines.push(
      this.csvRow([
        'Date',
        'Title',
        'Category',
        'Vendor',
        'Amount',
        'Tax',
        'Payment Method',
        'Status',
      ]),
    );
    for (const expense of data.expenses) {
      lines.push(
        this.csvRow([
          this.formatDate(expense.dateKey),
          expense.title,
          expense.category,
          expense.vendor,
          expense.amount.toFixed(2),
          expense.taxAmount.toFixed(2),
          expense.paymentMethod,
          expense.status,
        ]),
      );
    }
    lines.push('');

    // Refunds section
    lines.push('## REFUNDS');
    lines.push(
      this.csvRow([
        'Date',
        'Payment Number',
        'Amount',
        'Method',
        'Reason',
        'Credit Note Number',
      ]),
    );
    for (const refund of data.refunds) {
      lines.push(
        this.csvRow([
          this.formatDate(refund.dateKey),
          refund.paymentNumber,
          refund.amount.toFixed(2),
          refund.method,
          refund.reason,
          refund.creditNoteNumber ?? '',
        ]),
      );
    }
    lines.push('');

    // Summary section, summed as decimals.
    const sum = (values: number[]) =>
      values
        .reduce(
          (acc, v) => acc.plus(new Prisma.Decimal(v)),
          new Prisma.Decimal(0),
        )
        .toFixed(2);
    const totalRevenue = sum(data.payments.map((p) => p.amount));
    const totalExpenses = sum(data.expenses.map((e) => e.amount));
    const totalRefunds = sum(data.refunds.map((r) => r.amount));
    const totalTaxCollected = sum(data.orders.map((o) => o.tax));
    const totalTaxPaid = sum(data.expenses.map((e) => e.taxAmount));
    const d = (v: string) => new Prisma.Decimal(v);

    lines.push('## SUMMARY');
    lines.push(this.csvRow(['Metric', 'Amount']));
    lines.push(this.csvRow(['Total Revenue', totalRevenue]));
    lines.push(this.csvRow(['Total Expenses', totalExpenses]));
    lines.push(this.csvRow(['Total Refunds', totalRefunds]));
    lines.push(
      this.csvRow([
        'Net Income',
        d(totalRevenue).minus(totalExpenses).minus(totalRefunds).toFixed(2),
      ]),
    );
    lines.push(this.csvRow(['Tax on Invoices', totalTaxCollected]));
    lines.push(this.csvRow(['Tax Paid (Expenses)', totalTaxPaid]));

    return Promise.resolve(Buffer.from(lines.join('\n'), 'utf-8'));
  }

  private csvRow(values: string[]): string {
    return values.map((v) => this.escapeCsv(v)).join(',');
  }

  private escapeCsv(val: string): string {
    // A plain number (`-30.00`) stays numeric (BE-FIN-26); text is defused.
    if (!/^-?\d+(\.\d+)?$/.test(val) && /^[=+\-@\t\r]/.test(val)) {
      val = `'${val}`;
    }
    if (val.includes(',') || val.includes('"') || val.includes('\n')) {
      return `"${val.replace(/"/g, '""')}"`;
    }
    return val;
  }

  private formatDate(key: string): string {
    return key;
  }
}
