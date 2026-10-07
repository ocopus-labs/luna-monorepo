import type { FloorUpdatedPayload, FloorUpdateReason } from '@ocopus/domain';

/** In-process event; the order gateway relays it as `floor:updated`. */
export const FLOOR_UPDATED_EVENT = 'floor.updated';

export class FloorUpdatedEvent implements FloorUpdatedPayload {
  constructor(
    public readonly businessId: string,
    public readonly areaId: string,
    public readonly layoutVersion: number,
    public readonly reason: FloorUpdateReason,
  ) {}
}

interface Emitter {
  emit(event: string, payload: unknown): unknown;
}

/**
 * Emit after the write has committed, so a refetch sees it. Never throws; a
 * lost ping only costs the floor a poll cycle.
 */
export function emitFloorUpdated(
  emitter: Emitter | undefined,
  businessId: string,
  areaId: string,
  layoutVersion: number,
  reason: FloorUpdateReason,
): void {
  try {
    emitter?.emit(
      FLOOR_UPDATED_EVENT,
      new FloorUpdatedEvent(businessId, areaId, layoutVersion, reason),
    );
  } catch {
    // Listeners are fire-and-forget.
  }
}
