import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import {
  IMPORT_FIELDS,
  IMPORT_LIMITS,
  guessImportMapping,
  missingRequiredFields,
  type ImportEntity,
  type ImportMapping,
} from '@ocopus/domain';
import {
  SheetTooManyRows,
  SheetUnreadable,
  readTable,
  type SheetTable,
} from 'src/lib/spreadsheet';
import { fileHashOf, type ImportTableCache } from './import-table-cache';

/**
 * RX-16: an upload as a table, and a mapping checked against it. The
 * errors are the API's `IMPORT_UNREADABLE` / `IMPORT_TOO_LARGE` /
 * `IMPORT_MAPPING_INVALID` (the screen words them by code).
 */

/** The part of a multer file the import reads. */
export interface UploadedImportFile {
  buffer: Buffer;
  originalname?: string;
  size?: number;
}

const UNREADABLE_MESSAGES: Record<string, string> = {
  no_header:
    'Luna couldn’t find the header row (the row with the column names) in the first 20 rows.',
  no_rows: 'This file has a header row but no rows under it.',
};

export function unreadable(reason: string): BadRequestException {
  return new BadRequestException({
    code: 'IMPORT_UNREADABLE',
    message:
      UNREADABLE_MESSAGES[reason] ??
      'This isn’t a spreadsheet Luna can read. Save it as XLSX or CSV and try again.',
    details: { reason },
  });
}

function tooLarge(details: { maxBytes: number } | { maxRows: number }) {
  return new PayloadTooLargeException({
    code: 'IMPORT_TOO_LARGE',
    message:
      'maxRows' in details
        ? `This file has more than ${details.maxRows.toLocaleString('en-IN')} rows. Split it into smaller files.`
        : 'This file is too large. The maximum is 10 MB.',
    details,
  });
}

/** How many of a row's cells name a field of `entity` (header detection). */
function headerScore(entity: ImportEntity) {
  return (cells: readonly string[]) =>
    Object.keys(guessImportMapping(entity, cells, 'vasy')).length +
    Object.keys(guessImportMapping(entity, cells, 'luna')).length;
}

function checkedBuffer(file: UploadedImportFile | undefined): Buffer {
  const buffer = file?.buffer;
  if (!buffer?.length) throw unreadable('not_spreadsheet');
  if (buffer.length > IMPORT_LIMITS.maxBytes) {
    throw tooLarge({ maxBytes: IMPORT_LIMITS.maxBytes });
  }
  return buffer;
}

function asImportError(e: unknown): unknown {
  if (e instanceof SheetUnreadable) return unreadable(e.reason);
  if (e instanceof SheetTooManyRows)
    return tooLarge({ maxRows: IMPORT_LIMITS.maxRows });
  return e;
}

/** The upload parsed (or the cached parse of the same bytes) and its hash. */
export async function readImportTable(
  cache: ImportTableCache,
  file: UploadedImportFile | undefined,
  entity: ImportEntity,
): Promise<{ table: SheetTable; hash: string }> {
  const buffer = checkedBuffer(file);
  const hash = fileHashOf(buffer);
  try {
    const table = await cache.get(hash, entity, () =>
      readTable(buffer, file?.originalname ?? '', {
        maxRows: IMPORT_LIMITS.maxRows,
        headerScanRows: IMPORT_LIMITS.headerScanRows,
        scoreHeader: headerScore(entity),
      }),
    );
    return { table, hash };
  } catch (e) {
    throw asImportError(e);
  }
}

const mappingInvalid = (details: Record<string, unknown>) =>
  new BadRequestException({
    code: 'IMPORT_MAPPING_INVALID',
    message: 'The column mapping doesn’t fit this file. Map the columns again.',
    details,
  });

function parsedObject(raw: string): Record<string, unknown> {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  const isObject = typeof parsed === 'object' && parsed !== null;
  if (!isObject || Array.isArray(parsed)) throw mappingInvalid({});
  return parsed as Record<string, unknown>;
}

/** A column index this file has and no other field took. */
function freeColumn(
  col: unknown,
  columns: number,
  used: ReadonlySet<number>,
): col is number {
  if (!Number.isInteger(col)) return false;
  const n = col as number;
  return n >= 0 && n < columns && !used.has(n);
}

/** One mapping entry checked: the field is known and its column free. */
function claimColumn(
  entry: [string, unknown],
  rules: { known: ReadonlySet<string>; columns: number; used: Set<number> },
): number | null {
  const [field, col] = entry;
  if (col === null || col === undefined) return null;
  if (!rules.known.has(field) || !freeColumn(col, rules.columns, rules.used)) {
    throw mappingInvalid({ field });
  }
  rules.used.add(col);
  return col;
}

/** The mapping a request sends, checked against the file's columns and the kind. */
export function parseMapping(
  entity: ImportEntity,
  raw: string,
  columns: number,
): ImportMapping {
  const rules = {
    known: new Set(IMPORT_FIELDS[entity].map((d) => d.key)),
    columns,
    used: new Set<number>(),
  };
  const out: ImportMapping = {};
  for (const entry of Object.entries(parsedObject(raw))) {
    const col = claimColumn(entry, rules);
    if (col !== null) out[entry[0]] = col;
  }
  const missing = missingRequiredFields(entity, out);
  if (missing.length) throw mappingInvalid({ missing });
  return out;
}
