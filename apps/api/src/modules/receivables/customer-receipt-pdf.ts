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
 * or address. A voided receipt prints with a VOID banner and its reason, so
 * a copy handed over before the void can't pass as a live one. Amounts are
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
  const voided = r.status === 'voided';
  const customer: PurchaseOrderPdfParty = {
    name: r.customerName,
    addressLines: [],
    gstin: input.customerGstin,
    stateCode: input.customerGstin ? input.customerGstin.slice(0, 2) : null,
  };
  const head = (text: string, right = false) => ({
    text,
    fontSize: 8,
    bold: true,
    color: INK500,
    ...(right && { alignment: 'right' }),
  });
  const facts: Array<[string, string]> = [
    ['Receipt no.', r.receiptNumber],
    ['Date', printedDate(r.receivedOn)],
    ['Paid by', input.methodLabel],
    ...(r.reference
      ? ([['Reference', r.reference]] as Array<[string, string]>)
      : []),
    [`Amount (${r.currency})`, statementMoney(r.amount)],
  ];
  const allocationRows = r.allocations.map((a) => [
    { text: a.label, color: INK900 },
    { text: statementMoney(a.amount), alignment: 'right' },
  ]);
  const unallocated = Number(r.unallocatedAmount) > 0;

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
      {
        columns: [
          { text: business.name, fontSize: 13, bold: true, color: INK900 },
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
      ...(voided
        ? [
            {
              text: `VOID${r.voidReason ? ` · ${r.voidReason}` : ''}`,
              bold: true,
              color: VOID_INK,
              margin: [0, 0, 0, 12],
            },
          ]
        : []),
      {
        columns: [party('FROM', business), party('RECEIVED FROM', customer)],
        columnGap: 16,
        margin: [0, 0, 0, 14],
      },
      {
        stack: facts.map(([k, v]) => ({
          columns: [
            { text: k, color: INK500, width: 110 },
            { text: v, color: INK900, bold: true, width: '*' },
          ],
          margin: [0, 0, 0, 3],
        })),
        margin: [0, 0, 0, 14],
      },
      ...(allocationRows.length
        ? [
            {
              table: {
                headerRows: 1,
                dontBreakRows: true,
                widths: ['*', 90],
                body: [
                  [head('APPLIED TO'), head(`AMOUNT (${r.currency})`, true)],
                  ...allocationRows,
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
          ]
        : []),
      ...(unallocated
        ? [
            {
              text: `Kept as an advance on account: ${statementMoney(r.unallocatedAmount)} ${r.currency}`,
              color: INK500,
              margin: [0, 10, 0, 0],
            },
          ]
        : []),
      {
        text: 'Thank you. This receipt confirms money received against your account.',
        fontSize: 8,
        color: INK500,
        margin: [0, 18, 0, 0],
      },
    ],
  };
}
