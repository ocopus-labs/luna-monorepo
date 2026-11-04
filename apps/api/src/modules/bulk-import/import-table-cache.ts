import { createHash } from 'node:crypto';
import type { ImportEntity } from '@ocopus/domain';
import type { SheetTable } from 'src/lib/spreadsheet';

/**
 * RX-16: the last few parsed files, in this process's memory only, so the
 * 40 batches of a 20k-row import parse the file once instead of 40 times.
 * Keyed by the file's sha-256 and kind; a miss just parses again (another
 * process, a restart). Never written anywhere: a customer sheet holds
 * phone numbers.
 */
const MAX_ENTRIES = 4;
const TTL_MS = 10 * 60_000;

export const fileHashOf = (buffer: Buffer) =>
  createHash('sha256').update(buffer).digest('hex');

export class ImportTableCache {
  private readonly entries = new Map<
    string,
    { table: SheetTable; at: number }
  >();

  constructor(private readonly now: () => number = Date.now) {}

  async get(
    hash: string,
    entity: ImportEntity,
    parse: () => Promise<SheetTable>,
  ): Promise<SheetTable> {
    const key = `${entity}:${hash}`;
    const t = this.now();
    // Expired entries go on every read, not only when the cache is full: a
    // parsed customer sheet never outlives its ten minutes.
    for (const [k, e] of this.entries) {
      if (t - e.at >= TTL_MS) this.entries.delete(k);
    }
    const hit = this.entries.get(key);
    if (hit && t - hit.at < TTL_MS) {
      this.entries.delete(key);
      this.entries.set(key, { table: hit.table, at: t });
      return hit.table;
    }
    const table = await parse();
    this.entries.set(key, { table, at: t });
    for (const k of this.entries.keys()) {
      if (this.entries.size <= MAX_ENTRIES) break;
      this.entries.delete(k);
    }
    return table;
  }
}
