import { Prisma } from '@prisma/client';
import {
  dateKeyParts,
  ledgerForMethod,
  RETURN_CREDIT_LEDGER,
  type AccountingProvider,
  type AccountingExportData,
} from './accounting-provider.interface';

/**
 * QuickBooks IIF (Intuit Interchange Format) export provider.
 * Generates an IIF file with transactions importable into QuickBooks Desktop.
 */
export class QuickBooksProvider implements AccountingProvider {
  readonly name = 'quickbooks';
  readonly format = 'iif';

  generateExport(data: AccountingExportData): Promise<Buffer> {
    const lines: string[] = [];

    // IIF Header - Account list
    lines.push('!ACCNT\tNAME\tACCNTTYPE\tDESC');
    lines.push('ACCNT\tSales Revenue\tINC\tRevenue from sales');
    lines.push('ACCNT\tSales Tax Payable\tOCLIAB\tSales tax collected');
    lines.push('ACCNT\tAccounts Receivable\tAR\tAmounts owed by customers');
    lines.push('ACCNT\tCash\tBANK\tCash on hand');
    lines.push(
      `ACCNT\t${RETURN_CREDIT_LEDGER}\tOCLIAB\tReturn credit owed to customers`,
    );
    lines.push('ACCNT\tOperating Expenses\tEXP\tBusiness operating expenses');
    lines.push('ACCNT\tRefunds Given\tEXP\tRefunds issued to customers');
    lines.push('');

    // Transaction header for general journal entries
    lines.push('!TRNS\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tDOCNUM\tMEMO');
    lines.push('!SPL\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tDOCNUM\tMEMO');
    lines.push('!ENDTRNS');

    // Payment transactions (revenue entries)
    for (const payment of data.payments) {
      const date = this.formatDate(payment.dateKey);
      const netAmount = new Prisma.Decimal(payment.amount)
        .minus(payment.taxAmount)
        .toNumber();

      // Debit Cash, Credit Revenue + Tax
      lines.push(
        `TRNS\tGENERAL JOURNAL\t${date}\t${ledgerForMethod(payment.method, 'Cash')}\t${payment.orderNumber}\t${payment.amount.toFixed(2)}\t${payment.paymentNumber}\tPayment ${payment.method}`,
      );
      lines.push(
        `SPL\tGENERAL JOURNAL\t${date}\tSales Revenue\t${payment.orderNumber}\t${(-netAmount).toFixed(2)}\t${payment.paymentNumber}\tRevenue`,
      );
      if (payment.taxAmount > 0) {
        lines.push(
          `SPL\tGENERAL JOURNAL\t${date}\tSales Tax Payable\t${payment.orderNumber}\t${(-payment.taxAmount).toFixed(2)}\t${payment.paymentNumber}\tTax collected`,
        );
      }
      lines.push('ENDTRNS');
    }

    // Expense transactions
    for (const expense of data.expenses) {
      const date = this.formatDate(expense.dateKey);

      // Debit Expense, Credit Cash
      lines.push(
        `TRNS\tGENERAL JOURNAL\t${date}\tOperating Expenses\t${expense.vendor || 'Vendor'}\t${expense.amount.toFixed(2)}\t\t${this.escapeIif(expense.title)}`,
      );
      lines.push(
        `SPL\tGENERAL JOURNAL\t${date}\tCash\t${expense.vendor || 'Vendor'}\t${(-expense.amount).toFixed(2)}\t\t${this.escapeIif(expense.title)}`,
      );
      lines.push('ENDTRNS');
    }

    // Refund transactions
    for (const refund of data.refunds) {
      const date = this.formatDate(refund.dateKey);

      // Debit Refunds Given, Credit Cash
      lines.push(
        `TRNS\tGENERAL JOURNAL\t${date}\tRefunds Given\t\t${refund.amount.toFixed(2)}\t${refund.paymentNumber}\t${this.escapeIif(refund.reason)}`,
      );
      lines.push(
        `SPL\tGENERAL JOURNAL\t${date}\t${ledgerForMethod(refund.method, 'Cash')}\t\t${(-refund.amount).toFixed(2)}\t${refund.paymentNumber}\tRefund issued`,
      );
      lines.push('ENDTRNS');
    }

    return Promise.resolve(Buffer.from(lines.join('\r\n'), 'utf-8'));
  }

  private formatDate(key: string): string {
    const { y, m, d } = dateKeyParts(key);
    return `${Number(m)}/${Number(d)}/${y}`;
  }

  private escapeIif(val: string): string {
    // IIF uses tab-separated values; remove tabs and newlines
    return val.replace(/[\t\r\n]/g, ' ');
  }
}
