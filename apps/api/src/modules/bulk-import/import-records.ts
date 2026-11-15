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
  /** ML-5 brand import: an outlet sells this code as its own item. */
  | 'outlet_item'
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

/** One cell being read: its trimmed text and how to report a problem. */
interface Cell {
  s: string;
  kind: ImportFieldDef['kind'];
  bad: (code: RowIssueCode, params?: RowIssue['params']) => FieldValue;
  side: (side: 'dr' | 'cr') => void;
}

const inRange = (n: number | null, max: number) =>
  n !== null && n >= 0 && n <= max;

function readNumber(c: Cell): FieldValue {
  const a = parseAmount(c.s);
  if (!a) return c.bad('number_invalid');
  if (a.side) c.side(a.side);
  const rule = NUMBER_RULES[c.kind as keyof typeof NUMBER_RULES];
  const n = roundTo(a.value, rule.dp);
  return Math.abs(n) > rule.max
    ? c.bad('number_too_large', { max: rule.max })
    : n;
}

function readPercent(c: Cell): FieldValue {
  const p = parsePercent(c.s);
  return inRange(p, 100) ? p : c.bad('percent_invalid');
}

function readInteger(c: Cell): FieldValue {
  const n = parseInteger(c.s);
  return inRange(n, Number.MAX_SAFE_INTEGER) ? n : c.bad('integer_invalid');
}

function readCode(c: Cell): FieldValue {
  if (isScientificCode(c.s)) return c.bad('scientific_code');
  const code = parseCode(c.s);
  return (code?.length ?? 0) > CODE_MAX
    ? c.bad('too_long', { max: CODE_MAX })
    : code;
}

function readText(c: Cell): FieldValue {
  return c.s.length > TEXT_MAX
    ? c.bad('too_long', { max: TEXT_MAX })
    : c.s.replace(/\s+/g, ' ');
}

/**
 * How each kind is read. Phones, emails and image URLs are kept as typed:
 * the planners check them (a bad URL is only a warning).
 */
const READERS: Record<ImportFieldDef['kind'], (c: Cell) => FieldValue> = {
  money: readNumber,
  cost: readNumber,
  quantity: readNumber,
  percent: readPercent,
  integer: readInteger,
  date: (c) => parseDateKey(c.s) ?? c.bad('date_invalid'),
  code: readCode,
  phone: (c) => c.s,
  email: (c) => c.s,
  urls: (c) => c.s,
  text: readText,
};

function readField(
  def: ImportFieldDef,
  raw: string,
  rec: ImportRecord,
): FieldValue {
  const s = raw.trim();
  if (!s) return null;
  return READERS[def.kind]({
    s,
    kind: def.kind,
    bad: (code, params) => {
      rec.issues.push({ code, field: def.key, ...(params && { params }) });
      return null;
    },
    side: (side) => {
      rec.sides[def.key] = side;
    },
  });
}

/** A required field left blank (and not already reported unreadable). */
const blankRequired = (def: ImportFieldDef, rec: ImportRecord) =>
  def.required &&
  rec.v[def.key] === null &&
  !rec.issues.some((i) => i.field === def.key);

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
      if (blankRequired(def, rec)) {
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
