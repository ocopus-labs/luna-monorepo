import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { tokens, BrandContext, platformBrand } from '../../branding/brand';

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
  /** Currency ISO code, e.g. 'INR'. Defaults to INR. */
  currency?: string;
  /** Optional brand context (logo + accent). Falls back to platform defaults. */
  brand?: BrandContext;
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
  brand?: BrandContext;
}

const COLORS = {
  ink900: tokens.ink[900],
  ink700: tokens.ink[700],
  ink500: tokens.ink[500],
  ink300: tokens.ink[300],
  line: tokens.surface.line,
  band: '#F4F4F5',
};

/**
 * The fonts every document uses: the PDF standard 14 Helvetica family, which
 * pdfkit carries built in (no font files to read). The docs name `Helvetica`
 * as their default font; without this table pdfmake rejects with "Font
 * 'Helvetica' not defined".
 */
export const PDF_FONTS = {
  Helvetica: {
    normal: 'Helvetica',
    bold: 'Helvetica-Bold',
    italics: 'Helvetica-Oblique',
    bolditalics: 'Helvetica-BoldOblique',
  },
} as const;

const STANDARD_FONT_FILES = new Set<string>(
  Object.values(PDF_FONTS).flatMap((f) => Object.values(f)),
);

interface PdfMake {
  setFonts(fonts: unknown): void;
  setUrlAccessPolicy(callback: (url: string) => boolean): void;
  setLocalAccessPolicy(callback: (path: string) => boolean): void;
  createPdf(doc: unknown): { getBuffer(): Promise<Buffer> };
}

let pdfmakeInstance: PdfMake | null = null;

/**
 * pdfmake's server build (0.3): fonts defined, no network access and no disk
 * access beyond the standard fonts (documents embed only the logo data URL
 * they are given).
 */
async function loadPdfMake(): Promise<PdfMake> {
  if (!pdfmakeInstance) {
    const mod = (await import('pdfmake')) as unknown as
      PdfMake | { default: PdfMake };
    const pdfmake = 'createPdf' in mod ? mod : mod.default;
    pdfmake.setFonts(PDF_FONTS);
    pdfmake.setUrlAccessPolicy(() => false);
    // The only "files" a document may name are the standard fonts (pdfkit
    // resolves them to its built-in metrics).
    pdfmake.setLocalAccessPolicy((path) => STANDARD_FONT_FILES.has(path));
    pdfmakeInstance = pdfmake;
  }
  return pdfmakeInstance;
}

@Injectable()
export class PdfService {
  private readonly logger = new Logger(PdfService.name);

