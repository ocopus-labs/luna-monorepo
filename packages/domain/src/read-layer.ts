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

/**
 * A versioned settings save committed (BE-READ-03): `{ businessId, versions,
 * sections }` with the business's section versions after the save (section
 * names and numbers only, never values). Screens reload the context; the till
 * refetches its tender list when `paymentMethods` moved; an open settings
 * form says someone else saved it.
 */
export const SETTINGS_CHANGED_SOCKET_EVENT = 'settings:changed';

export interface SettingsChangedPayload {
  readonly businessId: string;
  /** Section → version after the save (`settings.versions`). */
  readonly versions: Readonly<Record<string, number>>;
  /** The sections this save moved. */
  readonly sections: readonly string[];
}

/** Parse a `settings:changed` payload from the wire; null when it isn't one. */
export function parseSettingsChanged(payload: unknown): SettingsChangedPayload | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as { businessId?: unknown; versions?: unknown; sections?: unknown };
  if (typeof p.businessId !== 'string') return null;
  const versions: Record<string, number> = {};
  if (p.versions && typeof p.versions === 'object' && !Array.isArray(p.versions)) {
    for (const [k, v] of Object.entries(p.versions as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) versions[k] = v;
    }
  }
  const sections = Array.isArray(p.sections)
    ? p.sections.filter((s): s is string => typeof s === 'string')
    : [];
  return { businessId: p.businessId, versions, sections };
}

/**
 * A membership changed (BE-READ-05): the caller's role, permissions or status
 * in a business moved, or they were removed. Sent to the member's own room
 * (`user:<id>`), never the business room: `{ businessId }` only. The client
 * wipes that business namespace at once (instead of on the next 403) and
 * reloads the business context, which tells it the new role or no access.
 */
export const MEMBER_CHANGED_SOCKET_EVENT = 'member:changed';

export interface MemberChangedPayload {
  readonly businessId: string;
}

/** Parse a `member:changed` payload from the wire; null when it isn't one. */
export function parseMemberChanged(payload: unknown): MemberChangedPayload | null {
  const id = (payload as { businessId?: unknown } | null)?.businessId;
  return typeof id === 'string' && id ? { businessId: id } : null;
}

/** The per-user socket room `member:changed` goes to. */
export const memberRoom = (userId: string) => `user:${userId}`;

// ── Order projections ─────────────────────────────────────────────────────

/**
 * Order fields that never leave the HTTP response for a socket room or a
 * device store: customer contact data (BE-CUS-18) and the guest's
 * `trackingToken`, a bearer capability for the public track/cancel/pay
 * routes. `customerPhone` / `customerEmail` are not Order columns but
 * flattened shapes some callers emit. One exception (OFF-05a,
 * offline-write-brief §7.4a): the raw token a till minted for its own
 * offline `order.create` stays in that device's encrypted outbox and local
 * order row (to print the provisional bill's link); a server copy never
 * brings a token to a device.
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
 * The only fields of an included `table` an order carries on the wire (HTTP
 * order reads, KDS, the `order:*` socket events). The full row holds the QR
 * secret (`qrToken`, `qrCode` with the token in its URL) and the session's
 * QR PIN and device HMACs; none of that belongs on an order. The API selects
 * exactly these columns (`ORDER_TABLE_SELECT`) and {@link toSocketOrder}
 * reduces `table` to them again before a broadcast.
 */
export const ORDER_TABLE_FIELDS = ['id', 'tableNumber', 'displayName', 'capacity', 'status'] as const;

/**
 * Order fields a device never stores on top of {@link ORDER_PII_FIELDS}: guest
 * free text (`deliveryNotes`, `feedback`) and nested relations that carry
 * contact or payment detail (`delivery` holds the customer's address, phone
 * and a tracking token; `payments` gateway payloads and billing addresses;
 * `receiptDeliveries` the recipient). The socket payload is left as it was;
 * these only matter once something is written to disk.
 */
