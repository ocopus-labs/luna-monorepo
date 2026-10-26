import {
  GSTR2B_IMPORT_MAX_ROWS,
  checkGstin,
  gstr2bDateOf,
  gstr2bInvoiceKey,
  gstr2bItcReasonOf,
  gstr2bPeriodOf,
  type Gstr2bDocType,
  type Gstr2bItcReason,
  type Gstr2bSection,
} from '@ocopus/domain';
import { Prisma } from '@prisma/client';

/**
 * RX-50: the GSTR-2B JSON the GST portal hands out (Returns › GSTR-2B ›
 * Download › Generate JSON file), read into flat document rows.
 *
 * Shape (GSTN "GSTR-2B Get All Details", the same body the portal file
 * carries; docs/tax/gstr2b.md has the sources):
 *
 * ```
 * { "data": { "gstin", "rtnprd": "MMYYYY", "version", "gendt": "DD-MM-YYYY",
 *     "docdata":    { b2b, b2ba, cdnr, cdnra, ecom, ecoma, isd, isda, impg, impgsez },
 *     "docRejdata": { same sections: rejected on IMS (v4.0+) },
 *     "itcsumm", "cpsumm" }, "chksum" }
 * ```
 *
 * - `b2b[]` / `ecom[]`: `{ ctin, trdnm, supfildt, supprd, inv: [{ inum, typ,
 *   dt, val, pos, rev, itcavl, rsn, diffprcnt, srctyp, irn, irngendate,
 *   imsStatus, txval, igst, cgst, sgst, cess, items?: [{ num, rt, txval,
 *   igst, cgst, sgst, cess }] }] }`. Up to API 3.0 the tax is item-wise
 *   (`items`); from 4.0 (October 2024 returns) only document totals.
 * - `b2ba[]` / `ecoma[]`: the same plus `oinum`, `oidt` per invoice.
 * - `cdnr[]`: `{ ctin, trdnm, supfildt, supprd, nt: [{ ntnum, typ: C|D,
 *   suptyp, dt, val, pos, rev, itcavl, rsn, … }] }`; `cdnra[]` adds `onttyp`,
 *   `ontnum`, `ontdt`.
 * - `isd[]`: `{ ctin, trdnm, supfildt, supprd, doclist: [{ doctyp: ISDI|ISDC,
 *   docnum, docdt, oinvnum, oinvdt, igst, cgst, sgst, cess, itcelg }] }`;
 *   `isda[]` adds `odocnum`, `odocdt`.
 * - `impg[]`: `{ refdt, recdt, portcode, boenum, boedt, isamd, txval, igst,
 *   cess }`; `impgsez[]`: `{ ctin, trdnm, boe: [same] }`.
 *
 * Some downloads (and the GSP APIs) wrap it once more (`{ data: { data } }`)
 * or not at all; all three are read. Unknown keys are ignored. Amounts are
 * rupees, rounded half-up to the paisa. A document with an unreadable
 * supplier GSTIN, number or date is skipped and counted, never guessed.
 *
 * Pure: no I/O, no logging (a statement names suppliers).
 */

/**
 * Bumped whenever parsing changes what a file yields: part of the import's
 * file hash, so re-importing the same files after a fix re-reads them.
 */
export const GSTR2B_PARSER_VERSION = 1;

export interface Gstr2bParsedRow {
  section: Gstr2bSection;
  rejected: boolean;
  supplierGstin: string | null;
  supplierName: string | null;
  supplierPeriod: string | null;
  supplierFiledOn: string | null;
  docType: Gstr2bDocType;
  invoiceType: string | null;
  docNumber: string;
  docKey: string;
  docDate: string;
  originalDocNumber: string | null;
  originalDocKey: string | null;
  originalDocDate: string | null;
  placeOfSupply: string | null;
  reverseCharge: boolean;
  documentValue: string | null;
  taxableValue: string;
  igst: string;
  cgst: string;
  sgst: string;
  cess: string;
  itcAvailable: boolean;
  itcReason: Gstr2bItcReason | null;
  portCode: string | null;
}

