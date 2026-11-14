/**
 * Menu CSV import (PRD 02 ONB-FR-16): RFC 4180 parsing (quoted fields,
 * embedded commas, doubled quotes, CRLF/LF, optional header row
 * `name,price,category,description`, in any order since CQ-13) and a per-row
 * check before anything is sent. Only valid rows are imported; columns it
 * doesn't read are reported (CQ-13), never dropped silently.
 */

/** A read position in the pasted text. */
interface Cursor {
  readonly input: string;
  at: number;
}

/** A quoted field's body from the opening quote; `""` is a quote. Leaves the cursor after the closing quote. */
function readQuoted(c: Cursor): string {
  let field = '';
  c.at += 1;
  while (c.at < c.input.length) {
    const ch = c.input[c.at]!;
    if (ch !== '"') {
      field += ch;
      c.at += 1;
    } else if (c.input[c.at + 1] === '"') {
      field += '"';
      c.at += 2;
    } else {
      c.at += 1;
      return field;
    }
  }
  return field;
}

const CR = String.fromCharCode(13);
const LF = String.fromCharCode(10);
const BREAKS = [',', CR, LF];

/** Unquoted text up to the next comma or line break (a quote here is literal). */
function readBare(c: Cursor): string {
  const start = c.at;
  while (c.at < c.input.length && !BREAKS.includes(c.input[c.at]!)) c.at += 1;
  return c.input.slice(start, c.at);
}

function readField(c: Cursor): string {
  const quoted = c.input[c.at] === '"' ? readQuoted(c) : '';
  return quoted + readBare(c);
}

/** Past one line break (CRLF counts as one). */
function skipLineBreak(c: Cursor): void {
  c.at += c.input[c.at] === CR && c.input[c.at + 1] === LF ? 2 : 1;
}

const isBlankRow = (row: readonly string[]) => row.length === 1 && row[0]!.trim() === '';

/** Parse CSV text into rows of fields. Blank lines are dropped. */
export function parseCsv(text: string): string[][] {
  const c: Cursor = { input: text.charCodeAt(0) === 0xfeff ? text.slice(1) : text, at: 0 };
  const rows: string[][] = [];
  let row: string[] = [];
  while (c.at < c.input.length) {
    row.push(readField(c));
    if (c.input[c.at] === ',') {
      c.at += 1;
      continue;
    }
    if (!isBlankRow(row)) rows.push(row);
    row = [];
    skipLineBreak(c);
  }
  // Text ending in a comma ends with an empty field.
  if (row.length > 0) rows.push([...row, '']);
  return rows;
}

export interface MenuCsvRow {
  /** 1-based line in the pasted text (after the header, if any). */
  readonly line: number;
  readonly name: string;
  readonly priceText: string;
  readonly price: number | null;
  readonly category: string;
  readonly description: string;
  /**
   * i18n PR 4: the optional `name_hi`, `name_mr`, `description_hi` and
   * `description_mr` columns (only with a header row). A description without
   * its name is ignored.
   */
  readonly translations?: {
    readonly hi?: { readonly name: string; readonly description?: string };
    readonly mr?: { readonly name: string; readonly description?: string };
  };
  readonly errors: readonly string[];
}

const PRICE_RE = /^\d+(\.\d{1,2})?$/;
export const DEFAULT_CSV_CATEGORY = 'General';

/** Validate a price typed in rupees: digits, up to 2 decimals, more than 0. */
export function parsePrice(text: string): number | null {
  const t = text.trim().replace(/^₹\s*/, '').replace(/,/g, '');
  if (!PRICE_RE.test(t)) return null;
  const n = Number(t);
  return n > 0 ? n : null;
}

/**
 * Header names read by the setup import (CQ-13): a header row may put them in
 * any order. Anything else in the header is reported, never silently
 * dropped: the full import (Settings › Import, RX-16) reads sizes, colours,
 * barcodes, MRP, HSN and GST; this one doesn't.
 */
const HEADER_ALIASES = {
  name: ['name', 'item', 'item name', 'product', 'product name'],
  price: ['price', 'selling price', 'rate'],
  category: ['category'],
  description: ['description'],
} as const;
const TRANSLATION_HEADERS = ['name_hi', 'description_hi', 'name_mr', 'description_mr'];
/** Columns a shop or kitchen sheet often has, which mark a row as a header. */
const KNOWN_OTHER_HEADERS = new Set([
  'hsn',
  'hsn code',
  'sac',
  'gst',
  'gst %',
  'gst rate',
  'tax',
  'tax rate',
  'veg',
  'veg/non-veg',
  'mrp',
  'barcode',
  'ean',
  'sku',
  'size',
  'sizes',
  'colour',
  'colours',
  'color',
  'colors',
  'style',
  'style code',
  'brand',
  'stock',
  'quantity',
  'qty',
  'cost',
  'unit',
]);
/** Without a header the first four columns are name, price, category, description. */
const POSITIONAL = { name: 0, price: 1, category: 2, description: 3 } as const;
type Field = keyof typeof POSITIONAL;

interface CsvLayout {
  readonly hasHeader: boolean;
  readonly at: Readonly<Record<Field, number>>;
  readonly translations: {
    readonly hi: { readonly name: number; readonly description: number };
    readonly mr: { readonly name: number; readonly description: number };
  };
  /** Header names this import doesn't read, as typed. */
  readonly ignoredColumns: readonly string[];
}