export const PERSISTED_ORDER_DROPPED_FIELDS = [
  'deliveryNotes',
  'feedback',
  'delivery',
  'payments',
  'receiptDeliveries',
  // The audit trail repeats the guest's name, a delivery address and payment
  // ids in its `details` (QR, online and gateway entries).
  'auditTrail',
  // Device and replay fingerprints no other device needs.
  'qrDeviceHash',
  'idempotencyKey',
  'idempotencyHash',
] as const;

/**
 * The only fields of an included `table` a stored order keeps: the full row
 * carries the QR token (`qrToken`, `qrCode`), the session PIN and its
 * device HMACs.
 */
export const PERSISTED_ORDER_TABLE_FIELDS = ['id', 'tableNumber', 'displayName'] as const;

/** The only fields of an included `staff` member a device may store ("taken by"). */
export const PERSISTED_STAFF_FIELDS = ['id', 'name'] as const;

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
export const READ_PROJECTION_VERSION = 3;

const pick = (value: unknown, fields: readonly string[]): unknown => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const source = value as Record<string, unknown>;
  return Object.fromEntries(fields.filter((f) => f in source).map((f) => [f, source[f]]));
};

function projectOrder<T>(order: T, customerFields: readonly string[]): T {
  if (!order || typeof order !== 'object' || Array.isArray(order)) return order;
  const copy: Record<string, unknown> = { ...(order as Record<string, unknown>) };
  for (const field of ORDER_PII_FIELDS) delete copy[field];
  if ('customer' in copy) copy.customer = pick(copy.customer, customerFields);
  if ('table' in copy) copy.table = pick(copy.table, ORDER_TABLE_FIELDS);
  return copy as T;
}

/**
 * An order as the `business:<id>` room may see it: no contact data, an
 * included `customer` reduced to `{id, name}`, an included `table` reduced to
 * {@link ORDER_TABLE_FIELDS}. Non-objects pass through.
 */
export function toSocketOrder<T>(order: T): T {
  return projectOrder(order, SOCKET_CUSTOMER_FIELDS);
}

/**
 * An order as a device may store it (open orders, KDS boards): the socket
 * projection, and the customer reduced to its id. Non-objects pass through.
 */
export function toPersistedOrder<T>(order: T): T {
  const copy = projectOrder(order, PERSISTED_CUSTOMER_FIELDS);
  if (!copy || typeof copy !== 'object' || Array.isArray(copy)) return copy;
  const record = copy as Record<string, unknown>;
  for (const field of PERSISTED_ORDER_DROPPED_FIELDS) delete record[field];
  if ('staff' in record) record.staff = pick(record.staff, PERSISTED_STAFF_FIELDS);
  if ('table' in record) record.table = pick(record.table, PERSISTED_ORDER_TABLE_FIELDS);
  return copy;
}

/**
 * {@link toPersistedOrder} over a list. It works on the wire DTO: the read
 * cache persists raw responses and parses on restore (brief §4.3), because a
 * parsed view may already have flattened a guest name into another field.
 */
export function toPersistedOrders<T>(orders: readonly T[]): T[] {
  return orders.map((o) => toPersistedOrder(o));
}

// ── Table projection ──────────────────────────────────────────────────────

/**
 * The only fields of a table a device stores (allow-list). Everything else
 * stays in memory: `reservations` (guest names, phones, notes; D-R6), the QR
 * secret (`qrToken`, `qrCode` with the token in its URL), `maintenanceLog`.
 */
export const PERSISTED_TABLE_FIELDS = [
  'id',
  'tableNumber',
  'displayName',
  'capacity',
  'status',
  'position',
  'shape',
  'floorAreaId',
  'areaId',
  'isActive',
  'sortOrder',
  'currentSession',
  'updatedAt',
  // Geometry for the floor plan (part C): sizes, rotation, seat layout.
  'dimensions',
  'rotation',
  'seatLayout',
  // Reduced to PERSISTED_TABLE_SETTINGS_FIELDS (no free-text `notes`).
  'settings',
] as const;

/** The booking rules of a table a device stores; never its free-text `notes`. */
export const PERSISTED_TABLE_SETTINGS_FIELDS = [
  'isReservable',
  'defaultTurnoverTime',
  'minPartySize',
  'maxPartySize',
] as const;

