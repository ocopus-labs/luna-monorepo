import { Prisma } from '@prisma/client';
import {
  ledgerForMethod,
  type AccountingProvider,
  type AccountingExportData,
} from './accounting-provider.interface';

/**
 * Zoho Books CSV export provider.
 * Generates a Zoho Books-compatible CSV for journal import.
 */
export class ZohoProvider implements AccountingProvider {
  readonly name = 'zoho';
  readonly format = 'csv';

  generateExport(data: AccountingExportData): Promise<Buffer> {
    const lines: string[] = [];

    // Zoho Books Journal CSV header
    lines.push(
      this.csvRow([
        'Journal Date',
        'Journal Number',
        'Reference Number',
        'Notes',
        'Account',
        'Debit',
        'Credit',
        'Contact Name',
      ]),
    );

    let journalCounter = 1;

    // Payment transactions (Sales)
    for (const payment of data.payments) {
      const date = this.formatDate(payment.dateKey);
      const jnl = `JNL-${String(journalCounter++).padStart(5, '0')}`;
      const netAmount = new Prisma.Decimal(payment.amount)
        .minus(payment.taxAmount)
        .toNumber();

      // Debit: Cash/Bank
      lines.push(
        this.csvRow([
          date,
          jnl,
          payment.paymentNumber,
          `Payment for order ${payment.orderNumber}`,
          ledgerForMethod(payment.method, 'Petty Cash'),
          payment.amount.toFixed(2),
          '',
          '',
        ]),
      );
      // Credit: Sales
      lines.push(
        this.csvRow([
          date,
          jnl,
          payment.paymentNumber,
          `Revenue - ${payment.orderNumber}`,
          'Sales',
          '',
          netAmount.toFixed(2),
          '',
        ]),
      );
      // Credit: Tax
      if (payment.taxAmount > 0) {
        lines.push(
          this.csvRow([
            date,
            jnl,
            payment.paymentNumber,
            'Tax collected',
            'Output Tax',
            '',
            payment.taxAmount.toFixed(2),
            '',
          ]),
        );
      }
    }

    // Expense transactions
    for (const expense of data.expenses) {
      const date = this.formatDate(expense.dateKey);
      const jnl = `JNL-${String(journalCounter++).padStart(5, '0')}`;

      // Debit: Expense
      lines.push(
        this.csvRow([
          date,
          jnl,
          '',
          expense.title,
          expense.category || 'Office & General Expenses',
          expense.amount.toFixed(2),
          '',
          expense.vendor || '',
        ]),
      );
      // Credit: Cash
      lines.push(
        this.csvRow([
          date,
          jnl,
          '',
          `${expense.paymentMethod} payment for ${expense.title}`,
          'Petty Cash',
          '',
          expense.amount.toFixed(2),
          expense.vendor || '',
        ]),
      );
    }

    // Refund transactions
    for (const refund of data.refunds) {
      const date = this.formatDate(refund.dateKey);
      const jnl = `JNL-${String(journalCounter++).padStart(5, '0')}`;

      // Debit: Sales Returns
      lines.push(
        this.csvRow([
          date,
          jnl,
          refund.paymentNumber,
          `Refund - ${refund.reason}`,
          'Sales Returns',
          refund.amount.toFixed(2),
          '',
          '',
        ]),
      );
      // Credit: Cash
      lines.push(
        this.csvRow([
          date,
          jnl,
          refund.paymentNumber,
          'Refund issued',
          ledgerForMethod(refund.method, 'Petty Cash'),
          '',
          refund.amount.toFixed(2),
          '',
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
    return key;
  }
}
