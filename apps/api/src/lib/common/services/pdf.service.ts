import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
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
  /** CQ-16: a food business's FSSAI licence/registration number (14 digits). */
  fssai?: string;
  /**
   * CQ-16: `TAX INVOICE` (CGST Rule 46) or `BILL OF SUPPLY` (Rule 49), as
   * the till prints it; absent when the bill is no GST document.
   */
  documentTitle?: string;
  invoiceNumber: string;
  date: Date;
  customerName?: string;
  /** CQ-16: masked (`******3210`); never the whole number. */
  customerPhone?: string;
  /** CQ-16: the sale's salespeople ("Arun, Priya"). */
  salesperson?: string;
  items: Array<{
    name: string;
    quantity: number;
    rate: number;
    amount: number;
    hsnCode?: string;
    /** CQ-16 (Rule 46): the GST rate charged on the line, percent. */
    taxRate?: number;
    /** CQ-6A: why the line has that rate ("price above Rs.2,500"). */
    taxRateNote?: string;
    /** CQ-16: the per-unit MRP kept at the sale. */
    mrp?: number;
  }>;
  subtotal: number;
  /** CQ-16: service charge, delivery fee (between subtotal and tax). */
  charges?: Array<{ label: string; amount: number }>;
  taxBreakdown?: Array<{ name: string; rate: string; amount: number }>;
  /** CQ-16 (Rule 46): the taxable value and each head per GST rate. */
  gstSummary?: Array<{
    rate: string;
    taxableValue: number;
    components: Array<{ name: string; amount: number }>;
  }>;
  discount?: number;
  total: number;
  /** CQ-16 (retail): what the bill saved against the MRPs. */
  youSaved?: number;
  paymentMethod: string;
  amountPaid: number;
  /** CQ-16: each tender when there are several (a split bill). */
  tenders?: Array<{ label: string; amount: number }>;
  /** Currency ISO code, e.g. 'INR'. Defaults to INR. */
  currency?: string;
  /** Optional brand context (logo + accent). Falls back to platform defaults. */
  brand?: BrandContext;
  /**
   * AG-03: an app order under s.9(5): titled a bill, not an invoice (the
   * operator issues the tax invoice), with this line under the totals.
   */
  taxNote?: string;
  /** CQ-26: the points the bill earned and the balance after (email receipt). */
  loyalty?: { pointsEarned: number; pointsBalance: number } | null;
  /**
   * TAX-2: some line prices included their GST. Printed under the totals:
   * the taxable value and the GST inside the prices (CGST Rule 46).
   */
  taxInclusive?: { taxableValue: number; taxIncluded: number };
  /** RX-25: the e-way bill the portal issued for this invoice. */
  ewayBill?: {
    number: string;
    date: string | null;
    validUntil: string | null;
  } | null;
  /**
   * RX-24: the IRP e-invoice of a B2B tax invoice: IRN, acknowledgement and
   * the signed QR (drawn as a QR code; CGST Rule 48(4)).
   */
  einvoice?: {
    irn: string;
    ackNo?: string | null;
    ackDate?: string | null;
    signedQrCode?: string | null;
  } | null;
}

/**
 * Our own GST tax invoice or credit note to a business we bill (Razorpay
 * brief §8.7, BE-INV-08). Every field comes from the stored snapshot, so a
 * re-render is the same document. Amounts are pre-formatted strings
 * (`824.82`): the PDF standard fonts have no ₹ glyph, so the currency is
 * named in the column headers instead.
 */
