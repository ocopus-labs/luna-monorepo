import type { AccountingExportData } from './accounting-provider.interface';
import { GenericCsvProvider } from './generic-csv.provider';
import { TallyProvider } from './tally.provider';

/** Refunds carry their GST credit-note number into the accounting exports. */
const data = (creditNoteNumber: string | null): AccountingExportData => ({
  businessName: 'Cafe',
  currency: 'INR',
  timeZone: 'Asia/Kolkata',
  from: '2026-10-01',
  to: '2026-10-31',
  orders: [],
  payments: [],
  expenses: [],
  refunds: [
    {
      dateKey: '2026-10-12',
      paymentNumber: 'PAY-1',
      amount: 40,
      reason: 'cold food',
      method: 'cash',
      creditNoteNumber,
    },
  ],
});

describe('credit-note numbers in accounting exports', () => {
  it('Tally: the credit note voucher is numbered with the credit-note number', async () => {
    const xml = (
      await new TallyProvider().generateExport(data('INV2627/C000001'))
    ).toString();
    expect(xml).toContain('<VOUCHERNUMBER>INV2627/C000001</VOUCHERNUMBER>');
  });

  it('Tally: no number, no VOUCHERNUMBER (older refunds, invoice-less orders)', async () => {
    const xml = (
      await new TallyProvider().generateExport(data(null))
    ).toString();
    expect(xml).not.toContain('VOUCHERNUMBER');
  });

  it('generic CSV: a Credit Note Number column on refunds', async () => {
    const csv = (
      await new GenericCsvProvider().generateExport(data('INV2627/C000001'))
    ).toString();
    expect(csv).toContain('Credit Note Number');
    expect(csv).toContain('INV2627/C000001');
  });
});
