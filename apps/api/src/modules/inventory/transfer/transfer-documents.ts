import { findIndianState } from '@ocopus/domain';

/**
 * The paper of a dispatched transfer (RX-09). Pure: every value comes from
 * the transfer view the service built (server quantities and values) and the
 * two outlets' business data.
 *
 * 1. The delivery challan PDF (CGST Rule 55(1)(c), (2)): number and date,
 *    consigner and consignee (name, address, GSTIN), HSN, description,
 *    quantity, value, place of supply, signature line. A same-GSTIN branch
 *    transfer is not a supply between two persons (the challan says so), so
 *    it carries no tax. Amounts are pre-formatted `824.82` strings: the PDF
 *    standard fonts have no ₹ glyph, so the currency is named in headers.
 *    Cost roles only (it prints values).
 * 2. The e-way bill source (RX-25 seam): the challan as an outward movement
 *    for own use (`docType` `CHL`, sub-supply 5), the same lines and value,
 *    so lane D's bulk file can add `sourceKind: 'transfer'` without reading
 *    transfer tables itself.
 */

export interface TransferDocParty {
  name: string;
  /** Lines under the name: address, city and PIN code. */
  addressLines: string[];
  gstin: string | null;
  stateCode: string | null;
  pin: string | null;
  place: string | null;
}

export interface TransferDocLine {
  lineNo: number;
  name: string;
  sku: string;
  hsnCode: string | null;
  baseUnit: string;
  /** Dispatched quantity, base units, `12.000`. */
  qtySent: string;
  /** ₹ per base unit, `410.000000`. */
  unitCost: string;
  /** ₹, `4920.00`. */
  value: string;
}

export interface TransferDocInput {
  challanNumber: string;
  /** `YYYY-MM-DD`, the source's business calendar. */
  challanDate: string;
  consigner: TransferDocParty;
  consignee: TransferDocParty;
  lines: TransferDocLine[];
  /** ₹, Σ line values. */
  value: string;
  currency: string;
  note: string | null;
  /** A rendering instant (deterministic `info.creationDate`). */
  renderedAt: Date;
}