export interface TaxInvoicePdfData {
  kind: 'invoice' | 'credit_note';
  number: string;
  /** "12 Oct 2026" (IST). */
  issuedOn: string;
  /** The issue instant, used as the PDF creation date (deterministic output). */
  issuedAt: Date;
  seller: {
    legalName: string;
    tradeName: string;
    address: string;
    gstin: string;
    pan: string;
    stateLine: string;
    cin: string | null;
    email: string | null;
    signatory: string | null;
  };
  buyer: {
    legalName: string;
    gstin: string | null;
    addressLines: string[];
    stateLine: string | null;
  };
  /** "29 – Karnataka". */
  placeOfSupply: string;
  /** The original invoice, on a credit note: "OC/26-27/000123 of 12 Oct 2026". */
  against: string | null;
  line: { description: string; sac: string; taxable: string };
  /** CGST/SGST(UTGST) or IGST, with the rate. */
  taxes: Array<{ label: string; amount: string }>;
  taxable: string;
  total: string;
  totalInWords: string;
  currency: string;
  /** "pay_… · UPI". */
  paymentRef: string | null;
  /** E-invoice IRN and acknowledgement, once registered (none in phase A). */
  irn: string | null;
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

/**
 * i18n PR 3: the Helvetica standard fonts have neither Devanagari nor the
 * rupee sign, so a Hindi or Marathi item, business or customer name, and
 * every `₹` amount, came out as Latin-1 garbage (`₹630.00` printed as
 * ` ¹630.00`). Those runs are set in Noto Sans Devanagari (the web app's
 * font, OFL; its Devanagari subset carries ₹), which pdfkit embeds as a
 * subset and shapes with fontkit (conjuncts, reph, the i-matra reordering).
 * Everything else stays Helvetica, and a document with neither is
 * byte-for-byte what it was. The documents' own words stay English
 * (i18n-plan R6: no local-language lines in PDFs at launch).
 */
export const DEVANAGARI_FONT = 'NotoDevanagari';

/**
 * The static 400 and 700 cuts (`@fontsource/noto-sans-devanagari`, its
 * Devanagari subset, which also carries ₹): fontkit subsets a static font
 * to a few KB per document, where the variable font embedded ~60–110 KB.
 */
function devanagariFontFiles(): { regular: string; bold: string } | null {
  try {
    const pkg =
      require.resolve('@fontsource/noto-sans-devanagari/package.json');
    const file = (weight: number) =>
      join(
        dirname(pkg),
        'files',
        `noto-sans-devanagari-devanagari-${weight}-normal.woff`,
      );
    const regular = file(400);
    const bold = file(700);
    return existsSync(regular) && existsSync(bold) ? { regular, bold } : null;
  } catch {
    return null;
  }
}

const DEVANAGARI_FILES = devanagariFontFiles();

const STANDARD_FONT_FILES = new Set<string>([
  ...Object.values(PDF_FONTS).flatMap((f) => Object.values(f)),
  ...(DEVANAGARI_FILES
    ? [DEVANAGARI_FILES.regular, DEVANAGARI_FILES.bold]
    : []),
]);

// Devanagari (with its extended and Vedic blocks) and the rupee sign; a
// space between two such words stays inside the run, so shaping sees the
// phrase. Written as alternations, not one class, because a class of
// combining marks trips `no-misleading-character-class`.
const NOTO_CHAR =
  '(?:[\\u0900-\\u097F]|[\\uA8E0-\\uA8FF]|[\\u1CD0-\\u1CFF]|\\u20B9)';
const DEVANAGARI_RUN = new RegExp(
  `${NOTO_CHAR}+(?:[\\s\\u200C\\u200D]+${NOTO_CHAR}+)*`,
  'g',
);

/**
 * Text for a pdfmake `text`: the string itself when it has nothing for
 * Noto, else inline runs with those parts set in Noto. Without the font
 * file, the string as it was.
 */
export function pdfText(
  value: string,
): string | Array<{ text: string; font?: string }> {
  if (!DEVANAGARI_FILES || !value) return value;
  const runs: Array<{ text: string; font?: string }> = [];
  let at = 0;
  for (const m of value.matchAll(DEVANAGARI_RUN)) {
    if (m.index > at) runs.push({ text: value.slice(at, m.index) });
    runs.push({ text: m[0], font: DEVANAGARI_FONT });
    at = m.index + m[0].length;
  }
  if (runs.length === 0) return value;
  if (at < value.length) runs.push({ text: value.slice(at) });
  return runs;
}

type PdfNode = unknown;

/** Keys whose arrays hold content nodes (bare strings are text there). */
const CONTENT_KEYS = ['content', 'stack', 'columns', 'ul', 'ol'] as const;

function textNode(value: string): PdfNode {
  const runs = pdfText(value);
  return typeof runs === 'string' ? value : { text: runs };
}

/**
 * A document definition with every text that needs Noto split into runs
 * (`pdfText`): `text` values, bare strings in content arrays and table
 * cells, the header and footer. Nothing else is touched (styles, widths and
 * margins are left as they are).
 */
export function withNotoRuns(node: PdfNode): PdfNode {
  if (typeof node === 'string') return textNode(node);
  if (Array.isArray(node)) return node.map(withNotoRuns);
  if (!node || typeof node !== 'object') return node;
  const out: Record<string, unknown> = { ...(node as Record<string, unknown>) };
  if (typeof out.text === 'string') {
    const runs = pdfText(out.text);
    if (typeof runs !== 'string') out.text = runs;
  } else if (Array.isArray(out.text)) {
    out.text = (out.text as unknown[]).flatMap((t) => {
      if (typeof t !== 'string') return [withNotoRuns(t)];
      const runs = pdfText(t);
      return typeof runs === 'string' ? [t] : runs;
    });
  }
  for (const key of CONTENT_KEYS)
    if (Array.isArray(out[key]))
      out[key] = (out[key] as unknown[]).map(withNotoRuns);
  const table = out.table as { body?: unknown } | undefined;
  if (table && Array.isArray(table.body))
    out.table = {
      ...table,
      body: (table.body as unknown[]).map((row) =>
        Array.isArray(row) ? row.map(withNotoRuns) : row,
      ),
    };
  return out;
}

/** The whole definition: content, plus header/footer (nodes or page functions). */
function withNotoDocument(doc: unknown): unknown {
  if (!DEVANAGARI_FILES || !doc || typeof doc !== 'object') return doc;
  const d = { ...(doc as Record<string, unknown>) };
  d.content = withNotoRuns(d.content);
  for (const key of ['header', 'footer'] as const) {
    const part = d[key];
    if (typeof part === 'function') {
      const fn = part as (...args: unknown[]) => unknown;
      d[key] = (...args: unknown[]) => withNotoRuns(fn(...args));
    } else if (part !== undefined) d[key] = withNotoRuns(part);
  }
  return d;
}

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
    pdfmake.setFonts(
      DEVANAGARI_FILES
        ? {
            ...PDF_FONTS,
            [DEVANAGARI_FONT]: {
              normal: DEVANAGARI_FILES.regular,
              bold: DEVANAGARI_FILES.bold,
              italics: DEVANAGARI_FILES.regular,
              bolditalics: DEVANAGARI_FILES.bold,
            },
          }
        : PDF_FONTS,
    );
    pdfmake.setUrlAccessPolicy(() => false);
    // The only "files" a document may name are the standard fonts (pdfkit
    // resolves them to its built-in metrics) and the Devanagari font.
    pdfmake.setLocalAccessPolicy((path) => STANDARD_FONT_FILES.has(path));
    pdfmakeInstance = pdfmake;
  }
  return pdfmakeInstance;
}

