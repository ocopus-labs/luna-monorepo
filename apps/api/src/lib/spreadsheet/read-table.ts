import ExcelJS from 'exceljs';
import { xlsxWithinLimits } from './xlsx-guard';

/**
 * RX-16: an uploaded XLSX or CSV as rows of text cells. Pure apart from
 * ExcelJS; nothing is logged (a customer sheet holds phone numbers).
 *
 * - XLSX: the first worksheet with a header row; a zip that would inflate
 *   past the guard's cap is refused before ExcelJS opens it. Numbers become
 *   their JS string (`2499.5`), percent-formatted cells their percentage
 *   (`0.12` → `12`), dates `YYYY-MM-DD`, formulas their cached result, rich
 *   text its text. A merged range repeats its master cell's value.
 * - CSV: RFC 4180 quoting, UTF-8 (a BOM is dropped), the delimiter guessed
 *   from the first lines (`,`, `;` or tab).
 *
 * The header row is the one among the first `headerScanRows` non-blank rows
 * that `scoreHeader` rates highest (title rows such as "Stock report as on
 * 31-10-2026" or a company name above the table score 0); rows after it
 * that are blank in every cell are dropped, so a sheet with gaps reads the
 * same as one without.
 */

export class SheetUnreadable extends Error {
  constructor(
    readonly reason: 'not_spreadsheet' | 'too_big' | 'no_header' | 'no_rows',
  ) {
    super(reason);
  }
}

export class SheetTooManyRows extends Error {
  constructor(readonly maxRows: number) {
    super('too many rows');
  }
}

export interface SheetRow {
  /** The row's number in the file (1-based, as the spreadsheet shows it). */
  line: number;
  cells: string[];
}

export interface SheetTable {
  headers: string[];
  /** The header row's number in the file. */
  headerLine: number;
  rows: SheetRow[];
}

export interface ReadTableOptions {
  maxRows: number;
  headerScanRows: number;
  /** How much a row looks like the header (0 = not at all). */
  scoreHeader: (cells: readonly string[]) => number;
}

/** True for the zip magic (`PK`): an XLSX whatever its name. */
export function looksLikeXlsx(buffer: Buffer): boolean {
  return buffer.length > 3 && buffer[0] === 0x50 && buffer[1] === 0x4b;
}

export async function readTable(
  buffer: Buffer,
  fileName: string,
  opts: ReadTableOptions,
): Promise<SheetTable> {
  if (looksLikeXlsx(buffer)) return readXlsx(buffer, opts);
  if (/\.(xls|xlsb|ods|numbers)$/i.test(fileName) || hasBinaryBytes(buffer)) {
    throw new SheetUnreadable('not_spreadsheet');
  }
  return tableFrom(
    parseDelimited(buffer.toString('utf8')).map((cells, i) => ({
      line: i + 1,
      cells,
    })),
    opts,
  );
}

function hasBinaryBytes(buffer: Buffer): boolean {
  const n = Math.min(buffer.length, 4096);
  for (let i = 0; i < n; i++) if (buffer[i] === 0) return true;
  return false;
}

/** The delimiter of the first lines: the one that splits them most evenly. */
function guessDelimiter(text: string): string {
  const head = text.split(/\r?\n/, 5).filter((l) => l.trim() !== '');
  let best = ',';
  let bestScore = 0;
  for (const d of [',', ';', '\t']) {
    const counts = head.map((l) => l.split(d).length - 1);
    const min = Math.min(...counts);
    if (min > bestScore) {
      best = d;
      bestScore = min;
    }
  }
  return best;
}

/** RFC 4180 delimited text (quoted fields, doubled quotes, CRLF or LF). Blank lines are kept as empty rows. */
export function parseDelimited(input: string, delimiter?: string): string[][] {
  const s = input.replace(/^\uFEFF/, '');
  const d = delimiter ?? guessDelimiter(s);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (s[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
      continue;
    }
    if (c === '"' && field === '') quoted = true;
    else if (c === d) {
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
  return rows;
}

const isBlank = (cells: readonly string[]) =>
  cells.every((c) => c.trim() === '');

function tableFrom(lines: SheetRow[], opts: ReadTableOptions): SheetTable {
  const candidates = lines
    .filter((r) => !isBlank(r.cells))
    .slice(0, opts.headerScanRows);
  let header: SheetRow | null = null;
  let bestScore = 0;
  for (const r of candidates) {
    const score = opts.scoreHeader(r.cells.map((c) => c.trim()));
    if (score > bestScore) {
      header = r;
      bestScore = score;
    }
  }
  if (!header) throw new SheetUnreadable('no_header');
  const headers = header.cells.map((c) => c.trim());
  const rows: SheetRow[] = [];
  for (const r of lines) {
    if (r.line <= header.line || isBlank(r.cells)) continue;
    if (rows.length >= opts.maxRows) throw new SheetTooManyRows(opts.maxRows);
    rows.push({
      line: r.line,
      cells: headers.map((_, i) => (r.cells[i] ?? '').trim()),
    });
  }
  if (!rows.length) throw new SheetUnreadable('no_rows');
  return { headers, headerLine: header.line, rows };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** One ExcelJS cell value as text. */
export function cellText(value: unknown, numFmt?: string): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? ''
      : `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    const n = numFmt?.includes('%') ? value * 100 : value;
    // Drop float noise (0.1 + 0.2) without rounding real decimals away.
    return String(Number(n.toPrecision(15)));
  }
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'object') {
    const o = value as Record<string, unknown>;
    if ('result' in o) return cellText(o.result, numFmt);
    if ('richText' in o && Array.isArray(o.richText)) {
      return (o.richText as Array<{ text?: string }>)
        .map((p) => p.text ?? '')
        .join('');
    }
    if ('text' in o) return cellText(o.text, numFmt);
    if ('error' in o) return '';
    return '';
  }
  return typeof value === 'string' ? value : `${value as number}`;
}

async function readXlsx(
  buffer: Buffer,
  opts: ReadTableOptions,
): Promise<SheetTable> {
  if (!xlsxWithinLimits(buffer)) throw new SheetUnreadable('too_big');
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new SheetUnreadable('not_spreadsheet');
  }
  let firstError: unknown = new SheetUnreadable('no_header');
  for (const ws of wb.worksheets) {
    const lines: SheetRow[] = [];
    let tooMany = false;
    ws.eachRow({ includeEmpty: false }, (r) => {
      // Never hold more than the cap (+ the header scan) in memory.
      if (lines.length > opts.maxRows + opts.headerScanRows) {
        tooMany = true;
        return;
      }
      const cells: string[] = [];
      r.eachCell({ includeEmpty: true }, (cell, col) => {
        cells[col - 1] = cellText(cell.value, cell.numFmt);
      });
      lines.push({ line: r.number, cells: Array.from(cells, (c) => c ?? '') });
    });
    try {
      const table = tableFrom(lines, opts);
      if (tooMany) throw new SheetTooManyRows(opts.maxRows);
      return table;
    } catch (e) {
      if (e instanceof SheetTooManyRows) throw e;
      if (!(e instanceof SheetUnreadable)) throw e;
      if (
        firstError instanceof SheetUnreadable &&
        firstError.reason === 'no_header'
      ) {
        firstError = e;
      }
    }
  }
  throw firstError;
}