const INK900 = '#111111';
const INK500 = '#6b6b6b';
const RULE = '#d4d4d4';
const MONTHS = [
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

/** "12 Oct 2026" from a `YYYY-MM-DD` business date (no time zone shift). */
export function printedDate(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  return `${d} ${MONTHS[(m ?? 1) - 1]} ${y}`;
}

export function stateLine(code: string | null | undefined): string | null {
  if (!code) return null;
  const s = findIndianState(code);
  return s ? `${code} – ${s.name}` : code;
}

const UNIT_LABEL: Record<string, string> = { pc: 'pcs', g: 'g', ml: 'ml' };
const trimQty = (q: string) => q.replace(/\.?0+$/, '') || '0';

/**
 * CQ-24: the pieces on the van, per unit, for the challan's total line:
 * `12 pcs · 1500 g`, in the order units first appear. Sums thousandths
 * exactly (quantities are 3 dp strings).
 */
export function challanQuantityTotal(
  lines: ReadonlyArray<{ qtySent: string; baseUnit: string }>,
): string {
  const milli = new Map<string, bigint>();
  for (const l of lines) {
    const [whole = '0', frac = ''] = l.qtySent.split('.');
    const m = BigInt(whole) * 1000n + BigInt((frac + '000').slice(0, 3));
    milli.set(l.baseUnit, (milli.get(l.baseUnit) ?? 0n) + m);
  }
  return [...milli]
    .map(([unit, m]) => {
      const frac = (m % 1000n).toString().padStart(3, '0');
      return `${trimQty(`${m / 1000n}.${frac}`)} ${UNIT_LABEL[unit] ?? unit}`;
    })
    .join(' · ');
}

/** The business's postal parts from its `address` JSON. */
export function addressPartsOf(address: unknown): {
  lines: string[];
  pin: string | null;
  place: string | null;
} {
  const a =
    address && typeof address === 'object' && !Array.isArray(address)
      ? (address as Record<string, unknown>)
      : {};
  const str = (k: string): string | null => {
    const v = a[k];
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  };
  const pin = str('postalCode') ?? str('pincode') ?? str('zipCode');
  const place = str('city');
  const full = str('full');
  if (full) return { lines: [full], pin, place };
  const line1 = [str('street') ?? str('line1'), str('line2')]
    .filter(Boolean)
    .join(', ');
  const line2 = [place, str('state'), pin].filter(Boolean).join(', ');
  return { lines: [line1, line2].filter((l) => l), pin, place };
}

function party(label: string, p: TransferDocParty) {
  const extra = [
    ...p.addressLines,
    p.gstin ? `GSTIN ${p.gstin}` : 'Not GST registered',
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

/** The delivery challan as a pdfmake document definition. */
export function transferChallanPdfDoc(input: TransferDocInput) {
  const { currency } = input;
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
    head(`VALUE (${currency})`, true),
  ];
  const body = input.lines.map((l) => [
    cell(String(l.lineNo)),
    {
      stack: [
        { text: l.name, color: INK900 },
        { text: l.sku, fontSize: 8, color: INK500 },
      ],
    },
    cell(l.hsnCode ?? '—'),
    cell(`${trimQty(l.qtySent)} ${UNIT_LABEL[l.baseUnit] ?? l.baseUnit}`, true),
    cell(Number(l.unitCost).toFixed(2), true),
    cell(l.value, true),
  ]);
  const inter =
    !!input.consigner.stateCode &&
    !!input.consignee.stateCode &&
    input.consigner.stateCode !== input.consignee.stateCode;
  const meta: Array<[string, string]> = [
    ['Challan number', input.challanNumber],
    ['Challan date', printedDate(input.challanDate)],
    ['Place of supply', stateLine(input.consignee.stateCode) ?? '—'],
    ['Movement', inter ? 'Branch transfer (inter-state)' : 'Branch transfer'],
  ];

  return {
    info: {
      title: `Delivery challan ${input.challanNumber}`,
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
          {
            text: input.consigner.name,
            fontSize: 14,
            bold: true,
            color: INK900,
          },
          {
            text: 'DELIVERY CHALLAN',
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
          party('CONSIGNER (FROM)', input.consigner),
          party('CONSIGNEE (TO)', input.consignee),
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
          widths: [14, '*', 50, 60, 60, 70],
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
            width: 260,
            stack: [
              {
                columns: [
                  { text: 'Total quantity', color: INK500 },
                  {
                    text: challanQuantityTotal(input.lines),
                    alignment: 'right',
                    color: INK900,
                    bold: true,
                  },
                ],
                margin: [0, 0, 0, 4],
              },
              {
                columns: [
                  { text: `Value of goods (${currency})`, color: INK500 },
                  {
                    text: input.value,
                    alignment: 'right',
                    color: INK900,
                    bold: true,
                  },
                ],
              },
            ],
          },
        ],
      },
      ...(input.note
        ? [
            {
              text: 'NOTE',
              fontSize: 8,
              color: INK500,
              margin: [0, 18, 0, 2],
            },
            { text: input.note },
          ]
        : []),
      {
        text: input.consigner.gstin
          ? 'Movement of goods between outlets on the same GST registration (CGST Rule 55). Not a tax invoice; no tax is charged. Values are at cost.'
          : 'Movement of goods between outlets of the same business. Not a tax invoice; no tax is charged. Values are at cost.',
        fontSize: 8,
        color: INK500,
        margin: [0, 18, 0, 0],
      },
      {
        columns: [
          {
            stack: [
              {
                text: `RECEIVED BY ${input.consignee.name.toUpperCase()}`,
                fontSize: 8,
                color: INK500,
                characterSpacing: 0.6,
                margin: [0, 0, 0, 10],
              },
              ...['Name', 'Signature', 'Date'].map((k) => ({
                text: `${k}  ______________________________`,
                fontSize: 8,
                color: INK500,
                margin: [0, 0, 0, 12],
              })),
              {
                text: 'Pieces received ________  Damaged ________  Short ________',
                fontSize: 8,
                color: INK500,
              },
            ],
          },
          {
            text: `For ${input.consigner.name}\n\n\nAuthorised signatory`,
            fontSize: 8,
            color: INK500,
            alignment: 'right',
          },
        ],
        margin: [0, 36, 0, 0],
      },
    ],
  };
}

/**
 * RX-25 seam: one transfer as an e-way bill source document: a challan
 * (same GSTIN, `CHL`, sub-supply 5 own use, no tax) or, RX-11, a transfer
 * invoice (two GSTINs, `INV`, sub-supply 1 supply, with its rates and heads).
 */
