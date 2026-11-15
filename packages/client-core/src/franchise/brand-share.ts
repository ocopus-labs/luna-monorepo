import { ApiError, unwrap, type Schema } from '@ocopus/contract';
import type { ImportMapping, ImportPreset } from '@ocopus/domain';
import type { PolicyClient } from '../http/clients';
import type { ImportDryRun, ImportInspect } from '../imports/api';

/**
 * ML-5 "Share with all locations" (VE-1): franchise owners turn an outlet's
 * own items into brand items, link every outlet's copy of the same product
 * (same SKU / barcode, or the same style code) to them, link outlet items
 * to brand items that already exist, and import a sheet straight into the
 * brand catalogue. Every write has a preview that writes nothing; the
 * server re-checks everything (tenant scope, blockers) under its locks.
 */

export type ShareView = Schema<'ShareResponseDto'>;
export type ShareLink = Schema<'ShareLinkViewDto'>;
export type ShareItem = Schema<'ShareItemViewDto'>;
export type ShareOutlet = Schema<'ShareOutletViewDto'>;
export type ShareBlocker = Schema<'ShareBlockerDto'>;
export type ShareSummary = Schema<'ShareSummaryDto'>;
export type BrandImportBatch = Schema<'BrandImportBatchResponseDto'>;

export interface ShareExclusion {
  readonly businessId: string;
  readonly itemId: string;
}

/** Most items one share may name (the server refuses more). */
export const MAX_SHARE_ITEMS = 25;

const path = (franchiseId: string) => ({ params: { path: { franchiseId } } });

const exclusions = (exclude?: readonly ShareExclusion[]) =>
  exclude?.length ? { exclude: exclude.map((e) => ({ ...e })) } : {};

export interface ShareRequest {
  readonly businessId: string;
  readonly itemIds: readonly string[];
  readonly exclude?: readonly ShareExclusion[];
  /**
   * The preview's `planHash` (required to apply): the server refuses with
   * 409 `CATALOG_SHARE_PLAN_CHANGED` when the plan moved since.
   */
  readonly planHash?: string;
}

const shareBody = (req: ShareRequest): Schema<'ShareItemsApplyDto'> => ({
  businessId: req.businessId,
  itemIds: [...req.itemIds],
  ...exclusions(req.exclude),
  planHash: req.planHash ?? '',
});

const SHARE_PATHS = {
  preview: '/api/v1/franchise/{franchiseId}/catalog/share/preview',
  apply: '/api/v1/franchise/{franchiseId}/catalog/share',
} as const;
const MATCH_PATHS = {
  preview: '/api/v1/franchise/{franchiseId}/catalog/match/preview',
  apply: '/api/v1/franchise/{franchiseId}/catalog/match',
} as const;

/** `preview` writes nothing; `apply` writes (the server re-plans under its locks). */
export type ShareMode = keyof typeof SHARE_PATHS;

/** Share a location's own items with all locations (or preview it). */
export function shareItems(
  client: PolicyClient,
  franchiseId: string,
  req: ShareRequest,
  mode: ShareMode = 'apply',
): Promise<ShareView> {
  return unwrap(client.api.POST(SHARE_PATHS[mode], { ...path(franchiseId), body: shareBody(req) }));
}

export interface MatchRequest {
  readonly businessIds?: readonly string[];
  readonly exclude?: readonly ShareExclusion[];
  /** The preview's (or the last batch's) `planHash`, to apply. */
  readonly planHash?: string;
}

const matchBody = (req: MatchRequest): Schema<'MatchOutletItemsApplyDto'> => ({
  ...(req.businessIds?.length ? { businessIds: [...req.businessIds] } : {}),
  ...exclusions(req.exclude),
  planHash: req.planHash ?? '',
});

/** Link locations' own items to brand items with the same codes (or preview it). */
export function matchOutletItemsOnce(
  client: PolicyClient,
  franchiseId: string,
  req: MatchRequest = {},
  mode: ShareMode = 'apply',
): Promise<ShareView> {
  return unwrap(client.api.POST(MATCH_PATHS[mode], { ...path(franchiseId), body: matchBody(req) }));
}

/**
 * Link every match, a batch (100) per call until none is left. `onBatch`
 * hears the running total. Returns how many were linked.
 */