export interface Gstr2bParsed {
  gstin: string;
  /** `YYYY-MM`. */
  period: string;
  version: string | null;
  /** `YYYY-MM-DD`. */
  generatedOn: string | null;
  rows: Gstr2bParsedRow[];
  skipped: number;
}

export type Gstr2bParseFailure =
  | 'not_json'
  | 'not_gstr2b'
  | 'gstin_invalid'
  | 'period_invalid'
  | 'too_many_documents'
  | 'parts_differ';

export class Gstr2bParseError extends Error {
  constructor(readonly reason: Gstr2bParseFailure) {
    super(`GSTR-2B file unreadable: ${reason}`);
  }
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const arr = (v: unknown): Obj[] =>
  Array.isArray(v) ? v.filter(isObj) : isObj(v) ? [v] : [];
const str = (v: unknown): string | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? t.slice(0, 120) : null;
};

/** Rupees as a 2-dp string; anything unreadable is 0 (and never negative). */
function amount(v: unknown): string {
  const raw = typeof v === 'number' || typeof v === 'string' ? String(v) : '';
  if (!/^\s*-?\d+(\.\d+)?\s*$/.test(raw)) return '0.00';
  const d = new Prisma.Decimal(raw.trim())
    .abs()
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  return d.toFixed(2);
}

/** The statement body: `{data:{data:{…}}}`, `{data:{…}}` or `{…}`. */
function bodyOf(json: unknown): Obj | null {
  let cur: unknown = json;
  for (let i = 0; i < 3 && isObj(cur); i++) {
    if ('rtnprd' in cur || 'docdata' in cur) return cur;
    cur = cur.data;
  }
  return null;
}

interface Heads {
  taxableValue: string;
  igst: string;
  cgst: string;
  sgst: string;
  cess: string;
}

/** Document totals, or the sum of its items (API ≤ 3.0). */
function headsOf(doc: Obj): Heads {
  const items = arr(doc.items ?? doc.itms);
  // Document totals (API 4.0+) when the taxable value is there; else the
  // items (API 1.0-3.0), even if a lone head sits at document level.
  const hasTotals = doc.txval !== undefined && doc.txval !== null;
  if (hasTotals || !items.length) {
    return {
      taxableValue: amount(doc.txval),
      igst: amount(doc.igst),
      cgst: amount(doc.cgst),
      sgst: amount(doc.sgst),
      cess: amount(doc.cess),
    };
  }
  const sum = (k: string) =>
    items
      .reduce(
        (s, it) => s.plus(new Prisma.Decimal(amount(it[k]))),
        new Prisma.Decimal(0),
      )
      .toFixed(2);
  return {
    taxableValue: sum('txval'),
    igst: sum('igst'),
    cgst: sum('cgst'),
    sgst: sum('sgst'),
    cess: sum('cess'),
  };
}

const yes = (v: unknown) =>
  typeof v === 'string' && v.trim().toUpperCase() === 'Y';

interface Supplier {
  supplierGstin: string | null;
  supplierName: string | null;
  supplierPeriod: string | null;
  supplierFiledOn: string | null;
}

function supplierOf(s: Obj): Supplier | null {
  const check = checkGstin(s.ctin);
  if (!check.valid) return null;
  const prd = str(s.supprd);
  return {
    supplierGstin: check.gstin,
    supplierName: str(s.trdnm),
    supplierPeriod: prd && /^\d{6}$/.test(prd) ? prd : null,
    supplierFiledOn: gstr2bDateOf(s.supfildt),
  };
}

interface Ctx {
  rows: Gstr2bParsedRow[];
  skipped: number;
}