export interface TransferEwbSource {
  sourceKind: 'transfer';
  sourceId: string;
  /** NIC `docType`: a delivery challan, or a tax invoice (RX-11). */
  docType: 'CHL' | 'INV';
  /** NIC `subSupplyType`: 5 for own use (challan), 1 supply (invoice). */
  subSupplyType: 5 | 1;
  docNumber: string;
  /** `YYYY-MM-DD`, the source's business calendar. */
  docDate: string;
  consigner: TransferDocParty;
  consignee: TransferDocParty;
  lines: Array<{
    hsn: string | null;
    description: string;
    /** Base units, `12.000`. */
    quantity: string;
    /** NIC `qtyUnit`: `PCS`, `GMS`, `MLT`. */
    unit: string;
    /** ₹, the line's value at cost (no tax on a challan). */
    taxableValue: string;
    /** RX-11 invoice: rate and heads (`0` / `0.00` on a challan). */
    rate?: string;
    cgst?: string;
    sgst?: string;
    igst?: string;
  }>;
  /** ₹, the challan's value. */
  value: string;
  interState: boolean;
}

const NIC_UNIT: Record<string, string> = { pc: 'PCS', g: 'GMS', ml: 'MLT' };

export function transferEwbSource(
  transferId: string,
  input: Omit<TransferDocInput, 'currency' | 'note' | 'renderedAt'>,
  invoice?: TransferTaxDocInput | null,
): TransferEwbSource {
  if (invoice) {
    return {
      sourceKind: 'transfer',
      sourceId: transferId,
      docType: 'INV',
      subSupplyType: 1,
      docNumber: invoice.number,
      docDate: invoice.date,
      consigner: invoice.supplier,
      consignee: invoice.recipient,
      lines: invoice.lines.map((l) => ({
        hsn: l.hsnCode,
        description: l.name,
        quantity: l.qty,
        unit: NIC_UNIT[l.baseUnit] ?? 'OTH',
        taxableValue: l.taxable,
        rate: l.rate,
        cgst: l.cgst,
        sgst: l.sgst,
        igst: l.igst,
      })),
      value: invoice.total,
      interState: invoice.supplyType === 'inter',
    };
  }
  return {
    sourceKind: 'transfer',
    sourceId: transferId,
    docType: 'CHL',
    subSupplyType: 5,
    docNumber: input.challanNumber,
    docDate: input.challanDate,
    consigner: input.consigner,
    consignee: input.consignee,
    lines: input.lines
      .filter((l) => Number(l.qtySent) > 0)
      .map((l) => ({
        hsn: l.hsnCode,
        description: l.name,
        quantity: l.qtySent,
        unit: NIC_UNIT[l.baseUnit] ?? 'OTH',
        taxableValue: l.value,
      })),
    value: input.value,
    interState:
      !!input.consigner.stateCode &&
      !!input.consignee.stateCode &&
      input.consigner.stateCode !== input.consignee.stateCode,
  };
}

// ── RX-11: the tax invoice and credit note of an inter-GSTIN transfer ──

export interface TransferTaxDocLine {
  lineNo: number;
  name: string;
  sku: string;
  hsnCode: string | null;
  baseUnit: string;
  /** Base units, `12.000` (the credit note: the short pieces). */
  qty: string;
  /** ₹, `4920.00`. */
  taxable: string;
  /** `5.00`. */
  rate: string;
  cgst: string;
  sgst: string;
  igst: string;
}

export interface TransferTaxDocInput {
  kind: 'invoice' | 'credit_note';
  number: string;
  /** `YYYY-MM-DD`, the source's business calendar. */
  date: string;
  /** A credit note's invoice. */
  against?: { number: string; date: string } | null;
  supplier: TransferDocParty;
  recipient: TransferDocParty;
  supplyType: 'intra' | 'inter';
  placeOfSupply: string | null;
  valuation: 'wac' | 'cost_plus_10';
  lines: TransferTaxDocLine[];
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  total: string;
  currency: string;
  renderedAt: Date;
}

const VALUATION_NOTE: Record<TransferTaxDocInput['valuation'], string> = {
  wac: 'Valued at the supplier’s weighted average cost (CGST Rule 28, second proviso: the recipient is eligible for full input tax credit).',
  cost_plus_10: 'Valued at cost plus 10 % (CGST Rule 30).',
};

