import type { CatalogChangeScope } from '@ocopus/domain';

/**
 * In-process event (BE-READ-02): a catalog write committed and moved the
 * menu record's `revision`. The order gateway relays it, coalesced per
 * business, to the business room as `catalog:changed` so other tills, the
 * KDS and open catalog screens refetch the menu without waiting for a
 * focus refetch. Ids and numbers only.
 */
export const CATALOG_CHANGED_EVENT = 'catalog.changed';

export class CatalogChangedEvent {
  constructor(
    public readonly businessId: string,
    public readonly revision: number,
    public readonly scopes: readonly CatalogChangeScope[],
  ) {}
}

interface Emitter {
  emit(event: string, payload: unknown): unknown;
}

/** Fire-and-forget after commit; never throws, skips an empty scope list. */
export function emitCatalogChanged(
  emitter: Emitter | undefined,
  businessId: string,
  revision: number,
  scopes: readonly CatalogChangeScope[],
): void {
  if (!scopes.length) return;
  try {
    emitter?.emit(
      CATALOG_CHANGED_EVENT,
      new CatalogChangedEvent(businessId, revision, scopes),
    );
  } catch {
    // A missed signal only delays other devices until their next refetch.
  }
}
