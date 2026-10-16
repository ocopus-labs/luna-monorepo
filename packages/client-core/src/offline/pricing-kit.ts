import { unwrap, type Schema } from '@ocopus/contract';
import { reducerContextFrom, type ReducerContext } from '@ocopus/domain/browser';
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

export function offlineReducerContext(
  menuRaw: unknown,
  kit: OfflinePricingKit | null,
): ReducerContext | null {
  // One definition with the hub (LAN-02): @ocopus/domain `reducerContextFrom`.
  return reducerContextFrom(menuRaw, kit);
}
