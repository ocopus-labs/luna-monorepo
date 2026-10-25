import ExcelJS from 'exceljs';
import { xlsxWithinLimits } from '../../utils/xlsx-guard';
import type { EwayBillDocType } from '@ocopus/domain';
import {
  parseCsv,
  parseIrpDateTime,
  parseIrpDay,
} from '../../einvoice/irp/irp-response';

/**
 * RX-25: read what the e-way bill portal gives back, so Luna can store each
 * document's e-way bill number, date and validity.
 *
 * Formats read (docs/tax/eway-bill-bulk.md):
 *  - **JSON**: the portal's per-document response (`ewayBillNo`,
 *    `ewayBillDate`, `validUpto`, the NIC API's own names; `EwbNo`, `EwbDt`,
 *    `EwbValidTill` as the IRP returns them), one object, an array, or
 *    wrapped (`{ data | results | billLists | ... : [...] }`); a vehicle
 *    update (`vehUpdDate`, `validUpto`); a cancellation (`cancelDate`); an
 *    error entry (`error` / `errorCodes` / `ErrorDetails` with `docNo`).
 *  - **CSV / XLSX**: the portal's bulk result sheet. The header row is found
 *    in the first rows and matched by name, case and punctuation ignored
 *    (`EWB No`, `E-Way Bill No.`, `EWB Date`, `Valid Upto`, `Doc No`,
 *    `Document Type`, `Errors`, ...), so a renamed or re-ordered column
 *    still reads.
 *
 * NIC writes its dates `25/09/2018  10:30:00 AM` and even `12.00:00 PM`;
 * they are read as India time. Pure apart from parsing; never logs a row
 * (rows can carry the buyer's GSTIN and the vehicle).
 */

export interface EwbResponseRow {
  /** 1-based row in the file (data rows). */
  row: number;
  ewbNo: string | null;
  ewbDate: Date | null;
  validUntil: Date | null;
  docNumber: string | null;
  docType: EwayBillDocType | null;
  /** `YYYY-MM-DD`. */
  docDate: string | null;
  sellerGstin: string | null;
  /** `totInvValue` the bill was made for. */
  value: number | null;
  /** `ACT` | `CNL` | other, upper-cased. */
  status: string | null;
  cancelDate: Date | null;
  /** The portal's refusal (code: message). */
  error: string | null;
  /** A Part-B response: when the vehicle was updated. */
  vehicleUpdatedAt: Date | null;
}

export class EwbResponseUnreadable extends Error {}

const MAX_ROWS = 2000;

type Field = Exclude<keyof EwbResponseRow, 'row'>;