function push(
  ctx: Ctx,
  base: {
    section: Gstr2bSection;
    rejected: boolean;
    supplier: Supplier;
    doc: Obj;
    docType: Gstr2bDocType;
    number: unknown;
    date: unknown;
    originalNumber?: unknown;
    originalDate?: unknown;
    invoiceType?: unknown;
    itcFlag: unknown;
    portCode?: unknown;
  },
): void {
  const docNumber = str(base.number);
  const docDate = gstr2bDateOf(base.date);
  if (!docNumber || !docDate || !gstr2bInvoiceKey(docNumber)) {
    ctx.skipped++;
    return;
  }
  const originalDocNumber = str(base.originalNumber);
  const available = !base.rejected && yes(base.itcFlag);
  const pos = str(base.doc.pos);
  ctx.rows.push({
    section: base.section,
    rejected: base.rejected,
    ...base.supplier,
    docType: base.docType,
    invoiceType: str(base.invoiceType),
    docNumber,
    docKey: gstr2bInvoiceKey(docNumber),
    docDate,
    originalDocNumber,
    originalDocKey: originalDocNumber
      ? gstr2bInvoiceKey(originalDocNumber) || null
      : null,
    originalDocDate: gstr2bDateOf(base.originalDate),
    placeOfSupply: pos && /^\d{2}$/.test(pos) ? pos : null,
    reverseCharge: yes(base.doc.rev),
    documentValue:
      base.doc.val === undefined || base.doc.val === null
        ? null
        : amount(base.doc.val),
    ...headsOf(base.doc),
    itcAvailable: available,
    itcReason: available
      ? null
      : base.rejected
        ? 'ims_rejected'
        : (gstr2bItcReasonOf(base.doc.rsn) ?? 'other'),
    portCode: str(base.portCode),
  });
}

function readSections(ctx: Ctx, data: Obj, rejected: boolean): void {
  const invoices = (section: 'b2b' | 'b2ba' | 'ecom' | 'ecoma') => {
    const amended = section === 'b2ba' || section === 'ecoma';
    for (const s of arr(data[section])) {
      const supplier = supplierOf(s);
      const docs = arr(s.inv);
      if (!supplier) {
        ctx.skipped += docs.length || 1;
        continue;
      }
      for (const doc of docs) {
        push(ctx, {
          section,
          rejected,
          supplier,
          doc,
          docType: 'INV',
          number: doc.inum,
          date: doc.dt,
          originalNumber: amended ? doc.oinum : undefined,
          originalDate: amended ? doc.oidt : undefined,
          invoiceType: doc.typ ?? doc.inv_typ,
          itcFlag: doc.itcavl,
        });
      }
    }
  };
  invoices('b2b');
  invoices('b2ba');
  invoices('ecom');
  invoices('ecoma');

  for (const section of ['cdnr', 'cdnra'] as const) {
    for (const s of arr(data[section])) {
      const supplier = supplierOf(s);
      const docs = arr(s.nt);
      if (!supplier) {
        ctx.skipped += docs.length || 1;
        continue;
      }
      for (const doc of docs) {
        const typ = str(doc.typ ?? doc.ntty)?.toUpperCase();
        if (typ !== 'C' && typ !== 'D') {
          ctx.skipped++;
          continue;
        }
        push(ctx, {
          section,
          rejected,
          supplier,
          doc,
          docType: typ === 'C' ? 'CN' : 'DN',
          number: doc.ntnum,
          date: doc.dt,
          originalNumber: section === 'cdnra' ? doc.ontnum : undefined,
          originalDate: section === 'cdnra' ? doc.ontdt : undefined,
          invoiceType: doc.suptyp,
          itcFlag: doc.itcavl,
        });
      }
    }
  }

  for (const section of ['isd', 'isda'] as const) {
    for (const s of arr(data[section])) {
      const supplier = supplierOf(s);
      const docs = arr(s.doclist);
      if (!supplier) {
        ctx.skipped += docs.length || 1;
        continue;
      }
      for (const doc of docs) {
        const typ = str(doc.doctyp)?.toUpperCase();
        push(ctx, {
          section,
          rejected,
          supplier,
          doc,
          docType: typ === 'ISDC' ? 'ISDC' : 'ISDI',
          number: doc.docnum,
          date: doc.docdt,
          originalNumber:
            section === 'isda' ? (doc.odocnum ?? doc.oinvnum) : doc.oinvnum,
          originalDate:
            section === 'isda' ? (doc.odocdt ?? doc.oinvdt) : doc.oinvdt,
          itcFlag: doc.itcelg ?? doc.itcavl,
        });
      }
    }
  }

  const boe = (
    section: 'impg' | 'impgsez',
    doc: Obj,
    supplier: Supplier,
  ): void =>
    push(ctx, {
      section,
      rejected,
      supplier,
      doc,
      docType: 'BOE',
      number: doc.boenum,
      date: doc.boedt,
      // Imports carry no `itcavl`: ITC on a bill of entry is available.
      itcFlag: doc.itcavl ?? 'Y',
      portCode: doc.portcode,
    });
  const noSupplier: Supplier = {
    supplierGstin: null,
    supplierName: null,
    supplierPeriod: null,
    supplierFiledOn: null,
  };
  for (const doc of arr(data.impg)) boe('impg', doc, noSupplier);
  for (const s of arr(data.impgsez)) {
    const supplier = supplierOf(s);
    const docs = arr(s.boe);
    if (!supplier) {
      ctx.skipped += docs.length || 1;
      continue;
    }
    for (const doc of docs) boe('impgsez', doc, supplier);
  }
}

