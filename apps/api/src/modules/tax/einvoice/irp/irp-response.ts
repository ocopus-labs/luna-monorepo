import ExcelJS from 'exceljs';
import { xlsxWithinLimits } from '../../utils/xlsx-guard';
import { isEinvoiceIrn, type EinvoiceDocType } from '@ocopus/domain';

/**
 * RX-24: read the file the IRP portal gives back after a bulk upload, so
 * Luna can store each document's IRN, acknowledgement and signed QR.
 *
 * Formats read (documented in docs/tax/einvoice-bulk.md):
 *  - **JSON**: the IRN response the IRP issues per document (`AckNo`,
 *    `AckDt`, `Irn`, `SignedInvoice`, `SignedQRCode`, `Status`, the e-invoice
 *    API's own field names), as one object, an array of them, or wrapped
 *    (`{ results | data | Data | ... : [...] }`, `Data` may be a JSON string as
 *    the API returns it); a cancellation response (`Irn`, `CancelDate`); and
 *    an error entry (`ErrorDetails` / `ErrorMessage` with `DocDtls`).
 *  - **CSV / XLSX**: the portal's downloadable bulk result sheet. The
 *    header row is found in the first rows and matched by name, case and
 *    punctuation ignored (`Ack No`, `Acknowledgement No.`, `IRN`, `Doc No`,
 *    `Document Type`, `Signed QR Code`, `Status`, `Error Message`, ...), so a
 *    re-ordered or renamed column still reads.
 *
 * Wherever the document number, type, date, supplier GSTIN, IRN or value is
 * missing from a row, it is read from the signed QR (or signed invoice),
 * whose JWT payload carries exactly those. The NIC signature is not
 * verified here (no NIC certificate is pinned): a row only applies to a
 * document of the caller's own GSTIN that matches number, type and date,
 * and the QR is printed as the portal issued it.
 *
 * Pure apart from parsing; never logs a row (rows carry buyer GSTINs).
 */

export interface IrpResponseRow {
  /** 1-based row in the file (data rows). */
  row: number;
  irn: string | null;
  ackNo: string | null;
  ackDate: Date | null;
  docNumber: string | null;
  docType: EinvoiceDocType | null;
  /** `YYYY-MM-DD`. */
  docDate: string | null;
  sellerGstin: string | null;
  signedQrCode: string | null;
  signedInvoice: string | null;
  /** `ACT` | `CNL` | other, upper-cased. */
  status: string | null;
  cancelDate: Date | null;
  /** The portal's error for a refused document (code: message). */
  error: string | null;
  /** `TotInvVal` the IRN was issued for (from the signed QR / invoice). */
  value: number | null;
  /** RX-25: the e-way bill the IRP made with the IRN (`EwbNo`), if any. */
  ewbNo: string | null;
  ewbDate: Date | null;
  ewbValidUntil: Date | null;
}

export class IrpResponseUnreadable extends Error {}

const MAX_ROWS = 2000;

type Field = keyof Omit<IrpResponseRow, 'row'>;

/** Normalised header → field. */
// Null-prototype maps: a header or key named `constructor` or `__proto__`
// is no field (RX-25).
const HEADER_ALIASES: Record<string, Field> = Object.create(null) as Record<
  string,
  Field
