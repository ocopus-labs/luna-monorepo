import { IMPORT_LIMITS } from '@ocopus/domain';
import type { ImportRun } from '@prisma/client';
import type { SheetTable } from 'src/lib/spreadsheet';
import type {
  ImportBatchResponseDto,
  ImportErrorRowDto,
  ImportRowDto,
} from './dto/bulk-import.dto';
import type { RowOutcome } from './import-items';
import { ZERO_COUNTS, type RunCounts } from './import-runs';
import type { ImportResult } from './importer';

/** RX-16: what the dry run and a batch send back, from the outcomes. Pure. */

const ORDER: Record<RowOutcome['action'], number> = {
  error: 0,
  create: 1,
  update: 2,
  skip: 3,
};

export function countOutcomes(outcomes: readonly RowOutcome[]): RunCounts {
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

/** The review table: rows to fix first, then changes, then skips (capped). */
export function previewRows(outcomes: readonly RowOutcome[]): ImportRowDto[] {
  return [...outcomes]
    .sort((a, b) => ORDER[a.action] - ORDER[b.action] || a.line - b.line)
    .slice(0, IMPORT_LIMITS.maxPreviewRows)
    .map(rowDto);
}

/** Error rows with their own cells (the person's file, sent back to them only). */
export function errorRows(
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

/** A whole batch refused (a 4xx): every row is a row to fix; the run moves on. */
export function refusedBatch(lines: readonly number[]): ImportResult {
  return {
    outcomes: lines.map((line) => ({
      line,
      label: '',
      action: 'error' as const,
      issues: [{ code: 'write_failed' as const }],
    })),
    totals: {},
    notices: [],
  };
}

export interface BatchSummary {
  run: ImportRun;
  table: SheetTable;
  result: ImportResult;
  counts: RunCounts;
  runCounts: RunCounts;
  startedAt: number;
}

export function batchResponse(s: BatchSummary): ImportBatchResponseDto {
  const { create, update, skip, error, ...runTotals } = s.runCounts;
  return {
    runId: s.run.id,
    status: s.run.status as ImportBatchResponseDto['status'],
    nextRow: s.run.nextRow,
    totalRows: s.run.totalRows,
    counts: s.counts,
    runCounts: { create, update, skip, error },
    errors: errorRows(s.result.outcomes, s.table, IMPORT_LIMITS.batchRows),
    totals: s.result.totals,
    runTotals,
    notices: s.result.notices,
    tookMs: Date.now() - s.startedAt,
  };
}
