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

export function previewShareItems(
  client: PolicyClient,
  franchiseId: string,
  req: ShareRequest,
): Promise<ShareView> {
  return unwrap(
    client.api.POST('/api/v1/franchise/{franchiseId}/catalog/share/preview', {
      ...path(franchiseId),
      body: shareBody(req),
    }),
  );
}

export function shareItems(
  client: PolicyClient,
  franchiseId: string,
  req: ShareRequest,
): Promise<ShareView> {
  return unwrap(
    client.api.POST('/api/v1/franchise/{franchiseId}/catalog/share', {
      ...path(franchiseId),
      body: shareBody(req),
    }),
  );
}

export interface MatchRequest {
  readonly businessIds?: readonly string[];
  readonly exclude?: readonly ShareExclusion[];
}

const matchBody = (req: MatchRequest): Schema<'MatchOutletItemsDto'> => ({
  ...(req.businessIds?.length ? { businessIds: [...req.businessIds] } : {}),
  ...exclusions(req.exclude),
});

export function previewMatchOutletItems(
  client: PolicyClient,
  franchiseId: string,
  req: MatchRequest = {},
): Promise<ShareView> {
  return unwrap(
    client.api.POST('/api/v1/franchise/{franchiseId}/catalog/match/preview', {
      ...path(franchiseId),
      body: matchBody(req),
    }),
  );
}

/**
 * Link every match, a batch (100) per call until none is left. `onBatch`
 * hears the running total. Returns how many were linked.
 */
export async function matchOutletItems(
  client: PolicyClient,
  franchiseId: string,
  req: MatchRequest = {},
  onBatch?: (linked: number, remaining: number) => void,
): Promise<number> {
  let linked = 0;
  for (let guard = 0; guard < 1000; guard++) {
    const out = await unwrap(
      client.api.POST('/api/v1/franchise/{franchiseId}/catalog/match', {
        ...path(franchiseId),
        body: matchBody(req),
      }),
    );
    linked += out.links.length;
    onBatch?.(linked, out.remaining);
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

function form(file: File, fields: Record<string, string | number | undefined>): FormData {
  const f = new FormData();
  f.append('file', file, file.name);
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== '') f.append(k, String(v));
  }
  return f;
}

export function inspectBrandImport(
  client: PolicyClient,
  franchiseId: string,
  file: File,
  preset: ImportPreset = 'luna',
): Promise<ImportInspect> {
  return unwrap(
    client.api.POST('/api/v1/franchise/{franchiseId}/catalog/import/inspect', {
      ...path(franchiseId),
      body: form(file, { preset }) as unknown as Schema<'BrandImportInspectFormDto'>,
      bodySerializer: (body) => body as unknown as FormData,
    }),
  );
}

export function dryRunBrandImport(
  client: PolicyClient,
  franchiseId: string,
  file: File,
  mapping: ImportMapping,
): Promise<ImportDryRun> {
  return unwrap(
    client.api.POST('/api/v1/franchise/{franchiseId}/catalog/import/dry-run', {
      ...path(franchiseId),
      body: form(file, {
        mapping: JSON.stringify(mapping),
      }) as unknown as Schema<'BrandImportRunFormDto'>,
      bodySerializer: (body) => body as unknown as FormData,
    }),
  );
}

export function applyBrandImportBatch(
  client: PolicyClient,
  franchiseId: string,
  file: File,
  mapping: ImportMapping,
  from: number,
): Promise<BrandImportBatch> {
  return unwrap(
    client.api.POST('/api/v1/franchise/{franchiseId}/catalog/import/apply', {
      ...path(franchiseId),
      body: form(file, {
        mapping: JSON.stringify(mapping),
        from,
      }) as unknown as Schema<'BrandImportApplyFormDto'>,
      bodySerializer: (body) => body as unknown as FormData,
    }),
  );
}

/** The whole file, a batch at a time; returns the summed counts and rows to fix. */
export async function runBrandImport(
  client: PolicyClient,
  franchiseId: string,
  file: File,
  mapping: ImportMapping,
  onBatch?: (b: BrandImportBatch) => void,
): Promise<{ counts: BrandImportBatch['counts']; errors: BrandImportBatch['errors'] }> {
  const counts = { create: 0, update: 0, skip: 0, error: 0 };
  const errors: BrandImportBatch['errors'] = [];
  let from = 0;
  for (let guard = 0; guard < 1000; guard++) {
    const b = await applyBrandImportBatch(client, franchiseId, file, mapping, from);
    for (const k of Object.keys(counts) as Array<keyof typeof counts>) counts[k] += b.counts[k];
    errors.push(...b.errors);
    onBatch?.(b);
    if (b.done || b.nextRow <= from) break;
    from = b.nextRow;
  }
  return { counts, errors };
}

/** The brand items template (download through the API client). */
export function brandImportTemplatePath(franchiseId: string): string {
  return `/api/v1/franchise/${encodeURIComponent(franchiseId)}/catalog/import/template`;
}
