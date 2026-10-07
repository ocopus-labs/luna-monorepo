import { unwrap } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';
import { nextDateKey } from '../orders/api';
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
  /** BE-TBL-02: `sortOrder=desc` on `GET …/reservations` (past newest first). */
  reservationSort: false,
  /** BE-TBL-02: `search` (name / phone) on `GET …/reservations`. */
  reservationSearch: false,
  /** BE-TBL-05: `POST …/qr/table/:id/rotate`. */
  rotateQr: false,
  /** BE-TBL-06: `session/start` without an order, and `waitlist/:id/seat {tableId}` starts it. */
  sessionWithoutOrder: false,
  /** BE-TBL-03: `table:updated` on the business room. */
  tableEvents: false,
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

/** For routes the generated contract doesn't type yet (landing with `feat/tables-api`). */
type Loose = {
  GET(path: string, init?: unknown): Promise<{ data?: unknown; error?: unknown; response: Response }>;
  POST(path: string, init?: unknown): Promise<{ data?: unknown; error?: unknown; response: Response }>;
  PATCH(path: string, init?: unknown): Promise<{ data?: unknown; error?: unknown; response: Response }>;
};
const loose = (client: PolicyClient) => client.api as unknown as Loose;

// ── Tables ─────────────────────────────────────────────────────────────

export async function fetchTables(client: PolicyClient, businessId: string, currency = 'INR'): Promise<TableView[]> {
  return parseTables(await unwrap(client.api.GET('/api/v1/business/{businessId}/tables', biz(businessId))), currency);
}

export async function fetchTableStats(client: PolicyClient, businessId: string): Promise<TableStats> {
  return parseTableStats(await unwrap(client.api.GET('/api/v1/business/{businessId}/tables/stats', biz(businessId))));
}

export interface TableInput {
  readonly tableNumber: string;
  readonly displayName: string;
  readonly capacity: number;
  readonly shape: 'square' | 'round' | 'rectangle' | 'oval';
  readonly section: string;
  readonly x: number;
  readonly y: number;
  readonly turnMin?: number | null;
  readonly reservable?: boolean;
  readonly minParty?: number | null;
  readonly maxParty?: number | null;
}

function tableBody(input: TableInput, position: Readonly<Record<string, unknown>> = {}) {
  return {
    tableNumber: input.tableNumber.trim(),
    displayName: input.displayName.trim(),
    capacity: input.capacity,
    shape: input.shape,
    position: { ...position, x: input.x, y: input.y, section: input.section.trim() || undefined },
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
      loose(client).POST('/api/v1/business/{businessId}/tables/{id}/session/start', {
        ...byId(businessId, id),
        body: guests ? { customerCount: guests } : {},
      }) as never,
    );
    return;
  }
  await setTableStatus(client, businessId, id, 'occupied');
}

export async function endTableSession(client: PolicyClient, businessId: string, id: string): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/tables/{id}/session/end', { ...byId(businessId, id), body: {} as never }),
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

/** BE-TBL-05: a new URL for one table, on explicit request. */
export async function rotateTableQr(client: PolicyClient, businessId: string, tableId: string): Promise<void> {
  await unwrap(
    loose(client).POST('/api/v1/business/{businessId}/qr/table/{tableId}/rotate', {
      params: { path: { businessId, tableId } },
    }) as never,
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
    if (TABLES_API.reservationSort) q.sortOrder = 'desc';
  }
  if (f.status) q.status = f.status;
  if (f.search && TABLES_API.reservationSearch) q.search = f.search;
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
    customerPhone: opt(input.customerPhone),
    customerEmail: opt(input.customerEmail),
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
  return parseReservation(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/reservations', {
        ...biz(businessId),
        body: reservationBody(input, false) as never,
      }),
    ),
  );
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
      body: { tableId } as never,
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
      body: (reason ? { reason } : {}) as never,
    }),
  );
}

/** TBL-FR-24: no-show is `PATCH {status: 'no_show'}`; the server checks the transition (BE-TBL-01). */
export async function markReservationNoShow(client: PolicyClient, businessId: string, id: string): Promise<void> {
  await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/reservations/{id}', {
      ...byId(businessId, id),
      body: { status: 'no_show' } as never,
    }),
  );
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
    loose(client).PATCH('/api/v1/business/{businessId}/waitlist/{id}/seat', {
      ...byId(businessId, id),
      ...(tableId && TABLES_API.sessionWithoutOrder ? { body: { tableId } } : {}),
    }) as never,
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