>;
const alias = (field: Field, ...names: string[]) => {
  for (const n of names) HEADER_ALIASES[n] = field;
};
alias('irn', 'irn', 'irnno', 'irnnumber', 'invoicereferencenumber');
alias(
  'ackNo',
  'ackno',
  'acknumber',
  'acknowledgementno',
  'acknowledgementnumber',
  'acknowledgmentno',
  'acknowledgmentnumber',
);
alias(
  'ackDate',
  'ackdt',
  'ackdate',
  'ackdatetime',
  'acknowledgementdate',
  'acknowledgmentdate',
  'acknowledgementdatetime',
);
alias(
  'docNumber',
  'docno',
  'docnumber',
  'documentno',
  'documentnumber',
  'invoiceno',
  'invoicenumber',
);
alias('docType', 'doctyp', 'doctype', 'documenttype', 'typ');
alias('docDate', 'docdt', 'docdate', 'documentdate', 'invoicedate');
alias(
  'sellerGstin',
  'sellergstin',
  'suppliergstin',
  'gstinofsupplier',
  'usergstin',
);
alias(
  'signedQrCode',
  'signedqrcode',
  'signedqr',
  'qrcode',
  'signedqrcodestring',
);
alias('signedInvoice', 'signedinvoice');
alias('status', 'status', 'irnstatus');
alias(
  'cancelDate',
  'canceldate',
  'cancelleddate',
  'canceldt',
  'cnldt',
  'cancellationdate',
);
alias('error', 'error', 'errors', 'errormessage', 'errordetails', 'errordesc');
alias('value', 'totinvval', 'invoicevalue', 'totalinvoicevalue');
alias('ewbNo', 'ewbno', 'ewaybillno', 'ewaybillnumber', 'ewbnumber');
alias('ewbDate', 'ewbdt', 'ewbdate', 'ewaybilldate');
alias(
  'ewbValidUntil',
  'ewbvalidtill',
  'ewbvalidupto',
  'validupto',
  'validtill',
);

