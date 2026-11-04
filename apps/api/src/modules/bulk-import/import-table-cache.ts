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
    this.dropExpired(t);
    // Anything still here is fresh (expired entries just went).
    const hit = this.entries.get(key);
    const table = hit ? hit.table : await parse();
    // Re-inserted: the newest entry is the last to go.
    this.entries.delete(key);
    this.entries.set(key, { table, at: t });
    this.dropOldest();
    return table;
  }

  /**
   * Expired entries go on every read, not only when the cache is full: a
   * parsed customer sheet never outlives its ten minutes.
   */
  private dropExpired(t: number): void {
    for (const [k, e] of this.entries) {
      if (t - e.at >= TTL_MS) this.entries.delete(k);
    }
  }

  private dropOldest(): void {
    const extra = this.entries.size - MAX_ENTRIES;
    for (const k of [...this.entries.keys()].slice(0, Math.max(0, extra))) {
      this.entries.delete(k);
    }
  }
}
