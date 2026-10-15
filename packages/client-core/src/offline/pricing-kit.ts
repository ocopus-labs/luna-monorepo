import { unwrap, type Schema } from '@ocopus/contract';
import type { ReducerContext, TaxContext } from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';
import { jsonEntry, readJsonEntry, type Namespace, type StorageAdapter } from '../local/store';

/**
 * The offline pricing kit (OFF-04, offline-write-brief §3.8): the tax inputs
 * the server would use for a walk-in bill (`GET …/sync/pricing`), fetched by
 * a shared till while online and kept beside its grant in the device scope
 * of the local store. Combined with the cached menu it becomes the reducer's
 * {@link ReducerContext}, so an offline bill is estimated the way the server
 * will price it. Only an estimate: the server re-prices every synced command.
 */
export type OfflinePricingKit = Schema<'OfflinePricingKitDto'>;

export const OFFLINE_PRICING_NS: Namespace = { scope: 'device', area: 'offline-pricing' };
const PRICING_BUSTER = 'offline-pricing-v1';
/** As long as the longest grant window (5 days) plus a day. */
const PRICING_MAX_AGE_MS = 6 * 86_400_000;

export async function fetchOfflinePricingKit(
  client: PolicyClient,
  businessId: string,
): Promise<OfflinePricingKit> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/sync/pricing', {
      params: { path: { businessId } },
    }),
  );
}

interface StoredKit {
  v: 1;
  kit: OfflinePricingKit;
  storedAt: number;
}

export async function storePricingKit(
  store: StorageAdapter,
  businessId: string,
  kit: OfflinePricingKit,
  now = Date.now(),
): Promise<void> {
  await store.set(
    OFFLINE_PRICING_NS,
    businessId,
    jsonEntry({ v: 1, kit, storedAt: now } satisfies StoredKit, {
      buster: PRICING_BUSTER,
      maxAgeMs: PRICING_MAX_AGE_MS,
      now,
    }),
  );
}

export async function readStoredPricingKit(
  store: StorageAdapter,
  businessId: string,
): Promise<OfflinePricingKit | null> {
  const entry = await store.get(OFFLINE_PRICING_NS, businessId).catch(() => undefined);
  if (!entry || entry.buster !== PRICING_BUSTER) return null;
  const v = readJsonEntry<StoredKit>(entry);
  return v?.v === 1 && v.kit && typeof v.kit === 'object' ? v.kit : null;
}

export async function clearStoredPricingKits(store: StorageAdapter): Promise<void> {
  const keys = await store.keys(OFFLINE_PRICING_NS).catch(() => [] as string[]);
  for (const k of keys) await store.delete(OFFLINE_PRICING_NS, k).catch(() => undefined);
}

const finite = (v: unknown, fallback = 0): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

/** A flat context: what a business with tax off prices with. */
const FLAT: TaxContext = { mode: 'flat' };

/**
 * The reducer's context from the cached raw menu (`GET …/menu`, as the read
 * cache keeps it) and the kit. No kit yet (a device that never reached
 * `…/sync/pricing`) prices with no tax: the estimate is lower than the bill,
 * never trusted, and the server's figure replaces it at sync.
 */
export function offlineReducerContext(
  menuRaw: unknown,
  kit: OfflinePricingKit | null,
): ReducerContext | null {
  if (!menuRaw || typeof menuRaw !== 'object') return null;
  const m = menuRaw as Record<string, unknown>;
  if (!Array.isArray(m.items)) return null;
  const tax: TaxContext = kit?.tax
    ? {
        mode: kit.tax.mode === 'regime' ? 'regime' : 'flat',
        ...(kit.tax.regime && { regime: kit.tax.regime as TaxContext['regime'] }),
        ...(kit.tax.regionCode && { regionCode: kit.tax.regionCode }),
        ...(kit.tax.placeOfSupply && { placeOfSupply: kit.tax.placeOfSupply }),
      }
    : FLAT;
  return {
    menu: {
      revision: finite(m.revision),
      items: m.items as ReducerContext['menu']['items'],
      modifierGroups: (Array.isArray(m.modifierGroups)
        ? m.modifierGroups
        : null) as ReducerContext['menu']['modifierGroups'],
      categories: (Array.isArray(m.categories)
        ? m.categories
        : []) as ReducerContext['menu']['categories'],
    },
    tax,
    taxDefaults: {
      regimeDefaultRate: finite(kit?.regimeDefaultRate),
      flatRate: finite(kit?.flatRate),
    },
    ...(kit && typeof kit.serviceChargeRate === 'number'
      ? { serviceChargeRate: kit.serviceChargeRate }
      : {}),
  };
}
