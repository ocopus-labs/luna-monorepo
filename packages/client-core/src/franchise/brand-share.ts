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
}

const shareBody = (req: ShareRequest): Schema<'ShareItemsDto'> => ({
  businessId: req.businessId,
  itemIds: [...req.itemIds],
  ...exclusions(req.exclude),
});

type SharePath =
  | '/api/v1/franchise/{franchiseId}/catalog/share/preview'
  | '/api/v1/franchise/{franchiseId}/catalog/share';
type MatchPath =
  | '/api/v1/franchise/{franchiseId}/catalog/match/preview'
  | '/api/v1/franchise/{franchiseId}/catalog/match';

function postShare(
  client: PolicyClient,
  call: { franchiseId: string; path: SharePath },
  req: ShareRequest,
): Promise<ShareView> {
  return unwrap(client.api.POST(call.path, { ...path(call.franchiseId), body: shareBody(req) }));
}

function postMatch(
  client: PolicyClient,
  call: { franchiseId: string; path: MatchPath },
  req: MatchRequest,
): Promise<ShareView> {
  return unwrap(client.api.POST(call.path, { ...path(call.franchiseId), body: matchBody(req) }));
}

export const previewShareItems = (client: PolicyClient, franchiseId: string, req: ShareRequest) =>
  postShare(
    client,
    { franchiseId, path: '/api/v1/franchise/{franchiseId}/catalog/share/preview' },
    req,
  );

export const shareItems = (client: PolicyClient, franchiseId: string, req: ShareRequest) =>
  postShare(client, { franchiseId, path: '/api/v1/franchise/{franchiseId}/catalog/share' }, req);

export interface MatchRequest {
  readonly businessIds?: readonly string[];
  readonly exclude?: readonly ShareExclusion[];
}

const matchBody = (req: MatchRequest): Schema<'MatchOutletItemsDto'> => ({
  ...(req.businessIds?.length ? { businessIds: [...req.businessIds] } : {}),
  ...exclusions(req.exclude),
});

export const previewMatchOutletItems = (
  client: PolicyClient,
  franchiseId: string,
  req: MatchRequest = {},
) =>
  postMatch(
    client,
    { franchiseId, path: '/api/v1/franchise/{franchiseId}/catalog/match/preview' },
    req,
  );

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
  for (let guard = 0; guard < 1000; guard++) {
    const out = await postMatch(
      client,
      { franchiseId, path: '/api/v1/franchise/{franchiseId}/catalog/match' },
      req,
    );
    linked += out.links.length;
    req.onBatch?.(linked, out.remaining);
    if (out.remaining <= 0 || out.links.length === 0) break;
  }
  return linked;
}

/** The blockers of a refused share / match (409 `CATALOG_SHARE_REFUSED`), else null. */
export function shareRefusal(error: unknown): ShareBlocker[] | null {
  if (!(error instanceof ApiError) || error.code !== 'CATALOG_SHARE_REFUSED') return null;
  const details = error.details as { blockers?: ShareBlocker[] } | undefined;
  return details?.blockers ?? [];
}

// ── Brand import (items) ────────────────────────────────────────────────

type ImportPath =
  | '/api/v1/franchise/{franchiseId}/catalog/import/inspect'
  | '/api/v1/franchise/{franchiseId}/catalog/import/dry-run'
  | '/api/v1/franchise/{franchiseId}/catalog/import/apply';

/** One multipart call: the file plus its fields. */
async function postForm<T>(
  client: PolicyClient,
  call: { franchiseId: string; path: ImportPath },
  upload: { file: File; fields: Record<string, string | number | undefined> },
): Promise<T> {
  const f = new FormData();
  f.append('file', upload.file, upload.file.name);
  for (const [k, v] of Object.entries(upload.fields)) {
    if (v !== undefined && v !== '') f.append(k, String(v));
  }
  const out: unknown = await unwrap(
    client.api.POST(call.path, {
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

export const inspectBrandImport = (
  client: PolicyClient,
  franchiseId: string,
  file: File,
  preset: ImportPreset = 'luna',
) =>
  postForm<ImportInspect>(
    client,
    { franchiseId, path: '/api/v1/franchise/{franchiseId}/catalog/import/inspect' },
    { file, fields: { preset } },
  );

export const dryRunBrandImport = (client: PolicyClient, franchiseId: string, run: BrandImportRun) =>
  postForm<ImportDryRun>(
    client,
    { franchiseId, path: '/api/v1/franchise/{franchiseId}/catalog/import/dry-run' },
    { file: run.file, fields: { mapping: JSON.stringify(run.mapping) } },
  );

export const applyBrandImportBatch = (
  client: PolicyClient,
  franchiseId: string,
  run: BrandImportRun & { from: number },
) =>
  postForm<BrandImportBatch>(
    client,
    { franchiseId, path: '/api/v1/franchise/{franchiseId}/catalog/import/apply' },
    { file: run.file, fields: { mapping: JSON.stringify(run.mapping), from: run.from } },
  );

/** The whole file, a batch at a time; returns the summed counts and rows to fix. */
export async function runBrandImport(
  client: PolicyClient,
  franchiseId: string,
  run: BrandImportRun & { onBatch?: (b: BrandImportBatch) => void },
): Promise<{ counts: BrandImportBatch['counts']; errors: BrandImportBatch['errors'] }> {
  const counts = { create: 0, update: 0, skip: 0, error: 0 };
  const errors: BrandImportBatch['errors'] = [];
  let from = 0;
  for (let guard = 0; guard < 1000; guard++) {
    const b = await applyBrandImportBatch(client, franchiseId, { ...run, from });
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
