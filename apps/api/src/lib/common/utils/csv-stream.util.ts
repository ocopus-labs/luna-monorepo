import { csvLine } from './csv.util';

/**
 * Streamed CSV exports for the admin console (platform-admin brief §12.2,
 * BE-PA-30). The old exports asked the list method for 10,000 rows and got
 * 100 (the page clamp), silently. This pages through the data in cursor
 * batches, writes each batch as it arrives (constant memory), stops at a hard
 * cap and then says so in a trailer row, so a truncated file never looks
 * complete.
 */
export const EXPORT_BATCH = 500;
export const EXPORT_ROW_CAP = 50_000;

/** The response surface the streamer needs (Express `Response` fits). */
export interface CsvSink {
  setHeader(name: string, value: string): unknown;
  write(chunk: string): boolean;
  end(): unknown;
  once?(event: 'drain', cb: () => void): unknown;
  headersSent?: boolean;
}

export interface CsvBatch<C> {
  rows: unknown[][];
  /** Cursor for the next batch; null when this was the last. */
  next: C | null;
}

export interface StreamCsvOptions<C> {
  filename: string;
  headers: string[];
  /** Fetch one batch of at most `take` rows after `cursor` (null = first). */
  batch: (cursor: C | null, take: number) => Promise<CsvBatch<C>>;
  cap?: number;
  batchSize?: number;
}

export interface StreamCsvResult {
  rows: number;
  truncated: boolean;
}

async function drained(sink: CsvSink, ok: boolean) {
  const once = sink.once?.bind(sink);
  if (ok || !once) return;
  await new Promise<void>((resolve) => once('drain', resolve));
}

export async function streamCsv<C>(
  sink: CsvSink,
  opts: StreamCsvOptions<C>,
): Promise<StreamCsvResult> {
  const cap = opts.cap ?? EXPORT_ROW_CAP;
  const size = Math.max(1, Math.min(opts.batchSize ?? EXPORT_BATCH, cap));
  sink.setHeader('Content-Type', 'text/csv; charset=utf-8');
  sink.setHeader(
    'Content-Disposition',
    `attachment; filename="${opts.filename.replace(/[^\w.-]/g, '_')}"`,
  );
  sink.setHeader('Cache-Control', 'no-store');
  await drained(sink, sink.write(csvLine(opts.headers) + '\n'));

  let written = 0;
  let cursor: C | null = null;
  let truncated = false;
  for (;;) {
    const take = Math.min(size, cap - written);
    if (take <= 0) {
      // At the cap: one more row would tell us whether we stopped short.
      const probe = await opts.batch(cursor, 1);
      truncated = probe.rows.length > 0;
      break;
    }
    const { rows, next } = await opts.batch(cursor, take);
    if (rows.length > 0) {
      await drained(
        sink,
        sink.write(rows.map((r) => csvLine(r)).join('\n') + '\n'),
      );
      written += rows.length;
    }
    if (!next || rows.length === 0) break;
    cursor = next;
  }
  if (truncated) {
    await drained(
      sink,
      sink.write(
        csvLine([
          `# truncated: the export stops at ${cap} rows; narrow the filters to get the rest`,
        ]) + '\n',
      ),
    );
  }
  sink.end();
  return { rows: written, truncated };
}