export async function matchOutletItems(
  client: PolicyClient,
  franchiseId: string,
  req: MatchRequest & { onBatch?: (linked: number, remaining: number) => void } = {},
): Promise<number> {
  let linked = 0;
  let planHash = req.planHash;
  for (let guard = 0; guard < 1000; guard++) {
    // Each batch answers with the fingerprint of what is left.
    const out = await matchOutletItemsOnce(client, franchiseId, { ...req, planHash });
    linked += out.links.length;
    planHash = out.planHash;
    req.onBatch?.(linked, out.remaining);
    if (out.remaining <= 0 || out.links.length === 0) break;
  }
  return linked;
}

/** The plan moved since the preview (409 `CATALOG_SHARE_PLAN_CHANGED`): preview again. */
export function sharePlanChanged(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'CATALOG_SHARE_PLAN_CHANGED';
}

/** The blockers of a refused share / match (409 `CATALOG_SHARE_REFUSED`), else null. */
export function shareRefusal(error: unknown): ShareBlocker[] | null {
  if (!(error instanceof ApiError) || error.code !== 'CATALOG_SHARE_REFUSED') return null;
  const details = error.details as { blockers?: ShareBlocker[] } | undefined;
  return details?.blockers ?? [];
}

// ── Brand import (items) ────────────────────────────────────────────────

const IMPORT_PATHS = {
  inspect: '/api/v1/franchise/{franchiseId}/catalog/import/inspect',
  'dry-run': '/api/v1/franchise/{franchiseId}/catalog/import/dry-run',
  apply: '/api/v1/franchise/{franchiseId}/catalog/import/apply',
} as const;

/** One multipart call: the file plus its fields. */
async function postForm<T>(
  client: PolicyClient,
  call: { franchiseId: string; step: keyof typeof IMPORT_PATHS },
  upload: { file: File; fields: Record<string, string | number | undefined> },
): Promise<T> {
  const f = new FormData();
  f.append('file', upload.file, upload.file.name);
  for (const [k, v] of Object.entries(upload.fields)) {
    if (v !== undefined && v !== '') f.append(k, String(v));
  }
  const out: unknown = await unwrap(
    client.api.POST(IMPORT_PATHS[call.step], {
      ...path(call.franchiseId),
      body: f as unknown as Schema<'BrandImportApplyFormDto'>,
      bodySerializer: (body: unknown) => body as FormData,
    }),
  );
  return out as T;
}

/** A sheet being imported: the file and its column mapping. */
export interface BrandImportRun {
  readonly file: File;
  readonly mapping: ImportMapping;
}

/** The file's headers and a guessed mapping (nothing written). */
export function inspectBrandImport(
  client: PolicyClient,
  franchiseId: string,
  upload: { file: File; preset?: ImportPreset },
): Promise<ImportInspect> {
  const fields = { preset: upload.preset ?? 'luna' };
  return postForm(client, { franchiseId, step: 'inspect' }, { file: upload.file, fields });
}

/** Every row planned against the brand catalogue (nothing written). */
export function dryRunBrandImport(
  client: PolicyClient,
  franchiseId: string,
  run: BrandImportRun,
): Promise<ImportDryRun> {
  const fields = { mapping: JSON.stringify(run.mapping) };
  return postForm(client, { franchiseId, step: 'dry-run' }, { file: run.file, fields });
}

/** The whole file, a batch at a time; returns the summed counts and rows to fix. */
export async function runBrandImport(
  client: PolicyClient,
  franchiseId: string,
  run: BrandImportRun & { onBatch?: (b: BrandImportBatch) => void },
): Promise<{ counts: BrandImportBatch['counts']; errors: BrandImportBatch['errors'] }> {
  const counts = { create: 0, update: 0, skip: 0, error: 0 };
  const errors: BrandImportBatch['errors'] = [];
  const mapping = JSON.stringify(run.mapping);
  let from = 0;
  for (let guard = 0; guard < 1000; guard++) {
    const b = await postForm<BrandImportBatch>(
      client,
      { franchiseId, step: 'apply' },
      { file: run.file, fields: { mapping, from } },
    );
    for (const k of Object.keys(counts) as Array<keyof typeof counts>) counts[k] += b.counts[k];
    errors.push(...b.errors);
    run.onBatch?.(b);
    if (b.done || b.nextRow <= from) break;
    from = b.nextRow;
  }
  return { counts, errors };
}

/** The brand items template (download through the API client). */
export function brandImportTemplatePath(franchiseId: string): string {
  return `/api/v1/franchise/${encodeURIComponent(franchiseId)}/catalog/import/template`;
}
