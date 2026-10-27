// RX-03: the PO PDF prints the server's tax heads for the split it was
// decided on, and nothing the supplier must not get (bank details, receipts).
import { PdfService } from 'src/lib/common/services/pdf.service';
import { purchaseOrderPdfDoc, stateLine } from './purchase-order-pdf';
import type { PurchaseOrderDto } from './dto';

const line = {
  id: 'l1',
  inventoryItemId: 'st-m',
  name: 'Kurta Navy M',
  sku: 'K-M',
  baseUnit: 'pc',
  displayUnit: 'piece',
  itemActive: true,
  trackStock: true,
  unit: 'piece',
  factorBase: '1.000000',
  quantity: '10.000',
  qtyBase: '10.000',
  receivedQuantity: '0.000',
  receivedBase: '0.000',
  remainingBase: '10.000',
  variancePct: null,
  closed: false,
  closedShort: false,
  closeReason: null,
  closeNote: null,
  unitPrice: '1200.0000',
  lineTotal: '12000.00',
  catalogItemId: 'kurta',
  variantId: 'v-m',
  description: 'Linen kurta · M / Navy',
  hsnCode: '6205',
  gstRate: '5.00',
  taxableValue: '12000.00',
  cgstAmount: '0.00',
  sgstAmount: '0.00',
  igstAmount: '600.00',
} as const;

const po = (over: Partial<PurchaseOrderDto> = {}): PurchaseOrderDto =>
  ({
    id: 'po1',
    number: 12,
    orderNumber: 'PO-0012',
    status: 'sent',
    source: 'manual',
    supplier: {
      id: 's1',
      name: 'Bengaluru Mills',
      status: 'active',
      taxId: '29AAGCB7383J1Z4',
    } as never,
    orderDate: '2026-10-20',
    expectedDate: '2026-10-27',
    notes: 'Deliver to the back gate',
    totalAmount: '12600.00',
    taxableAmount: '12000.00',
    cgstAmount: '0.00',
    sgstAmount: '0.00',
    igstAmount: '600.00',
    supplyType: 'inter',
    placeOfSupply: '27',
    supplierStateCode: '29',
    approval: {
      requestedAt: null,
      requestedBy: null,
      approvedAt: null,
      approvedBy: null,
      rejectedAt: null,
      rejectedBy: null,
      rejectionNote: null,
    },
    receivedValue: '0.00',
    lineCount: 1,
    closedLineCount: 0,
    createdBy: 'u1',
    createdAt: '2026-10-20T05:00:00.000Z',
    updatedAt: '2026-10-20T05:00:00.000Z',
    sentAt: '2026-10-20T05:00:00.000Z',
    cancelledAt: null,
    lines: [line as never],
    receipts: [],
    ...over,
  }) as PurchaseOrderDto;

const parties = {
  buyer: {
    name: 'Shop',
    addressLines: ['MG Road, Pune'],
    gstin: '27AAPFU0939F1ZV',
    stateCode: '27',
  },
  supplier: {
    name: 'Bengaluru Mills',
    addressLines: ['Peenya'],
    gstin: null,
    stateCode: '29',
    phone: '9800000000',
  },
  currency: 'INR',
  renderedAt: new Date('2026-10-20T05:00:00.000Z'),
};

describe('purchaseOrderPdfDoc', () => {
  it('inter-state: an IGST row, the place of supply and the line’s HSN and rate', () => {
    const text = JSON.stringify(purchaseOrderPdfDoc({ po: po(), ...parties }));
    expect(text).toContain('IGST (INR)');
    expect(text).not.toContain('CGST (INR)');
    expect(text).toContain('27 – Maharashtra');
    expect(text).toContain('6205');
    expect(text).toContain('Linen kurta · M / Navy');
    expect(text).toContain('12600.00');
  });

  it('intra-state prints CGST and SGST; a draft is titled as one', () => {
    const text = JSON.stringify(
      purchaseOrderPdfDoc({
        po: po({
          supplyType: 'intra',
          status: 'draft',
          cgstAmount: '300.00',
          sgstAmount: '300.00',
          igstAmount: '0.00',
        }),
        ...parties,
      }),
    );
    expect(text).toContain('CGST (INR)');
    expect(text).toContain('SGST (INR)');
    expect(text).toContain('PURCHASE ORDER (DRAFT)');
  });

  it('a supplier without a GSTIN: no GST columns or heads, and the tax line says why (QA INV-2)', () => {
    const text = JSON.stringify(
      purchaseOrderPdfDoc({
        po: po({
          supplier: {
            id: 's1',
            name: 'Local Tailor',
            status: 'active',
            taxId: null,
          } as never,
          supplyType: 'intra',
          igstAmount: '0.00',
          totalAmount: '12000.00',
        }),
        ...parties,
      }),
    );
    expect(text).not.toContain('GST %');
    expect(text).not.toContain('CGST (INR)');
    expect(text).toContain('No GST: supplier not registered');
    expect(text).toContain('12000.00');
  });

  it('reads the stored order, not the supplier today: a GSTIN removed after sending keeps the GST it was sent with', () => {
    const text = JSON.stringify(
      purchaseOrderPdfDoc({
        po: po({
          supplier: {
            id: 's1',
            name: 'Bengaluru Mills',
            status: 'active',
            taxId: null,
          } as never,
        }),
        ...parties,
      }),
    );
    expect(text).toContain('IGST (INR)');
    expect(text).not.toContain('No GST');
  });

  it('never carries bank details (the input has no place for them)', () => {
    const text = JSON.stringify(
      purchaseOrderPdfDoc({ po: po(), ...parties }),
    ).toLowerCase();
    for (const word of ['ifsc', 'account number', 'bank'])
      expect(text).not.toContain(word);
  });

  it('renders to a real PDF', async () => {
    const buf = await new PdfService().render(
      purchaseOrderPdfDoc({ po: po(), ...parties }),
    );
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('stateLine names the state', () => {
    expect(stateLine('29')).toBe('29 – Karnataka');
    expect(stateLine(null)).toBeNull();
  });
});
