// RX-06: the debit note PDF quotes the supplier's invoice, prints the
// server's heads for the bill's split and the ITC reversed, and carries
// nothing the supplier must not get (internal costing, bank details).
import { PdfService } from 'src/lib/common/services/pdf.service';
import { debitNotePdfDoc } from './purchase-return-pdf';
import type { PurchaseReturnDto } from './dto';

const doc: PurchaseReturnDto = {
  id: 'ret-1',
  kind: 'bill',
  debitNoteNumber: 'INV2627/D000001',
  debitNoteFinancialYear: '2026-27',
  debitNoteDate: '2026-10-26',
  reasonCode: 'defective',
  note: 'Torn seams',
  supplier: { id: 's1', name: 'Pune Textiles' },
  bill: { id: 'bill-1', billNumber: 'PB-0001' },
  againstInvoiceNo: 'PT/118',
  againstInvoiceDate: '2026-10-20',
  supplierGstin: '27AAPFU0939F1ZV',
  supplierStateCode: '27',
  placeOfSupply: '27',
  supplyType: 'intra',
  taxableAmount: '2730.00',
  cgstAmount: '68.25',
  sgstAmount: '68.25',
  igstAmount: '0.00',
  totalAmount: '2866.50',
  itcReversalCgst: '68.25',
  itcReversalSgst: '68.25',
  itcReversalIgst: '0.00',
  stockValue: '2820.00',
  revaluationReversed: '30.00',
  varianceAccountAmount: '-90.00',
  createdBy: 'Meera',
  createdAt: '2026-10-26T06:00:00.000Z',
  lines: [
    {
      id: 'l1',
      source: 'stock',
      billLineId: 'bl-m',
      receiptLineId: 'rl-m',
      inventoryItemId: 'kurta-m',
      description: 'Linen kurta · M',
      hsnCode: '6205',
      unit: 'piece',
      qty: '3.000',
      unitPrice: '910.0000',
      taxableValue: '2730.00',
      gstRate: '5.00',
      cgstAmount: '68.25',
      sgstAmount: '68.25',
      igstAmount: '0.00',
      itcReversed: true,
      stockValue: '2820.00',
      revaluationReversed: '30.00',
      varianceAccountAmount: '-90.00',
    },
  ],
};

const input = {
  doc,
  issuer: {
    name: 'Golden Retail',
    addressLines: ['MG Road, Pune'],
    gstin: '27AAACG1234A1Z5',
    stateCode: '27',
  },
  supplier: {
    name: 'Pune Textiles',
    addressLines: [],
    gstin: '27AAPFU0939F1ZV',
    stateCode: '27',
  },
  currency: 'INR',
  renderedAt: new Date('2026-10-26T06:00:00.000Z'),
};

describe('debitNotePdfDoc', () => {
  it('quotes the invoice, prints CGST + SGST, the total and the ITC reversed', () => {
    const json = JSON.stringify(debitNotePdfDoc(input));
    for (const s of [
      'DEBIT NOTE',
      'INV2627/D000001',
      'PT/118',
      '20 Oct 2026',
      'CGST (INR)',
      'SGST (INR)',
      '2866.50',
      'Input tax credit reversed: INR 136.50.',
      'Defective',
    ]) {
      expect(json).toContain(s);
    }
    expect(json).not.toContain('IGST (INR)');
    // Internal costing never reaches the supplier.
    expect(json).not.toContain('2820.00');
    expect(json).not.toContain('-90.00');
  });

  it('a return without a bill says no GST is charged', () => {
    const json = JSON.stringify(
      debitNotePdfDoc({
        ...input,
        doc: {
          ...doc,
          kind: 'stock',
          bill: null,
          againstInvoiceNo: null,
          againstInvoiceDate: null,
          supplyType: null,
          cgstAmount: '0.00',
          sgstAmount: '0.00',
          itcReversalCgst: '0.00',
          itcReversalSgst: '0.00',
        },
      }),
    );
    expect(json).toContain('no GST is charged');
    expect(json).not.toContain('CGST (INR)');
  });

  it('renders to a real PDF', async () => {
    const buf = await new PdfService().render(debitNotePdfDoc(input));
    expect(buf.subarray(0, 4).toString()).toBe('%PDF');
  });
});
