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
      `# Period: ${this.formatDate(data.startDate)} to ${this.formatDate(data.endDate)}`,
    );
    lines.push('');

    // Orders section
    lines.push('## ORDERS');
    lines.push(
      this.csvRow([
        'Order Number',
        'Date',
        'Type',
        'Customer',
        'Subtotal',
        'Tax',
        'Discount',
        'Total',
        'Status',
        'Payment Status',
      ]),
    );
    for (const order of data.orders) {
      lines.push(
        this.csvRow([
          order.orderNumber,
          this.formatDate(order.date),
          order.orderType,
          order.customerName,
          order.subtotal.toFixed(2),
          order.tax.toFixed(2),
          order.discount.toFixed(2),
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
          this.formatDate(payment.date),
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
          this.formatDate(expense.date),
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
      this.csvRow(['Date', 'Payment Number', 'Amount', 'Method', 'Reason']),
    );
    for (const refund of data.refunds) {
      lines.push(
        this.csvRow([
          this.formatDate(refund.date),
          refund.paymentNumber,
          refund.amount.toFixed(2),
          refund.method,
          refund.reason,
        ]),
      );
    }
    lines.push('');

    // Summary section
    const totalRevenue = data.payments
      .filter((p) => p.status === 'completed')
      .reduce((sum, p) => sum + p.amount, 0);
    const totalExpenses = data.expenses.reduce((sum, e) => sum + e.amount, 0);
    const totalRefunds = data.refunds.reduce((sum, r) => sum + r.amount, 0);
    const totalTaxCollected = data.payments.reduce(
      (sum, p) => sum + p.taxAmount,
      0,
    );
    const totalTaxPaid = data.expenses.reduce((sum, e) => sum + e.taxAmount, 0);

    lines.push('## SUMMARY');
    lines.push(this.csvRow(['Metric', 'Amount']));
    lines.push(this.csvRow(['Total Revenue', totalRevenue.toFixed(2)]));
    lines.push(this.csvRow(['Total Expenses', totalExpenses.toFixed(2)]));
    lines.push(this.csvRow(['Total Refunds', totalRefunds.toFixed(2)]));
    lines.push(
      this.csvRow([
        'Net Income',
        (totalRevenue - totalExpenses - totalRefunds).toFixed(2),
      ]),
    );
    lines.push(
      this.csvRow(['Tax Collected (Sales)', totalTaxCollected.toFixed(2)]),
    );
    lines.push(this.csvRow(['Tax Paid (Expenses)', totalTaxPaid.toFixed(2)]));
    lines.push(
      this.csvRow([
        'Net Tax Liability',
        (totalTaxCollected - totalTaxPaid).toFixed(2),
      ]),
    );

    return Promise.resolve(Buffer.from(lines.join('\n'), 'utf-8'));
  }

  private csvRow(values: string[]): string {
    return values.map((v) => this.escapeCsv(v)).join(',');
  }

  private escapeCsv(val: string): string {
    if (/^[=+\-@\t\r]/.test(val)) {
      val = `'${val}`;
    }
    if (val.includes(',') || val.includes('"') || val.includes('\n')) {
      return `"${val.replace(/"/g, '""')}"`;
    }
    return val;
  }

  private formatDate(date: Date): string {
    return date.toISOString().split('T')[0];
  }
}
