import { unwrap } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';
import { topLeftOf } from '@ocopus/domain/browser';
import { FLOOR_API, diffLayout, parseFloorAreas, type FloorAreasView, type FloorLayout, type LayoutFixture, type LayoutTable } from './floor-layout';
import {
  parseReservation,
  parseReservationPage,
  parseReservationStats,
  parseTable,
  parseTableStats,
  parseTables,
  parseWaitlist,
  parseWaitlistEntry,
  type ReservationPage,
  type ReservationStats,
  type ReservationView,
  type TableStats,
  type TableView,
  type WaitlistEntryView,
} from './model';

/**
 * Tables, reservations, waitlist and table QR calls (PRD 05 §6; prefix
 * `/business/:businessId`). Reads are uncached (FND-FR-30); every write is
 * followed by an uncached refetch of the views it changes (TBL-FR-28).
 */

/**
 * API capabilities that land with `feat/tables-api`. Off = the surface keeps
 * working on today's API without pretending: no sort the server ignores, no
 * body field it drops.
 */
export const TABLES_API = {
  /** BE-TBL-02: `sort=asc|desc` on `GET …/reservations` (past newest first; PR #58). */
  reservationSort: true,
  /** Name / phone search on `GET …/reservations` (not built: an API follow-up). */
  reservationSearch: false,
  /** BE-TBL-05: `POST …/qr/table/:id/rotate` (PR #58). */
  rotateQr: true,
  /** BE-TBL-06: `session/start` without an order, and `waitlist/:id/seat {tableId}` starts it (PR #58). */
  sessionWithoutOrder: true,
  /** BE-TBL-03: `table:updated` on the business room (PR #58). */
  tableEvents: true,
} as const;

export const tablesKeys = {
  all: (businessId: string) => ['biz', businessId, 'tables'] as const,
  list: (businessId: string) => ['biz', businessId, 'tables', 'list'] as const,
  stats: (businessId: string) => ['biz', businessId, 'tables', 'stats'] as const,
  reservations: (businessId: string) => ['biz', businessId, 'reservations'] as const,
  reservationList: (businessId: string, filters: ReservationFilters) =>
    ['biz', businessId, 'reservations', 'list', filters] as const,
  reservationStats: (businessId: string) => ['biz', businessId, 'reservations', 'stats'] as const,
  reservationDay: (businessId: string, date: string) => ['biz', businessId, 'reservations', 'day', date] as const,
  waitlist: (businessId: string) => ['biz', businessId, 'waitlist'] as const,
};

const biz = (businessId: string) => ({ params: { path: { businessId } } });
const byId = (businessId: string, id: string) => ({ params: { path: { businessId, id } } });

// ── Tables ─────────────────────────────────────────────────────────────

export async function fetchTables(client: PolicyClient, businessId: string, currency = 'INR'): Promise<TableView[]> {
  return parseTables(await fetchTablesRaw(client, businessId), currency);
}

/** `GET …/tables` as sent (class A: persisted through `toPersistedTable`, parsed in `select`). */
export async function fetchTablesRaw(client: PolicyClient, businessId: string): Promise<unknown> {
  return unwrap(client.api.GET('/api/v1/business/{businessId}/tables', biz(businessId)));
}

const tablesSelects = new Map<string, (raw: unknown) => TableView[]>();
/** `select` for {@link fetchTablesRaw}, one function per currency (stable for memoisation). */
export function tablesSelect(currency: string): (raw: unknown) => TableView[] {
  let fn = tablesSelects.get(currency);
  if (!fn) {
    fn = (raw) => parseTables(raw, currency);
    tablesSelects.set(currency, fn);
  }
  return fn;
}

export async function fetchTableStats(client: PolicyClient, businessId: string): Promise<TableStats> {
  return parseTableStats(await unwrap(client.api.GET('/api/v1/business/{businessId}/tables/stats', biz(businessId))));
}

export interface TableInput {
  readonly tableNumber: string;
  readonly displayName: string;
  readonly capacity: number;
  readonly shape: string;
  readonly section: string;
  readonly x: number;
  readonly y: number;
  readonly turnMin?: number | null;
  readonly reservable?: boolean;
  readonly minParty?: number | null;
  readonly maxParty?: number | null;
  /** Stored size (`dimensions`), in layout units. */
  readonly width?: number | null;
  readonly height?: number | null;
}

