import { unwrap, type Schema } from '@ocopus/contract';
import {
  IMPORT_FIELDS,
  importHeaderKey,
  type ImportEntity,
  type ImportMapping,
  type ImportPreset,
} from '@ocopus/domain';
import type { PolicyClient } from '../http/clients';

/**
 * RX-16: bulk spreadsheet import (Settings › Import). The server parses the
 * file on every call (the device keeps it), so each call sends the file:
 * inspect → dry run → apply in batches. Nothing here stores the file or a
 * row: a customer sheet holds phone numbers.
 */

export type ImportInspect = Schema<'ImportInspectResponseDto'>;
export type ImportDryRun = Schema<'ImportDryRunResponseDto'>;
export type ImportBatch = Schema<'ImportBatchResponseDto'>;
export type ImportTemplate = Schema<'ImportTemplateDto'>;
export type ImportRow = Schema<'ImportRowDto'>;
export type ImportErrorRow = Schema<'ImportErrorRowDto'>;
export type ImportIssue = Schema<'ImportRowIssueDto'>;
export type ImportCounts = Schema<'ImportCountsDto'>;
export type ImportTotals = Schema<'ImportTotalsDto'>;
export type ImportNotice = Schema<'ImportNoticeDto'>;
export type ImportImagesStatus = Schema<'ImportImagesStatusDto'>;
export type ImportImageFailure = Schema<'ImportImageFailureDto'>;

export const importKeys = {
  templates: (businessId: string, entity: ImportEntity) =>
    ['biz', businessId, 'imports', 'templates', entity] as const,
  images: (businessId: string, runId: string) =>
    ['biz', businessId, 'imports', 'runs', runId, 'images'] as const,
} as const;

/** The photos a run is fetching in the background (polled on the Done step). */
export function fetchImportImages(
  client: PolicyClient,
  businessId: string,
  runId: string,
): Promise<ImportImagesStatus> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/imports/runs/{runId}/images', {
      params: { path: { businessId, runId } },
    }),
  );
}

/** The photos that couldn't be fetched, as a file (row, product, URLs, why). */
export function failedImagesCsv(
  rows: readonly ImportImageFailure[],
  describe: (code: string) => string,
  labels: { row: string; product: string; urls: string; problem: string },
): string {
  const lines = [[labels.row, labels.product, labels.urls, labels.problem].map(csvCell).join(',')];
  for (const r of rows) {
    lines.push([String(r.line), r.label, r.urls.join(' | '), describe(r.code)].map(csvCell).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

function form(file: File, fields: Record<string, string | number | undefined>): FormData {
  const f = new FormData();
  f.append('file', file, file.name);
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== '') f.append(k, String(v));
  }
  return f;
}

export async function inspectImport(
  client: PolicyClient,
  businessId: string,
  file: File,
  entity: ImportEntity,
  preset: ImportPreset = 'luna',
): Promise<ImportInspect> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/imports/inspect', {
      params: { path: { businessId } },
      body: form(file, { entity, preset }) as unknown as Schema<'ImportInspectFormDto'>,
      bodySerializer: (body) => body as unknown as FormData,
    }),
  );
}

export interface ImportRequest {
  entity: ImportEntity;
  mapping: ImportMapping;
  /** Opening balances as on (`YYYY-MM-DD`). */
  asOf?: string;
}

export async function dryRunImport(
  client: PolicyClient,
  businessId: string,
  file: File,
  req: ImportRequest,
): Promise<ImportDryRun> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/imports/dry-run', {
      params: { path: { businessId } },
      body: form(file, {
        entity: req.entity,
        mapping: JSON.stringify(req.mapping),
        asOf: req.asOf,
      }) as unknown as Schema<'ImportRunFormDto'>,
      bodySerializer: (body) => body as unknown as FormData,
    }),
  );
}

export async function applyImportBatch(
  client: PolicyClient,
  businessId: string,
  file: File,
  req: ImportRequest & { runId?: string; from: number },
): Promise<ImportBatch> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/imports/apply', {
      params: { path: { businessId } },
      body: form(file, {
        entity: req.entity,
        mapping: JSON.stringify(req.mapping),
        asOf: req.asOf,
        runId: req.runId,
        from: req.from,
      }) as unknown as Schema<'ImportApplyFormDto'>,
      bodySerializer: (body) => body as unknown as FormData,
    }),
  );
}

export async function fetchImportTemplates(
  client: PolicyClient,
  businessId: string,
  entity: ImportEntity,
): Promise<ImportTemplate[]> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/imports/templates', {
      params: { path: { businessId }, query: { entity } },
    }),
  );
  return res.templates;
}

export function saveImportTemplate(
  client: PolicyClient,
  businessId: string,
  body: { entity: ImportEntity; name: string; mapping: Record<string, string> },
): Promise<ImportTemplate> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/imports/templates', {
      params: { path: { businessId } },
      body,
    }),
  );
}

