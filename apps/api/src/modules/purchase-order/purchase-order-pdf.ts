import { findIndianState } from '@ocopus/domain';
import type { PurchaseOrderDto } from './dto';
import { poTaxedAsUnregistered } from './purchase-tax';

/**
 * The purchase order as a PDF (RX-03): a pdfmake document definition,
 * rendered by `PdfService.render`. Pure: every value comes from the PO view
 * (the server's totals and GST heads) and the two parties' business data.
 *
 * What it never carries: the supplier's bank details (retail-erp-plan §5
 * PII: they are sealed and only shown on demand to MANAGER+ / ACCOUNTANT),
 * the receipts, or anything about the business's customers. Amounts are
 * pre-formatted `824.82` strings: the PDF standard fonts have no ₹ glyph,
 * so the currency is named in the column headers instead.
 */

export interface PurchaseOrderPdfParty {
  name: string;
  /** Lines under the name: address, city and PIN code. */
  addressLines: string[];
  gstin: string | null;
  stateCode: string | null;
  phone?: string | null;
  email?: string | null;
}

export interface PurchaseOrderPdfInput {
  po: PurchaseOrderDto;
  buyer: PurchaseOrderPdfParty;
  supplier: PurchaseOrderPdfParty | null;
  currency: string;
  /** A rendering instant (deterministic `info.creationDate`). */
  renderedAt: Date;
}

const INK900 = '#111111';
const INK500 = '#6b6b6b';
const RULE = '#d4d4d4';

export function stateLine(code: string | null | undefined): string | null {
  if (!code) return null;
  const s = findIndianState(code);
  return s ? `${code} – ${s.name}` : code;
}

/** "12 Oct 2026" from a `YYYY-MM-DD` business date (no time zone shift). */
export function printedDate(key: string | null): string {
  if (!key) return '—';
  const [y, m, d] = key.split('-').map(Number);
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  return `${d} ${months[(m ?? 1) - 1]} ${y}`;
}

const STATUS_TITLES: Record<string, string> = {
  draft: 'PURCHASE ORDER (DRAFT)',
  pending_approval: 'PURCHASE ORDER (AWAITING APPROVAL)',
  cancelled: 'PURCHASE ORDER (CANCELLED)',
};

const trimQty = (q: string) => q.replace(/\.?0+$/, '') || '0';

function party(label: string, p: PurchaseOrderPdfParty | null) {
  if (!p)
    return {
      stack: [{ text: label, fontSize: 8, color: INK500 }, { text: '—' }],
    };
  const extra = [
    ...p.addressLines,
    p.gstin ? `GSTIN ${p.gstin}` : null,
    stateLine(p.stateCode) ? `State ${stateLine(p.stateCode)}` : null,
    p.phone ? `Phone ${p.phone}` : null,
    p.email ?? null,
  ].filter((l): l is string => !!l);
  return {
    stack: [
      { text: label, fontSize: 8, color: INK500, characterSpacing: 0.6 },
      { text: p.name, bold: true, color: INK900, margin: [0, 4, 0, 2] },
      ...extra.map((text) => ({ text, fontSize: 9, color: INK500 })),
    ],
  };
}

export function purchaseOrderPdfDoc(input: PurchaseOrderPdfInput) {
  const { po, buyer, supplier, currency } = input;
  const inter = po.supplyType === 'inter';
  // A supplier without a valid GSTIN can't charge GST (QA INV-2): no GST
  // columns, and the meta says why. Read from what the order stored (lines
  // rated but no heads: only `purchaseHeadsSupply` leaves that), not the
  // supplier as it is today, so a GSTIN changed after sending can't make a
  // re-shared PDF contradict its own total.
  const unregistered = poTaxedAsUnregistered(po);
  const gst = po.supplyType !== null && !unregistered;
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
  const body = po.lines.map((l, i) => {
    const tax = [l.cgstAmount, l.sgstAmount, l.igstAmount]
      .reduce((s, v) => s + Number(v ?? 0), 0)
      .toFixed(2);
    return [
      cell(String(i + 1)),
      {
        stack: [
          { text: l.description ?? l.name, color: INK900 },
          ...(l.description
            ? []
            : [{ text: l.sku, fontSize: 8, color: INK500 }]),
        ],
      },
      cell(l.hsnCode ?? '—'),
      cell(`${trimQty(l.quantity)} ${l.unit}`, true),
      cell(l.unitPrice ?? '—', true),
      cell(l.taxableValue ?? '—', true),
      ...(gst ? [cell(trimQty(l.gstRate), true), cell(tax, true)] : []),
    ];
  });

  const totals: Array<[string, string]> = [
    [`Taxable value (${currency})`, po.taxableAmount ?? '—'],
    ...(gst
      ? inter
        ? ([[`IGST (${currency})`, po.igstAmount ?? '—']] as Array<
            [string, string]
          >)
        : ([
            [`CGST (${currency})`, po.cgstAmount ?? '—'],
            [`SGST (${currency})`, po.sgstAmount ?? '—'],
          ] as Array<[string, string]>)
      : []),
    [`Total (${currency})`, po.totalAmount ?? '—'],
  ];

  const meta: Array<[string, string]> = [
    ['PO number', po.orderNumber],
    ['Order date', printedDate(po.orderDate)],
    ['Expected by', printedDate(po.expectedDate)],
    ...(gst
      ? ([
          ['Place of supply', stateLine(po.placeOfSupply) ?? '—'],
          ['Tax', inter ? 'IGST (inter-state)' : 'CGST + SGST (intra-state)'],
        ] as Array<[string, string]>)
      : po.supplyType !== null && unregistered
        ? ([['Tax', 'No GST: supplier not registered']] as Array<
            [string, string]
          >)
        : []),
  ];

  return {
    info: {
      title: `Purchase order ${po.orderNumber}`,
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
          { text: buyer.name, fontSize: 14, bold: true, color: INK900 },
          {
            text: STATUS_TITLES[po.status] ?? 'PURCHASE ORDER',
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
          party('FROM (BUYER)', buyer),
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
      ...(po.notes
        ? [
            {
              text: 'NOTES',
              fontSize: 8,
              color: INK500,
              margin: [0, 18, 0, 2],
            },
            { text: po.notes },
          ]
        : []),
      ...(po.approval.approvedAt
        ? [
            {
              text: `Approved ${po.approval.approvedAt.slice(0, 10)}`,
              fontSize: 8,
              color: INK500,
              margin: [0, 18, 0, 0],
            },
          ]
        : []),
      {
        text: 'Please quote the PO number on your invoice and delivery challan.',
        fontSize: 8,
        color: INK500,
        margin: [0, 18, 0, 0],
      },
    ],
  };
}

/** The business's postal lines from its `address` JSON. */
export function addressLinesOf(address: unknown): string[] {
  const a =
    address && typeof address === 'object' && !Array.isArray(address)
      ? (address as Record<string, unknown>)
      : {};
  const str = (k: string): string | null => {
    const v = a[k];
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  };
  const full = str('full');
  if (full) return [full];
  const line1 = [str('street') ?? str('line1'), str('line2')]
    .filter(Boolean)
    .join(', ');
  const line2 = [
    str('city'),
    str('state'),
    str('postalCode') ?? str('pincode') ?? str('zipCode'),
  ]
    .filter(Boolean)
    .join(', ');
  return [line1, line2].filter((l) => l);
}