/**
 * The only fields of a table's `currentSession` a device stores: the running
 * bill every member may see (staff money rule), never the session PIN or its
 * device HMACs (`qrPin`, `qrPinDevices`).
 */
export const PERSISTED_TABLE_SESSION_FIELDS = [
  'orderId',
  'orderNumber',
  'startedAt',
  'currentTotal',
  'itemCount',
  'openOrderCount',
  'partySize',
] as const;

/** A table as a device may store it (`GET …/tables`). Non-objects pass through. */
export function toPersistedTable<T>(table: T): T {
  if (!table || typeof table !== 'object' || Array.isArray(table)) return table;
  const record = pick(table, PERSISTED_TABLE_FIELDS) as Record<string, unknown>;
  if (record.currentSession && typeof record.currentSession === 'object') {
    record.currentSession = pick(record.currentSession, PERSISTED_TABLE_SESSION_FIELDS);
  }
  if ('settings' in record) record.settings = pick(record.settings, PERSISTED_TABLE_SETTINGS_FIELDS);
  return record as T;
}

/**
 * The floor plan as a device may store it (`GET …/floor-areas`: `{ areas:
 * [{ …area, fixtures, tables }], unassignedTables }`): every table through
 * {@link toPersistedTable} (the full rows carry the QR token, the session PIN
 * and today's bookings), areas and fixtures as sent (names, geometry, the
 * background image URL). Anything else passes through.
 */
export function toPersistedFloorAreas<T>(raw: T): T {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const record = { ...(raw as Record<string, unknown>) };
  const tables = (list: unknown) =>
    Array.isArray(list) ? list.map((t) => toPersistedTable(t)) : list;
  if (Array.isArray(record.areas)) {
    record.areas = record.areas.map((area) => {
      if (!area || typeof area !== 'object' || Array.isArray(area)) return area;
      const a = { ...(area as Record<string, unknown>) };
      if ('tables' in a) a.tables = tables(a.tables);
      return a;
    });
  }
  if ('unassignedTables' in record) record.unassignedTables = tables(record.unassignedTables);
  return record as T;
}

// ── Staff table projection (HTTP responses) ───────────────────────────────

/**
 * The fields of a table any member of the business may read from the table
 * and floor-plan routes (allow-list). Never `qrToken`; `qrCode` only through
 * {@link toStaffTable} with `withQr` (roles in {@link TABLE_QR_ROLES}).
 * `reservations` (reduced to {@link STAFF_TABLE_RESERVATION_FIELDS}) and
 * `area` are the relations those routes include.
 */
export const STAFF_TABLE_FIELDS = [
  'id',
  // FND-2: `businessId` is the wire name; `restaurantId` is the deprecated
  // alias, kept until FND-3 so saved copies and older servers still match.
  'restaurantId',
  'businessId',
  'tableNumber',
  'displayName',
  'capacity',
  'position',
  'shape',
  'dimensions',
  'status',
  'areaId',
  'rotation',
  'seatLayout',
  'currentSession',
  'qrPausedAt',
  'callsMutedUntil',
  'settings',
  'maintenanceLog',
  'createdAt',
  'updatedAt',
  'reservations',
  'area',
  // CQ-12: QR orders waiting for staff to accept (a count, no amounts).
  'awaitingApproval',
] as const;

/**
 * The fields of a table's `currentSession` a staff response carries. Never
 * the session's QR PIN (`qrPin`: staff with the table permission read it from
 * `GET …/tables/:id/qr-pin`) or the device HMACs that passed the PIN check
 * (`qrPinDevices`: server only).
 */
export const STAFF_TABLE_SESSION_FIELDS = [
  'orderId',
  'orderNumber',
  'startedAt',
  'source',
  'staffId',
  'staffName',
  'customerCount',
  'partySize',
  'reservationId',
  'waitlistEntryId',
  'qrSeated',
  'currentTotal',
  'itemCount',
  'openOrderCount',
] as const;

