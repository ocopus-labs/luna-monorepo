import {
  printedDate,
  stateLine,
  statementMoney,
  type PurchaseOrderPdfParty,
} from 'src/modules/purchase-order';
import type { EstimateLineDto, EstimateTotalsDto } from './dto/estimate.dto';

/**
 * RX-70: an estimate as a PDF (pdfmake, rendered by `PdfService.render`).
 * Pure: every figure is the server's stored pricing. Says plainly that it
 * is an estimate and not a tax invoice; GST is shown as estimated. The
 * customer appears by name only, never their phone, email or address.
 * Amounts are pre-formatted; the currency is named in the column headers
 * (the standard PDF fonts have no ₹ glyph). Printed English (decision D1).
 */
export interface EstimatePdfInput {
  number: string;
  issuedOn: string;
  validUntil: string;
  status: string;
  currency: string;
  customerName: string | null;
  business: PurchaseOrderPdfParty;
  lines: EstimateLineDto[];
  totals: EstimateTotalsDto;
  notes: string | null;
  renderedAt: Date;
}

/** Words printed on the PDF. */
type PdfText = string;

const INK900 = '#111111';
const INK500 = '#6b6b6b';
const RULE = '#d4d4d4';

function partyBlock(label: PdfText, p: PurchaseOrderPdfParty) {
  const extra = [
    ...p.addressLines,
    p.gstin ? `GSTIN ${p.gstin}` : null,
    stateLine(p.stateCode) ? `State ${stateLine(p.stateCode)}` : null,
  ].filter((l): l is string => !!l);
  return {
    stack: [
      { text: label, fontSize: 8, color: INK500, characterSpacing: 0.6 },
      { text: p.name, bold: true, color: INK900, margin: [0, 4, 0, 2] },
      ...extra.map((text) => ({ text, fontSize: 9, color: INK500 })),
    ],
  };
}

const head = (text: PdfText, right = false) => ({
  text,
  fontSize: 8,
  bold: true,
  color: INK500,
  ...(right && { alignment: 'right' }),
});

const right = (text: PdfText, bold = false) => ({
  text,
  alignment: 'right',
  ...(bold && { bold: true, color: INK900 }),
});

function lineRows(lines: readonly EstimateLineDto[]) {
  return lines.map((l, i) => [
    { text: String(i + 1), color: INK500 },
    {
      stack: [
        { text: l.name, color: INK900 },
        ...(l.taxCode
          ? [{ text: `HSN ${l.taxCode}`, fontSize: 8, color: INK500 }]
          : []),
        ...(l.promotionName
          ? [{ text: l.promotionName, fontSize: 8, color: INK500 }]
          : []),
      ],
    },
    right(String(l.quantity)),
    right(statementMoney(l.unitPrice)),
    right(Number(l.discountAmount) > 0 ? statementMoney(l.discountAmount) : ''),
    right(`${l.taxRate}%`),
    right(
      statementMoney((Number(l.amount) - Number(l.discountAmount)).toFixed(2)),
    ),
  ]);
}

function totalRows(t: EstimateTotalsDto, currency: string) {
  const rows: Array<[string, string, boolean]> = [
    ['Items', statementMoney(t.gross), false],
  ];
  if (Number(t.lineDiscounts) > 0) {
    rows.push(['Line discounts', `-${statementMoney(t.lineDiscounts)}`, false]);
  }
  if (Number(t.billDiscount) > 0) {
    rows.push(['Discount', `-${statementMoney(t.billDiscount)}`, false]);
  }
  for (const [head, v] of Object.entries(t.taxHeads)) {
    rows.push([
      `${head} (estimated)${t.pricesIncludeTax ? ', included' : ''}`,
      statementMoney(v),
      false,
    ]);
  }
  if (Object.keys(t.taxHeads).length === 0 && Number(t.tax) > 0) {
    rows.push([
      `Tax (estimated)${t.pricesIncludeTax ? ', included' : ''}`,
      statementMoney(t.tax),
      false,
    ]);
  }
  rows.push([`Total (${currency})`, statementMoney(t.total), true]);
  return rows.map(([k, v, bold]) => ({
    columns: [
      {
        text: k,
        width: '*',
        alignment: 'right',
        color: bold ? INK900 : INK500,
        bold,
      },
      { text: v, width: 90, alignment: 'right', color: INK900, bold },
    ],
    margin: [0, 0, 0, 3],
  }));
}