function tableBody(input: TableInput, position: Readonly<Record<string, unknown>> = {}) {
  return {
    tableNumber: input.tableNumber.trim(),
    displayName: input.displayName.trim(),
    capacity: input.capacity,
    shape: input.shape,
    position: { ...position, x: input.x, y: input.y, section: input.section.trim() || undefined },
    ...(input.width && input.height ? { dimensions: { width: Math.round(input.width), height: Math.round(input.height) } } : {}),
    settings: {
      isReservable: input.reservable ?? true,
      ...(input.turnMin ? { defaultTurnoverTime: input.turnMin } : {}),
      ...(input.minParty ? { minPartySize: input.minParty } : {}),
      ...(input.maxParty ? { maxPartySize: input.maxParty } : {}),
    },
  };
}

export async function createTable(client: PolicyClient, businessId: string, input: TableInput): Promise<TableView | null> {
  return parseTable(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/tables', { ...biz(businessId), body: tableBody(input) as never }),
    ),
  );
}

export async function updateTable(
  client: PolicyClient,
  businessId: string,
  table: TableView,
  input: TableInput,
): Promise<TableView | null> {
  return parseTable(
    await unwrap(
      client.api.PATCH('/api/v1/business/{businessId}/tables/{id}', {
        ...byId(businessId, table.id),
        body: tableBody(input, table.position) as never,
      }),
    ),
  );
}

/** A floor-plan move: one PATCH with the new position (TBL-FR-42). */
export async function moveTable(
  client: PolicyClient,
  businessId: string,
  table: TableView,
  x: number,
  y: number,
): Promise<void> {
  await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/tables/{id}', {
      ...byId(businessId, table.id),
      body: { position: { ...table.position, x, y } } as never,
    }),
  );
}

// ── Floor areas and the layout (PR #60) ───────────────────────────────

export const floorKeys = {
  areas: (businessId: string) => ['biz', businessId, 'tables', 'floor-areas'] as const,
};

/** Every area with its tables and fixtures, centres for the canvas. */
export async function fetchFloorAreas(client: PolicyClient, businessId: string, currency = 'INR'): Promise<FloorAreasView> {
  return parseFloorAreas(await fetchFloorAreasRaw(client, businessId), currency);
}

/** `GET …/floor-areas` as sent (class A: persisted through `toPersistedFloorAreas`). */
export async function fetchFloorAreasRaw(client: PolicyClient, businessId: string): Promise<unknown> {
  return unwrap(client.api.GET('/api/v1/business/{businessId}/floor-areas', biz(businessId)));
}

const floorSelects = new Map<string, (raw: unknown) => FloorAreasView>();
/** `select` for {@link fetchFloorAreasRaw}, one function per currency. */
export function floorAreasSelect(currency: string): (raw: unknown) => FloorAreasView {
  let fn = floorSelects.get(currency);
  if (!fn) {
    fn = (raw) => parseFloorAreas(raw, currency);
    floorSelects.set(currency, fn);
  }
  return fn;
}

export async function createFloorArea(client: PolicyClient, businessId: string, name: string): Promise<string> {
  const raw = (await unwrap(
    client.api.POST('/api/v1/business/{businessId}/floor-areas', { ...biz(businessId), body: { name: name.trim() } }),
  )) as { area?: { id: string }; id?: string } | null;
  return raw?.area?.id ?? raw?.id ?? '';
}

/** Upload a room photo or plan (`purpose: floor_plan`, fitted to 2400 px); returns its URL. */
export async function uploadFloorImage(client: PolicyClient, image: Blob): Promise<string> {
  const form = new FormData();
  form.append('file', image, 'floor-plan');
  form.append('purpose', 'floor_plan');
  const result = await unwrap(
    client.api.POST('/api/v1/uploads/images', {
      body: form as never,
      bodySerializer: (body) => body as unknown as FormData,
    }),
  );
  if (!result.url) throw new Error('The upload returned no URL');
  return result.url;
}

const round = (v: number) => Math.round(v);
const box = (o: { x: number; y: number; width: number; height: number; rotation: number }) => {
  const tl = topLeftOf(o);
  return { x: round(tl.x), y: round(tl.y), width: round(o.width), height: round(o.height), rotation: round(o.rotation) % 360 };
};

