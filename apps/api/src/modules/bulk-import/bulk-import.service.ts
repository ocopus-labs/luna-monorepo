import { HttpException, Injectable, NotFoundException } from '@nestjs/common';
import type { ImportRun } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';
import {
  IMPORT_LIMITS,
  guessImportMapping,
  missingRequiredFields,
  type ImportEntity,
  type ImportMapping,
  type ImportPreset,
} from '@ocopus/domain';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import type { SheetTable } from 'src/lib/spreadsheet';
import { PrismaService } from 'src/modules/prisma';
import { CustomersImporter } from './customers.importer';
import type {
  ImportBatchResponseDto,
  ImportDryRunResponseDto,
  ImportImagesStatusDto,
  ImportInspectResponseDto,
} from './dto/bulk-import.dto';
import {
  parseMapping,
  readImportTable,
  type UploadedImportFile,
} from './import-file';
import { ImportImagesService } from './import-images.service';
import { readRecords, type ImportRecord } from './import-records';
import {
  batchResponse,
  countOutcomes,
  errorRows,
  previewRows,
  refusedBatch,
} from './import-responses';
import {
  addCounts,
  advanceRun,
  claimRun,
  countsOf,
  releaseRun,
  resumableRun,
} from './import-runs';
import { ImportTableCache } from './import-table-cache';
import { ImportTemplatesService } from './import-templates.service';
import type {
  EntityImporter,
  ImportActor,
  ImportContext,
  ImportResult,
} from './importer';
import { ItemsImporter } from './items.importer';
import { StockImporter } from './stock.importer';
import { SuppliersImporter } from './suppliers.importer';

export type { UploadedImportFile } from './import-file';

export interface ImportCaller {
  businessId: string;
  actor: ImportActor;
  featureOn: (slug: string) => boolean;
}

/** One upload of one kind. */
export interface ImportUpload {
  file: UploadedImportFile | undefined;
  entity: ImportEntity;
}

/** What a dry run or a batch is asked to do with an upload. */
export interface ImportRequest extends ImportUpload {
  /** JSON: field key → column index. */
  mapping: string;
  /** Opening balances as on (`YYYY-MM-DD`). */
  asOf?: string;
}

export interface ImportBatchRequest extends ImportRequest {
  runId?: string;
  from?: number;
}

interface PreparedUpload {
  table: SheetTable;
  hash: string;
  mapping: ImportMapping;
  records: ImportRecord[];
  currency: string;
  today: string;
}

/**
 * RX-16: bulk spreadsheet import (Settings › Import; the Products page's
 * Import button). Inspect (headers + a guessed mapping) → dry run (every
 * row planned, nothing written) → apply in batches of
 * `IMPORT_LIMITS.batchRows`, each idempotent and resumable through its
 * `import_runs` row. The client keeps the file and sends it with every
 * call; the server keeps only the hash, the mapping and counts.
 */
@Injectable()
export class BulkImportService {
  private readonly importers: Record<ImportEntity, EntityImporter>;
  private readonly cache = new ImportTableCache();

  constructor(
    private readonly prisma: PrismaService,
    items: ItemsImporter,
    stock: StockImporter,
    suppliers: SuppliersImporter,
    customers: CustomersImporter,
    private readonly imageTasks: ImportImagesService,
    private readonly templateStore: ImportTemplatesService,
  ) {
    this.importers = { items, stock, suppliers, customers };
  }

