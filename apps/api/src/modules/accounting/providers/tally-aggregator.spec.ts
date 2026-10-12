import type { AccountingExportData } from './accounting-provider.interface';
import { TallyProvider } from './tally.provider';

/**
 * AG-02: money paid to Swiggy/Zomato is owed by the app until its payout, so
 * Tally posts the app payment to a receivable (not Cash) and a refund back
 * to the app reduces that same receivable.
 */
const data: AccountingExportData = {
  businessName: 'Spice Route',
  currency: 'INR',
  timeZone: 'Asia/Kolkata',
  from: '2026-10-01',
  to: '2026-10-31',
  orders: [],
  payments: [
    {
      paymentNumber: 'PAY-APP',
      dateKey: '2026-10-12',
      orderNumber: 'ORD-APP',
      amount: 600,
      method: 'aggregator',
      status: 'completed',
      taxAmount: 0,
    },
    {
      paymentNumber: 'PAY-CASH',
      dateKey: '2026-10-12',
      orderNumber: 'ORD-TILL',
      amount: 315,
      method: 'cash',
      status: 'completed',
      taxAmount: 15,
    },
  ],
  expenses: [],
  refunds: [
    {
      dateKey: '2026-10-13',
      paymentNumber: 'PAY-APP',
      amount: 200,
      reason: 'item missing',
      method: 'aggregator',
      creditNoteNumber: null,
    },
  ],
};

const vouchers = (xml: string) => xml.split('<VOUCHER ').slice(1);
const ledgers = (voucher: string) =>
  [...voucher.matchAll(/<LEDGERNAME>([^<]+)<\/LEDGERNAME>/g)].map((m) => m[1]);

describe('Tally export of app (Swiggy/Zomato) money', () => {
  it('posts the app payment and its refund to the receivable, the cash sale to Cash', async () => {
    const xml = (await new TallyProvider().generateExport(data)).toString();
    const [appSale, cashSale, appRefund] = vouchers(xml);
    expect(ledgers(appSale)).toContain('Online Apps Receivable');
    expect(ledgers(appSale)).not.toContain('Cash');
    expect(ledgers(cashSale)).toContain('Cash');
    expect(ledgers(appRefund)).toEqual([
      'Sales Returns',
      'Online Apps Receivable',
    ]);
    // The receivable nets to what the app still owes: 600 − 200.
    const amounts = [
      ...xml.matchAll(
        /<LEDGERNAME>Online Apps Receivable<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>(Yes|No)<\/ISDEEMEDPOSITIVE>\s*<AMOUNT>(-?[\d.]+)<\/AMOUNT>/g,
      ),
    ].map((m) => Number(m[2]));
    expect(amounts).toEqual([-600, 200]);
    expect(-amounts.reduce((s, a) => s + a, 0)).toBe(400);
  });
});