export async function deleteImportTemplate(
  client: PolicyClient,
  businessId: string,
  templateId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/imports/templates/{templateId}', {
      params: { path: { businessId, templateId } },
    }),
  );
}

/** Same-origin path of the Luna template (XLSX) for a kind of import. */
export function importTemplatePath(businessId: string, entity: ImportEntity): string {
  return `/api/v1/business/${encodeURIComponent(businessId)}/imports/template?entity=${entity}`;
}

// ── Pure helpers ─────────────────────────────────────────────────────────

/** A saved template (field → header key) applied to this file's headers. */
export function mappingFromTemplate(
  template: Record<string, string>,
  headers: readonly string[],
): ImportMapping {
  const keys = headers.map(importHeaderKey);
  const out: ImportMapping = {};
  const used = new Set<number>();
  for (const [field, header] of Object.entries(template)) {
    const at = keys.findIndex((k, i) => k === header && !used.has(i));
    if (at >= 0) {
      out[field] = at;
      used.add(at);
    }
  }
  return out;
}

/** A mapping as a template body (field → the header text it maps). */
export function templateFromMapping(
  mapping: ImportMapping,
  headers: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [field, col] of Object.entries(mapping)) {
    const h = headers[col];
    if (h) out[field] = h;
  }
  return out;
}

/** The fields of a kind, required first, in template order. */
export function importFieldsOf(entity: ImportEntity) {
  const defs = IMPORT_FIELDS[entity];
  return [...defs.filter((d) => d.required), ...defs.filter((d) => !d.required)];
}

/**
 * One CSV cell. A cell that a spreadsheet would run as a formula (`=`, `+`,
 * `-`, `@`, unless it is a plain number like `-500`) gets a leading `'`.
 */
const csvCell = (raw: string) => {
  const v = /^[=+\-@]/.test(raw) && !/^[+-]?\d[\d,.]*$/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};

/**
 * The "rows to fix" file: the original columns plus the row number and the
 * problems in words, so the person fixes the cells and imports the file
 * again (rows that went in are skips the second time). Built on the
 * device from the person's own rows; never sent anywhere.
 */
export function errorRowsCsv(
  headers: readonly string[],
  rows: readonly ImportErrorRow[],
  describe: (issue: ImportIssue) => string,
  labels: { row: string; problem: string },
): string {
  const lines = [[labels.row, ...headers, labels.problem].map(csvCell).join(',')];
  for (const r of [...rows].sort((a, b) => a.line - b.line)) {
    lines.push(
      [String(r.line), ...headers.map((_, i) => r.cells[i] ?? ''), r.issues.map(describe).join('; ')]
        .map(csvCell)
        .join(','),
    );
  }
  return `﻿${lines.join('\r\n')}\r\n`;
}

export interface ImportProgress {
  runId: string;
  nextRow: number;
  totalRows: number;
  runCounts: ImportCounts;
  runTotals: ImportTotals;
  errors: ImportErrorRow[];
  notices: ImportNotice[];
}

/**
 * Apply a whole file batch by batch from `from` (0, or where a run stopped),
 * reporting progress after each batch. A 409 `IMPORT_OUT_OF_STEP` (another
 * tab, or a retry after a lost response) continues from the server's
 * `nextRow`. `signal` stops between batches; the run is then resumable.
 */
export async function runImport(
  apply: (from: number, runId: string | undefined) => Promise<ImportBatch>,
  opts: {
    from?: number;
    runId?: string;
    onProgress: (p: ImportProgress) => void;
    signal?: AbortSignal;
    nextRowOf?: (error: unknown) => number | null;
  },
): Promise<ImportProgress> {
  let from = opts.from ?? 0;
  let runId = opts.runId;
  const errors: ImportErrorRow[] = [];
  const notices = new Map<string, ImportNotice>();
  let last: ImportProgress | null = null;
  let retried = false;
  for (;;) {
    if (opts.signal?.aborted && last) return last;
    let batch: ImportBatch;
    try {
      batch = await apply(from, runId);
      retried = false;
    } catch (e) {
      const next = opts.nextRowOf?.(e) ?? null;
      if (next === null || retried || !runId) throw e;
      retried = true;
      from = next;
      continue;
    }
    runId = batch.runId;
    from = batch.nextRow;
    errors.push(...batch.errors);
    for (const n of batch.notices) notices.set(n.code, n);
    last = {
      runId: batch.runId,
      nextRow: batch.nextRow,
      totalRows: batch.totalRows,
      runCounts: batch.runCounts,
      runTotals: batch.runTotals,
      errors,
      notices: [...notices.values()],
    };
    opts.onProgress(last);
    if (batch.status === 'done') return last;
  }
}
