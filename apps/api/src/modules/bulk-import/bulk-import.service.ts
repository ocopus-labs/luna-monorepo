import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import {
  IMPORT_FIELDS,
  IMPORT_LIMITS,
  guessImportMapping,
  importHeaderKey,
  missingRequiredFields,
  type ImportEntity,
  type ImportMapping,
  type ImportPreset,
} from '@ocopus/domain';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import {
  SheetTooManyRows,
  SheetUnreadable,
  readTable,
  type SheetTable,
} from 'src/lib/spreadsheet';
import { PrismaService } from 'src/modules/prisma';
import { CustomersImporter } from './customers.importer';
import type {
  ImportBatchResponseDto,
  ImportDryRunResponseDto,
  ImportErrorRowDto,
  ImportImagesStatusDto,
  ImportInspectResponseDto,
  ImportRowDto,
  ImportTemplateDto,
} from './dto/bulk-import.dto';
import type { RowOutcome } from './import-items';
import { readRecords, type ImportRecord } from './import-records';
import {
  addCounts,
  advanceRun,
  claimRun,
  countsOf,
  releaseRun,
  resumableRun,
  ZERO_COUNTS,
  type RunCounts,
} from './import-runs';
import { ImportImagesService } from './import-images.service';
import { ImportTableCache, fileHashOf } from './import-table-cache';
import type {
  EntityImporter,
  ImportActor,
  ImportContext,
  ImportResult,
} from './importer';
import { ItemsImporter } from './items.importer';
import { StockImporter } from './stock.importer';
import { SuppliersImporter } from './suppliers.importer';

/** The part of a multer file the service reads. */
export interface UploadedImportFile {
  buffer: Buffer;
  originalname?: string;
  size?: number;
}

export interface ImportCaller {
  businessId: string;
  actor: ImportActor;
  featureOn: (slug: string) => boolean;
}

const ORDER: Record<RowOutcome['action'], number> = {
  error: 0,
  create: 1,
  update: 2,
  skip: 3,
};

const unreadable = (reason: string) =>
  new BadRequestException({
    code: 'IMPORT_UNREADABLE',
    message:
      reason === 'no_header'
        ? 'Luna couldn’t find the header row (the row with the column names) in the first 20 rows.'
        : reason === 'no_rows'
          ? 'This file has a header row but no rows under it.'
          : 'This isn’t a spreadsheet Luna can read. Save it as XLSX or CSV and try again.',
    details: { reason },
  });