type InvoiceItem = InvoicePdfData['items'][number];

/** CQ-16: the line's GST rate (with the slab note, CQ-6A), or ''. */
function invoiceGstText(i: InvoiceItem): string {
  if (i.taxRate === undefined) return '';
  const rate = `${Number(i.taxRate.toFixed(3))}%`;
  return i.taxRateNote ? `${rate}\n(${i.taxRateNote})` : rate;
}

/** CQ-16: the line's name, with its MRP under it when above the price. */
function invoiceNameCell(i: InvoiceItem, fmt: (n: number) => string): unknown {
  if (!i.mrp || i.mrp * i.quantity <= i.amount) {
    return { text: i.name, color: COLORS.ink900 };
  }
  return {
    stack: [
      { text: i.name, color: COLORS.ink900 },
      { text: `MRP ${fmt(i.mrp)}`, style: 'muted' },
    ],
  };
}

/** CQ-16: each tender of a split bill, else the one amount paid. */
function invoiceTenderLines(
  data: InvoicePdfData,
  fmt: (n: number) => string,
): unknown[] {
  const lines = data.tenders?.length
    ? data.tenders.map((t) => `${t.label} ${fmt(t.amount)}`)
    : [`${fmt(data.amountPaid)} paid`];
  return lines.map((text) => ({ text, style: 'muted', alignment: 'right' }));
}

