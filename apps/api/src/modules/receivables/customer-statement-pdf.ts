import {
  printedDate,
  stateLine,
  statementMoney,
  type PurchaseOrderPdfParty,
} from 'src/modules/purchase-order';
import type { ReceivableStatementDto } from './dto/receivables.dto';

/**
 * A customer's statement on account as a PDF (QA ACC-5; the twin of the
 * supplier statement, RX-07): a pdfmake document definition rendered by
 * `PdfService.render`. Pure: every value comes from the statement view (the
 * server's running balance) and the two parties' names and GSTINs. Ledger
 * style: brought forward, then invoices put on account (debit), credit notes
 * and payments received (credit) with the running receivable, and the
 * closing balance. The customer appears by name and, for a registered
 * buyer, GSTIN only: never their phone, email or address. Amounts are
 * pre-formatted strings; the currency is named in the column headers (the
 * standard PDF fonts have no ₹ glyph). Printed English (decision D1).
 */

export interface CustomerStatementPdfInput {
  statement: ReceivableStatementDto;
  business: PurchaseOrderPdfParty;
  /** A rendering instant (deterministic `info.creationDate`). */
  renderedAt: Date;
  /** Business date the statement was made on. */
  asOf: string;
}

const INK900 = '#111111';
const INK500 = '#6b6b6b';
const RULE = '#d4d4d4';

const KIND_LABELS: Record<
  ReceivableStatementDto['rows'][number]['kind'],
  string
> = {
  opening: 'Opening balance',
  invoice: 'Invoice on account',
  credit_note: 'Credit note',
  receipt: 'Payment received',
};

/** A balance as owed by the customer (Dr) or paid in advance (Cr). */
export function receivableBalanceLabel(v: string): string {
  if (Number(v) === 0) return '0.00';
  return v.startsWith('-')
    ? `${statementMoney(v.slice(1))} Cr`
    : `${statementMoney(v)} Dr`;
}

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

export function customerStatementPdfDoc(input: CustomerStatementPdfInput) {
  const { statement: st, business } = input;
  const currency = st.currency;
  const customer: PurchaseOrderPdfParty = {
    name: st.customer.name,
    addressLines: [],
    gstin: st.customer.gstin,
    stateCode: st.customer.gstin ? st.customer.gstin.slice(0, 2) : null,
  };
  const head = (text: string, right = false) => ({
    text,
    fontSize: 8,
    bold: true,
    color: INK500,
    ...(right && { alignment: 'right' }),
  });
  const cell = (text: string, right = false) => ({
    text,
    ...(right && { alignment: 'right' }),
  });
  const amt = (v: string) => (Number(v) === 0 ? '' : statementMoney(v));
  const period = st.from
    ? `${printedDate(st.from)} to ${printedDate(st.to)}`
    : `Up to ${printedDate(st.to)}`;

  const header = [
    head('DATE'),
    head('PARTICULARS'),
    head('REFERENCE'),
    head(`DEBIT (${currency})`, true),
    head(`CREDIT (${currency})`, true),
    head(`BALANCE (${currency})`, true),
  ];
  const body = [
    [
      cell(st.from ? printedDate(st.from) : ''),
      { text: 'Brought forward', color: INK500 },
      cell(''),
      cell(''),
      cell(''),
      cell(receivableBalanceLabel(st.broughtForward), true),
    ],
    ...st.rows.map((r) => [
      cell(printedDate(r.date)),
      { text: KIND_LABELS[r.kind], color: INK900 },
      cell(r.reference),
      cell(amt(r.debit), true),
      cell(amt(r.credit), true),
      cell(receivableBalanceLabel(r.balance), true),
    ]),
    [
      cell(''),
      { text: 'Total', bold: true, color: INK900 },
      cell(''),
      { text: statementMoney(st.totalDebit), alignment: 'right', bold: true },
      { text: statementMoney(st.totalCredit), alignment: 'right', bold: true },
      {
        text: receivableBalanceLabel(st.closing),
        alignment: 'right',
        bold: true,
        color: INK900,
      },
    ],
  ];

  return {
    info: {
      title: `Statement ${customer.name} ${period}`,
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
      {
        columns: [
          { text: business.name, fontSize: 14, bold: true, color: INK900 },
          {
            text: 'STATEMENT OF ACCOUNT',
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
      {
        columns: [
          party('FROM', business),
          party('CUSTOMER', customer),
          {
            stack: (
              [
                ['Period', period],
                ['As of', printedDate(input.asOf)],
                ['Balance', receivableBalanceLabel(st.closing)],
              ] as Array<[string, string]>
            ).map(([k, v]) => ({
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
      },
      {
        table: {
          headerRows: 1,
          dontBreakRows: true,
          widths: [58, 80, '*', 70, 70, 82],
          body: [header, ...body],
        },
        layout: {
          hLineWidth: (i: number) => (i === 0 ? 0 : 0.6),
          hLineColor: () => RULE,
          vLineWidth: () => 0,
          paddingTop: () => 5,
          paddingBottom: () => 5,
        },
      },
      {
        text: 'Dr = you owe us; Cr = paid in advance. Please tell us of any difference within 15 days.',
        fontSize: 8,
        color: INK500,
        margin: [0, 18, 0, 0],
      },
    ],
  };
}
