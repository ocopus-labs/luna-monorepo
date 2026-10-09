import { InternalServerErrorException } from '@nestjs/common';
import { PdfService } from './pdf.service';

/**
 * The pdfmake crash (finance phase C): the documents use Helvetica, which
 * pdfmake rejected as "not defined", and the rejection was unhandled because
 * pdfmake 0.3's `getBuffer()` returns a promise and ignores callbacks. Fonts
 * are defined now, and any render error is a 500 for that request only.
 */
describe('PdfService', () => {
  const service = new PdfService();

  it('renders an invoice with the Helvetica fonts', async () => {
    const pdf = await service.generateInvoice({
      businessName: 'Masala Junction',
      invoiceNumber: 'INV/2026-27/0001',
      date: new Date('2026-10-05T06:00:00Z'),
      items: [{ name: 'Veg thali', quantity: 2, rate: 280, amount: 560 }],
      subtotal: 560,
      taxBreakdown: [
        { name: 'CGST', rate: '2.5%', amount: 14 },
        { name: 'SGST', rate: '2.5%', amount: 14 },
      ],
      total: 588,
      paymentMethod: 'upi',
      amountPaid: 588,
    });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(1000);
  }, 30_000);

  it('renders a report', async () => {
    const pdf = await service.generateReport({
      title: 'GST summary',
      businessName: 'Masala Junction',
      period: 'October 2026',
      generatedAt: new Date('2026-11-01T06:00:00Z'),
      sections: [
        {
          heading: 'Invoices',
          table: { headers: ['Count', 'Tax'], rows: [['3', '₹99.00']] },
        },
      ],
    });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  }, 30_000);

  it('a render error is a typed 500, not an unhandled rejection', async () => {
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const err = await service
        .render({ content: ['x'], defaultStyle: { font: 'NoSuchFont' } })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(InternalServerErrorException);
      expect((err as InternalServerErrorException).getResponse()).toMatchObject(
        {
          code: 'PDF_RENDER_FAILED',
        },
      );
      await new Promise((r) => setTimeout(r, 50));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  }, 30_000);
});