/**
 * CQ-16 (CGST Rule 46): the taxable value and each head per GST rate,
 * under the totals (TAX-2's "prices include GST" block too).
 */
function gstSummaryBlock(
  rows: NonNullable<InvoicePdfData['gstSummary']>,
  fmt: (n: number) => string,
  inclusive: boolean,
): unknown {
  const body: unknown[][] = [];
  for (const g of rows) {
    body.push([
      { text: `Taxable @ ${g.rate}`, style: 'muted' },
      { text: fmt(g.taxableValue), alignment: 'right' },
    ]);
    for (const c of g.components) {
      body.push([
        { text: c.name, style: 'muted', margin: [10, 0, 0, 0] },
        { text: fmt(c.amount), alignment: 'right' },
      ]);
    }
  }
  return {
    columns: [
      { width: '*', text: '' },
      {
        width: 240,
        stack: [
          {
            text: inclusive ? 'PRICES INCLUDE GST' : 'GST SUMMARY',
            style: 'label',
            margin: [0, 12, 0, 4],
          },
          { table: { widths: ['*', 'auto'], body }, layout: 'noBorders' },
        ],
      },
    ],
  };
}

type Fmt = (n: number) => string;

/** The seller block when no brand is given: GSTIN and (CQ-16) FSSAI under the name. */
function invoiceBrand(data: InvoicePdfData): BrandContext {
  const ids = [
    data.gstin ? `GSTIN: ${data.gstin}` : null,
    data.fssai ? `FSSAI Lic. No. ${data.fssai}` : null,
  ].filter(Boolean);
  return {
    ...platformBrand(),
    appName: data.businessName,
    address: data.businessAddress,
    taxId: ids.length ? ids.join('  ·  ') : undefined,
  };
}

/** AG-03 a 9(5) bill; CQ-16 the till's title (TAX INVOICE / BILL OF SUPPLY). */
function invoiceTitle(data: InvoicePdfData): string {
  if (data.taxNote) return 'BILL';
  return data.documentTitle ?? 'INVOICE';
}

/** The lines: (CQ-16, Rule 46) HSN/SAC and GST rate columns when any line has them. */
function invoiceItemTable(data: InvoicePdfData, fmt: Fmt): unknown {
  const hasHsn = data.items.some((i) => i.hsnCode);
  const hasGst = data.items.some((i) => i.taxRate !== undefined);
  const itemBody: any[] = [
    [
      { text: 'DESCRIPTION', style: 'tableHeader' },
      ...(hasHsn ? [{ text: 'HSN/SAC', style: 'tableHeader' }] : []),
      ...(hasGst
        ? [{ text: 'GST', style: 'tableHeader', alignment: 'right' }]
        : []),
      { text: 'QTY', style: 'tableHeader', alignment: 'right' },
      { text: 'RATE', style: 'tableHeader', alignment: 'right' },
      { text: 'AMOUNT', style: 'tableHeader', alignment: 'right' },
    ],
    ...data.items.map((item) => [
      invoiceNameCell(item, fmt),
      ...(hasHsn ? [{ text: item.hsnCode || '', style: 'muted' }] : []),
      ...(hasGst
        ? [{ text: invoiceGstText(item), style: 'muted', alignment: 'right' }]
        : []),
      { text: String(item.quantity), alignment: 'right' },
      { text: fmt(item.rate), alignment: 'right' },
      { text: fmt(item.amount), alignment: 'right', color: COLORS.ink900 },
    ]),
  ];
  return {
    table: {
      headerRows: 1,
      widths: [
        '*',
        ...(hasHsn ? ['auto'] : []),
        ...(hasGst ? ['auto'] : []),
        'auto',
        'auto',
        'auto',
      ],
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
  };
}

/** Subtotal, (CQ-16) charges, each tax head and the discount. */
function invoiceTotalsRows(data: InvoicePdfData, fmt: Fmt): unknown[] {
  return [
    [
      { text: 'Subtotal', style: 'muted', alignment: 'right' },
      { text: fmt(data.subtotal), alignment: 'right' },
    ],
    ...(data.charges || []).map((c) => [
      { text: c.label, style: 'muted', alignment: 'right' },
      { text: fmt(c.amount), alignment: 'right' },
    ]),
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
}

/** Who it is billed to (CQ-16: masked phone, salesperson) and how it was paid. */
function invoiceBillTo(data: InvoicePdfData, fmt: Fmt): unknown {
  return {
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
            ? [{ text: `Ph ${data.customerPhone}`, style: 'muted' }]
            : []),
          ...(data.salesperson
            ? [{ text: `Salesperson: ${data.salesperson}`, style: 'muted' }]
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
          ...invoiceTenderLines(data, fmt),
        ],
        width: 'auto',
      },
    ],
    margin: [0, 0, 0, 16],
  };
}

