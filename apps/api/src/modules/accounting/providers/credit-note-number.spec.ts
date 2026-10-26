import type { AccountingExportData } from './accounting-provider.interface';
import { GenericCsvProvider } from './generic-csv.provider';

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
  // Tally credit notes (journal-based since RX-32): tally-mapping.spec.ts.
  it('generic CSV: a Credit Note Number column on refunds', async () => {
    const csv = (
      await new GenericCsvProvider().generateExport(data('INV2627/C000001'))
    ).toString();
    expect(csv).toContain('Credit Note Number');
    expect(csv).toContain('INV2627/C000001');
  });
});