  private async business(businessId: string) {
    const b = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { currency: true, timezone: true },
    });
    return {
      currency: b?.currency ?? 'INR',
      today: formatDateOnlyInTz(new Date(), b?.timezone || 'Asia/Kolkata'),
    };
  }

  /** Parse, check the mapping, read the records (whole-file checks run). */
  private async prepare(
    caller: ImportCaller,
    req: ImportRequest,
  ): Promise<PreparedUpload> {
    const { table, hash } = await readImportTable(
      this.cache,
      req.file,
      req.entity,
    );
    const mapping = parseMapping(req.entity, req.mapping, table.headers.length);
    const records = readRecords(req.entity, table.rows, mapping);
    this.importers[req.entity].prepare(records);
    const biz = await this.business(caller.businessId);
    return { table, hash, mapping, records, ...biz };
  }

  private context(
    caller: ImportCaller,
    asOf: string,
    runId?: string,
  ): ImportContext {
    return {
      businessId: caller.businessId,
      actor: caller.actor,
      featureOn: caller.featureOn,
      asOf,
      ...(runId && { runId }),
    };
  }

  // ── Inspect ────────────────────────────────────────────────────────────

  async inspect(
    caller: ImportCaller,
    upload: ImportUpload & { preset?: ImportPreset },
  ): Promise<ImportInspectResponseDto> {
    const { entity } = upload;
    const { table, hash } = await readImportTable(
      this.cache,
      upload.file,
      entity,
    );
    const mapping = guessImportMapping(
      entity,
      table.headers,
      upload.preset ?? 'luna',
    );
    const [templates, run, biz] = await Promise.all([
      this.templateStore.list({ businessId: caller.businessId, entity }),
      resumableRun(this.prisma, caller.businessId, entity, hash),
      this.business(caller.businessId),
    ]);
    return {
      entity,
      headers: table.headers,
      headerLine: table.headerLine,
      totalRows: table.rows.length,
      sample: table.rows.slice(0, 5).map((r) => r.cells),
      mapping,
      missing: missingRequiredFields(entity, mapping),
      templates,
      resume: resumeOf(run, table),
      currency: biz.currency,
    };
  }

  // ── Dry run ────────────────────────────────────────────────────────────

  async dryRun(
    caller: ImportCaller,
    req: ImportRequest,
  ): Promise<ImportDryRunResponseDto> {
    const started = Date.now();
    const p = await this.prepare(caller, req);
    const ctx = this.context(caller, req.asOf ?? p.today);
    const result = await this.importers[req.entity].dryRun(ctx, p.records);
    return {
      entity: req.entity,
      totalRows: p.table.rows.length,
      counts: countOutcomes(result.outcomes),
      rows: previewRows(result.outcomes),
      errors: errorRows(result.outcomes, p.table, IMPORT_LIMITS.maxErrorRows),
      totals: result.totals,
      notices: result.notices,
      currency: p.currency,
      tookMs: Date.now() - started,
    };
  }

  // ── Apply ──────────────────────────────────────────────────────────────

  async applyBatch(
    caller: ImportCaller,
    req: ImportBatchRequest,
  ): Promise<ImportBatchResponseDto> {
    const startedAt = Date.now();
    const p = await this.prepare(caller, req);
    const from = req.from ?? 0;
    const claimed = await claimRun(this.prisma, {
      businessId: caller.businessId,
      entity: req.entity,
      fileHash: p.hash,
      mapping: p.mapping,
      options: { asOf: req.asOf ?? p.today },
      totalRows: p.table.rows.length,
      userId: caller.actor.userId,
      runId: req.runId,
      from,
    });
    const batch = p.records.slice(from, from + IMPORT_LIMITS.batchRows);
    const ctx = this.context(caller, runAsOf(claimed, p.today), claimed.id);
    const result = await this.writeOrRelease(claimed, req.entity, ctx, batch);
    const counts = countOutcomes(result.outcomes);
    const runCounts = addCounts(countsOf(claimed.counts), {
      ...counts,
      ...result.totals,
    });
    const run = await advanceRun(
      this.prisma,
      claimed,
      from + batch.length,
      runCounts,
    );
    return batchResponse({
      run,
      table: p.table,
      result,
      counts,
      runCounts,
      startedAt,
    });
  }

  /** The batch, or the claim released (nothing advanced) when it threw. */
  private async writeOrRelease(
    run: ImportRun,
    entity: ImportEntity,
    ctx: ImportContext,
    batch: readonly ImportRecord[],
  ): Promise<ImportResult> {
    try {
      return await this.writeBatch(entity, ctx, batch);
    } catch (e) {
      await releaseRun(this.prisma, run);
      throw e;
    }
  }

  /**
   * One batch through its importer. A refusal of the whole batch (a 4xx:
   * a code another catalog holds, a lock) makes every row of it an error
   * row for the "rows to fix" file and the run moves on; a server error
   * leaves the run where it was, to retry.
   */
  private async writeBatch(
    entity: ImportEntity,
    ctx: ImportContext,
    batch: readonly ImportRecord[],
  ): Promise<ImportResult> {
    try {
      return await this.importers[entity].apply(ctx, batch, uuidv4());
    } catch (e) {
      if (!(e instanceof HttpException) || e.getStatus() >= 500) throw e;
      return refusedBatch(batch.map((r) => r.line));
    }
  }

  // ── Photos ─────────────────────────────────────────────────────────────

  /** The photos a run asked for: pending, stored, and those that couldn't be fetched. */
  async images(ref: {
    businessId: string;
    runId: string;
  }): Promise<ImportImagesStatusDto> {
    const run = await this.prisma.importRun.findFirst({
      where: { id: ref.runId, businessId: ref.businessId },
      select: { id: true },
    });
    if (!run) {
      throw new NotFoundException({
        code: 'IMPORT_RUN_NOT_FOUND',
        message: 'That import is not on this business.',
      });
    }
    return this.imageTasks.status(ref.businessId, ref.runId);
  }
}

/** An unfinished run of this same file (same row count), to continue. */
function resumeOf(
  run: ImportRun | null,
  table: SheetTable,
): ImportInspectResponseDto['resume'] {
  if (!run || run.totalRows !== table.rows.length) return null;
  return {
    runId: run.id,
    nextRow: run.nextRow,
    totalRows: run.totalRows,
    mapping: run.mapping as ImportMapping,
  };
}

/** The as-of day the run started with (a later batch can't change it). */
function runAsOf(run: ImportRun, today: string): string {
  return ((run.options ?? {}) as { asOf?: string }).asOf ?? today;
}