/** The business name and the word ESTIMATE, over a rule. */
function titleBlock(businessName: PdfText) {
  return [
    {
      columns: [
        { text: businessName, fontSize: 14, bold: true, color: INK900 },
        {
          text: 'ESTIMATE',
          alignment: 'right',
          fontSize: 10,
          bold: true,
          characterSpacing: 1,
          color: INK900,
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
          lineWidth: 1,
          lineColor: RULE,
        },
      ],
      margin: [0, 6, 0, 14],
    },
  ];
}

/** From, for (the name only), and the number and dates. */
function partiesBlock(input: EstimatePdfInput) {
  const customer: PurchaseOrderPdfParty = {
    name: input.customerName ?? 'Walk-in customer',
    addressLines: [],
    gstin: null,
    stateCode: null,
  };
  const meta: Array<[string, string]> = [
    ['Estimate', input.number],
    ['Date', printedDate(input.issuedOn)],
    ['Valid until', printedDate(input.validUntil)],
  ];
  return {
    columns: [
      partyBlock('FROM', input.business),
      partyBlock('FOR', customer),
      {
        stack: meta.map(([k, v]) => ({
          columns: [
            { text: k, color: INK500, width: '*', alignment: 'right' },
            {
              text: v,
              color: INK900,
              bold: true,
              width: 'auto',
              margin: [8, 0, 0, 0],
            },
          ],
          margin: [0, 0, 0, 2],
        })),
      },
    ],
    columnGap: 16,
    margin: [0, 0, 0, 18],
  };
}

/** The lines table, the currency named in the money headers. */
function linesTable(lines: readonly EstimateLineDto[], currency: PdfText) {
  return {
    table: {
      headerRows: 1,
      dontBreakRows: true,
      widths: [18, '*', 34, 70, 60, 36, 80],
      body: [
        [
          head('#'),
          head('ITEM'),
          head('QTY', true),
          head(`RATE (${currency})`, true),
          head(`DISC. (${currency})`, true),
          head('GST', true),
          head(`AMOUNT (${currency})`, true),
        ],
        ...lineRows(lines),
      ],
    },
    layout: {
      hLineWidth: (i: number) => (i === 0 ? 0 : 0.6),
      hLineColor: () => RULE,
      vLineWidth: () => 0,
      paddingTop: () => 5,
      paddingBottom: () => 5,
    },
  };
}

/** The notes (if any) and the "not a tax invoice" line. */
function closingBlock(notes: PdfText | null) {
  return [
    ...(notes
      ? [{ text: notes, fontSize: 9, color: INK900, margin: [0, 18, 0, 0] }]
      : []),
    {
      text: 'This is an estimate, not a tax invoice. Prices and taxes are as on the estimate date and may change; the bill is made at the time of sale.',
      fontSize: 8,
      color: INK500,
      margin: [0, 18, 0, 0],
    },
  ];
}

export function estimatePdfDoc(input: EstimatePdfInput) {
  return {
    info: {
      title: `Estimate ${input.number}`,
      creationDate: input.renderedAt,
    },
    pageSize: 'A4',
    pageMargins: [40, 50, 40, 50],
    defaultStyle: {
      font: 'Helvetica',
      fontSize: 9.5,
      color: '#333333',
      lineHeight: 1.3,
    },
    content: [
      ...titleBlock(input.business.name),
      partiesBlock(input),
      linesTable(input.lines, input.currency),
      { stack: totalRows(input.totals, input.currency), margin: [0, 12, 0, 0] },
      ...closingBlock(input.notes),
    ],
  };
}