/**
 * The fields of a booking on a table read (today's bookings on the floor):
 * who, how many, when, status and the host's note. Never the guest's phone
 * or email (encrypted at rest; `GET …/reservations` decrypts them for the
 * booking screens), special requests or who created it.
 */
export const STAFF_TABLE_RESERVATION_FIELDS = [
  'id',
  'tableId',
  'customerName',
  'partySize',
  'reservationDate',
  'reservationTime',
  'duration',
  'status',
  'notes',
] as const;

/**
 * Roles that may read a table's QR link on table reads: the roles that
 * generate, rotate and print codes (`…/qr/table/:id`, MANAGER+). The link
 * carries `qrToken`, the secret that lets a phone place orders on the table.
 */
export const TABLE_QR_ROLES: readonly string[] = [
  'super_admin',
  'franchise_owner',
  'restaurant_owner',
  'manager',
];

/** True when `role` may read a table's QR link. */
export function canReadTableQr(role: string | null | undefined): boolean {
  return !!role && TABLE_QR_ROLES.includes(role);
}

/**
 * A table as a staff response carries it: {@link STAFF_TABLE_FIELDS}, the
 * session reduced to {@link STAFF_TABLE_SESSION_FIELDS}, and with `withQr`
 * the QR link as `qrCode: { url, generatedAt }` (never the stored image or
 * `qrToken`). Non-objects pass through.
 */
export function toStaffTable<T>(table: T, opts: { withQr?: boolean } = {}): T {
  if (!table || typeof table !== 'object' || Array.isArray(table)) return table;
  const source = table as Record<string, unknown>;
  const record = pick(source, STAFF_TABLE_FIELDS) as Record<string, unknown>;
  if (record.currentSession && typeof record.currentSession === 'object') {
    record.currentSession = pick(record.currentSession, STAFF_TABLE_SESSION_FIELDS);
  }
  if (Array.isArray(record.reservations)) {
    record.reservations = record.reservations.map((r) => pick(r, STAFF_TABLE_RESERVATION_FIELDS));
  }
  if (opts.withQr && source.qrCode && typeof source.qrCode === 'object') {
    const qr = pick(source.qrCode, ['url', 'generatedAt']) as Record<string, unknown>;
    if (typeof qr.url === 'string') record.qrCode = qr;
  }
  return record as T;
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

/**
 * Staff pay rules on a service row (`commissionType` / `commissionValue`):
 * what the business pays a stylist per service. Money about staff, so only
 * the roles that manage the catalog and the team read them from the menu.
 */
export const MENU_ITEM_COMMISSION_FIELDS = ['commissionType', 'commissionValue'] as const;

/** Roles that may read commission rules on menu items. */
export const MENU_COMMISSION_ROLES: readonly string[] = [
  'super_admin',
  'franchise_owner',
  'restaurant_owner',
  'manager',
];

/**
 * A menu item as one role may read it: never legacy cost; commission rules
 * only for {@link MENU_COMMISSION_ROLES}. The server runs this on every menu
 * read (BE-READ-00) and the client again before persisting (`menuForRole`).
 */
export function menuItemForRole<T>(item: T, role: string | null | undefined): T {
  const costFree = withoutMenuItemCost(item);
  if (role && MENU_COMMISSION_ROLES.includes(role)) return costFree;
  if (!costFree || typeof costFree !== 'object' || Array.isArray(costFree)) return costFree;
  const record = costFree as Record<string, unknown>;
  if (!MENU_ITEM_COMMISSION_FIELDS.some((f) => f in record)) return costFree;
  const copy: Record<string, unknown> = { ...record };
  for (const f of MENU_ITEM_COMMISSION_FIELDS) delete copy[f];
  return copy as T;
}

/** {@link menuItemForRole} over a `{ items: [...] }` response. */
export function menuForRole<T>(menu: T, role: string | null | undefined): T {
  if (!menu || typeof menu !== 'object') return menu;
  const record = menu as Record<string, unknown>;
  if (!Array.isArray(record.items)) return menu;
  return { ...record, items: record.items.map((i) => menuItemForRole(i, role)) } as T;
}
