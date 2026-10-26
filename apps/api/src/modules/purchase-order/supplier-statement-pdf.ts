import type { SupplierStatementDto } from './dto';
import {
  printedDate,
  stateLine,
  type PurchaseOrderPdfParty,
} from './purchase-order-pdf';

/**
 * A supplier statement as a PDF (RX-07): a pdfmake document definition
 * rendered by `PdfService.render`. Pure: every value comes from the
 * statement view (the server's running balance) and the two parties'
 * business data. Ledger-style: brought forward, then bills (credit), debit
 * notes and payments (debit) with the running payable, and the closing
 * balance. Never the supplier's bank details, and nothing about the
 * business's customers. Amounts are pre-formatted strings; the currency is
 * named in the column headers (the standard PDF fonts have no ₹ glyph).
 */

export interface SupplierStatementPdfInput {
  statement: SupplierStatementDto;
  business: PurchaseOrderPdfParty;
  supplier: PurchaseOrderPdfParty;
  /** A rendering instant (deterministic `info.creationDate`). */
  renderedAt: Date;
  /** Business date the statement was made on. */
  asOf: string;
}

const INK900 = '#111111';
const INK500 = '#6b6b6b';
const RULE = '#d4d4d4';

const KIND_LABELS: Record<
  SupplierStatementDto['rows'][number]['kind'],
  string
> = {
  opening: 'Opening balance',
  bill: 'Bill',
  debit_note: 'Debit note',
  payment: 'Payment',
};

/** `1234.50` → `1,234.50` (en-IN grouping); a negative balance is `Dr`. */
export function statementMoney(v: string): string {
  const neg = v.startsWith('-');
  const [int, frac = '00'] = (neg ? v.slice(1) : v).split('.');
  const last3 = int.slice(-3);
  const rest = int.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${rest ? `${rest},` : ''}${last3}.${frac.padEnd(2, '0').slice(0, 2)}`;
}

/** A balance as owed to the supplier (Cr) or by them (Dr). */
export function balanceLabel(v: string): string {
  if (Number(v) === 0) return '0.00';
  return v.startsWith('-')
    ? `${statementMoney(v.slice(1))} Dr`
    : `${statementMoney(v)} Cr`;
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

export function supplierStatementPdfDoc(input: SupplierStatementPdfInput) {
  const { statement: st, business, supplier } = input;
  const currency = st.currency;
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
      cell(balanceLabel(st.broughtForward), true),
    ],
    ...st.rows.map((r) => [
      cell(printedDate(r.date)),
      { text: KIND_LABELS[r.kind], color: INK900 },
      cell(r.reference),
      cell(amt(r.debit), true),
      cell(amt(r.credit), true),
      cell(balanceLabel(r.balance), true),
    ]),
    [
      cell(''),
      { text: 'Total', bold: true, color: INK900 },
      cell(''),
      { text: statementMoney(st.totalDebit), alignment: 'right', bold: true },
      { text: statementMoney(st.totalCredit), alignment: 'right', bold: true },
      {
        text: balanceLabel(st.closing),
        alignment: 'right',
        bold: true,
        color: INK900,
      },
    ],
  ];

  return {
    info: {
      title: `Statement ${supplier.name} ${period}`,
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
            text: 'SUPPLIER STATEMENT',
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
          party('FROM (BUYER)', business),
          party('SUPPLIER', supplier),
          {
            stack: (
              [
                ['Period', period],
                ['As of', printedDate(input.asOf)],
                ['Balance', balanceLabel(st.closing)],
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
          widths: [58, 70, '*', 70, 70, 82],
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
        text: 'Cr = we owe you; Dr = you owe us. Please tell us of any difference within 15 days.',
        fontSize: 8,
        color: INK500,
        margin: [0, 18, 0, 0],
      },
    ],
  };
}
