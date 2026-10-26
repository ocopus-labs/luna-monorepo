import type { AccountingExportData } from './accounting-provider.interface';
import { RETURN_CREDIT_LEDGER } from './accounting-provider.interface';
import { QuickBooksProvider } from './quickbooks.provider';
import { ZohoProvider } from './zoho.provider';
import { XeroProvider } from './xero.provider';

/**
 * ORD-5: an exchange moves no money. The return given as credit
 * (`exchange_credit` refund) credits the Return Credit liability and the
 * credit spent on the new sale (`return_credit` payment) debits it; neither
 * touches Cash, Petty Cash or Bank. The real cash of the exchange (the 200
 * the customer added) still goes to the money ledger.
 */
const data: AccountingExportData = {
  businessName: 'Thread Co',
  currency: 'INR',
  timeZone: 'Asia/Kolkata',
  from: '2026-10-01',
  to: '2026-10-31',
  orders: [],
  payments: [
    {
      paymentNumber: 'PAY-CREDIT',
      dateKey: '2026-10-12',
      orderNumber: 'ORD-NEW',
      amount: 1000,
      method: 'return_credit',
      status: 'completed',
      taxAmount: 0,
    },
    {
      paymentNumber: 'PAY-CASH',
      dateKey: '2026-10-12',
      orderNumber: 'ORD-NEW',
      amount: 200,
      method: 'cash',
      status: 'completed',
      taxAmount: 0,
    },
  ],
  expenses: [],
  refunds: [
    {
      dateKey: '2026-10-12',
      paymentNumber: 'PAY-OLD',
      amount: 1000,
      reason: 'size swap',
      method: 'exchange_credit',
      creditNoteNumber: 'INV2627/C000001',
    },
    {
      dateKey: '2026-10-13',
      paymentNumber: 'PAY-CREDIT',
      amount: 50,
      reason: 'walked away',
      method: 'return_credit',
      creditNoteNumber: null,
    },
  ],
};

const MONEY = ['Cash', 'Petty Cash', 'Bank Account'];

describe('accounting exports of return credit (ORD-5)', () => {
  // Tally is built from the journal since RX-32 (tally-mapping.spec.ts).
  it.each([
    ['QuickBooks', new QuickBooksProvider()],
    ['Zoho', new ZohoProvider()],
    ['Xero', new XeroProvider()],
  ])('%s: no credit row touches a money ledger', async (_name, provider) => {
    const out = (await provider.generateExport(data)).toString();
    const rows = out.split(/\r?\n/);
    const creditRows = rows.filter(
      (r) =>
        r.includes('PAY-CREDIT') ||
        r.includes('PAY-OLD') ||
        r.includes(RETURN_CREDIT_LEDGER),
    );
    const moneyRows = creditRows.filter((r) =>
      MONEY.some((m) =>
        r.split(/[\t,]/).some((cell) => cell.replace(/"/g, '') === m),
      ),
    );
    expect(moneyRows).toEqual([]);
    expect(out).toContain(RETURN_CREDIT_LEDGER);
    // The real cash still reaches a money ledger.
    const cashRows = rows.filter((r) => r.includes('PAY-CASH'));
    expect(
      cashRows.some((r) =>
        MONEY.some((m) =>
          r.split(/[\t,]/).some((cell) => cell.replace(/"/g, '') === m),
        ),
      ),
    ).toBe(true);
  });
});
