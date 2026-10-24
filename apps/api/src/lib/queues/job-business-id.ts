/**
 * FND-2: the tenant key in BullMQ job payloads.
 *
 * Jobs used to carry the business as `restaurantId`. Writers now put it under
 * `businessId` **and** `restaurantId` for one release, so a worker still on
 * the previous build (a rolling deploy) reads what it expects; readers take
 * `businessId ?? restaurantId`, so a job queued by the previous build (or
 * retried from before the deploy) still finds its business.
 *
 * TODO(FND-3): stop writing `restaurantId` (drop `tenantJobKeys`' second key)
 * once no job queued before the FND-2 deploy can still be in a queue, then
 * drop the fallback in `jobBusinessId`.
 */

/** The tenant keys a job payload carries while both names are written. */
export interface TenantJobKeys {
  businessId: string;
  /** @deprecated Same value as `businessId`. TODO(FND-3): remove. */
  restaurantId?: string;
}

/** Spread into a job payload: `{ ...tenantJobKeys(businessId), … }`. */
export function tenantJobKeys(businessId: string): Required<TenantJobKeys> {
  return { businessId, restaurantId: businessId };
}

/** The business a stored job belongs to (new key first), or undefined. */
export function jobBusinessId(data: unknown): string | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const d = data as { businessId?: unknown; restaurantId?: unknown };
  for (const id of [d.businessId, d.restaurantId]) {
    if (typeof id === 'string' && id !== '') return id;
  }
  return undefined;
}

/**
 * A stored job with `businessId` filled from whichever key it was written
 * with, or null when it has neither (callers drop such a job: never act on a
 * tenant row without its tenant).
 */
export function withJobBusinessId<T extends TenantJobKeys>(
  data: Omit<T, 'businessId'> & { businessId?: string },
): T | null {
  const businessId = jobBusinessId(data);
  return businessId ? ({ ...data, businessId } as T) : null;
}