/** Under the totals: the 9(5) note, (CQ-16) what MRPs saved and the GST by rate. */
function invoiceNotes(data: InvoicePdfData, fmt: Fmt): unknown[] {
  return [
    ...(data.taxNote
      ? [
          {
            text: data.taxNote,
            style: 'muted',
            alignment: 'right',
            margin: [0, 12, 0, 0],
          },
        ]
      : []),
    ...(data.youSaved
      ? [
          {
            text: `You saved ${fmt(data.youSaved)}`,
            bold: true,
            alignment: 'right',
            margin: [0, 8, 0, 0],
          },
        ]
      : []),
    ...(data.gstSummary?.length && !data.taxNote
      ? [gstSummaryBlock(data.gstSummary, fmt, !!data.taxInclusive)]
      : []),
    ...(data.taxInclusive && !data.taxNote && !data.gstSummary?.length
      ? [
          {
            text: `Prices include GST. Taxable value ${fmt(data.taxInclusive.taxableValue)}, GST ${fmt(data.taxInclusive.taxIncluded)}.`,
            style: 'muted',
            alignment: 'right',
            margin: [0, 12, 0, 0],
          },
        ]
      : []),
  ];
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
      return await pdfmake
        .createPdf(withNotoDocument(docDefinition))
        .getBuffer();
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
    const brand: BrandContext = data.brand || invoiceBrand(data);
    const accent = brand.accent;
    const currency = data.currency || 'INR';
    const fmt = (n: number) => this.formatCurrency(n, currency);
    // Right-aligned totals strip
    const totalsRows = invoiceTotalsRows(data, fmt);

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
          rightTitle: invoiceTitle(data),
          rightMeta: [
            [data.taxNote ? 'Bill no.' : 'Invoice no.', data.invoiceNumber],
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
        invoiceBillTo(data, fmt),
        invoiceItemTable(data, fmt),
        {
          columns: [
            { width: '*', text: '' },
            { width: 240, ...totalsTable },
          ],
        },
        ...invoiceNotes(data, fmt),
        ...(data.einvoice ? [this.einvoiceBlock(data.einvoice)] : []),
        ...(data.ewayBill ? [this.ewayBillBlock(data.ewayBill)] : []),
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

  /** RX-25: the e-way bill number, date and validity. */
  private ewayBillBlock(e: NonNullable<InvoicePdfData['ewayBill']>): unknown {
    return {
      stack: [
        { text: 'E-WAY BILL', style: 'label' },
        { text: `EWB No. ${e.number}`, style: 'muted', margin: [0, 4, 0, 0] },
        ...(e.date ? [{ text: `EWB Date ${e.date}`, style: 'muted' }] : []),
        ...(e.validUntil
          ? [{ text: `Valid Until ${e.validUntil}`, style: 'muted' }]
          : []),
      ],
      margin: [0, 12, 0, 0],
    };
  }

  /** RX-24: the signed QR beside the IRN and acknowledgement. */
  private einvoiceBlock(e: NonNullable<InvoicePdfData['einvoice']>): unknown {
    const lines = [
      { text: 'E-INVOICE', style: 'label' },
      { text: `IRN ${e.irn}`, style: 'muted', margin: [0, 4, 0, 0] },
      ...(e.ackNo ? [{ text: `Ack No. ${e.ackNo}`, style: 'muted' }] : []),
      ...(e.ackDate ? [{ text: `Ack Date ${e.ackDate}`, style: 'muted' }] : []),
    ];
    return {
      columns: [
        ...(e.signedQrCode
          ? [{ width: 'auto', qr: e.signedQrCode, fit: 140, eccLevel: 'L' }]
          : []),
        {
          width: '*',
          stack: lines,
          margin: e.signedQrCode ? [12, 0, 0, 0] : [0, 0, 0, 0],
        },
      ],
      margin: [0, 18, 0, 0],
    };
  }

  /**
   * Tax invoice / credit note (CGST Rule 46 and 53): seller and buyer blocks
   * with GSTINs, consecutive number and date, place of supply with the state
   * name, SAC, taxable value, each tax head with its rate, total in figures
   * and words, "reverse charge: No", and the computer-generated statement in
   * place of a signature (D15). Deterministic: no clock, no network.
   */
  async generateTaxInvoice(data: TaxInvoicePdfData): Promise<Buffer> {
    const accent = tokens.accent.default;
    const isCredit = data.kind === 'credit_note';
    const title = isCredit ? 'Credit Note' : 'Tax Invoice';
    const cur = data.currency;

    const party = (
      label: string,
      lines: Array<string | null | undefined>,
      align: 'left' | 'right' = 'left',
    ) => ({
      stack: [
        { text: label, style: 'label', alignment: align },
        ...lines
          .filter((l): l is string => !!l)
          .map((text, i) =>
            i === 0
              ? {
                  text,
                  bold: true,
                  color: COLORS.ink900,
                  margin: [0, 4, 0, 2],
                  alignment: align,
                }
              : { text, style: 'muted', alignment: align },
          ),
      ],
    });

    const metaRows: Array<[string, string]> = [
      [isCredit ? 'Credit note no.' : 'Invoice no.', data.number],
      ['Date', data.issuedOn],
      ['Place of supply', data.placeOfSupply],
      ...(data.against
        ? ([['Against invoice', data.against]] as Array<[string, string]>)
        : []),
      ['Reverse charge', 'No'],
    ];

    const lineTable = {
      table: {
        headerRows: 1,
        widths: ['*', 'auto', 'auto', 'auto'],
        body: [
          [
            { text: 'DESCRIPTION', style: 'tableHeader' },
            { text: 'SAC', style: 'tableHeader' },
            { text: 'QTY', style: 'tableHeader', alignment: 'right' },
            {
              text: `TAXABLE VALUE (${cur})`,
              style: 'tableHeader',
              alignment: 'right',
            },
          ],
          [
            { text: data.line.description, color: COLORS.ink900 },
            { text: data.line.sac },
            { text: '1', alignment: 'right' },
            {
              text: data.line.taxable,
              alignment: 'right',
              color: COLORS.ink900,
            },
          ],
        ],
      },
      layout: {
        hLineWidth: (i: number, node: { table: { body: unknown[] } }) =>
          i === 0 || i === node.table.body.length ? 0 : 1,
        hLineColor: () => COLORS.ink500,
        vLineWidth: () => 0,
        paddingTop: () => 8,
        paddingBottom: () => 8,
        paddingLeft: () => 4,
        paddingRight: () => 4,
      },
      margin: [0, 0, 0, 14],
    };

    const totalsBody: any[] = [
      [
        { text: 'Taxable value', style: 'muted', alignment: 'right' },
        { text: data.taxable, alignment: 'right' },
      ],
      ...data.taxes.map((t) => [
        { text: t.label, style: 'muted', alignment: 'right' },
        { text: t.amount, alignment: 'right' },
      ]),
      [
        {
          text: `${isCredit ? 'Total credit' : 'Total'} (${cur})`,
          alignment: 'right',
          bold: true,
          color: COLORS.ink900,
          fontSize: 12,
        },
        {
          text: data.total,
          alignment: 'right',
          bold: true,
          color: COLORS.ink900,
          fontSize: 12,
        },
      ],
    ];

    const docDefinition: any = {
      ...this.docShell({
        brand: platformBrand(),
        accent,
        footerLine: `${data.seller.legalName} · GSTIN ${data.seller.gstin}`,
      }),
      info: {
        title: `${title} ${data.number}`,
        author: data.seller.legalName,
        creationDate: data.issuedAt,
      },
      content: [
        {
          columns: [
            party('', [
              data.seller.tradeName,
              data.seller.tradeName !== data.seller.legalName
                ? data.seller.legalName
                : null,
              data.seller.address,
              data.seller.stateLine,
              `GSTIN ${data.seller.gstin} · PAN ${data.seller.pan}`,
              data.seller.cin ? `CIN ${data.seller.cin}` : null,
              data.seller.email,
            ]),
            {
              width: 250,
              stack: [
                {
                  text: title.toUpperCase(),
                  fontSize: 11,
                  bold: true,
                  color: accent,
                  characterSpacing: 1,
                  alignment: 'right',
                  margin: [0, 0, 0, 6],
                },
                ...metaRows.map(([label, value]) => ({
                  columns: [
                    {
                      text: label,
                      style: 'muted',
                      alignment: 'right',
                      width: '*',
                    },
                    {
                      text: value,
                      color: COLORS.ink900,
                      bold: true,
                      alignment: 'right',
                      width: 'auto',
                      noWrap: true,
                      margin: [10, 0, 0, 0],
                    },
                  ],
                  margin: [0, 0, 0, 2],
                })),
              ],
            },
          ],
        },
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
        {
          ...party(isCredit ? 'ISSUED TO' : 'BILL TO', [
            data.buyer.legalName,
            ...data.buyer.addressLines,
            data.buyer.stateLine,
            data.buyer.gstin
              ? `GSTIN ${data.buyer.gstin}`
              : 'Unregistered (no GSTIN)',
          ]),
          margin: [0, 0, 0, 18],
        },
        lineTable,
        {
          columns: [
            {
              width: '*',
              stack: [
                { text: 'AMOUNT IN WORDS', style: 'label' },
                {
                  text: data.totalInWords,
                  color: COLORS.ink900,
                  margin: [0, 4, 0, 0],
                },
                ...(data.paymentRef
                  ? [
                      {
                        text: 'PAYMENT',
                        style: 'label',
                        margin: [0, 12, 0, 0],
                      },
                      {
                        text: data.paymentRef,
                        style: 'muted',
                        margin: [0, 4, 0, 0],
                      },
                    ]
                  : []),
              ],
            },
            {
              width: 230,
              table: { widths: ['*', 'auto'], body: totalsBody },
              layout: {
                hLineWidth: (i: number) =>
                  i === totalsBody.length - 1 ? 1.2 : 0,
                hLineColor: () => accent,
                vLineWidth: () => 0,
                paddingLeft: () => 6,
                paddingRight: () => 0,
                paddingTop: () => 4,
                paddingBottom: () => 4,
              },
            },
          ],
          columnGap: 24,
        },
        ...(data.irn
          ? [
              {
                text: `IRN ${data.irn}`,
                style: 'muted',
                margin: [0, 18, 0, 0],
              },
            ]
          : []),
        {
          stack: [
            {
              text: `For ${data.seller.legalName}`,
              color: COLORS.ink900,
              bold: true,
              alignment: 'right',
            },
            ...(data.seller.signatory
              ? [
                  {
                    text: `${data.seller.signatory}, authorised signatory`,
                    style: 'muted',
                    alignment: 'right',
                  },
                ]
              : []),
            {
              text: 'This is a computer-generated document and does not require a signature.',
              style: 'muted',
              alignment: 'right',
              margin: [0, 6, 0, 0],
            },
          ],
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
