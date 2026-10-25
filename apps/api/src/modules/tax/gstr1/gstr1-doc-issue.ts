/**
 * RX-26: GSTR-1 Table 13, "documents issued during the tax period"
 * (`doc_issue.doc_det` in the offline-tool JSON). Pure.
 *
 * Every numbered document series Luna prints is a row group:
 *
 *  | series            | doc_num | GSTR-1 nature of document                                   |
 *  |-------------------|---------|-------------------------------------------------------------|
 *  | invoice           | 1       | Invoices for outward supply                                 |
 *  | transfer_invoice  | 1       | (RX-11 inter-GSTIN transfer invoice: a tax invoice, same row)|
 *  | debit_note        | 4       | Debit Note (RX-06)                                          |
 *  | credit_note       | 5       | Credit Note                                                 |
 *  | delivery_challan  | 12      | Delivery Challan in cases other than by way of supply (RX-09)|
 *
 * Within a nature, one row per number head (everything before the trailing
 * serial: `INV2627/` of `INV2627/000042`), so each outlet's own prefix and a
 * prefix changed mid-month are separate rows, as the CA would type them.
 *
 *  - `from` / `to`: the lowest and highest number issued under that head;
 *  - `totnum`: every number in the range (`to − from + 1`), so a number the
 *    counter skipped is never silently dropped;
 *  - `cancel`: numbers in the range not standing as issued documents: the
 *    cancelled ones (a deleted/cancelled order, an IRN cancelled on the
 *    portal, a credit note not completed) plus any gap, reported apart as
 *    `missing` so the screen can say so. **CA to confirm** gaps as cancelled;
 *  - `net_issue`: `totnum − cancel` = the documents that stand.
 *
 * A number with no trailing serial is a row of its own (from = to, 1 doc).
 */

export const GSTR1_DOC_SERIES = [
  'invoice',
  'transfer_invoice',
  'debit_note',
  'credit_note',
  'delivery_challan',
] as const;
export type Gstr1DocSeries = (typeof GSTR1_DOC_SERIES)[number];

/** GSTR-1 Table 13 nature of document, per series. */
export const GSTR1_DOC_NATURE: Record<
  Gstr1DocSeries,
  { docNum: number; docTyp: string }
> = {
  invoice: { docNum: 1, docTyp: 'Invoices for outward supply' },
  transfer_invoice: { docNum: 1, docTyp: 'Invoices for outward supply' },
  debit_note: { docNum: 4, docTyp: 'Debit Note' },
  credit_note: { docNum: 5, docTyp: 'Credit Note' },
  delivery_challan: {
    docNum: 12,
    docTyp:
      'Delivery Challan in cases other than by way of supply (excluding at S no. 9 to 11)',
  },
};

/** One numbered document issued in the period. */
export interface IssuedDocument {
  series: Gstr1DocSeries;
  number: string;
  /** Cancelled, deleted, or otherwise not standing as issued. */
  cancelled: boolean;
}

export interface Gstr1DocRange {
  num: number;
  from: string;
  to: string;
  totnum: number;
  cancel: number;
  net_issue: number;
}

export interface Gstr1DocDetail {
  doc_num: number;
  doc_typ: string;
  docs: Gstr1DocRange[];
}

/** A Table 13 row as the screen shows it (with the gap count). */
export interface Gstr1DocRow {
  docNum: number;
  docTyp: string;
  series: Gstr1DocSeries[];
  from: string;
  to: string;
  total: number;
  cancelled: number;
  /** Numbers in the range never found at all (counted in `cancelled`). */
  missing: number;
  netIssued: number;
}

const SERIAL = /^(.*?)(\d+)$/;

interface Group {
  docNum: number;
  docTyp: string;
  series: Set<Gstr1DocSeries>;
  head: string;
  parsed: boolean;
  /** serial → [number as printed, standing?] */
  numbers: Map<bigint, { text: string; standing: boolean }>;
  /** Unparsed numbers (no serial): text → standing? */
  loose: Map<string, boolean>;
}

export function buildDocIssue(docs: readonly IssuedDocument[]): {
  docDet: Gstr1DocDetail[];
  rows: Gstr1DocRow[];
} {
  const groups = new Map<string, Group>();
  for (const d of docs) {
    const number = d.number?.trim();
    if (!number) continue;
    const nature = GSTR1_DOC_NATURE[d.series];
    const m = SERIAL.exec(number);
    const head = m ? m[1].toUpperCase() : number.toUpperCase();
    const key = `${nature.docNum}|${m ? 'S' : 'L'}|${head}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        docNum: nature.docNum,
        docTyp: nature.docTyp,
        series: new Set(),
        head,
        parsed: !!m,
        numbers: new Map(),
        loose: new Map(),
      };
      groups.set(key, g);
    }
    g.series.add(d.series);
    if (m) {
      const serial = BigInt(m[2]);
      const prev = g.numbers.get(serial);
      // A number standing anywhere stands (never double counted).
      g.numbers.set(serial, {
        text: prev?.text ?? number,
        standing: (prev?.standing ?? false) || !d.cancelled,
      });
    } else {
      g.loose.set(number, (g.loose.get(number) ?? false) || !d.cancelled);
    }
  }

  const rows: Gstr1DocRow[] = [];
  for (const g of groups.values()) {
    if (g.parsed) {
      const serials = [...g.numbers.keys()].sort((a, b) =>
        a < b ? -1 : a > b ? 1 : 0,
      );
      const lo = serials[0];
      const hi = serials[serials.length - 1];
      const total = Number(hi - lo + 1n);
      const standing = [...g.numbers.values()].filter((n) => n.standing).length;
      rows.push({
        docNum: g.docNum,
        docTyp: g.docTyp,
        series: [...g.series],
        from: g.numbers.get(lo)?.text ?? '',
        to: g.numbers.get(hi)?.text ?? '',
        total,
        cancelled: total - standing,
        missing: total - g.numbers.size,
        netIssued: standing,
      });
    } else {
      for (const [text, standing] of g.loose) {
        rows.push({
          docNum: g.docNum,
          docTyp: g.docTyp,
          series: [...g.series],
          from: text,
          to: text,
          total: 1,
          cancelled: standing ? 0 : 1,
          missing: 0,
          netIssued: standing ? 1 : 0,
        });
      }
    }
  }
  rows.sort(
    (a, b) =>
      a.docNum - b.docNum ||
      a.from.localeCompare(b.from, 'en', { numeric: true }),
  );

  const byNum = new Map<number, Gstr1DocDetail>();
  for (const r of rows) {
    const det = byNum.get(r.docNum) ?? {
      doc_num: r.docNum,
      doc_typ: r.docTyp,
      docs: [],
    };
    det.docs.push({
      num: det.docs.length + 1,
      from: r.from,
      to: r.to,
      totnum: r.total,
      cancel: r.cancelled,
      net_issue: r.netIssued,
    });
    byNum.set(r.docNum, det);
  }
  return { docDet: [...byNum.values()], rows };
}
