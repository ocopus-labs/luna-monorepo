// RX-07: the supplier statement PDF document (pure): ledger rows with the
// running balance, Cr/Dr labels, never bank details.
import {
  balanceLabel,
  statementMoney,
  supplierStatementPdfDoc,
} from './supplier-statement-pdf';
import type { SupplierStatementDto } from './dto';

const statement: SupplierStatementDto = {
  supplier: { id: 'sup-1', name: 'Silk Route' },
  currency: 'INR',
  from: '2026-07-01',
  to: '2026-07-31',
  broughtForward: '3000.00',
  rows: [
    {
      kind: 'bill',
      date: '2026-07-02',
      id: 'b1',
      reference: 'PB-0003 · SR/778',
      credit: '125000.00',
      debit: '0.00',
      balance: '128000.00',
    },
    {
      kind: 'payment',
      date: '2026-07-10',
      id: 'p1',
      reference: 'VP-0002 · UPI · UTR123',
      credit: '0.00',
      debit: '130000.00',
      balance: '-2000.00',
    },
  ],
  totalCredit: '125000.00',
  totalDebit: '130000.00',
  closing: '-2000.00',
};

describe('supplier statement PDF', () => {
  it('formats money en-IN and balances as Cr (we owe) / Dr (they owe)', () => {
    expect(statementMoney('1234567.5')).toBe('12,34,567.50');
    expect(statementMoney('-999.00')).toBe('-999.00');
    expect(balanceLabel('128000.00')).toBe('1,28,000.00 Cr');
    expect(balanceLabel('-2000.00')).toBe('2,000.00 Dr');
    expect(balanceLabel('0.00')).toBe('0.00');
  });

  it('lists brought forward, each row with its balance, the totals; no bank details', () => {
    const doc = supplierStatementPdfDoc({
      statement,
      business: {
        name: 'Kurta House',
        addressLines: ['MG Road'],
        gstin: '27AAAAA0000A1Z5',
        stateCode: '27',
      },
      supplier: {
        name: 'Silk Route',
        addressLines: ['Surat'],
        gstin: '24BBBBB1111B1Z5',
        stateCode: '24',
      },
      renderedAt: new Date('2026-07-31T10:00:00Z'),
      asOf: '2026-07-31',
    });
    const text = JSON.stringify(doc);
    expect(text).toContain('Brought forward');
    expect(text).toContain('3,000.00 Cr');
    expect(text).toContain('1,28,000.00 Cr');
    expect(text).toContain('2,000.00 Dr');
    expect(text).toContain('PB-0003 · SR/778');
    expect(text).toContain('1 Jul 2026 to 31 Jul 2026');
    expect(text).not.toMatch(/IFSC|account number|bank/i);
  });
});
