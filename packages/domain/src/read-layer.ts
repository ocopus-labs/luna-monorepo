/**
 * The client read layer (read-layer-brief): the socket signals that keep a
 * device's copy of business data fresh, and the projections that decide what
 * of a response may leave the server's room or be written to a device.
 *
 * The API (`toSocketOrder` in the order gateway, the menu read) and the
 * clients (`client-core`'s persisted projections) import these lists, so
 * there is one definition of "PII-free order" and "cost-free menu".
 */

// ── Socket events (room `business:<id>`) ──────────────────────────────────

/** An explicit menu publish (`POST …/menu/publish`): `{ businessId }`. */
export const MENU_PUBLISHED_SOCKET_EVENT = 'menu:published';

/**
 * Any committed catalog write (BE-READ-02): items, categories, modifier
 * groups, quick groups and the POS layout. Favorites are per user and never
 * signalled. Emitted after commit, at most once per business per
 * {@link CATALOG_CHANGED_COALESCE_MS}; a coalesced emit carries the highest
 * revision and every scope it folded in.
 */
export const CATALOG_CHANGED_SOCKET_EVENT = 'catalog:changed';

/** The plan of a business moved (FND-FR-63): `{ businessId, … }`. */
export const SUBSCRIPTION_PLAN_CHANGED_SOCKET_EVENT = 'subscription:plan_changed';

export const CATALOG_CHANGE_SCOPES = ['items', 'categories', 'modifiers', 'layout'] as const;
export type CatalogChangeScope = (typeof CATALOG_CHANGE_SCOPES)[number];

/** The `catalog:changed` payload: ids and numbers only, no PII, no money. */
export interface CatalogChangedPayload {
  readonly businessId: string;
  /** `menu_items.revision` after the write; monotonic per business. */
  readonly revision: number;
  /** What moved, so a screen can skip a refetch it doesn't need. Never empty. */
  readonly scopes: readonly CatalogChangeScope[];
}

/** Server-side coalescing window for `catalog:changed` (brief §12, BE-READ-02). */
export const CATALOG_CHANGED_COALESCE_MS = 500;

/** The menu blob sections a write touched → the scopes it signals. */
export function catalogScopesForSections(sections: readonly string[]): CatalogChangeScope[] {
  const out = new Set<CatalogChangeScope>();
  for (const s of sections) {
    if (s === 'items') out.add('items');
    else if (s === 'categories') out.add('categories');
    else if (s === 'modifierGroups') out.add('modifiers');
    else if (s === 'groups' || s === 'posLayout') out.add('layout');
  }
  return CATALOG_CHANGE_SCOPES.filter((s) => out.has(s));
}

/** Parse a `catalog:changed` payload from the wire; null when it isn't one. */
export function parseCatalogChanged(payload: unknown): CatalogChangedPayload | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as { businessId?: unknown; revision?: unknown; scopes?: unknown };
  if (typeof p.businessId !== 'string' || typeof p.revision !== 'number') return null;
  if (!Number.isFinite(p.revision)) return null;
  const scopes = Array.isArray(p.scopes)
    ? CATALOG_CHANGE_SCOPES.filter((s) => (p.scopes as unknown[]).includes(s))
    : [];
  return { businessId: p.businessId, revision: p.revision, scopes };
}

// ── Order projections ─────────────────────────────────────────────────────

/**
 * Order fields that never leave the HTTP response for a socket room or a
 * device store: customer contact data (BE-CUS-18) and the guest's
 * `trackingToken`, a bearer capability for the public track/cancel/pay
 * routes. `customerPhone` / `customerEmail` are not Order columns but
 * flattened shapes some callers emit.
 */
export const ORDER_PII_FIELDS = [
  'customerInfo',
  'deliveryAddress',
  'trackingToken',
  'customerPhone',
  'customerEmail',
] as const;

/** The only fields of an included `customer` a socket payload may carry. */
export const SOCKET_CUSTOMER_FIELDS = ['id', 'name'] as const;

/**
 * The only fields of an included `customer` a device may store. The name is
 * personal data too (read-layer-brief finding 4, D-R6): a persisted open
 * order or KDS ticket keeps the customer id and nothing else.
 */
export const PERSISTED_CUSTOMER_FIELDS = ['id'] as const;

/**
 * Bumped when a projection below changes what it keeps, so a device's cached
 * copy made under the old rule is dropped (part of the read-cache buster,
 * brief §4.2).
 */
export const READ_PROJECTION_VERSION = 1;

function projectOrder<T>(order: T, customerFields: readonly string[]): T {
  if (!order || typeof order !== 'object' || Array.isArray(order)) return order;
  const copy: Record<string, unknown> = { ...(order as Record<string, unknown>) };
  for (const field of ORDER_PII_FIELDS) delete copy[field];
  const customer = copy.customer;
  if (customer && typeof customer === 'object') {
    const source = customer as Record<string, unknown>;
    copy.customer = Object.fromEntries(
      customerFields.filter((f) => f in source).map((f) => [f, source[f]]),
    );
  }
  return copy as T;
}

/**
 * An order as the `business:<id>` room may see it: no contact data, an
 * included `customer` reduced to `{id, name}`. Non-objects pass through.
 */
export function toSocketOrder<T>(order: T): T {
  return projectOrder(order, SOCKET_CUSTOMER_FIELDS);
}

/**
 * An order as a device may store it (open orders, KDS boards): the socket
 * projection, and the customer reduced to its id. Non-objects pass through.
 */
export function toPersistedOrder<T>(order: T): T {
  return projectOrder(order, PERSISTED_CUSTOMER_FIELDS);
}

/** {@link toPersistedOrder} over a list, or over `{ orders: [...] }`-style envelopes. */
export function toPersistedOrders<T>(orders: readonly T[]): T[] {
  return orders.map((o) => toPersistedOrder(o));
}

// ── Menu projection ───────────────────────────────────────────────────────

/**
 * Legacy cost fields a stored menu item may still carry (inventory phase A
 * stopped writing them; recipes and costing have their own MANAGER+ routes).
 * `GET …/menu` never returns them (BE-READ-00), and a client strips them
 * again before persisting (`menuForRole`, belt and braces).
 */
export const MENU_ITEM_COST_FIELDS = ['ingredients', 'foodCost'] as const;

/** A menu item without its legacy cost fields. Non-objects pass through. */
export function withoutMenuItemCost<T>(item: T): T {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  const record = item as Record<string, unknown>;
  if (!MENU_ITEM_COST_FIELDS.some((f) => f in record)) return item;
  const copy: Record<string, unknown> = { ...record };
  for (const f of MENU_ITEM_COST_FIELDS) delete copy[f];
  return copy as T;
}

/** A menu response (`{ items: [...] , … }`) with every item cost-free. */
export function withoutMenuCost<T>(menu: T): T {
  if (!menu || typeof menu !== 'object') return menu;
  const record = menu as Record<string, unknown>;
  if (!Array.isArray(record.items)) return menu;
  return { ...record, items: record.items.map((i) => withoutMenuItemCost(i)) } as T;
}
