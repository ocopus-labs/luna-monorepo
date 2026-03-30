import { Injectable, Logger } from '@nestjs/common';

// pdfmake is CJS, import dynamically
let PdfPrinter: any;

export interface InvoicePdfData {
  businessName: string;
  businessAddress?: string;
  businessPhone?: string;
  gstin?: string;
  invoiceNumber: string;
  date: Date;
  customerName?: string;
  customerPhone?: string;
  items: Array<{
    name: string;
    quantity: number;
    rate: number;
    amount: number;
    hsnCode?: string;
  }>;
  subtotal: number;
  taxBreakdown?: Array<{ name: string; rate: string; amount: number }>;
  discount?: number;
  total: number;
  paymentMethod: string;
  amountPaid: number;
}

export interface ReportPdfData {
  title: string;
  businessName: string;
  period: string;
  generatedAt: Date;
  sections: Array<{
    heading: string;
    table?: { headers: string[]; rows: string[][] };
    text?: string;
  }>;
}

@Injectable()
export class PdfService {
  private readonly logger = new Logger(PdfService.name);
  private printer: any = null;

  private async getPrinter() {
    if (!this.printer) {
      const pdfmake = await import('pdfmake/build/pdfmake.js');
      const vfsFonts = await import('pdfmake/build/vfs_fonts.js');
      PdfPrinter = pdfmake.default || pdfmake;
      if (vfsFonts?.pdfMake?.vfs) {
        PdfPrinter.vfs = vfsFonts.pdfMake.vfs;
      }
    }
    return PdfPrinter;
  }

  /**
   * Generate an invoice PDF and return as Buffer.
   */
  async generateInvoice(data: InvoicePdfData): Promise<Buffer> {
    const printer = await this.getPrinter();

    const hasHsn = data.items.some((i) => i.hsnCode);

    const docDefinition: any = {
      content: [
        { text: data.businessName, style: 'header' },
        ...(data.businessAddress
          ? [{ text: data.businessAddress, style: 'subheader' }]
          : []),
        ...(data.gstin
          ? [{ text: `GSTIN: ${data.gstin}`, style: 'subheader' }]
          : []),
        { text: ' ' },
        {
          columns: [
            { text: `Invoice: ${data.invoiceNumber}`, bold: true },
            {
              text: `Date: ${data.date.toLocaleDateString()}`,
              alignment: 'right',
            },
          ],
        },
        ...(data.customerName
          ? [{ text: `Customer: ${data.customerName}` }]
          : []),
        { text: ' ' },
        {
          table: {
            headerRows: 1,
            widths: ['*', 'auto', 'auto', 'auto', ...(hasHsn ? ['auto'] : [])],
            body: [
              [
                { text: 'Item', bold: true },
                { text: 'Qty', bold: true, alignment: 'right' },
                { text: 'Rate', bold: true, alignment: 'right' },
                { text: 'Amount', bold: true, alignment: 'right' },
                ...(hasHsn ? [{ text: 'HSN', bold: true }] : []),
              ],
              ...data.items.map((item) => [
                item.name,
                { text: String(item.quantity), alignment: 'right' },
                { text: item.rate.toFixed(2), alignment: 'right' },
                { text: item.amount.toFixed(2), alignment: 'right' },
                ...(hasHsn ? [item.hsnCode || ''] : []),
              ]),
            ],
          },
          layout: 'lightHorizontalLines',
        },
        { text: ' ' },
        {
          text: `Subtotal: ${data.subtotal.toFixed(2)}`,
          alignment: 'right',
        },
        ...(data.taxBreakdown || []).map((t) => ({
          text: `${t.name} (${t.rate}): ${t.amount.toFixed(2)}`,
          alignment: 'right',
        })),
        ...(data.discount
          ? [
              {
                text: `Discount: -${data.discount.toFixed(2)}`,
                alignment: 'right',
              },
            ]
          : []),
        {
          text: `Total: ${data.total.toFixed(2)}`,
          bold: true,
          alignment: 'right',
          fontSize: 14,
        },
        {
          text: `Paid via ${data.paymentMethod}: ${data.amountPaid.toFixed(2)}`,
          alignment: 'right',
        },
      ],
      styles: {
        header: {
          fontSize: 18,
          bold: true,
          alignment: 'center',
          margin: [0, 0, 0, 5],
        },
        subheader: {
          fontSize: 10,
          alignment: 'center',
          color: '#666',
          margin: [0, 0, 0, 2],
        },
      },
      defaultStyle: { fontSize: 10 },
    };

    return new Promise((resolve, reject) => {
      const pdfDoc = printer.createPdf(docDefinition);
      pdfDoc.getBuffer(
        (buffer: Buffer) => resolve(buffer),
        (err: any) => reject(err),
      );
    });
  }

  /**
   * Generate a generic report PDF.
   */
  async generateReport(data: ReportPdfData): Promise<Buffer> {
    const printer = await this.getPrinter();

    const content: any[] = [
      { text: data.title, style: 'header' },
      {
        text: `${data.businessName} | ${data.period}`,
        style: 'subheader',
      },
      {
        text: `Generated: ${data.generatedAt.toLocaleString()}`,
        style: 'subheader',
      },
      { text: ' ' },
    ];

    for (const section of data.sections) {
      content.push({
        text: section.heading,
        bold: true,
        fontSize: 13,
        margin: [0, 10, 0, 5],
      });

      if (section.text) {
        content.push({ text: section.text });
      }

      if (section.table) {
        content.push({
          table: {
            headerRows: 1,
            widths: section.table.headers.map(() => '*'),
            body: [
              section.table.headers.map((h) => ({ text: h, bold: true })),
              ...section.table.rows,
            ],
          },
          layout: 'lightHorizontalLines',
        });
      }
    }

    const docDefinition: any = {
      content,
      styles: {
        header: {
          fontSize: 18,
          bold: true,
          alignment: 'center',
          margin: [0, 0, 0, 5],
        },
        subheader: {
          fontSize: 10,
          alignment: 'center',
          color: '#666',
          margin: [0, 0, 0, 2],
        },
      },
      defaultStyle: { fontSize: 10 },
    };

    return new Promise((resolve, reject) => {
      const pdfDoc = printer.createPdf(docDefinition);
      pdfDoc.getBuffer(
        (buffer: Buffer) => resolve(buffer),
        (err: any) => reject(err),
      );
    });
  }
}