const norm = (h: unknown) =>
  String(h ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

const str = (v: unknown): string | null => {
  if (v == null) return null;
  if (typeof v === 'object' && v && 'text' in v) {
    // exceljs rich text / hyperlink cell
    return str((v as { text: unknown }).text);
  }
  if (typeof v === 'object' && v && 'richText' in v) {
    const parts = (v as { richText: Array<{ text?: string }> }).richText;
    return str(parts.map((p) => p.text ?? '').join(''));
  }
  const s = String(v).trim();
  return s ? s : null;
};

/** IST wall-clock parts → the instant. */
function istInstant(
  y: number,
  mo: number,
  d: number,
  h = 0,
  mi = 0,
  s = 0,
): Date | null {
  const t = Date.UTC(y, mo - 1, d, h, mi, s) - 330 * 60_000;
  const out = new Date(t);
  return Number.isFinite(t) && mo >= 1 && mo <= 12 && d >= 1 && d <= 31
    ? out
    : null;
}

/**
 * An IRP date-time (`2026-10-25 15:18:00`, `25/10/2026 15:18:00`,
 * `25-10-2026 03:18:00 PM`), read as India time. An exceljs date cell is the
 * sheet's wall clock in UTC fields, also read as India time.
 */
export function parseIrpDateTime(v: unknown): Date | null {
  if (v instanceof Date) {
    return istInstant(
      v.getUTCFullYear(),
      v.getUTCMonth() + 1,
      v.getUTCDate(),
      v.getUTCHours(),
      v.getUTCMinutes(),
      v.getUTCSeconds(),
    );
  }
  const s = str(v);
  if (!s) return null;
  let m =
    /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (m) {
    return istInstant(
      +m[1],
      +m[2],
      +m[3],
      +(m[4] ?? 0),
      +(m[5] ?? 0),
      +(m[6] ?? 0),
    );
  }
  m =
    /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?/.exec(
      s,
    );
  if (m) {
    let h = +(m[4] ?? 0);
    const ampm = m[7]?.toUpperCase();
    if (ampm === 'PM' && h < 12) h += 12;
    if (ampm === 'AM' && h === 12) h = 0;
    return istInstant(+m[3], +m[2], +m[1], h, +(m[5] ?? 0), +(m[6] ?? 0));
  }
  return null;
}

/** A document date as `YYYY-MM-DD` (`25/10/2026`, `2026-10-25`, a date cell). */
export function parseIrpDay(v: unknown): string | null {
  if (v instanceof Date) {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${v.getUTCFullYear()}-${p(v.getUTCMonth() + 1)}-${p(v.getUTCDate())}`;
  }
  const s = str(v);
  if (!s) return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}

const docTypeOf = (v: unknown): EinvoiceDocType | null => {
  const s = norm(v);
  if (s === 'inv' || s === 'invoice' || s === 'taxinvoice') return 'INV';
  if (s === 'crn' || s === 'creditnote') return 'CRN';
  if (s === 'dbn' || s === 'debitnote') return 'DBN';
  return null;
};

/**
 * The payload of an IRP JWT (signed QR or signed invoice), unverified:
 * `{ data: "<json>" }` → the parsed `data`. Null for anything else.
 */
export function decodeIrpJwt(
  token: string | null,
): Record<string, unknown> | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const body = JSON.parse(
      Buffer.from(parts[1], 'base64url').toString('utf8'),
    ) as {
      data?: unknown;
    };
    const data =
      typeof body.data === 'string' ? JSON.parse(body.data) : body.data;
    return data && typeof data === 'object'
      ? (data as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function emptyRow(row: number): IrpResponseRow {
  return {
    row,
    irn: null,
    ackNo: null,
    ackDate: null,
    docNumber: null,
    docType: null,
    docDate: null,
    sellerGstin: null,
    signedQrCode: null,
    signedInvoice: null,
    status: null,
    cancelDate: null,
    error: null,
    value: null,
    ewbNo: null,
    ewbDate: null,
    ewbValidUntil: null,
  };
}

function setField(out: IrpResponseRow, field: Field, raw: unknown): void {
  switch (field) {
    case 'ackDate':
      out.ackDate = parseIrpDateTime(raw);
      return;
    case 'cancelDate':
      out.cancelDate = parseIrpDateTime(raw);
      return;
    case 'ewbDate':
      out.ewbDate = parseIrpDateTime(raw);
      return;
    case 'ewbValidUntil':
      out.ewbValidUntil = parseIrpDateTime(raw);
      return;
    case 'ewbNo': {
      const no = str(raw)?.replace(/\s+/g, '') ?? null;
      out.ewbNo = no && /^\d{12}$/.test(no) ? no : null;
      return;
    }
    case 'docDate':
      out.docDate = parseIrpDay(raw);
      return;
    case 'docType':
      out.docType = docTypeOf(raw);
      return;
    case 'value': {
      const n = Number(str(raw));
      out.value = Number.isFinite(n) ? n : null;
      return;
    }
    case 'irn':
      out.irn = str(raw)?.toLowerCase() ?? null;
      return;
    case 'sellerGstin':
      out.sellerGstin = str(raw)?.toUpperCase().replace(/\s+/g, '') ?? null;
      return;
    case 'status':
      out.status = str(raw)?.toUpperCase() ?? null;
      return;
    case 'error':
      out.error = errorText(raw);
      return;
    default: {
      const s = str(raw);
      // An `AckNo` read as a JSON number keeps all 15 digits (< 2^53).
      out[field] = s;
    }
  }
}

function errorText(raw: unknown): string | null {
  if (raw == null) return null;
  if (Array.isArray(raw)) {
    const parts = raw
      .map((e) => {
        if (e && typeof e === 'object') {
          const o = e as Record<string, unknown>;
          const code = str(o.ErrorCode ?? o.errorCode ?? o.code);
          const msg = str(o.ErrorMessage ?? o.errorMessage ?? o.message);
          return [code, msg].filter(Boolean).join(': ');
        }
        return str(e) ?? '';
      })
      .filter(Boolean);
    return parts.length ? parts.join('; ') : null;
  }
  if (typeof raw === 'object') return errorText([raw]);
  return str(raw);
}

/** Fill what a row lacks from its signed QR / signed invoice payload. */
function completeFromJwt(out: IrpResponseRow): IrpResponseRow {
  for (const token of [out.signedQrCode, out.signedInvoice]) {
    const data = decodeIrpJwt(token);
    if (!data) continue;
    const doc = (data.DocDtls ?? {}) as Record<string, unknown>;
    const seller = (data.SellerDtls ?? {}) as Record<string, unknown>;
    const val = (data.ValDtls ?? {}) as Record<string, unknown>;
    if (!out.irn && data.Irn) setField(out, 'irn', data.Irn);
    if (!out.docNumber) setField(out, 'docNumber', data.DocNo ?? doc.No);
    if (!out.docType) setField(out, 'docType', data.DocTyp ?? doc.Typ);
    if (!out.docDate) setField(out, 'docDate', data.DocDt ?? doc.Dt);
    if (!out.sellerGstin)
      setField(out, 'sellerGstin', data.SellerGstin ?? seller.Gstin);
    if (!out.ackNo && data.AckNo != null) setField(out, 'ackNo', data.AckNo);
    if (!out.ackDate && data.AckDt != null)
      setField(out, 'ackDate', data.AckDt);
    if (out.value == null)
      setField(out, 'value', data.TotInvVal ?? val.TotInvVal);
  }
  return out;
}

const JSON_KEYS: Record<string, Field> = Object.assign(Object.create(null), {
  Irn: 'irn',
  AckNo: 'ackNo',
  AckDt: 'ackDate',
  SignedQRCode: 'signedQrCode',
  SignedQrCode: 'signedQrCode',
  SignedInvoice: 'signedInvoice',
  Status: 'status',
  CancelDate: 'cancelDate',
  ErrorDetails: 'error',
  ErrorMessage: 'error',
  Error: 'error',
  DocNo: 'docNumber',
  DocTyp: 'docType',
  DocDt: 'docDate',
  SellerGstin: 'sellerGstin',
  TotInvVal: 'value',
  EwbNo: 'ewbNo',
  EwbDt: 'ewbDate',
  EwbValidTill: 'ewbValidUntil',
}) as Record<string, Field>;

function rowFromObject(
  o: Record<string, unknown>,
  row: number,
): IrpResponseRow {
  const out = emptyRow(row);
  for (const [k, v] of Object.entries(o)) {
    const field = JSON_KEYS[k] ?? HEADER_ALIASES[norm(k)];
    if (field && v != null && v !== '') setField(out, field, v);
  }
  const doc = o.DocDtls as Record<string, unknown> | undefined;
  if (doc && typeof doc === 'object') {
    if (!out.docNumber) setField(out, 'docNumber', doc.No);
    if (!out.docType) setField(out, 'docType', doc.Typ);
    if (!out.docDate) setField(out, 'docDate', doc.Dt);
  }
  const seller = o.SellerDtls as Record<string, unknown> | undefined;
  if (seller && typeof seller === 'object' && !out.sellerGstin) {
    setField(out, 'sellerGstin', seller.Gstin);
  }
  // The API's `Status` on a wrapper is 1/0, not ACT/CNL.
  if (out.status === '1' || out.status === '0') out.status = null;
  // A document the IRP already registered (error 2150, "Duplicate IRN")
  // comes back with its existing IRN and acknowledgement under `InfoDtls`:
  // that is the IRN, not a refusal.
  if (!out.irn && Array.isArray(o.InfoDtls)) {
    for (const info of o.InfoDtls as Array<Record<string, unknown>>) {
      const desc = (info?.Desc ?? {}) as Record<string, unknown>;
      if (desc && typeof desc === 'object' && desc.Irn) {
        setField(out, 'irn', desc.Irn);
        if (!out.ackNo && desc.AckNo != null)
          setField(out, 'ackNo', desc.AckNo);
        if (!out.ackDate && desc.AckDt != null)
          setField(out, 'ackDate', desc.AckDt);
        out.error = null;
        break;
      }
    }
  }
  return completeFromJwt(out);
}

/** The API wrapper's `Data` may be a JSON string. */
function unwrapJson(value: unknown, depth = 0): unknown[] {
  if (depth > 3 || value == null) return [];
  if (typeof value === 'string') {
    try {
      return unwrapJson(JSON.parse(value), depth + 1);
    } catch {
      return [];
    }
  }
  if (Array.isArray(value)) {
    return value.flatMap((v) =>
      v && typeof v === 'object' && !looksLikeRow(v as Record<string, unknown>)
        ? unwrapJson(v, depth + 1)
        : [v],
    );
  }
  if (typeof value === 'object') {
    const o = value as Record<string, unknown>;
    if (looksLikeRow(o)) return [o];
    for (const key of WRAPPER_KEYS) {
      if (o[key] != null) return unwrapJson(o[key], depth + 1);
    }
  }
  return [];
}

const WRAPPER_KEYS = [
  'results',
  'Results',
  'data',
  'Data',
  'documents',
  'Documents',
  'items',
];

function looksLikeRow(o: Record<string, unknown>): boolean {
  if (
    'Irn' in o ||
    'AckNo' in o ||
    'SignedQRCode' in o ||
    'DocDtls' in o ||
    'CancelDate' in o
  ) {
    return true;
  }
  // `{ Status, Data, ErrorDetails }` is the API's wrapper unless `Data` is empty.
  const wrapped = WRAPPER_KEYS.some((k) => o[k] != null);
  return 'ErrorDetails' in o && !wrapped;
}

function parseJson(text: string): IrpResponseRow[] {
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw new IrpResponseUnreadable('not JSON');
  }
  return unwrapJson(value)
    .filter((v): v is Record<string, unknown> => !!v && typeof v === 'object')
    .map((o, i) => rowFromObject(o, i + 1));
}

/** RFC 4180 CSV (quoted fields, doubled quotes, CRLF or LF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((v) => v.trim() !== ''));
}

/** Rows of cells → response rows, from the first row that names an IRN column. */
function rowsFromTable(table: unknown[][]): IrpResponseRow[] {
  const headerAt = table
    .slice(0, 15)
    .findIndex((r) => r.some((h) => HEADER_ALIASES[norm(h)] === 'irn'));
  if (headerAt < 0) throw new IrpResponseUnreadable('no IRN column');
  const fields = table[headerAt].map((h) => HEADER_ALIASES[norm(h)] ?? null);
  const out: IrpResponseRow[] = [];
  table.slice(headerAt + 1).forEach((cells, i) => {
    const row = emptyRow(i + 1);
    let any = false;
    fields.forEach((f, c) => {
      const v = cells[c];
      if (!f || v == null || v === '') return;
      any = true;
      setField(row, f, v);
    });
    if (any) out.push(completeFromJwt(row));
  });
  return out;
}

async function parseXlsx(buffer: Buffer): Promise<IrpResponseRow[]> {
  // A zip that inflates past the cap is refused before ExcelJS opens it.
  if (!xlsxWithinLimits(buffer))
    throw new IrpResponseUnreadable('xlsx too big');
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new IrpResponseUnreadable('not XLSX');
  }
  for (const ws of wb.worksheets) {
    const table: unknown[][] = [];
    ws.eachRow({ includeEmpty: false }, (r) => {
      const values = r.values as unknown[];
      // exceljs rows are 1-based: index 0 is empty.
      table.push(
        values
          .slice(1)
          .map((v) =>
            v && typeof v === 'object' && 'result' in v
              ? (v as { result: unknown }).result
              : v,
          ),
      );
    });
    try {
      return rowsFromTable(table);
    } catch (e) {
      if (!(e instanceof IrpResponseUnreadable)) throw e;
    }
  }
  throw new IrpResponseUnreadable('no IRN column');
}

/**
 * Parse an IRP response file. Throws {@link IrpResponseUnreadable} when the
 * file is none of the formats or holds no row; rows with nothing usable are
 * kept (the import reports them per row).
 */
export async function parseIrpResponse(
  buffer: Buffer,
  fileName = '',
): Promise<IrpResponseRow[]> {
  const name = fileName.toLowerCase();
  const zip = buffer.length > 3 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  let rows: IrpResponseRow[];
  if (zip || name.endsWith('.xlsx')) rows = await parseXlsx(buffer);
  else {
    const text = buffer.toString('utf8');
    const first = text.replace(/^﻿/, '').trimStart()[0];
    if (first === '{' || first === '[' || name.endsWith('.json'))
      rows = parseJson(text);
    else rows = rowsFromTable(parseCsv(text));
  }
  if (rows.length === 0) throw new IrpResponseUnreadable('no rows');
  if (rows.length > MAX_ROWS) throw new IrpResponseUnreadable('too many rows');
  return rows.map((r) => ({
    ...r,
    irn: r.irn && isEinvoiceIrn(r.irn) ? r.irn.toLowerCase() : r.irn,
  }));
}
