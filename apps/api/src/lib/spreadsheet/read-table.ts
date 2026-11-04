import ExcelJS from 'exceljs';
import { cellText } from './cell-text';
import { parseDelimited } from './delimited';
import { xlsxWithinLimits } from './xlsx-guard';

export { cellText, parseDelimited };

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

const OTHER_SHEET_FORMATS = /\.(xls|xlsb|ods|numbers)$/i;

function hasBinaryBytes(buffer: Buffer): boolean {
  return buffer.subarray(0, 4096).includes(0);
}

export async function readTable(
  buffer: Buffer,
  fileName: string,
  opts: ReadTableOptions,
): Promise<SheetTable> {
  if (looksLikeXlsx(buffer)) return readXlsx(buffer, opts);
  if (OTHER_SHEET_FORMATS.test(fileName) || hasBinaryBytes(buffer)) {
    throw new SheetUnreadable('not_spreadsheet');
  }
  const lines = parseDelimited(buffer.toString('utf8')).map((cells, i) => ({
    line: i + 1,
    cells,
  }));
  return tableFrom(lines, opts);
}

const isBlank = (cells: readonly string[]) =>
  cells.every((c) => c.trim() === '');

/** The best-scoring of the first non-blank rows; null when none scores. */
function pickHeader(
  lines: readonly SheetRow[],
  opts: ReadTableOptions,
): SheetRow | null {
  const candidates = lines
    .filter((r) => !isBlank(r.cells))
    .slice(0, opts.headerScanRows);
  let header: SheetRow | null = null;
  let bestScore = 0;
  for (const r of candidates) {
    const score = opts.scoreHeader(r.cells.map((c) => c.trim()));
    if (score > bestScore) [header, bestScore] = [r, score];
  }
  return header;
}

/** The non-blank rows under the header, one cell per header column. */
function dataRows(
  lines: readonly SheetRow[],
  header: SheetRow,
  maxRows: number,
): SheetRow[] {
  const width = header.cells.length;
  const body = lines.filter((r) => r.line > header.line && !isBlank(r.cells));
  if (body.length > maxRows) throw new SheetTooManyRows(maxRows);
  return body.map((r) => ({
    line: r.line,
    cells: Array.from({ length: width }, (_, i) => (r.cells[i] ?? '').trim()),
  }));
}

function tableFrom(lines: SheetRow[], opts: ReadTableOptions): SheetTable {
  const header = pickHeader(lines, opts);
  if (!header) throw new SheetUnreadable('no_header');
  const rows = dataRows(lines, header, opts.maxRows);
  if (!rows.length) throw new SheetUnreadable('no_rows');
  return {
    headers: header.cells.map((c) => c.trim()),
    headerLine: header.line,
    rows,
  };
}

async function loadWorkbook(buffer: Buffer): Promise<ExcelJS.Workbook> {
  if (!xlsxWithinLimits(buffer)) throw new SheetUnreadable('too_big');
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new SheetUnreadable('not_spreadsheet');
  }
  return wb;
}

function rowCells(r: ExcelJS.Row): string[] {
  const cells: string[] = [];
  r.eachCell({ includeEmpty: true }, (cell, col) => {
    cells[col - 1] = cellText(cell.value, cell.numFmt);
  });
  return Array.from(cells, (c) => c ?? '');
}

/** A worksheet's rows as text, never holding more than the cap (+ the header scan). */
function sheetLines(
  ws: ExcelJS.Worksheet,
  opts: ReadTableOptions,
): { lines: SheetRow[]; tooMany: boolean } {
  const lines: SheetRow[] = [];
  const cap = opts.maxRows + opts.headerScanRows;
  let tooMany = false;
  ws.eachRow({ includeEmpty: false }, (r) => {
    if (lines.length > cap) tooMany = true;
    else lines.push({ line: r.number, cells: rowCells(r) });
  });
  return { lines, tooMany };
}

/** One worksheet as a table, or why it isn't one (too many rows always throws). */
function sheetTable(
  ws: ExcelJS.Worksheet,
  opts: ReadTableOptions,
): SheetTable | SheetUnreadable {
  const { lines, tooMany } = sheetLines(ws, opts);
  try {
    const table = tableFrom(lines, opts);
    if (tooMany) throw new SheetTooManyRows(opts.maxRows);
    return table;
  } catch (e) {
    if (e instanceof SheetUnreadable) return e;
    throw e;
  }
}

/**
 * The first worksheet that is a table. None: the first reason other than
 * "no header" (a sheet with a header but no rows says so), else "no header".
 */
async function readXlsx(
  buffer: Buffer,
  opts: ReadTableOptions,
): Promise<SheetTable> {
  const wb = await loadWorkbook(buffer);
  const reasons: SheetUnreadable[] = [];
  for (const ws of wb.worksheets) {
    const out = sheetTable(ws, opts);
    if (!(out instanceof SheetUnreadable)) return out;
    reasons.push(out);
  }
  throw (
    reasons.find((e) => e.reason !== 'no_header') ??
    new SheetUnreadable('no_header')
  );
}
