import type { PurchaseReturnDto } from './dto';
import {
  printedDate,
  stateLine,
  type PurchaseOrderPdfParty,
} from './purchase-order-pdf';

/**
 * A purchase return's debit note as a PDF (RX-06): a pdfmake document
 * definition rendered by `PdfService.render`. Pure: every value comes from
 * the return view (the server's amounts, heads and ITC reversal) and the two
 * parties' business data. The business issues it to the supplier, quoting
 * the supplier's invoice it reduces. Never the supplier's bank details or
 * anything about the business's customers. Amounts are pre-formatted
 * strings; the currency is named in the column headers (the standard PDF
 * fonts have no ₹ glyph).
 */

export interface DebitNotePdfInput {
  doc: PurchaseReturnDto;
  issuer: PurchaseOrderPdfParty;
  supplier: PurchaseOrderPdfParty;
  currency: string;
  /** A rendering instant (deterministic `info.creationDate`). */
  renderedAt: Date;
}

const INK900 = '#111111';
const INK500 = '#6b6b6b';
const RULE = '#d4d4d4';

const REASON_LABELS: Record<string, string> = {
  damaged: 'Damaged',
  defective: 'Defective',
  wrong_item: 'Wrong item',
  excess: 'Excess supplied',
  quality: 'Quality',
  expired: 'Expired',
  other: 'Other',
};

const trimQty = (q: string) => q.replace(/\.?0+$/, '') || '0';
const add = (...v: string[]) =>
  v.reduce((s, x) => s + Math.round(Number(x) * 100), 0) / 100;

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

export function debitNotePdfDoc(input: DebitNotePdfInput) {
  const { doc, issuer, supplier, currency } = input;
  const gst = doc.supplyType !== null;
  const inter = doc.supplyType === 'inter';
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

  const header = [
    head('#'),
    head('ITEM'),
    head('HSN'),
    head('QTY', true),
    head(`RATE (${currency})`, true),
    head(`TAXABLE (${currency})`, true),
    ...(gst ? [head('GST %', true), head(`GST (${currency})`, true)] : []),
  ];
  const body = doc.lines.map((l, i) => [
    cell(String(i + 1)),
    {
      stack: [
        { text: l.description, color: INK900 },
        ...(l.source === 'damaged'
          ? [{ text: 'Damaged on receipt', fontSize: 8, color: INK500 }]
          : []),
      ],
    },
    cell(l.hsnCode ?? '—'),
    cell(`${trimQty(l.qty)}${l.unit ? ` ${l.unit}` : ''}`, true),
    cell(l.unitPrice.replace(/(\.\d\d)00$/, '$1'), true),
    cell(l.taxableValue, true),
    ...(gst
      ? [
          cell(trimQty(l.gstRate), true),
          cell(add(l.cgstAmount, l.sgstAmount, l.igstAmount).toFixed(2), true),
        ]
      : []),
  ]);

  const totals: Array<[string, string]> = [
    [`Taxable value (${currency})`, doc.taxableAmount],
    ...(gst
      ? inter
        ? ([[`IGST (${currency})`, doc.igstAmount]] as Array<[string, string]>)
        : ([
            [`CGST (${currency})`, doc.cgstAmount],
            [`SGST (${currency})`, doc.sgstAmount],
          ] as Array<[string, string]>)
      : []),
    [`Total (${currency})`, doc.totalAmount],
  ];

  const meta: Array<[string, string]> = [
    ['Debit note', doc.debitNoteNumber],
    ['Date', printedDate(doc.debitNoteDate)],
    ...(doc.againstInvoiceNo
      ? ([
          ['Against invoice', doc.againstInvoiceNo],
          ['Invoice date', printedDate(doc.againstInvoiceDate)],
        ] as Array<[string, string]>)
      : []),
    ['Reason', REASON_LABELS[doc.reasonCode] ?? doc.reasonCode],
    ...(gst
      ? ([
          ['Place of supply', stateLine(doc.placeOfSupply) ?? '—'],
          ['Tax', inter ? 'IGST (inter-state)' : 'CGST + SGST (intra-state)'],
        ] as Array<[string, string]>)
      : []),
  ];

  const itc = add(
    doc.itcReversalCgst,
    doc.itcReversalSgst,
    doc.itcReversalIgst,
  );

  return {
    info: {
      title: `Debit note ${doc.debitNoteNumber}`,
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
          { text: issuer.name, fontSize: 14, bold: true, color: INK900 },
          {
            text: 'DEBIT NOTE',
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
          party('FROM (BUYER)', issuer),
          party('TO (SUPPLIER)', supplier),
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
      },
      {
        table: {
          headerRows: 1,
          widths: gst
            ? [14, '*', 40, 50, 55, 60, 30, 50]
            : [14, '*', 50, 60, 70, 80],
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
        margin: [0, 12, 0, 0],
        columns: [
          { width: '*', text: '' },
          {
            width: 220,
            stack: totals.map(([k, v], i) => ({
              columns: [
                { text: k, color: INK500 },
                {
                  text: v,
                  alignment: 'right',
                  color: INK900,
                  bold: i === totals.length - 1,
                },
              ],
              margin: [0, 0, 0, 3],
            })),
          },
        ],
      },
      ...(doc.note
        ? [
            {
              text: 'NOTES',
              fontSize: 8,
              color: INK500,
              margin: [0, 18, 0, 2],
            },
            { text: doc.note },
          ]
        : []),
      ...(itc > 0
        ? [
            {
              text: `Input tax credit reversed: ${currency} ${itc.toFixed(2)}.`,
              fontSize: 8,
              color: INK500,
              margin: [0, 18, 0, 0],
            },
          ]
        : []),
      {
        text: doc.againstInvoiceNo
          ? 'Please issue a credit note for this amount against your invoice.'
          : 'Goods returned without a tax invoice; no GST is charged on this note.',
        fontSize: 8,
        color: INK500,
        margin: [0, 18, 0, 0],
      },
    ],
  };
}