/** How many of a row's cells name a field of `entity` (header detection). */
function headerScore(entity: ImportEntity) {
  return (cells: readonly string[]) =>
    Object.keys(guessImportMapping(entity, cells, 'vasy')).length +
    Object.keys(guessImportMapping(entity, cells, 'luna')).length;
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
  ) {
    this.importers = { items, stock, suppliers, customers };
  }

  // ── Parsing ────────────────────────────────────────────────────────────

  private async table(
    file: UploadedImportFile | undefined,
    entity: ImportEntity,
  ): Promise<{ table: SheetTable; hash: string }> {
    if (!file?.buffer?.length) throw unreadable('not_spreadsheet');
    if (file.buffer.length > IMPORT_LIMITS.maxBytes) {
      throw new PayloadTooLargeException({
        code: 'IMPORT_TOO_LARGE',
        message: 'This file is too large. The maximum is 10 MB.',
        details: { maxBytes: IMPORT_LIMITS.maxBytes },
      });
    }
    const hash = fileHashOf(file.buffer);
    try {
      const table = await this.cache.get(hash, entity, () =>
        readTable(file.buffer, file.originalname ?? '', {
          maxRows: IMPORT_LIMITS.maxRows,
          headerScanRows: IMPORT_LIMITS.headerScanRows,
          scoreHeader: headerScore(entity),
        }),
      );
      return { table, hash };
    } catch (e) {
      if (e instanceof SheetUnreadable) throw unreadable(e.reason);
      if (e instanceof SheetTooManyRows) {
        throw new PayloadTooLargeException({
          code: 'IMPORT_TOO_LARGE',
          message: `This file has more than ${IMPORT_LIMITS.maxRows.toLocaleString('en-IN')} rows. Split it into smaller files.`,
          details: { maxRows: IMPORT_LIMITS.maxRows },
        });
      }
      throw e;
    }
  }

  /** The mapping a request sends, checked against the file and the kind. */
  private mapping(
    entity: ImportEntity,
    raw: string,
    columns: number,
  ): ImportMapping {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    const invalid = (details: Record<string, unknown>) =>
      new BadRequestException({
        code: 'IMPORT_MAPPING_INVALID',
        message:
          'The column mapping doesn’t fit this file. Map the columns again.',
        details,
      });
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw invalid({});
    const known = new Set(IMPORT_FIELDS[entity].map((d) => d.key));
    const out: ImportMapping = {};
    const used = new Set<number>();
    for (const [field, col] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (col === null || col === undefined) continue;
      if (
        !known.has(field) ||
        !Number.isInteger(col) ||
        (col as number) < 0 ||
        (col as number) >= columns ||
        used.has(col as number)
      ) {
        throw invalid({ field });
      }
      used.add(col as number);
      out[field] = col as number;
    }
    const missing = missingRequiredFields(entity, out);
    if (missing.length) throw invalid({ missing });
    return out;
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

  private records(
    entity: ImportEntity,
    table: SheetTable,
    mapping: ImportMapping,
  ) {
    const records = readRecords(entity, table.rows, mapping);
    this.importers[entity].prepare(records);
    return records;
  }

  // ── Inspect ────────────────────────────────────────────────────────────

  async inspect(
    caller: ImportCaller,
    file: UploadedImportFile | undefined,
    entity: ImportEntity,
    preset: ImportPreset = 'luna',
  ): Promise<ImportInspectResponseDto> {
    const { table, hash } = await this.table(file, entity);
    const mapping = guessImportMapping(entity, table.headers, preset);
    const [templates, run, biz] = await Promise.all([
      this.templates(caller.businessId, entity),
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
      resume:
        run && run.totalRows === table.rows.length
          ? {
              runId: run.id,
              nextRow: run.nextRow,
              totalRows: run.totalRows,
              mapping: run.mapping as ImportMapping,
            }
          : null,
      currency: biz.currency,
    };
  }

  // ── Dry run ────────────────────────────────────────────────────────────

  async dryRun(
    caller: ImportCaller,
    file: UploadedImportFile | undefined,
    entity: ImportEntity,
    rawMapping: string,
    asOf?: string,
  ): Promise<ImportDryRunResponseDto> {
    const started = Date.now();
    const { table } = await this.table(file, entity);
    const mapping = this.mapping(entity, rawMapping, table.headers.length);
    const biz = await this.business(caller.businessId);
    const ctx = this.context(caller, asOf ?? biz.today);
    const records = this.records(entity, table, mapping);
    const result = await this.importers[entity].dryRun(ctx, records);
    const counts = countOutcomes(result.outcomes);
    return {
      entity,
      totalRows: table.rows.length,
      counts,
      rows: [...result.outcomes]
        .sort((a, b) => ORDER[a.action] - ORDER[b.action] || a.line - b.line)
        .slice(0, IMPORT_LIMITS.maxPreviewRows)
        .map(rowDto),
      errors: errorRows(result.outcomes, table, IMPORT_LIMITS.maxErrorRows),
      totals: result.totals,
      notices: result.notices,
      currency: biz.currency,
      tookMs: Date.now() - started,
    };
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

  // ── Apply ──────────────────────────────────────────────────────────────

  async applyBatch(
    caller: ImportCaller,
    file: UploadedImportFile | undefined,
    body: {
      entity: ImportEntity;
      mapping: string;
      asOf?: string;
      runId?: string;
      from?: number;
    },
  ): Promise<ImportBatchResponseDto> {
    const started = Date.now();
    const { entity } = body;
    const { table, hash } = await this.table(file, entity);
    const mapping = this.mapping(entity, body.mapping, table.headers.length);
    const biz = await this.business(caller.businessId);
    const from = body.from ?? 0;
    let run = await claimRun(this.prisma, {
      businessId: caller.businessId,
      entity,
      fileHash: hash,
      mapping,
      options: { asOf: body.asOf ?? biz.today },
      totalRows: table.rows.length,
      userId: caller.actor.userId,
      runId: body.runId,
      from,
    });
    const asOf = ((run.options ?? {}) as { asOf?: string }).asOf ?? biz.today;
    const records = this.records(entity, table, mapping);
    const batch = records.slice(from, from + IMPORT_LIMITS.batchRows);
    let result: ImportResult;
    try {
      result = await this.writeBatch(
        entity,
        this.context(caller, asOf, run.id),
        batch,
      );
    } catch (e) {
      await releaseRun(this.prisma, run);
      throw e;
    }
    const counts = countOutcomes(result.outcomes);
    const runCounts = addCounts(countsOf(run.counts), {
      ...counts,
      ...result.totals,
    });
    run = await advanceRun(this.prisma, run, from + batch.length, runCounts);
    const { create, update, skip, error, ...runTotals } = runCounts;
    return {
      runId: run.id,
      status: run.status as ImportBatchResponseDto['status'],
      nextRow: run.nextRow,
      totalRows: run.totalRows,
      counts,
      runCounts: { create, update, skip, error },
      errors: errorRows(result.outcomes, table, IMPORT_LIMITS.batchRows),
      totals: result.totals,
      runTotals,
      notices: result.notices,
      tookMs: Date.now() - started,
    };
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
      return {
        outcomes: batch.map((r) => ({
          line: r.line,
          label: '',
          action: 'error' as const,
          issues: [{ code: 'write_failed' as const }],
        })),
        totals: {},
        notices: [],
      };
    }
  }

  // ── Templates ──────────────────────────────────────────────────────────

  async templates(
    businessId: string,
    entity: ImportEntity,
  ): Promise<ImportTemplateDto[]> {
    const rows = await this.prisma.importMappingTemplate.findMany({
      where: { businessId, entity },
      orderBy: { name: 'asc' },
    });
    return rows.map(templateDto);
  }

  async saveTemplate(
    businessId: string,
    userId: string,
    dto: {
      entity: ImportEntity;
      name: string;
      mapping: Record<string, string>;
    },
  ): Promise<ImportTemplateDto> {
    const known = new Set(IMPORT_FIELDS[dto.entity].map((d) => d.key));
    const mapping: Record<string, string> = {};
    for (const [field, header] of Object.entries(dto.mapping ?? {})) {
      if (
        !known.has(field) ||
        typeof header !== 'string' ||
        header.length > 120
      ) {
        throw new BadRequestException({
          code: 'IMPORT_MAPPING_INVALID',
          message: 'The column mapping names a field Luna doesn’t import.',
          details: { field },
        });
      }
      const key = importHeaderKey(header);
      if (key) mapping[field] = key;
    }
    const name = dto.name.trim().replace(/\s+/g, ' ');
    const existing = await this.prisma.importMappingTemplate.findFirst({
      where: { businessId, entity: dto.entity, name },
      select: { id: true },
    });
    if (!existing) {
      const count = await this.prisma.importMappingTemplate.count({
        where: { businessId, entity: dto.entity },
      });
      if (count >= IMPORT_LIMITS.maxTemplates) {
        throw new ConflictException({
          code: 'IMPORT_TEMPLATE_LIMIT',
          message: `You can keep ${IMPORT_LIMITS.maxTemplates} saved mappings for this kind of import. Delete one first.`,
        });
      }
    }
    const row = await this.prisma.importMappingTemplate.upsert({
      where: {
        businessId_entity_name: { businessId, entity: dto.entity, name },
      },
      create: {
        businessId,
        entity: dto.entity,
        name,
        mapping,
        createdBy: userId,
      },
      update: { mapping },
    });
    return templateDto(row);
  }

  /** The photos a run asked for: pending, stored, and those that couldn't be fetched. */
  async images(
    businessId: string,
    runId: string,
  ): Promise<ImportImagesStatusDto> {
    const run = await this.prisma.importRun.findFirst({
      where: { id: runId, businessId },
      select: { id: true },
    });
    if (!run) {
      throw new NotFoundException({
        code: 'IMPORT_RUN_NOT_FOUND',
        message: 'That import is not on this business.',
      });
    }
    return this.imageTasks.status(businessId, runId);
  }

  async deleteTemplate(businessId: string, id: string): Promise<void> {
    const out = await this.prisma.importMappingTemplate.deleteMany({
      where: { id, businessId },
    });
    if (!out.count) throw new NotFoundException('Saved mapping not found');
  }
}

function countOutcomes(outcomes: readonly RowOutcome[]): RunCounts {
  const c = { ...ZERO_COUNTS };
  for (const o of outcomes) c[o.action]++;
  return c;
}

function rowDto(o: RowOutcome): ImportRowDto {
  return {
    line: o.line,
    action: o.action,
    label: o.label,
    ...(o.changes?.length && { changes: o.changes }),
    issues: o.issues,
    ...(o.warnings?.length && { warnings: o.warnings }),
  };
}

/** Error rows with their own cells (the person's file, sent back to them only). */
function errorRows(
  outcomes: readonly RowOutcome[],
  table: SheetTable,
  max: number,
): ImportErrorRowDto[] {
  const byLine = new Map(table.rows.map((r) => [r.line, r.cells]));
  return outcomes
    .filter((o) => o.action === 'error')
    .slice(0, max)
    .map((o) => ({
      line: o.line,
      cells: byLine.get(o.line) ?? [],
      issues: o.issues,
    }));
}

function templateDto(row: {
  id: string;
  name: string;
  entity: string;
  mapping: unknown;
  createdAt: Date;
}): ImportTemplateDto {
  return {
    id: row.id,
    name: row.name,
    entity: row.entity as ImportEntity,
    mapping: (row.mapping ?? {}) as Record<string, string>,
    createdAt: row.createdAt.toISOString(),
  };
}
