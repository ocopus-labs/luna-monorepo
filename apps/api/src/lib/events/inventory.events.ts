import type { CatalogStockState } from '@ocopus/domain';

/**
 * In-process event; the order gateway relays it to the business room as
 * `catalog:stock_state` (inventory-brief §5.3) so POS and menus patch the
 * affected dishes in place. Emitted after the movement's transaction
 * committed. No costs, no quantities beyond portions.
 */
export const CATALOG_STOCK_STATE_EVENT = 'catalog.stock_state';
export const CATALOG_STOCK_STATE_SOCKET_EVENT = 'catalog:stock_state';

export interface CatalogStockStateChange {
  menuItemId: string;
  /** '' for the dish itself; an option id for a size/add-on. */
  optionId: string;
  state: CatalogStockState;
  /** Whole portions left (null = nothing gates it). */
  portions: number | null;
}

export class CatalogStockStateEvent {
  constructor(
    public readonly businessId: string,
    public readonly changes: CatalogStockStateChange[],
  ) {}
}

interface Emitter {
  emit(event: string, payload: unknown): unknown;
}

/** Fire-and-forget; never throws. Skips an empty change list. */
export function emitCatalogStockState(
  emitter: Emitter | undefined,
  businessId: string,
  changes: readonly CatalogStockStateChange[],
): void {
  if (!changes.length) return;
  try {
    emitter?.emit(
      CATALOG_STOCK_STATE_EVENT,
      new CatalogStockStateEvent(businessId, [...changes]),
    );
  } catch {
    // Listeners are fire-and-forget.
  }
}
