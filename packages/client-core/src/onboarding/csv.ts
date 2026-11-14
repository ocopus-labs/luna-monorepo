/**
 * Menu CSV import (PRD 02 ONB-FR-16): RFC 4180 parsing (quoted fields,
 * embedded commas, doubled quotes, CRLF/LF, optional header row
 * `name,price,category,description`, in any order since CQ-13) and a per-row
 * check before anything is sent. Only valid rows are imported; columns it
 * doesn't read are reported (CQ-13), never dropped silently.
 */

/** Parse CSV text into rows of fields. Blank lines are dropped. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  const endField = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    endField();
    if (!(row.length === 1 && row[0]!.trim() === '')) rows.push(row);
    row = [];
  };

  while (i < input.length) {
    const ch = input[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === ',') {
      endField();
    } else if (ch === '\n' || ch === '\r') {
      endRow();
      if (ch === '\r' && input[i + 1] === '\n') i += 1;
    } else {
      field += ch;
    }
    i += 1;
  }
  if (field.length > 0 || row.length > 0) endRow();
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

const tooLong = (text: string, max: number, what: string): string | null =>
  text.length > max ? `${what} is longer than ${max} characters` : null;

function nameError(name: string): string | null {
  return name ? tooLong(name, 100, 'Name') : 'Name is missing';
}

function priceError(priceText: string, price: number | null): string | null {
  if (!priceText) return 'Price is missing';
  return price === null ? 'Price must be a number above 0, like 120 or 99.50' : null;
}

function readRow(cells: readonly string[], idx: number, layout: CsvLayout): MenuCsvRow {
  const name = cell(cells, layout.at.name);
  const priceText = cell(cells, layout.at.price);
  const category = cell(cells, layout.at.category) || DEFAULT_CSV_CATEGORY;
  const description = cell(cells, layout.at.description);
  const price = parsePrice(priceText);
  const errors = [
    nameError(name),
    priceError(priceText, price),
    tooLong(category, 50, 'Category'),
    tooLong(description, 500, 'Description'),
  ].filter((e): e is string => e !== null);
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