/**
 * Save an edited floor layout (tables-brief §4.5; TBL-FR-42).
 * - Floor areas: the area's own fields first (size, grid, photo) when they
 *   changed, then one atomic `PUT …/layout` with `expectedVersion` for the
 *   existing tables and the full fixture set (array order = draw order). A
 *   version mismatch is 409 `FLOOR_LAYOUT_CONFLICT`. Then the table changes
 *   the layout can't carry: new tables (created in the area), removed
 *   tables, and number / name / seat changes.
 * - A derived area (no floor areas): the table changes go table by table.
 */
export async function saveFloorLayout(
  client: PolicyClient,
  businessId: string,
  saved: FloorLayout,
  draft: FloorLayout,
  section: string,
): Promise<{ version: number | null; pendingRoom: boolean }> {
  const d = diffLayout(saved, draft);
  const tables = draft.items.filter((i): i is LayoutTable => i.kind === 'table');
  const before = new Map(saved.items.filter((i): i is LayoutTable => i.kind === 'table').map((t) => [t.id, t]));
  const identityChanged = (t: LayoutTable) => {
    const p = before.get(t.id);
    return !!p && (p.number !== t.number || p.name !== t.name || p.capacity !== t.capacity);
  };
  const tableBody = (t: LayoutTable) => ({ tableNumber: t.number.trim(), displayName: t.name.trim(), capacity: t.capacity });

  if (FLOOR_API.layout && saved.area.version !== null && !draft.area.id.startsWith('section:')) {
    const areaId = draft.area.id;
    let version = saved.area.version;
    if (d.areaChanged) {
      const bg = draft.area.background;
      const raw = (await unwrap(
        client.api.PATCH('/api/v1/business/{businessId}/floor-areas/{areaId}', {
          params: { path: { businessId, areaId } },
          body: {
            name: draft.area.name,
            width: round(draft.area.width),
            height: round(draft.area.height),
            gridSize: draft.area.grid,
            backgroundImageUrl: bg?.url ?? null,
            ...(bg
              ? {
                  backgroundOpacity: bg.opacity,
                  backgroundScale: bg.scale,
                  backgroundOffsetX: round(bg.offsetX),
                  backgroundOffsetY: round(bg.offsetY),
                  backgroundLocked: bg.locked,
                }
              : {}),
          } as never,
        }),
      )) as { area?: { layoutVersion?: number }; layoutVersion?: number } | null;
      version = raw?.area?.layoutVersion ?? raw?.layoutVersion ?? version;
    }
    // Number, name and seat changes first, so the layout's seat check sees the new capacity.
    for (const t of tables) {
      if (t.tableId && identityChanged(t)) {
        await unwrap(
          client.api.PATCH('/api/v1/business/{businessId}/tables/{id}', { ...byId(businessId, t.tableId), body: tableBody(t) as never }),
        );
      }
    }
    const raw = (await unwrap(
      client.api.PUT('/api/v1/business/{businessId}/floor-areas/{areaId}/layout', {
        params: { path: { businessId, areaId } },
        body: {
          expectedVersion: version,
          tables: tables
            .filter((t) => t.tableId)
            .map((t) => ({
              id: t.tableId!,
              ...box(t),
              shape: t.shape as never,
              ...(t.seatLayout !== undefined ? { seatLayout: t.seatLayout as never } : {}),
            })),
          fixtures: draft.items
            .filter((i): i is LayoutFixture => i.kind === 'fixture')
            .map((f) => ({
              ...(f.id.startsWith('fx:') ? {} : { id: f.id }),
              kind: f.fixture,
              ...box(f),
              label: f.label,
              ...(f.color ? { color: f.color as never } : {}),
            })),
        },
      }),
    )) as { area?: { layoutVersion?: number }; layoutVersion?: number } | null;
    version = raw?.area?.layoutVersion ?? raw?.layoutVersion ?? version + 1;
    for (const id of d.deleted) {
      await unwrap(client.api.DELETE('/api/v1/business/{businessId}/tables/{id}', byId(businessId, id)));
    }
    for (const t of d.created) {
      const tl = box(t);
      await unwrap(
        client.api.POST('/api/v1/business/{businessId}/tables', {
          ...biz(businessId),
          body: {
            ...tableBody(t),
            shape: t.shape,
            areaId,
            rotation: tl.rotation,
            position: { x: tl.x, y: tl.y, section: section === 'Floor' ? undefined : section },
            dimensions: { width: tl.width, height: tl.height },
          } as never,
        }),
      );
    }
    return { version, pendingRoom: false };
  }

  const legacy = (t: LayoutTable, position: Readonly<Record<string, unknown>> = {}) => {
    const tl = box(t);
    return {
      ...tableBody(t),
      shape: t.shape,
      position: { ...position, x: tl.x, y: tl.y, section: section === 'Floor' ? undefined : section },
      dimensions: { width: tl.width, height: tl.height },
    };
  };
  for (const t of d.created) {
    await unwrap(client.api.POST('/api/v1/business/{businessId}/tables', { ...biz(businessId), body: legacy(t) as never }));
  }
  for (const t of d.updated) {
    if (!t.tableId) continue;
    await unwrap(client.api.PATCH('/api/v1/business/{businessId}/tables/{id}', { ...byId(businessId, t.tableId), body: legacy(t) as never }));
  }
  for (const id of d.deleted) {
    await unwrap(client.api.DELETE('/api/v1/business/{businessId}/tables/{id}', byId(businessId, id)));
  }
  const rotated = draft.items.some((i) => i.kind === 'table' && i.rotation !== 0);
  return { version: null, pendingRoom: d.fixturesChanged || d.areaChanged || rotated };
}