/**
 * The Rule 46 tax invoice (or the Rule 53 credit note) of a transfer between
 * two GSTINs of one entity, as a pdfmake document definition. Pure: every
 * figure is the server's, pre-formatted.
 */
export function transferTaxDocPdf(input: TransferTaxDocInput) {
  const { currency } = input;
  const inter = input.supplyType === 'inter';
  const title = input.kind === 'invoice' ? 'TAX INVOICE' : 'CREDIT NOTE';
  const head = (text: string, right = false) => ({
    text,
    fontSize: 7.5,
    bold: true,
    color: INK500,
    ...(right && { alignment: 'right' }),
  });
  const cell = (text: string, right = false) => ({
    text,
    ...(right && { alignment: 'right' }),
  });
  const taxHeads = inter
    ? [head('IGST', true)]
    : [head('CGST', true), head('SGST', true)];
  const header = [
    head('#'),
    head('ITEM'),
    head('HSN'),
    head('QTY', true),
    head(`TAXABLE (${currency})`, true),
    head('GST %', true),
    ...taxHeads,
  ];
  const body = input.lines.map((l) => [
    cell(String(l.lineNo)),
    {
      stack: [
        { text: l.name, color: INK900 },
        { text: l.sku, fontSize: 8, color: INK500 },
      ],
    },
    cell(l.hsnCode ?? '—'),
    cell(`${trimQty(l.qty)} ${UNIT_LABEL[l.baseUnit] ?? l.baseUnit}`, true),
    cell(l.taxable, true),
    cell(Number(l.rate).toFixed(2).replace(/\.00$/, ''), true),
    ...(inter
      ? [cell(l.igst, true)]
      : [cell(l.cgst, true), cell(l.sgst, true)]),
  ]);
  const meta: Array<[string, string]> = [
    [
      input.kind === 'invoice' ? 'Invoice number' : 'Credit note number',
      input.number,
    ],
    [
      input.kind === 'invoice' ? 'Invoice date' : 'Credit note date',
      printedDate(input.date),
    ],
    ...(input.against
      ? ([
          ['Against invoice', input.against.number],
          ['Invoice date', printedDate(input.against.date)],
        ] as Array<[string, string]>)
      : []),
    ['Place of supply', stateLine(input.placeOfSupply) ?? '—'],
    ['Supply', inter ? 'Inter-state (IGST)' : 'Intra-state (CGST + SGST)'],
    ['Reverse charge', 'No'],
  ];
  const totals: Array<[string, string]> = [
    [`Taxable value (${currency})`, input.taxable],
    ...(inter
      ? ([[`IGST (${currency})`, input.igst]] as Array<[string, string]>)
      : ([
          [`CGST (${currency})`, input.cgst],
          [`SGST (${currency})`, input.sgst],
        ] as Array<[string, string]>)),
    [`Total (${currency})`, input.total],
  ];
  const widths = inter
    ? [14, '*', 46, 52, 62, 34, 56]
    : [14, '*', 46, 52, 62, 34, 50, 50];
  return {
    info: { title: `${title} ${input.number}`, creationDate: input.renderedAt },
    pageSize: 'A4',
    pageMargins: [40, 50, 40, 50],
    defaultStyle: {
      font: 'Helvetica',
      fontSize: 9,
      color: '#333333',
      lineHeight: 1.3,
    },
    content: [
      {
        columns: [
          {
            text: input.supplier.name,
            fontSize: 14,
            bold: true,
            color: INK900,
          },
          {
            text: title,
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
          party('SUPPLIER', input.supplier),
          party('RECIPIENT', input.recipient),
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
        table: { headerRows: 1, widths, body: [header, ...body] },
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
              margin: [0, 0, 0, 2],
            })),
          },
        ],
      },
      {
        text: [
          'Supply of goods between distinct persons of one entity (CGST Act s.25(4), Schedule I para 2). ',
          VALUATION_NOTE[input.valuation],
          input.kind === 'credit_note'
            ? ' Issued for pieces that did not arrive (CGST Act s.34).'
            : '',
        ].join(''),
        fontSize: 8,
        color: INK500,
        margin: [0, 18, 0, 0],
      },
      {
        columns: [
          { text: '', fontSize: 8 },
          {
            text: `For ${input.supplier.name}\n\n\nAuthorised signatory`,
            fontSize: 8,
            color: INK500,
            alignment: 'right',
          },
        ],
        margin: [0, 36, 0, 0],
      },
    ],
  };
}
