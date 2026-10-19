/**
 * Menu CSV import (PRD 02 ONB-FR-16): RFC 4180 parsing (quoted fields,
 * embedded commas, doubled quotes, CRLF/LF, optional header row
 * `name,price,category,description`) and a per-row check before anything is
 * sent. Only valid rows are imported.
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

export function parseMenuCsv(text: string): { rows: MenuCsvRow[]; hasHeader: boolean } {
  const raw = parseCsv(text);
  const first = raw[0]?.map((c) => c.trim().toLowerCase()) ?? [];
  const hasHeader = first[0] === 'name' && (first[1] === 'price' || first.length === 1);
  const body = hasHeader ? raw.slice(1) : raw;
  const col = (name: string) => (hasHeader ? first.indexOf(name) : -1);
  const extra = {
    hi: { name: col('name_hi'), description: col('description_hi') },
    mr: { name: col('name_mr'), description: col('description_mr') },
  };
  const rows = body.map((cells, idx): MenuCsvRow => {
    const name = (cells[0] ?? '').trim();
    const priceText = (cells[1] ?? '').trim();
    const category = (cells[2] ?? '').trim() || DEFAULT_CSV_CATEGORY;
    const description = (cells[3] ?? '').trim();
    const price = parsePrice(priceText);
    const errors: string[] = [];
    if (!name) errors.push('Name is missing');
    else if (name.length > 100) errors.push('Name is longer than 100 characters');
    if (!priceText) errors.push('Price is missing');
    else if (price === null) errors.push('Price must be a number above 0, like 120 or 99.50');
    if (category.length > 50) errors.push('Category is longer than 50 characters');
    if (description.length > 500) errors.push('Description is longer than 500 characters');
    const translations: { hi?: { name: string; description?: string }; mr?: { name: string; description?: string } } = {};
    for (const locale of ['hi', 'mr'] as const) {
      const at = extra[locale];
      const tName = at.name >= 0 ? (cells[at.name] ?? '').normalize('NFC').trim() : '';
      const tDesc = at.description >= 0 ? (cells[at.description] ?? '').normalize('NFC').trim() : '';
      if (!tName) continue;
      if (tName.length > 100) errors.push(`name_${locale} is longer than 100 characters`);
      if (tDesc.length > 500) errors.push(`description_${locale} is longer than 500 characters`);
      translations[locale] = tDesc ? { name: tName, description: tDesc } : { name: tName };
    }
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
  });
  return { rows, hasHeader };
}