export async function bulkCreateTables(
  client: PolicyClient,
  businessId: string,
  input: { count: number; capacity: number },
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/tables/bulk', {
      ...biz(businessId),
      body: { count: input.count, defaultCapacity: input.capacity },
    }),
  );
}

export async function deleteTable(client: PolicyClient, businessId: string, id: string): Promise<void> {
  await unwrap(client.api.DELETE('/api/v1/business/{businessId}/tables/{id}', byId(businessId, id)));
}

export type SettableTableStatus = 'available' | 'occupied' | 'reserved' | 'maintenance' | 'out_of_service';

export async function setTableStatus(
  client: PolicyClient,
  businessId: string,
  id: string,
  status: SettableTableStatus,
  notes?: string,
): Promise<void> {
  await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/tables/{id}/status', {
      ...byId(businessId, id),
      body: { status, ...(notes ? { notes } : {}) },
    }),
  );
}

/**
 * Seat a walk-in without an order (brief §4.3). With BE-TBL-06 this starts
 * an empty session (guests recorded); until then the table is marked
 * occupied, which the floor shows the same way.
 */
export async function seatWalkIn(
  client: PolicyClient,
  businessId: string,
  id: string,
  guests: number | null,
): Promise<void> {
  if (TABLES_API.sessionWithoutOrder) {
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/tables/{id}/session/start', {
        ...byId(businessId, id),
        body: guests ? { customerCount: guests } : {},
      }),
    );
    return;
  }
  await setTableStatus(client, businessId, id, 'occupied');
}

/**
 * End a party's time at the table. QA P1-4: with an unpaid open bill on it
 * the server answers 403 `TABLE_SESSION_UNPAID_REQUIRES_MANAGER` below
 * MANAGER, or 409 `TABLE_SESSION_UNPAID` until a manager confirms
 * (`confirmUnpaid`: the bills stay open on the till).
 */
export async function endTableSession(
  client: PolicyClient,
  businessId: string,
  id: string,
  opts: { confirmUnpaid?: boolean } = {},
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/tables/{id}/session/end', {
      ...byId(businessId, id),
      body: opts.confirmUnpaid ? { confirmUnpaid: true } : {},
    }),
  );
}

export async function addMaintenanceNote(
  client: PolicyClient,
  businessId: string,
  id: string,
  action: string,
  notes: string,
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/tables/{id}/maintenance', {
      ...byId(businessId, id),
      body: { action, notes } as never,
    }),
  );
}

// ── Table QR ───────────────────────────────────────────────────────────

/** Generate the code for a table that has none (TBL-FR-15). */
export async function generateTableQr(client: PolicyClient, businessId: string, tableId: string): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/qr/table/{tableId}', {
      params: { path: { businessId, tableId } },
    }),
  );
}

/** Codes for every table without one; existing URLs never change (Q57). */
export async function generateMissingQrs(client: PolicyClient, businessId: string): Promise<number> {
  const raw = (await unwrap(client.api.POST('/api/v1/business/{businessId}/qr/tables/all', biz(businessId)))) as unknown;
  return raw && typeof raw === 'object' && typeof (raw as { count?: unknown }).count === 'number'
    ? (raw as { count: number }).count
    : 0;
}

/**
 * PR D1: replace a table's printed code (a new short link and a new token).
 * The code on the table stops working at once; print the new one.
 */
