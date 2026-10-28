import {
  printedDate,
  stateLine,
  statementMoney,
  type PurchaseOrderPdfParty,
} from 'src/modules/purchase-order';
import type { CustomerReceiptDto } from './dto/receivables.dto';

/**
 * One customer receipt as a PDF (RX-31b): a pdfmake document definition
 * rendered by `PdfService.render`, beside the customer statement. Pure:
 * every value comes from the receipt view (the server's amounts and
 * allocations) and the two parties' names and GSTINs. The customer appears
 * by name and, for a registered buyer, GSTIN only: never their phone, email
 * or address. A voided receipt prints with a VOID banner (never the reason,
 * an internal note), so a copy handed over before the void can't pass as a
 * live one. Amounts are
 * pre-formatted strings; the currency is named in the headers (the standard
 * PDF fonts have no ₹ glyph). Printed English (decision D1).
 */

export interface CustomerReceiptPdfInput {
  receipt: CustomerReceiptDto;
  /** A registered buyer's GSTIN (decrypted for this PDF only), else null. */
  customerGstin: string | null;
  methodLabel: string;
  business: PurchaseOrderPdfParty;
  /** A rendering instant (deterministic `info.creationDate`). */
  renderedAt: Date;
}

const INK900 = '#111111';
const INK500 = '#6b6b6b';
const RULE = '#d4d4d4';
const VOID_INK = '#b42318';

function party(label: string, p: PurchaseOrderPdfParty) {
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

export function customerReceiptPdfDoc(input: CustomerReceiptPdfInput) {
  const { receipt: r, business } = input;
  return {
    info: {
      title: `Receipt ${r.receiptNumber}`,
      creationDate: input.renderedAt,
    },
    pageSize: 'A5',
    pageMargins: [36, 40, 36, 40],
    defaultStyle: {
      font: 'Helvetica',
      fontSize: 9.5,
      color: '#333333',
      lineHeight: 1.3,
    },
    content: [
      ...titleBlock(business.name),
      ...voidBanner(r),
      {
        columns: [
          party('FROM', business),
          party('RECEIVED FROM', customerParty(input)),
        ],
        columnGap: 16,
        margin: [0, 0, 0, 14],
      },
      factsBlock(input),
      ...allocationsTable(r),
      ...advanceNote(r),
      {
        text: 'Thank you. This receipt confirms money received against your account.',
        fontSize: 8,
        color: INK500,
        margin: [0, 18, 0, 0],
      },
    ],
  };
}

/** The customer by name and, for a registered buyer, GSTIN only. */
function customerParty(input: CustomerReceiptPdfInput): PurchaseOrderPdfParty {
  const gstin = input.customerGstin;
  return {
    name: input.receipt.customerName,
    addressLines: [],
    gstin,
    stateCode: gstin ? gstin.slice(0, 2) : null,
  };
}

/** The business name, the document title and a rule under them. */
function titleBlock(businessName: string) {
  return [
    {
      columns: [
        { text: businessName, fontSize: 13, bold: true, color: INK900 },
        {
          text: 'PAYMENT RECEIPT',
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
          x2: 348,
          y2: 6,
          lineWidth: 1,
          lineColor: RULE,
        },
      ],
      margin: [0, 6, 0, 12],
    },
  ];
}

/** A voided receipt's VOID banner (never the reason). */
function voidBanner(r: CustomerReceiptDto) {
  if (r.status !== 'voided') return [];
  return [{ text: 'VOID', bold: true, color: VOID_INK, margin: [0, 0, 0, 12] }];
}

/** Number, date, method, reference (when there is one) and amount. */
function factsBlock(input: CustomerReceiptPdfInput) {
  const r = input.receipt;
  const facts: Array<[string, string]> = [
    ['Receipt no.', r.receiptNumber],
    ['Date', printedDate(r.receivedOn)],
    ['Paid by', input.methodLabel],
    ...(r.reference
      ? ([['Reference', r.reference]] as Array<[string, string]>)
      : []),
    [`Amount (${r.currency})`, statementMoney(r.amount)],
  ];
  return {
    stack: facts.map(([k, v]) => ({
      columns: [
        { text: k, color: INK500, width: 110 },
        { text: v, color: INK900, bold: true, width: '*' },
      ],
      margin: [0, 0, 0, 3],
    })),
    margin: [0, 0, 0, 14],
  };
}

const tableHead = (text: string, right = false) => ({
  text,
  fontSize: 8,
  bold: true,
  color: INK500,
  ...(right && { alignment: 'right' }),
});

/** What the receipt paid, one row per bill (none without allocations). */
function allocationsTable(r: CustomerReceiptDto) {
  if (!r.allocations.length) return [];
  const rows = r.allocations.map((a) => [
    { text: a.label, color: INK900 },
    { text: statementMoney(a.amount), alignment: 'right' },
  ]);
  return [
    {
      table: {
        headerRows: 1,
        dontBreakRows: true,
        widths: ['*', 90],
        body: [
          [tableHead('APPLIED TO'), tableHead(`AMOUNT (${r.currency})`, true)],
          ...rows,
        ],
      },
      layout: {
        hLineWidth: (i: number) => (i === 0 ? 0 : 0.6),
        hLineColor: () => RULE,
        vLineWidth: () => 0,
        paddingTop: () => 4,
        paddingBottom: () => 4,
      },
    },
  ];
}

/** What wasn't applied stays on account as an advance. */
function advanceNote(r: CustomerReceiptDto) {
  if (!(Number(r.unallocatedAmount) > 0)) return [];
  return [
    {
      text: `Kept as an advance on account: ${statementMoney(r.unallocatedAmount)} ${r.currency}`,
      color: INK500,
      margin: [0, 10, 0, 0],
    },
  ];
}
