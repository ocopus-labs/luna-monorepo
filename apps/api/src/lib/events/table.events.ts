import type {
  TableStatus,
  TableUpdatedPayload,
  TableUpdateReason,
} from '@ocopus/domain';

/** In-process event; the order gateway relays it as `table:updated` (BE-TBL-03). */
export const TABLE_UPDATED_EVENT = 'table.updated';

export class TableUpdatedEvent implements TableUpdatedPayload {
  constructor(
    public readonly businessId: string,
    public readonly tableId: string,
    public readonly status: TableStatus | null,
    public readonly reason: TableUpdateReason,
  ) {}
}

/** Anything with `emit` (EventEmitter2); keeps the helper free of Nest DI. */
interface Emitter {
  emit(event: string, payload: unknown): unknown;
}

/**
 * Emit after the write has committed: a listener that refetches must see the
 * new state. Never throws; a lost ping only costs the floor a poll cycle.
 */
export function emitTableUpdated(
  emitter: Emitter | undefined,
  businessId: string,
  tableId: string,
  status: string | null,
  reason: TableUpdateReason,
): void {
  try {
    emitter?.emit(
      TABLE_UPDATED_EVENT,
      new TableUpdatedEvent(
        businessId,
        tableId,
        status as TableStatus | null,
        reason,
      ),
    );
  } catch {
    // Listeners are fire-and-forget.
  }
}