  /**
   * Render a document. pdfmake 0.3 returns a promise from `getBuffer()`
   * (callbacks are ignored), so the promise is awaited here: a render error
   * is a 500 `PDF_RENDER_FAILED` for this request, never an unhandled
   * rejection that takes the API down.
   */
  async render(docDefinition: unknown): Promise<Buffer> {
    try {
      const pdfmake = await loadPdfMake();
      return await pdfmake.createPdf(docDefinition).getBuffer();
    } catch (err) {
      this.logger.error(
        `PDF render failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new InternalServerErrorException({
        code: 'PDF_RENDER_FAILED',
        message: 'The PDF could not be created. Try again.',
      });
    }
  }

  private formatCurrency(amount: number, currency = 'INR'): string {
    try {
      return new Intl.NumberFormat('en-IN', {
        style: 'currency',
        currency,
        minimumFractionDigits: 2,
      }).format(amount);
    } catch {
      return amount.toFixed(2);
    }
  }

  /** Build a pdfmake docDefinition shared between invoice & report. */
  private docShell(opts: {
    brand: BrandContext;
    accent: string;
    footerLine?: string;
  }) {
    const { accent, footerLine } = opts;
    return {
      pageSize: 'A4' as const,
      pageMargins: [40, 60, 40, 50] as [number, number, number, number],
      defaultStyle: {
        font: 'Helvetica',
        fontSize: 10,
        color: COLORS.ink700,
        lineHeight: 1.3,
      },
      styles: {
        h1: {
          fontSize: 22,
          bold: true,
          color: COLORS.ink900,
          characterSpacing: -0.3,
        },
        h2: { fontSize: 14, bold: true, color: COLORS.ink900 },
        h3: { fontSize: 11, bold: true, color: COLORS.ink900 },
        label: { fontSize: 8, color: COLORS.ink500, characterSpacing: 0.6 },
        muted: { fontSize: 9, color: COLORS.ink500 },
        amount: { color: COLORS.ink900, bold: true },
        tableHeader: {
          fontSize: 8,
          bold: true,
          color: COLORS.ink500,
          characterSpacing: 0.6,
        },
        accent: { color: accent, bold: true },
      },
      footer: (currentPage: number, pageCount: number) => ({
        margin: [40, 14, 40, 0],
        columns: [
          { text: footerLine || '', style: 'muted', alignment: 'left' },
          {
            text: `Page ${currentPage} of ${pageCount}`,
            style: 'muted',
            alignment: 'right',
          },
        ],
      }),
    };
  }

  /** Two-column header band: brand block (left) + document meta (right). */
  private headerBand(opts: {
    brand: BrandContext;
    rightTitle: string;
    rightMeta: Array<[string, string]>;
    accent: string;
  }) {
    const { brand, rightTitle, rightMeta, accent } = opts;
    const leftStack: any[] = [{ text: brand.appName, style: 'h2' }];
    if (brand.address)
      leftStack.push({
        text: brand.address,
        style: 'muted',
        margin: [0, 2, 0, 0],
      });
    if (brand.taxId) leftStack.push({ text: brand.taxId, style: 'muted' });

    const rightStack: any[] = [
      {
        text: rightTitle,
        fontSize: 9,
        bold: true,
        color: accent,
        characterSpacing: 1,
        alignment: 'right',
        margin: [0, 0, 0, 4],
      },
      ...rightMeta.map(([label, value]) => ({
        columns: [
          { text: label, style: 'muted', alignment: 'right', width: '*' },
          {
            text: value,
            color: COLORS.ink900,
            bold: true,
            alignment: 'right',
            width: 'auto',
            margin: [10, 0, 0, 0],
          },
        ],
        margin: [0, 0, 0, 2],
      })),
    ];

    return [
      { columns: [leftStack, rightStack] },
      {
        canvas: [
          {
            type: 'line',
            x1: 0,
            y1: 6,
            x2: 515,
            y2: 6,
            lineWidth: 1.2,
            lineColor: accent,
          },
        ],
        margin: [0, 8, 0, 16],
      },
    ];
  }

  async generateInvoice(data: InvoicePdfData): Promise<Buffer> {
    const brand: BrandContext = data.brand || {
      ...platformBrand(),
      appName: data.businessName,
      address: data.businessAddress,
      taxId: data.gstin ? `GSTIN: ${data.gstin}` : undefined,
    };
    const accent = brand.accent;
    const currency = data.currency || 'INR';
    const fmt = (n: number) => this.formatCurrency(n, currency);
    const hasHsn = data.items.some((i) => i.hsnCode);

    const itemBody: any[] = [
      [
        { text: 'DESCRIPTION', style: 'tableHeader' },
        ...(hasHsn ? [{ text: 'HSN', style: 'tableHeader' }] : []),
        { text: 'QTY', style: 'tableHeader', alignment: 'right' },
        { text: 'RATE', style: 'tableHeader', alignment: 'right' },
        { text: 'AMOUNT', style: 'tableHeader', alignment: 'right' },
      ],
      ...data.items.map((item) => [
        { text: item.name, color: COLORS.ink900 },
        ...(hasHsn ? [{ text: item.hsnCode || '', style: 'muted' }] : []),
        { text: String(item.quantity), alignment: 'right' },
        { text: fmt(item.rate), alignment: 'right' },
        { text: fmt(item.amount), alignment: 'right', color: COLORS.ink900 },
      ]),
    ];

    // Right-aligned totals strip
    const totalsRows: any[] = [
      [
        { text: 'Subtotal', style: 'muted', alignment: 'right' },
        { text: fmt(data.subtotal), alignment: 'right' },
      ],
      ...(data.taxBreakdown || []).map((t) => [
        {
          text: `${t.name}${t.rate ? ` (${t.rate})` : ''}`,
          style: 'muted',
          alignment: 'right',
        },
        { text: fmt(t.amount), alignment: 'right' },
      ]),
      ...(data.discount
        ? [
            [
              { text: 'Discount', style: 'muted', alignment: 'right' },
              {
                text: `-${fmt(data.discount)}`,
                alignment: 'right',
                color: tokens.accent.success,
              },
            ],
          ]
        : []),
    ];

    const totalsTable = {
      table: {
        widths: ['*', 'auto'],
        body: [
          ...totalsRows,
          [
            {
              text: 'Total',
              alignment: 'right',
              bold: true,
              color: COLORS.ink900,
              fontSize: 12,
              border: [false, true, false, false],
              borderColor: [accent, accent, accent, accent],
            },
            {
              text: fmt(data.total),
              alignment: 'right',
              bold: true,
              color: COLORS.ink900,
              fontSize: 12,
              border: [false, true, false, false],
              borderColor: [accent, accent, accent, accent],
            },
          ],
        ],
      },
      layout: {
        hLineWidth: (i: number) => (i === totalsRows.length ? 1.2 : 0),
        hLineColor: () => accent,
        vLineWidth: () => 0,
        paddingLeft: () => 6,
        paddingRight: () => 0,
        paddingTop: () => 4,
        paddingBottom: () => 4,
      },
    };

    const billTo = {
      columns: [
        {
          stack: [
            { text: 'BILL TO', style: 'label' },
            {
              text: data.customerName || 'Walk-in Customer',
              color: COLORS.ink900,
              bold: true,
              margin: [0, 4, 0, 0],
            },
            ...(data.customerPhone
              ? [{ text: data.customerPhone, style: 'muted' }]
              : []),
          ],
        },
        {
          stack: [
            { text: 'PAYMENT', style: 'label', alignment: 'right' },
            {
              text: data.paymentMethod,
              color: COLORS.ink900,
              bold: true,
              alignment: 'right',
              margin: [0, 4, 0, 0],
            },
            {
              text: `${fmt(data.amountPaid)} paid`,
              style: 'muted',
              alignment: 'right',
            },
          ],
          width: 'auto',
        },
      ],
      margin: [0, 0, 0, 16],
    };

    const docDefinition: any = {
      ...this.docShell({
        brand,
        accent,
        footerLine: brand.taxId
          ? `${brand.appName} · ${brand.taxId}`
          : brand.appName,
      }),
      content: [
        ...this.headerBand({
          brand,
          accent,
          rightTitle: 'INVOICE',
          rightMeta: [
            ['Invoice no.', data.invoiceNumber],
            [
              'Date',
              data.date.toLocaleDateString('en-IN', {
                year: 'numeric',
                month: 'short',
                day: '2-digit',
              }),
            ],
          ],
        }),
        billTo,
        {
          table: {
            headerRows: 1,
            widths: hasHsn
              ? ['*', 'auto', 'auto', 'auto', 'auto']
              : ['*', 'auto', 'auto', 'auto'],
            body: itemBody,
          },
          layout: {
            hLineWidth: (i: number, node: any) =>
              i === 0 || i === node.table.body.length ? 0 : i === 1 ? 1 : 0.5,
            hLineColor: (i: number) => (i === 1 ? COLORS.ink500 : COLORS.line),
            vLineWidth: () => 0,
            paddingTop: () => 8,
            paddingBottom: () => 8,
            paddingLeft: () => 4,
            paddingRight: () => 4,
          },
          margin: [0, 0, 0, 18],
        },
        {
          columns: [
            { width: '*', text: '' },
            { width: 240, ...totalsTable },
          ],
        },
        {
          text: 'Thank you for your business.',
          style: 'muted',
          alignment: 'center',
          margin: [0, 32, 0, 0],
        },
      ],
    };

    return this.render(docDefinition);
  }

  async generateReport(data: ReportPdfData): Promise<Buffer> {
    const brand: BrandContext = data.brand || {
      ...platformBrand(),
      appName: data.businessName,
    };
    const accent = brand.accent;

    const content: any[] = [
      ...this.headerBand({
        brand,
        accent,
        rightTitle: 'REPORT',
        rightMeta: [
          ['Period', data.period],
          [
            'Generated',
            data.generatedAt.toLocaleDateString('en-IN', {
              year: 'numeric',
              month: 'short',
              day: '2-digit',
            }),
          ],
        ],
      }),
      { text: data.title, style: 'h1', margin: [0, 0, 0, 18] },
    ];

    for (const [idx, section] of data.sections.entries()) {
      if (idx > 0) {
        content.push({
          canvas: [
            {
              type: 'line',
              x1: 0,
              y1: 0,
              x2: 515,
              y2: 0,
              lineWidth: 0.5,
              lineColor: COLORS.line,
            },
          ],
          margin: [0, 12, 0, 12],
        });
      }
      content.push({
        text: section.heading,
        style: 'h3',
        margin: [0, 0, 0, 8],
      });
      if (section.text) {
        content.push({ text: section.text, margin: [0, 0, 0, 8] });
      }
      if (section.table) {
        content.push({
          table: {
            headerRows: 1,
            widths: section.table.headers.map(() => '*'),
            body: [
              section.table.headers.map((h) => ({
                text: h.toUpperCase(),
                style: 'tableHeader',
              })),
              ...section.table.rows.map((row) =>
                row.map((cell) => ({ text: cell, color: COLORS.ink700 })),
              ),
            ],
          },
          layout: {
            hLineWidth: (i: number, node: any) =>
              i === 0 || i === node.table.body.length ? 0 : i === 1 ? 1 : 0.5,
            hLineColor: (i: number) => (i === 1 ? COLORS.ink500 : COLORS.line),
            vLineWidth: () => 0,
            paddingTop: () => 6,
            paddingBottom: () => 6,
            paddingLeft: () => 4,
            paddingRight: () => 4,
          },
        });
      }
    }

    const docDefinition: any = {
      ...this.docShell({ brand, accent, footerLine: brand.appName }),
      content,
    };

    return this.render(docDefinition);
  }
}
