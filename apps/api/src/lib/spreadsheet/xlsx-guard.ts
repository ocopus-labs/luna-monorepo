/**
 * An uploaded XLSX is a zip: 5 MB of it can inflate to gigabytes. Before a
 * workbook is handed to ExcelJS (which inflates every part in memory), read
 * the zip's central directory and refuse it when the parts declare more
 * than `maxBytes` uncompressed, or more than `maxEntries` parts, or the
 * directory can't be read. Used by the e-invoice (RX-24) and e-way bill
 * (RX-25) result imports and the bulk import (RX-16).
 */

/** 60 MB uncompressed: a 2,000-row result sheet is a few hundred KB. */
export const XLSX_MAX_UNCOMPRESSED_BYTES = 60 * 1024 * 1024;
const MAX_ENTRIES = 2000;

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;

/** True when the zip's declared uncompressed size and part count are within limits. */
export function xlsxWithinLimits(
  buffer: Buffer,
  maxBytes = XLSX_MAX_UNCOMPRESSED_BYTES,
): boolean {
  // The end-of-central-directory record: in the last 64 KiB + 22 bytes.
  const from = Math.max(0, buffer.length - (0xffff + 22));
  let eocd = -1;
  for (let i = buffer.length - 22; i >= from; i--) {
    if (buffer.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return false;
  const entries = buffer.readUInt16LE(eocd + 10);
  const dirSize = buffer.readUInt32LE(eocd + 12);
  let at = buffer.readUInt32LE(eocd + 16);
  // ZIP64 markers (0xffff / 0xffffffff): a sheet never needs them.
  if (entries === 0xffff || at === 0xffffffff || dirSize === 0xffffffff) {
    return false;
  }
  if (entries > MAX_ENTRIES || at + dirSize > buffer.length) return false;
  let total = 0;
  for (let n = 0; n < entries; n++) {
    if (at + 46 > buffer.length || buffer.readUInt32LE(at) !== CENTRAL) {
      return false;
    }
    const size = buffer.readUInt32LE(at + 24);
    if (size === 0xffffffff) return false;
    total += size;
    if (total > maxBytes) return false;
    const nameLen = buffer.readUInt16LE(at + 28);
    const extraLen = buffer.readUInt16LE(at + 30);
    const commentLen = buffer.readUInt16LE(at + 32);
    at += 46 + nameLen + extraLen + commentLen;
  }
  return true;
}
