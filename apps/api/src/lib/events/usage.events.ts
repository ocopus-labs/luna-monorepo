/**
 * Usage facts about a business that have no other listener yet, emitted
 * **after** the write committed (PostHog plan §1.7): the product-analytics
 * module turns them into business-level events with no person. Ids, enums
 * and counts only; no names, no amounts. Emitting never throws.
 */

export const BUSINESS_CREATED_EVENT = 'business.created';
export const DEVICE_PAIRED_EVENT = 'device.paired';
export const OFFLINE_BATCH_SYNCED_EVENT = 'offline.batch_synced';

export class BusinessCreatedEvent {
  constructor(
    public readonly businessId: string,
    /** `business.type` (`restaurant`, `cafe`, …). */
    public readonly businessType: string,
  ) {}
}

export class DevicePairedEvent {
  constructor(
    public readonly businessId: string,
    /** `shared` (paired to the business) or `personal`. */
    public readonly kind: string,
  ) {}
}

export class OfflineBatchSyncedEvent {
  constructor(
    public readonly businessId: string,
    /** Commands in the batch applied now (not replays, deferrals or refusals). */
    public readonly appliedCount: number,
  ) {}
}

interface Emitter {
  emit(event: string, payload: unknown): unknown;
}

/** Fire-and-forget; a missed usage fact is never worth a failed request. */
export function emitUsageEvent(
  emitter: Emitter | undefined,
  name: string,
  event: BusinessCreatedEvent | DevicePairedEvent | OfflineBatchSyncedEvent,
): void {
  try {
    emitter?.emit(name, event);
  } catch {
    // Listeners run async; a synchronous throw here is a wiring bug only.
  }
}