export async function reissueTableQr(client: PolicyClient, businessId: string, tableId: string): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/qr/table/{tableId}/reissue', {
      params: { path: { businessId, tableId } },
    }),
  );
}

/** BE-TBL-05: a new token for one table, on explicit request (the short link stays). */
export async function rotateTableQr(client: PolicyClient, businessId: string, tableId: string): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/qr/table/{tableId}/rotate', {
      params: { path: { businessId, tableId } },
    }),
  );
}

// ── Reservations ───────────────────────────────────────────────────────

export type ReservationPreset = 'day' | 'upcoming' | 'past' | 'all';

export interface ReservationFilters {
  readonly preset: ReservationPreset;
  /** Business date key, for `day` (and the base of `upcoming` / `past`). */
  readonly date: string;
  readonly status: string | null;
  readonly search: string | null;
  readonly limit: number;
  readonly offset: number;
  /** CX12: only bookings from this source (`online` = the online request queue). */
  readonly source?: 'manual' | 'phone' | 'online' | null;
}

export function prevDateKey(key: string): string {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** TBL-FR-21: presets → server filters; "today" is the business date. */
export function reservationQuery(f: ReservationFilters, today: string): Record<string, string | number> {
  const q: Record<string, string | number> = { limit: f.limit, offset: f.offset };
  if (f.preset === 'day') q.date = f.date;
  if (f.preset === 'upcoming') q.startDate = today;
  if (f.preset === 'past') {
    q.endDate = prevDateKey(today);
    if (TABLES_API.reservationSort) q.sort = 'desc';
  }
  if (f.status) q.status = f.status;
  if (f.source) q.source = f.source;
  if (f.search && TABLES_API.reservationSearch) q.search = f.search;
  if (f.preset !== 'past' && TABLES_API.reservationSort) q.sort = 'asc';
  return q;
}

export async function fetchReservations(
  client: PolicyClient,
  businessId: string,
  filters: ReservationFilters,
  today: string,
): Promise<ReservationPage> {
  return parseReservationPage(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/reservations', {
        params: { path: { businessId }, query: reservationQuery(filters, today) as never },
      }),
    ),
  );
}

/** Every booking on one business day (≤ 100), for the timeline, the host rail and Next up. */
export async function fetchDayReservations(
  client: PolicyClient,
  businessId: string,
  date: string,
): Promise<ReservationView[]> {
  const page = await fetchReservations(
    client,
    businessId,
    { preset: 'day', date, status: null, search: null, limit: 100, offset: 0 },
    date,
  );
  return [...page.reservations].sort((a, b) => a.time.localeCompare(b.time));
}

export async function fetchReservationStats(client: PolicyClient, businessId: string): Promise<ReservationStats> {
  return parseReservationStats(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/reservations/stats', biz(businessId))),
  );
}

export interface ReservationInput {
  readonly customerName: string;
  /**
   * On an update, `undefined` leaves the stored value alone (a STAFF form
   * that only saw `•••• 3210`, CX13); null or '' clears it.
   */
  readonly customerPhone?: string | null;
  readonly customerEmail?: string | null;
  readonly reservationDate: string;
  readonly reservationTime: string;
  readonly partySize: number;
  readonly duration?: number | null;
  readonly tableId?: string | null;
  readonly notes?: string | null;
}

function reservationBody(input: ReservationInput, forUpdate: boolean) {
  const opt = (v: string | null | undefined) => (v && v.trim() ? v.trim() : forUpdate ? '' : undefined);
  return {
    customerName: input.customerName.trim(),
    customerPhone: input.customerPhone === undefined ? undefined : opt(input.customerPhone),
    customerEmail: input.customerEmail === undefined ? undefined : opt(input.customerEmail),
    reservationDate: input.reservationDate,
    reservationTime: input.reservationTime,
    partySize: input.partySize,
    duration: input.duration ?? undefined,
    tableId: input.tableId || undefined,
    notes: opt(input.notes),
  };
}

export async function createReservation(
  client: PolicyClient,
  businessId: string,
  input: ReservationInput,
): Promise<ReservationView | null> {
  const raw = (await unwrap(
    client.api.POST('/api/v1/business/{businessId}/reservations', {
      ...biz(businessId),
      body: reservationBody(input, false) as never,
    }),
  )) as unknown;
  // The API answers `{ message, reservation }`; accept a bare reservation too.
  const body = raw as { reservation?: unknown } | null;
  return parseReservation(body && typeof body === 'object' && 'reservation' in body ? body.reservation : raw);
}

