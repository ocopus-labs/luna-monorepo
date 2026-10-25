import { Prisma } from '@prisma/client';
import {
  dateKeyParts,
  ledgerForMethod,
  type AccountingProvider,
  type AccountingExportData,
} from './accounting-provider.interface';

/**
 * Xero CSV export provider.
 * Generates a Xero-compatible CSV for manual journal import.
 * Format follows Xero's "Manual Journal" CSV import specification.
 */
export class XeroProvider implements AccountingProvider {
  readonly name = 'xero';
  readonly format = 'csv';

  generateExport(data: AccountingExportData): Promise<Buffer> {
    const lines: string[] = [];

    // Xero Manual Journal CSV header
    lines.push(
      this.csvRow([
        '*Narration',
        '*Date',
        '*AccountCode',
        '*AccountName',
        'Description',
        '*Debit',
        '*Credit',
        'TaxType',
        'Reference',
      ]),
    );

    // Payment transactions (Sales)
    for (const payment of data.payments) {
      const date = this.formatDate(payment.dateKey);
      const netAmount = new Prisma.Decimal(payment.amount)
        .minus(payment.taxAmount)
        .toNumber();
      const narration = `Sale - ${payment.orderNumber}`;

      // Debit: Bank
      lines.push(
        this.csvRow([
          narration,
          date,
          '090',
          ledgerForMethod(payment.method, 'Bank Account'),
          `Payment ${payment.method} - ${payment.paymentNumber}`,
          payment.amount.toFixed(2),
          '',
          'OUTPUT',
          payment.paymentNumber,
        ]),
      );
      // Credit: Revenue
      lines.push(
        this.csvRow([
          narration,
          date,
          '200',
          'Sales',
          `Order ${payment.orderNumber}`,
          '',
          netAmount.toFixed(2),
          'OUTPUT',
          payment.paymentNumber,
        ]),
      );
      // Credit: GST
      if (payment.taxAmount > 0) {
        lines.push(
          this.csvRow([
            narration,
            date,
            '820',
            'GST',
            'Tax on sales',
            '',
            payment.taxAmount.toFixed(2),
            'OUTPUT',
            payment.paymentNumber,
          ]),
        );
      }
    }

    // Expense transactions
    for (const expense of data.expenses) {
      const date = this.formatDate(expense.dateKey);
      const narration = `Expense - ${expense.title}`;

      // Debit: Expense
      lines.push(
        this.csvRow([
          narration,
          date,
          '400',
          'Operating Expenses',
          `${expense.category} - ${expense.vendor || 'Vendor'}`,
          expense.amount.toFixed(2),
          '',
          'INPUT',
          '',
        ]),
      );
      // Credit: Bank
      lines.push(
        this.csvRow([
          narration,
          date,
          '090',
          'Bank Account',
          `${expense.paymentMethod} payment`,
          '',
          expense.amount.toFixed(2),
          'INPUT',
          '',
        ]),
      );
    }

    // Refund transactions
    for (const refund of data.refunds) {
      const date = this.formatDate(refund.dateKey);
      const narration = `Refund - ${refund.paymentNumber}`;

      // Debit: Refunds
      lines.push(
        this.csvRow([
          narration,
          date,
          '475',
          'Sales Returns & Refunds',
          refund.reason,
          refund.amount.toFixed(2),
          '',
          'OUTPUT',
          refund.paymentNumber,
        ]),
      );
      // Credit: Bank
      lines.push(
        this.csvRow([
          narration,
          date,
          '090',
          ledgerForMethod(refund.method, 'Bank Account'),
          'Refund issued',
          '',
          refund.amount.toFixed(2),
          'OUTPUT',
          refund.paymentNumber,
        ]),
      );
    }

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

  private formatDate(key: string): string {
    const { y, m, d } = dateKeyParts(key);
    return `${d}/${m}/${y}`;
  }
}
