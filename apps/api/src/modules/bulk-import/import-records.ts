import { Prisma } from '@prisma/client';
import {
  IMPORT_FIELDS,
  type ImportEntity,
  type ImportFieldDef,
  type ImportMapping,
} from '@ocopus/domain';
import {
  isScientificCode,
  parseAmount,
  parseCode,
  parseDateKey,
  parseInteger,
  parsePercent,
  type SheetRow,
} from 'src/lib/spreadsheet';

/**
 * RX-16: one sheet row read through the column mapping into typed values,
 * with the problems found on the way. Pure.
 *
 * A problem is a code (+ the field, + non-personal params) the screen words
 * in the person's language; it never carries a cell's value, so a phone
 * number can't travel inside an error.
 */

export type RowIssueCode =
  | 'required'
  | 'number_invalid'
  | 'number_too_large'
  | 'percent_invalid'
  | 'integer_invalid'
  | 'date_invalid'
  | 'scientific_code'
  | 'too_long'
  | 'negative'
  | 'barcode_check_digit'
  | 'price_above_mrp'
  | 'duplicate_in_file'
  | 'axis_missing'
  | 'axis_mismatch'
  | 'variant_limit'
  | 'code_taken'
  | 'codes_split'
  | 'combo_item'
  | 'brand_item'
  | 'phone_invalid'
  | 'email_invalid'
  | 'gstin_invalid'
  | 'pincode_invalid'
  | 'stock_item_missing'
  | 'stock_item_unusable'
  | 'opening_exists'
  | 'other_outlet'
  | 'qty_not_positive'
  | 'cost_missing'
  | 'value_mismatch'
  | 'balance_side'
  | 'opening_locked'
  | 'opening_posted'
  | 'opening_too_many'
  | 'books_off'
  | 'name_taken'
  | 'code_conflict'
  | 'brand_managed'
  | 'invalid'
  | 'image_url_invalid'
  | 'image_url_too_many'
  | 'write_failed';

export interface RowIssue {
  code: RowIssueCode;
  field?: string;
  /** Non-personal details only (a row number, a limit, a product name). */
  params?: Record<string, string | number>;
}

export type FieldValue = string | number | null;

export interface ImportRecord {
  /** The row's number in the file. */
  line: number;
  /** Typed values by field key (`null` = blank or unreadable). */
  v: Record<string, FieldValue>;
  /** Raw Dr/Cr side read off an amount cell (`12,345 Dr`). */
  sides: Record<string, 'dr' | 'cr'>;
  issues: RowIssue[];
}

const TEXT_MAX = 200;
const CODE_MAX = 64;

/**
 * Decimals each kind keeps (rounded half up on the decimal string, never in
 * float) and the largest value the columns they land in can hold: money is
 * `Decimal(14,2)`, a stock cost `Decimal(14,6)` per base unit, quantities
 * `Decimal(14,3)` in base units (a kg is 1,000 g). A bigger number is a row
 * error, never a database overflow halfway through a batch.
 */
const NUMBER_RULES = {
  money: { dp: 2, max: 9_999_999_999 },
  cost: { dp: 6, max: 9_999_999 },
  quantity: { dp: 3, max: 1_000_000 },
} as const;

function roundTo(value: string, dp: number): number {
  return new Prisma.Decimal(value)
    .toDecimalPlaces(dp, Prisma.Decimal.ROUND_HALF_UP)
    .toNumber();
}

function readField(
  def: ImportFieldDef,
  raw: string,
  rec: ImportRecord,
): FieldValue {
  const s = raw.trim();
  if (!s) return null;
  const bad = (code: RowIssueCode, params?: RowIssue['params']): FieldValue => {
    rec.issues.push({ code, field: def.key, ...(params && { params }) });
    return null;
  };
  switch (def.kind) {
    case 'money':
    case 'cost':
    case 'quantity': {
      const a = parseAmount(s);
      if (!a) return bad('number_invalid');
      if (a.side) rec.sides[def.key] = a.side;
      const rule = NUMBER_RULES[def.kind];
      const n = roundTo(a.value, rule.dp);
      return Math.abs(n) > rule.max
        ? bad('number_too_large', { max: rule.max })
        : n;
    }
    case 'percent': {
      const p = parsePercent(s);
      return p === null || p < 0 || p > 100 ? bad('percent_invalid') : p;
    }
    case 'integer': {
      const n = parseInteger(s);
      return n === null || n < 0 ? bad('integer_invalid') : n;
    }
    case 'date':
      return parseDateKey(s) ?? bad('date_invalid');
    case 'code': {
      if (isScientificCode(s)) return bad('scientific_code');
      const c = parseCode(s);
      return c && c.length > CODE_MAX ? bad('too_long', { max: CODE_MAX }) : c;
    }
    case 'phone':
    case 'email':
      return s;
    case 'urls':
      // Split and checked by the item planner (bad URLs are warnings).
      return s;
    case 'text':
      return s.length > TEXT_MAX
        ? bad('too_long', { max: TEXT_MAX })
        : s.replace(/\s+/g, ' ');
  }
}

/** The rows of a sheet as records of `entity` (required fields checked). */
export function readRecords(
  entity: ImportEntity,
  rows: readonly SheetRow[],
  mapping: ImportMapping,
): ImportRecord[] {
  const defs = IMPORT_FIELDS[entity];
  return rows.map((row) => {
    const rec: ImportRecord = { line: row.line, v: {}, sides: {}, issues: [] };
    for (const def of defs) {
      const col = mapping[def.key];
      const raw = col === undefined ? '' : (row.cells[col] ?? '');
      rec.v[def.key] = readField(def, raw, rec);
      if (
        def.required &&
        rec.v[def.key] === null &&
        !rec.issues.some((i) => i.field === def.key)
      ) {
        rec.issues.push({ code: 'required', field: def.key });
      }
    }
    return rec;
  });
}

export const text = (r: ImportRecord, key: string): string | null => {
  const v = r.v[key];
  return typeof v === 'string' && v !== '' ? v : null;
};

export const num = (r: ImportRecord, key: string): number | null => {
  const v = r.v[key];
  return typeof v === 'number' ? v : null;
};

/** GS1 mod-10 check digit (EAN-8, UPC-A, EAN-13, GTIN-14). */
export function validGtin(code: string): boolean {
  if (!/^\d{8}$|^\d{12,14}$/.test(code)) return false;
  const digits = [...code].map(Number);
  const check = digits.pop();
  const sum = digits
    .reverse()
    .reduce((s, d, i) => s + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

/** The catalog's barcode format for a code: `EAN13`/`EAN8` when it is one, else none. */
export function barcodeFormatOf(code: string): 'EAN13' | 'EAN8' | undefined {
  if (/^\d{13}$/.test(code) && validGtin(code)) return 'EAN13';
  if (/^\d{8}$/.test(code) && validGtin(code)) return 'EAN8';
  return undefined;
}

/** Marks rows whose `key` value appears earlier in the file (case-insensitive). */
export function flagDuplicates(
  records: readonly ImportRecord[],
  keyOf: (r: ImportRecord) => string | null,
  field: string,
): void {
  const first = new Map<string, number>();
  for (const r of records) {
    const k = keyOf(r)?.toLowerCase();
    if (!k) continue;
    const at = first.get(k);
    if (at === undefined) first.set(k, r.line);
    else
      r.issues.push({ code: 'duplicate_in_file', field, params: { line: at } });
  }
}