const BOM = new RegExp(`^${String.fromCharCode(0xfeff)}`);

/** One GSTR-2B JSON file → its statement header and document rows. */
export function parseGstr2b(text: string): Gstr2bParsed {
  let json: unknown;
  try {
    json = JSON.parse(text.replace(BOM, ''));
  } catch {
    throw new Gstr2bParseError('not_json');
  }
  const body = bodyOf(json);
  if (!body || !('rtnprd' in body)) throw new Gstr2bParseError('not_gstr2b');
  const check = checkGstin(body.gstin);
  if (!check.valid) throw new Gstr2bParseError('gstin_invalid');
  const period = gstr2bPeriodOf(body.rtnprd);
  if (!period) throw new Gstr2bParseError('period_invalid');

  const ctx: Ctx = { rows: [], skipped: 0 };
  if (isObj(body.docdata)) readSections(ctx, body.docdata, false);
  if (isObj(body.docRejdata)) readSections(ctx, body.docRejdata, true);
  if (ctx.rows.length > GSTR2B_IMPORT_MAX_ROWS) {
    throw new Gstr2bParseError('too_many_documents');
  }
  return {
    gstin: check.gstin,
    period,
    version: str(body.version),
    generatedOn: gstr2bDateOf(body.gendt),
    rows: ctx.rows,
    skipped: ctx.skipped,
  };
}

/** The identity of a document within a statement (for merging parts). */
const rowIdentity = (r: Gstr2bParsedRow) =>
  [
    r.rejected ? 'R' : 'A',
    r.section,
    r.supplierGstin ?? '',
    r.docType,
    // The number as written: the loose key would merge `1/23` and `12/3`.
    r.docNumber.toUpperCase().replace(/\s+/g, ''),
    r.docDate,
    r.portCode ?? '',
  ].join('|');

/**
 * Several files of one statement (a big month comes in parts) → one. Every
 * part must name the same GSTIN and month; a document in two parts counts
 * once.
 */
export function mergeGstr2bParts(parts: readonly Gstr2bParsed[]): Gstr2bParsed {
  if (!parts.length) throw new Gstr2bParseError('not_gstr2b');
  const [first] = parts;
  if (parts.some((p) => p.gstin !== first.gstin || p.period !== first.period)) {
    throw new Gstr2bParseError('parts_differ');
  }
  const seen = new Set<string>();
  const rows: Gstr2bParsedRow[] = [];
  for (const p of parts) {
    for (const r of p.rows) {
      const id = rowIdentity(r);
      if (seen.has(id)) continue;
      seen.add(id);
      rows.push(r);
    }
  }
  if (rows.length > GSTR2B_IMPORT_MAX_ROWS) {
    throw new Gstr2bParseError('too_many_documents');
  }
  return {
    gstin: first.gstin,
    period: first.period,
    version: parts.find((p) => p.version)?.version ?? null,
    generatedOn: parts.find((p) => p.generatedOn)?.generatedOn ?? null,
    rows,
    skipped: parts.reduce((s, p) => s + p.skipped, 0),
  };
}