const indexOfAny = (cells: readonly string[], names: readonly string[]) =>
  cells.findIndex((c) => names.includes(c));

function readLayout(first: readonly string[]): CsvLayout {
  const cells = first.map((c) => c.trim().toLowerCase());
  const at = {
    name: indexOfAny(cells, HEADER_ALIASES.name),
    price: indexOfAny(cells, HEADER_ALIASES.price),
    category: indexOfAny(cells, HEADER_ALIASES.category),
    description: indexOfAny(cells, HEADER_ALIASES.description),
  };
  const hasHeader =
    at.name >= 0 &&
    (at.price >= 0 || cells.length === 1 || cells.some((c) => KNOWN_OTHER_HEADERS.has(c)));
  const col = (name: string) => (hasHeader ? cells.indexOf(name) : -1);
  const read = new Set<number>([...Object.values(at), ...TRANSLATION_HEADERS.map(col)]);
  return {
    hasHeader,
    at: hasHeader ? at : POSITIONAL,
    translations: {
      hi: { name: col('name_hi'), description: col('description_hi') },
      mr: { name: col('name_mr'), description: col('description_mr') },
    },
    ignoredColumns: hasHeader
      ? first.map((c, i) => (read.has(i) ? '' : c.trim())).filter(Boolean)
      : [],
  };
}

/** Cells past the four positional columns that hold something (no header only). */
function unnamedExtraColumns(rows: readonly string[][]): number {
  let widest = 0;
  for (const cells of rows) {
    cells.forEach((c, i) => {
      if (c.trim() !== '') widest = Math.max(widest, i + 1);
    });
  }
  return Math.max(0, widest - 4);
}

const cell = (cells: readonly string[], index: number) =>
  index >= 0 ? (cells[index] ?? '').trim() : '';

type Translations = NonNullable<MenuCsvRow['translations']>;

function readTranslations(
  cells: readonly string[],
  layout: CsvLayout,
  errors: string[],
): Translations {
  const translations: { hi?: Translations['hi']; mr?: Translations['mr'] } = {};
  for (const locale of ['hi', 'mr'] as const) {
    const at = layout.translations[locale];
    const tName = cell(cells, at.name).normalize('NFC');
    const tDesc = cell(cells, at.description).normalize('NFC');
    if (!tName) continue;
    if (tName.length > 100) errors.push(`name_${locale} is longer than 100 characters`);
    if (tDesc.length > 500) errors.push(`description_${locale} is longer than 500 characters`);
    translations[locale] = tDesc ? { name: tName, description: tDesc } : { name: tName };
  }
  return translations;
}

interface RowDraft {
  readonly name: string;
  readonly priceText: string;
  readonly price: number | null;
  readonly category: string;
  readonly description: string;
}

const LIMITS = {
  name: { max: 100, what: 'Name' },
  category: { max: 50, what: 'Category' },
  description: { max: 500, what: 'Description' },
} as const;

function overLimit(row: RowDraft, key: keyof typeof LIMITS): string | null {
  const { max, what } = LIMITS[key];
  return row[key].length > max ? `${what} is longer than ${max} characters` : null;
}

function priceError(row: RowDraft): string | null {
  if (!row.priceText) return 'Price is missing';
  return row.price === null ? 'Price must be a number above 0, like 120 or 99.50' : null;
}

/** The row's problems, in the order the preview lists them. */
function rowErrors(row: RowDraft): string[] {
  return [
    row.name ? overLimit(row, 'name') : 'Name is missing',
    priceError(row),
    overLimit(row, 'category'),
    overLimit(row, 'description'),
  ].filter((e): e is string => e !== null);
}

function readRow(cells: readonly string[], idx: number, layout: CsvLayout): MenuCsvRow {
  const name = cell(cells, layout.at.name);
  const priceText = cell(cells, layout.at.price);
  const category = cell(cells, layout.at.category) || DEFAULT_CSV_CATEGORY;
  const description = cell(cells, layout.at.description);
  const price = parsePrice(priceText);
  const errors = rowErrors({ name, priceText, price, category, description });
  const translations = readTranslations(cells, layout, errors);
  return {
    line: idx + 1,
    name,
    priceText,
    price,
    category,
    description,
    ...(Object.keys(translations).length > 0 && { translations }),
    errors,
  };
}

export interface MenuCsvParse {
  readonly rows: MenuCsvRow[];
  readonly hasHeader: boolean;
  /**
   * CQ-13: header columns this import doesn't read (`hsn`, `size`, `mrp`, …),
   * as typed. The UI says so and points at Settings › Import.
   */
  readonly ignoredColumns: readonly string[];
  /** Without a header: how many filled columns past the fourth are not read. */
  readonly unreadColumns: number;
}

export function parseMenuCsv(text: string): MenuCsvParse {
  const raw = parseCsv(text);
  const layout = readLayout(raw[0] ?? []);
  const body = layout.hasHeader ? raw.slice(1) : raw;
  return {
    rows: body.map((cells, idx) => readRow(cells, idx, layout)),
    hasHeader: layout.hasHeader,
    ignoredColumns: layout.ignoredColumns,
    unreadColumns: layout.hasHeader ? layout.ignoredColumns.length : unnamedExtraColumns(body),
  };
}