export async function updateReservation(
  client: PolicyClient,
  businessId: string,
  id: string,
  input: ReservationInput,
): Promise<void> {
  await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/reservations/{id}', {
      ...byId(businessId, id),
      body: reservationBody(input, true) as never,
    }),
  );
}

export async function confirmReservation(client: PolicyClient, businessId: string, id: string): Promise<void> {
  await unwrap(client.api.POST('/api/v1/business/{businessId}/reservations/{id}/confirm', byId(businessId, id)));
}

/** Seat a booking at a table; the server starts the session and occupies the table (BE-TBL-01). */
export async function seatReservation(
  client: PolicyClient,
  businessId: string,
  id: string,
  tableId: string,
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/reservations/{id}/seat', {
      ...byId(businessId, id),
      body: { tableId },
    }),
  );
}

export async function completeReservation(client: PolicyClient, businessId: string, id: string): Promise<void> {
  await unwrap(client.api.POST('/api/v1/business/{businessId}/reservations/{id}/complete', byId(businessId, id)));
}

export async function cancelReservation(
  client: PolicyClient,
  businessId: string,
  id: string,
  reason: string | null,
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/reservations/{id}/cancel', {
      ...byId(businessId, id),
      body: reason ? { reason } : {},
    }),
  );
}

/** TBL-FR-24: `POST …/no-show`; the server checks the transition (BE-TBL-01). */
export async function markReservationNoShow(client: PolicyClient, businessId: string, id: string): Promise<void> {
  await unwrap(client.api.POST('/api/v1/business/{businessId}/reservations/{id}/no-show', byId(businessId, id)));
}

export async function deleteReservation(client: PolicyClient, businessId: string, id: string): Promise<void> {
  await unwrap(client.api.DELETE('/api/v1/business/{businessId}/reservations/{id}', byId(businessId, id)));
}

// ── Waitlist ───────────────────────────────────────────────────────────

export async function fetchWaitlist(client: PolicyClient, businessId: string): Promise<WaitlistEntryView[]> {
  return parseWaitlist(await unwrap(client.api.GET('/api/v1/business/{businessId}/waitlist/active', biz(businessId))));
}

export async function addToWaitlist(
  client: PolicyClient,
  businessId: string,
  input: { name: string; phone?: string | null; partySize: number; notes?: string | null },
): Promise<WaitlistEntryView | null> {
  return parseWaitlistEntry(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/waitlist', {
        ...biz(businessId),
        body: {
          customerName: input.name.trim(),
          customerPhone: input.phone?.trim() || undefined,
          partySize: input.partySize,
          notes: input.notes?.trim() || undefined,
        },
      }),
    ),
  );
}

export async function notifyWaitlistEntry(client: PolicyClient, businessId: string, id: string): Promise<void> {
  await unwrap(client.api.PATCH('/api/v1/business/{businessId}/waitlist/{id}/notify', byId(businessId, id)));
}

/**
 * Seat a waiting party (TBL-FR-36). With BE-TBL-06 the server takes the
 * table and starts its empty session; until then the client marks the table
 * occupied after the seat, so the floor stays in step.
 */
export async function seatWaitlistEntry(
  client: PolicyClient,
  businessId: string,
  id: string,
  tableId: string | null,
): Promise<void> {
  await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/waitlist/{id}/seat', {
      ...byId(businessId, id),
      body: (tableId && TABLES_API.sessionWithoutOrder ? { tableId } : {}) as never,
    }),
  );
  if (tableId && !TABLES_API.sessionWithoutOrder) await setTableStatus(client, businessId, tableId, 'occupied');
}

export async function cancelWaitlistEntry(client: PolicyClient, businessId: string, id: string): Promise<void> {
  await unwrap(client.api.PATCH('/api/v1/business/{businessId}/waitlist/{id}/cancel', byId(businessId, id)));
}

export async function markWaitlistNoShow(client: PolicyClient, businessId: string, id: string): Promise<void> {
  await unwrap(client.api.PATCH('/api/v1/business/{businessId}/waitlist/{id}/no-show', byId(businessId, id)));
}

/** The guest tracking page (TBL-FR-38), absolute from the public origin. */
export function waitlistTrackingUrl(origin: string, token: string): string {
  return `${origin.replace(/\/+$/, '')}/waitlist/track/${encodeURIComponent(token)}`;
}

