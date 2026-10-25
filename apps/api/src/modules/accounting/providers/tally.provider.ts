import { Prisma } from '@prisma/client';
import {
  dateKeyParts,
  ledgerForMethod,
  type AccountingProvider,
  type AccountingExportData,
} from './accounting-provider.interface';

/**
 * Tally XML export provider.
 * Generates Tally-compatible XML for import into Tally ERP/Prime.
 */
export class TallyProvider implements AccountingProvider {
  readonly name = 'tally';
  readonly format = 'xml';

  generateExport(data: AccountingExportData): Promise<Buffer> {
    const lines: string[] = [];

    lines.push('<?xml version="1.0" encoding="UTF-8"?>');
    lines.push('<ENVELOPE>');
    lines.push('  <HEADER>');
    lines.push('    <TALLYREQUEST>Import Data</TALLYREQUEST>');
    lines.push('  </HEADER>');
    lines.push('  <BODY>');
    lines.push('    <IMPORTDATA>');
    lines.push('      <REQUESTDESC>');
    lines.push('        <REPORTNAME>Vouchers</REPORTNAME>');
    lines.push('      </REQUESTDESC>');
    lines.push('      <REQUESTDATA>');

    // Payment vouchers (Sales)
    for (const payment of data.payments) {
      const date = this.formatTallyDate(payment.dateKey);
      const netAmount = new Prisma.Decimal(payment.amount)
        .minus(payment.taxAmount)
        .toNumber();

      lines.push('        <TALLYMESSAGE xmlns:UDF="TallyUDF">');
      lines.push('          <VOUCHER VCHTYPE="Sales" ACTION="Create">');
      lines.push(`            <DATE>${date}</DATE>`);
      lines.push(
        `            <VOUCHERNUMBER>${this.escapeXml(payment.paymentNumber)}</VOUCHERNUMBER>`,
      );
      lines.push(
        `            <NARRATION>Payment for order ${this.escapeXml(payment.orderNumber)} via ${this.escapeXml(payment.method)}</NARRATION>`,
      );
      // Debit: Cash/Bank. AG-02: money paid to Swiggy/Zomato is owed by the
      // app until its payout, so it goes to a receivable ledger, not Cash.
      lines.push('            <ALLLEDGERENTRIES.LIST>');
      lines.push(
        `              <LEDGERNAME>${payment.method === 'aggregator' ? 'Online Apps Receivable' : ledgerForMethod(payment.method, 'Cash')}</LEDGERNAME>`,
      );
      lines.push('              <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>');
      lines.push(
        `              <AMOUNT>-${payment.amount.toFixed(2)}</AMOUNT>`,
      );
      lines.push('            </ALLLEDGERENTRIES.LIST>');
      // Credit: Sales
      lines.push('            <ALLLEDGERENTRIES.LIST>');
      lines.push('              <LEDGERNAME>Sales Account</LEDGERNAME>');
      lines.push('              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>');
      lines.push(`              <AMOUNT>${netAmount.toFixed(2)}</AMOUNT>`);
      lines.push('            </ALLLEDGERENTRIES.LIST>');
      // Credit: Tax
      if (payment.taxAmount > 0) {
        lines.push('            <ALLLEDGERENTRIES.LIST>');
        lines.push('              <LEDGERNAME>Output GST</LEDGERNAME>');
        lines.push('              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>');
        lines.push(
          `              <AMOUNT>${payment.taxAmount.toFixed(2)}</AMOUNT>`,
        );
        lines.push('            </ALLLEDGERENTRIES.LIST>');
      }
      lines.push('          </VOUCHER>');
      lines.push('        </TALLYMESSAGE>');
    }

    // Expense vouchers (Payments)
    for (const expense of data.expenses) {
      const date = this.formatTallyDate(expense.dateKey);

      lines.push('        <TALLYMESSAGE xmlns:UDF="TallyUDF">');
      lines.push('          <VOUCHER VCHTYPE="Payment" ACTION="Create">');
      lines.push(`            <DATE>${date}</DATE>`);
      lines.push(
        `            <NARRATION>${this.escapeXml(expense.title)} - ${this.escapeXml(expense.vendor || 'Vendor')}</NARRATION>`,
      );
      // Debit: Expense
      lines.push('            <ALLLEDGERENTRIES.LIST>');
      lines.push(
        `              <LEDGERNAME>${this.escapeXml(expense.category) || 'Indirect Expenses'}</LEDGERNAME>`,
      );
      lines.push('              <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>');
      lines.push(
        `              <AMOUNT>-${expense.amount.toFixed(2)}</AMOUNT>`,
      );
      lines.push('            </ALLLEDGERENTRIES.LIST>');
      // Credit: Cash
      lines.push('            <ALLLEDGERENTRIES.LIST>');
      lines.push('              <LEDGERNAME>Cash</LEDGERNAME>');
      lines.push('              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>');
      lines.push(`              <AMOUNT>${expense.amount.toFixed(2)}</AMOUNT>`);
      lines.push('            </ALLLEDGERENTRIES.LIST>');
      lines.push('          </VOUCHER>');
      lines.push('        </TALLYMESSAGE>');
    }

    // Refund vouchers (Credit Notes)
    for (const refund of data.refunds) {
      const date = this.formatTallyDate(refund.dateKey);

      lines.push('        <TALLYMESSAGE xmlns:UDF="TallyUDF">');
      lines.push('          <VOUCHER VCHTYPE="Credit Note" ACTION="Create">');
      lines.push(`            <DATE>${date}</DATE>`);
      if (refund.creditNoteNumber) {
        lines.push(
          `            <VOUCHERNUMBER>${this.escapeXml(refund.creditNoteNumber)}</VOUCHERNUMBER>`,
        );
      }
      lines.push(
        `            <NARRATION>Refund for ${this.escapeXml(refund.paymentNumber)} - ${this.escapeXml(refund.reason)}</NARRATION>`,
      );
      // Debit: Sales Returns
      lines.push('            <ALLLEDGERENTRIES.LIST>');
      lines.push('              <LEDGERNAME>Sales Returns</LEDGERNAME>');
      lines.push('              <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>');
      lines.push(`              <AMOUNT>-${refund.amount.toFixed(2)}</AMOUNT>`);
      lines.push('            </ALLLEDGERENTRIES.LIST>');
      // Credit: Cash. AG-02: a refund back to Swiggy/Zomato reduces what the
      // app owes (the receivable the payment debited), not the cash.
      lines.push('            <ALLLEDGERENTRIES.LIST>');
      lines.push(
        `              <LEDGERNAME>${refund.method === 'aggregator' ? 'Online Apps Receivable' : ledgerForMethod(refund.method, 'Cash')}</LEDGERNAME>`,
      );
      lines.push('              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>');
      lines.push(`              <AMOUNT>${refund.amount.toFixed(2)}</AMOUNT>`);
      lines.push('            </ALLLEDGERENTRIES.LIST>');
      lines.push('          </VOUCHER>');
      lines.push('        </TALLYMESSAGE>');
    }

    lines.push('      </REQUESTDATA>');
    lines.push('    </IMPORTDATA>');
    lines.push('  </BODY>');
    lines.push('</ENVELOPE>');

    return Promise.resolve(Buffer.from(lines.join('\n'), 'utf-8'));
  }

  private formatTallyDate(key: string): string {
    const { y, m, d } = dateKeyParts(key);
    return `${y}${m}${d}`;
  }

  private escapeXml(val: string): string {
    return val
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }
}
