import { ApiError, unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * RX-40 (franchise-plan F8): an outlet's view of its brand catalog: which
 * items carry the "Brand item" chip, the policy, the brand items it hid,
 * and per item the brand price, MRP, band and its own overrides
 * (`GET|PUT|DELETE /business/:businessId/catalog/overrides…`). The server
 * enforces the policy (`CATALOG_PRICE_OUT_OF_BAND`, `CATALOG_OVERRIDE_LOCKED`,
 * `CATALOG_PRICE_ABOVE_MRP`); the band here only lets the screen say so
 * first.
 */

export type OutletBrandCatalog = Schema<'OutletBrandCatalogDto'>;
export type OutletBrandItem = Schema<'OutletBrandCatalogItemDto'>;
export type OutletBrandVariant = Schema<'OutletBrandCatalogVariantDto'>;
export type BrandOverrideKind = 'item' | 'variant' | 'option';

export interface BrandOverridePatch {
  /** Decimal string; `null` clears back to the brand price. */
  readonly price?: string | null;
  /** `null` clears back to the brand's availability. */
  readonly isAvailable?: boolean | null;
  readonly hidden?: boolean;
}

/** Under the catalog key, so every catalog write refreshes it. */
export const brandOverrideKeys = {
  brand: (businessId: string) => ['biz', businessId, 'catalog', 'brand'] as const,
  item: (businessId: string, itemId: string) =>
    ['biz', businessId, 'catalog', 'brand', 'item', itemId] as const,
} as const;

/** The outlet's brand catalog, or `null` when it reads none. */
export async function fetchOutletBrandCatalog(
  client: PolicyClient,
  businessId: string,
): Promise<OutletBrandCatalog | null> {
  const raw = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/catalog/overrides', {
      params: { path: { businessId } },
    }),
  );
  return raw.brand ?? null;
}

/** One brand item here; `null` when the id isn't a live brand item at this outlet. */
export async function fetchOutletBrandItem(
  client: PolicyClient,
  businessId: string,
  itemId: string,
): Promise<OutletBrandItem | null> {
  try {
    return await unwrap(
      client.api.GET('/api/v1/business/{businessId}/catalog/overrides/items/{itemId}', {
        params: { path: { businessId, itemId } },
      }),
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export async function setBrandOverride(
  client: PolicyClient,
  businessId: string,
  kind: BrandOverrideKind,
  targetId: string,
  patch: BrandOverridePatch,
): Promise<void> {
  const body: Schema<'SetCatalogOverrideDto'> = {
    ...(patch.price !== undefined ? { price: patch.price === null ? null : Number(patch.price) } : {}),
    ...(patch.isAvailable !== undefined ? { isAvailable: patch.isAvailable } : {}),
    ...(patch.hidden !== undefined ? { hidden: patch.hidden } : {}),
  };
  await unwrap(
    client.api.PUT('/api/v1/business/{businessId}/catalog/overrides/{kind}/{targetId}', {
      params: { path: { businessId, kind, targetId } },
      body,
    }),
  );
}

/** Back to every brand value (always allowed). */
export async function clearBrandOverride(
  client: PolicyClient,
  businessId: string,
  kind: BrandOverrideKind,
  targetId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/catalog/overrides/{kind}/{targetId}', {
      params: { path: { businessId, kind, targetId } },
    }),
  );
}

/** Whether a price may be overridden at all under this policy. */
export function brandPriceLocked(policy: {
  readonly pricePolicy: string;
  readonly lockedFields: readonly string[];
}): boolean {
  return policy.pricePolicy === 'locked' || policy.lockedFields.includes('price');
}

/**
 * The calm hint for a price outside the band, or `null` when it's inside
 * (exact decimal comparison on 4-decimal strings; the server decides).
 */
export function outsideBand(
  price: string,
  band: { readonly min: string; readonly max: string } | null | undefined,
): boolean {
  if (!band || price.trim() === '') return false;
  const toMinor = (v: string) => {
    const [i = '0', f = ''] = v.trim().split('.');
    return BigInt(i + (f + '0000').slice(0, 4));
  };
  try {
    const p = toMinor(price);
    return p < toMinor(band.min) || p > toMinor(band.max);
  } catch {
    return false;
  }
}

/**
 * The band a `CATALOG_PRICE_OUT_OF_BAND` refusal names (`details.min/max`,
 * exact decimals), so the screen can say the allowed range; null otherwise.
 */
export function refusedBand(error: unknown): { min: string; max: string } | null {
  if (!(error instanceof ApiError) || error.code !== 'CATALOG_PRICE_OUT_OF_BAND') return null;
  const d = error.details as { min?: unknown; max?: unknown } | undefined;
  return typeof d?.min === 'string' && typeof d.max === 'string' ? { min: d.min, max: d.max } : null;
}
