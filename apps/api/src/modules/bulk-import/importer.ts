import type { ImportEntity } from '@ocopus/domain';
import type { ImportRecord } from './import-records';
import type { RowOutcome } from './import-items';

/** Who imports, and the request facts every write records. */
export interface ImportActor {
  userId: string;
  name: string;
  role: string | null;
  ipAddress?: string;
  userAgent?: string;
}

/** What a dry run or a batch works with. */
export interface ImportContext {
  businessId: string;
  actor: ImportActor;
  /** Opening balances are as on this day (`YYYY-MM-DD`, business time). */
  asOf: string;
  /** Whether the business has this feature switched on and granted. */
  featureOn: (slug: string) => boolean;
  /** The run a batch belongs to (absent in a dry run). */
  runId?: string;
}

export interface ImportTotals {
  /** Opening stock value of the rows that post (2 dp string). */
  stockValue?: string;
  /** Σ opening balances the rows write (payables or receivables). */
  balance?: string;
  categoriesCreated?: number;
  /** Item photos to fetch from the image URL column (new ones). */
  images?: number;
}

export interface ImportResult {
  outcomes: RowOutcome[];
  totals: ImportTotals;
  /** Plain-language facts for the review step (codes the screen words). */
  notices: ImportNotice[];
}

export type ImportNotice =
  | { code: 'balances_to_draft'; goLiveDate: string }
  | { code: 'plain_items_no_stock' }
  | { code: 'stock_dated'; goLiveDate: string }
  | { code: 'stock_after_opening' };

/**
 * One kind of import. `prepare` runs the whole-file checks (duplicates in
 * the file) once; `dryRun` reads and plans and writes nothing; `apply`
 * writes one batch (a slice of the prepared records) and must be
 * idempotent: a batch run twice changes nothing the second time.
 */
export interface EntityImporter {
  readonly entity: ImportEntity;
  prepare(records: ImportRecord[]): void;
  dryRun(
    ctx: ImportContext,
    records: readonly ImportRecord[],
  ): Promise<ImportResult>;
  apply(
    ctx: ImportContext,
    records: readonly ImportRecord[],
    batchId: string,
  ): Promise<ImportResult>;
}