const norm = (h: unknown) =>
  (typeof h === 'string' || typeof h === 'number' ? String(h) : '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

// Null-prototype maps: a header or key named `constructor` or `__proto__`
// is no field.
const HEADER_ALIASES: Record<string, Field> = Object.create(null) as Record<
  string,
  Field
>;
const alias = (field: Field, ...names: string[]) => {
  for (const n of names) HEADER_ALIASES[n] = field;
};
alias(
  'ewbNo',
  'ewbno',
  'ewbnumber',
  'ewaybillno',
  'ewaybillnumber',
  'ewaybill',
  'eway',
  'ewayno',
);
alias(
  'ewbDate',
  'ewbdate',
  'ewbdt',
  'ewaybilldate',
  'ewbgenerateddate',
  'ewbgendate',
  'generateddate',
  'generatedon',
  'gendate',
);
alias(
  'validUntil',
  'validupto',
  'validuntil',
  'validtill',
  'validity',
  'ewbvalidtill',
  'validuptodate',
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
alias('docType', 'doctype', 'documenttype', 'doctyp');
alias('docDate', 'docdate', 'docdt', 'documentdate', 'invoicedate');
alias(
  'sellerGstin',
  'usergstin',
  'fromgstin',
  'suppliergstin',
  'gstinofsupplier',
  'generatorgstin',
  'gengstin',
);
alias('value', 'totinvvalue', 'totalinvoicevalue', 'invoicevalue', 'totinvval');
alias('status', 'status', 'ewbstatus');
alias('cancelDate', 'canceldate', 'cancelleddate', 'cancellationdate');
alias(
  'error',
  'error',
  'errors',
  'errormessage',
  'errordetails',
  'errordesc',
  'errordescription',
  'errorcodes',
);
alias(
  'vehicleUpdatedAt',
  'vehupddate',
  'vehicleupdateddate',
  'vehicleupdatedate',
  'vehicleupdatedon',
  'updateddate',
);

const JSON_KEYS: Record<string, Field> = Object.assign(Object.create(null), {
  ewayBillNo: 'ewbNo',
  ewbNo: 'ewbNo',
  ewbno: 'ewbNo',
  EwbNo: 'ewbNo',
  ewayBillDate: 'ewbDate',
  EwbDt: 'ewbDate',
  validUpto: 'validUntil',
  EwbValidTill: 'validUntil',
  docNo: 'docNumber',
  DocNo: 'docNumber',
  docType: 'docType',
  DocTyp: 'docType',
  docDate: 'docDate',
  DocDt: 'docDate',
  userGstin: 'sellerGstin',
  fromGstin: 'sellerGstin',
  totInvValue: 'value',
  status: 'status',
  Status: 'status',
  cancelDate: 'cancelDate',
  error: 'error',
  errorCodes: 'error',
  ErrorDetails: 'error',
  ErrorMessage: 'error',
  vehUpdDate: 'vehicleUpdatedAt',
}) as Record<string, Field>;

const str = (v: unknown): string | null => {
  if (v == null) return null;
  if (typeof v === 'object' && v && 'text' in v) {
    return str((v as { text: unknown }).text);
  }
  if (typeof v === 'object' && v && 'richText' in v) {
    const parts = (v as { richText: Array<{ text?: string }> }).richText;
    return str(parts.map((p) => p.text ?? '').join(''));
  }
  if (v instanceof Date) return v.toISOString();
  if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean')
    return null;
  const s = String(v).trim();
  return s ? s : null;
};

/** NIC's `26/09/2018  12.00:00 PM` → `26/09/2018 12:00:00 PM`, read as India time. */
export function parseEwbDateTime(v: unknown): Date | null {
  if (v instanceof Date) return parseIrpDateTime(v);
  const s = str(v);
  if (!s) return null;
  return parseIrpDateTime(
    s.replace(/\s+/g, ' ').replace(/(\d{1,2})\.(\d{2})(:\d{2})/, '$1:$2$3'),
  );
}

const docTypeOf = (v: unknown): EwayBillDocType | null => {
  const s = norm(v);
  if (s === 'inv' || s === 'invoice' || s === 'taxinvoice') return 'INV';
  if (s === 'chl' || s === 'challan' || s === 'deliverychallan') return 'CHL';
  if (s === 'bil' || s === 'billofsupply') return 'BIL';
  if (s === 'oth' || s === 'others') return 'OTH';
  return null;
};

function emptyRow(row: number): EwbResponseRow {
  return {
    row,
    ewbNo: null,
    ewbDate: null,
    validUntil: null,
    docNumber: null,
    docType: null,
    docDate: null,
    sellerGstin: null,
    value: null,
    status: null,
    cancelDate: null,
    error: null,
    vehicleUpdatedAt: null,
  };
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
  if (typeof raw === 'object') {
    const o = raw as Record<string, unknown>;
    // NIC: `{ "error": { "errorCodes": "240,312" } }`.
    if (o.errorCodes != null) return `Error ${str(o.errorCodes) ?? ''}`.trim();
    return errorText([raw]);
  }
  return str(raw);
}

function setField(out: EwbResponseRow, field: Field, raw: unknown): void {
  switch (field) {
    case 'ewbNo': {
      // A JSON number keeps all 12 digits (< 2^53); a sheet may space them.
      const s = str(raw)?.replace(/[\s-]/g, '') ?? null;
      out.ewbNo = s;
      return;
    }
    case 'ewbDate':
    case 'validUntil':
    case 'cancelDate':
    case 'vehicleUpdatedAt':
      out[field] = parseEwbDateTime(raw);
      return;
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
    case 'sellerGstin':
      out.sellerGstin = str(raw)?.toUpperCase().replace(/\s+/g, '') ?? null;
      return;
    case 'status': {
      const s = str(raw)?.toUpperCase() ?? null;
      // The API's wrapper `status` is 1/0, not ACT/CNL.
      out.status = s === '1' || s === '0' ? null : s;
      return;
    }
    case 'error':
      out.error = errorText(raw);
      return;
    default: {
      out.docNumber = str(raw);
    }
  }
}

const WRAPPER_KEYS = [
  'data',
  'Data',
  'results',
  'Results',
  'billLists',
  'ewayBills',
  'documents',
  'items',
];

function looksLikeRow(o: Record<string, unknown>): boolean {
  return Object.keys(o).some(
    (k) =>
      (JSON_KEYS[k] ?? HEADER_ALIASES[norm(k)]) === 'ewbNo' ||
      k === 'docNo' ||
      k === 'DocNo' ||
      k === 'vehUpdDate',
  );
}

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
    return (value as unknown[]).flatMap((v): unknown[] =>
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

function rowFromObject(
  o: Record<string, unknown>,
  row: number,
): EwbResponseRow {
  const out = emptyRow(row);
  for (const [k, v] of Object.entries(o)) {
    const field = JSON_KEYS[k] ?? HEADER_ALIASES[norm(k)];
    if (field && v != null && v !== '') setField(out, field, v);
  }
  return out;
}

function parseJson(text: string): EwbResponseRow[] {
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new EwbResponseUnreadable('not JSON');
  }
  return unwrapJson(value)
    .filter((v): v is Record<string, unknown> => !!v && typeof v === 'object')
    .map((o, i) => rowFromObject(o, i + 1));
}

/** Rows of cells → response rows, from the first row naming an EWB or document column. */
function rowsFromTable(table: unknown[][]): EwbResponseRow[] {
  const headerAt = table.slice(0, 15).findIndex((r) => {
    const fields = r.map((h) => HEADER_ALIASES[norm(h)]);
    return (
      fields.includes('ewbNo') ||
      (fields.includes('docNumber') && fields.includes('error'))
    );
  });
  if (headerAt < 0) throw new EwbResponseUnreadable('no EWB column');
  const fields = table[headerAt].map((h) => HEADER_ALIASES[norm(h)] ?? null);
  const out: EwbResponseRow[] = [];
  table.slice(headerAt + 1).forEach((cells, i) => {
    const row = emptyRow(i + 1);
    let any = false;
    fields.forEach((f, c) => {
      const v = cells[c];
      if (!f || v == null || v === '') return;
      any = true;
      setField(row, f, v);
    });
    if (any) out.push(row);
  });
  return out;
}

async function parseXlsx(buffer: Buffer): Promise<EwbResponseRow[]> {
  // A zip that inflates past the cap is refused before ExcelJS opens it.
  if (!xlsxWithinLimits(buffer))
    throw new EwbResponseUnreadable('xlsx too big');
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new EwbResponseUnreadable('not XLSX');
  }
  for (const ws of wb.worksheets) {
    const table: unknown[][] = [];
    ws.eachRow({ includeEmpty: false }, (r) => {
      const values = r.values as unknown[];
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
      if (!(e instanceof EwbResponseUnreadable)) throw e;
    }
  }
  throw new EwbResponseUnreadable('no EWB column');
}

/**
 * Parse an e-way bill portal result. Throws {@link EwbResponseUnreadable}
 * when the file is none of the formats or has no row; rows with nothing
 * usable are kept (the import reports them per row).
 */
export async function parseEwbResponse(
  buffer: Buffer,
  fileName = '',
): Promise<EwbResponseRow[]> {
  const name = fileName.toLowerCase();
  const zip = buffer.length > 3 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  let rows: EwbResponseRow[];
  if (zip || name.endsWith('.xlsx')) rows = await parseXlsx(buffer);
  else {
    const text = buffer.toString('utf8');
    const first = text.replace(/^\uFEFF/, '').trimStart()[0];
    if (first === '{' || first === '[' || name.endsWith('.json'))
      rows = parseJson(text);
    else rows = rowsFromTable(parseCsv(text));
  }
  if (rows.length === 0) throw new EwbResponseUnreadable('no rows');
  if (rows.length > MAX_ROWS) throw new EwbResponseUnreadable('too many rows');
  return rows;
}
