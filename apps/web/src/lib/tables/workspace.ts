import {
  dateKey,
  fetchDayReservations,
  fetchReservationStats,
  fetchTableStats,
  fetchTablesRaw,
  fetchWaitlist,
  tablesSelect,
  tablesKeys,
  type PolicyClient,
} from '@ocopus/client-core';
import { TABLES_POLL } from '@ocopus/domain/browser';
import type { QueryClient } from '@tanstack/svelte-query';
import { getContext, setContext } from 'svelte';
import type { LiveHandle } from './live.svelte';
import { persisted } from '$lib/local/persisted';
import type { TablesPage } from './access';

/**
 * Shared state for the Tables workspace (tables-brief §3): the page facts,
 * the client, the two live rooms and the query options every tab builds
 * from, so the tab counts, the floor and the host rail read the same data.
 */
export interface TablesWorkspace {
  readonly page: TablesPage;
  readonly client: PolicyClient;
  readonly floor: LiveHandle;
  readonly queue: LiveHandle;
  /** For the persisted (class A) table list. */
  readonly queryClient: QueryClient;
  /** Business-timezone date key for today. */
  today(): string;
}

const KEY = Symbol('tables-workspace');
export const setTablesWorkspace = (w: TablesWorkspace) => setContext(KEY, w);
export const getTablesWorkspace = () => getContext<TablesWorkspace>(KEY);

export const businessToday = (timeZone: string, now = Date.now()) => dateKey(now, { timeZone });

/**
 * The table list: class A (read-layer-brief §3), restored from this device
 * and refreshed from the server. The raw `GET …/tables` is what is kept
 * (through `toPersistedTable`: no bookings, QR secret or session PIN) and
 * the screen parses it in `select`.
 */
export function tablesQuery(w: TablesWorkspace) {
  return persisted(
    {
      queryKey: tablesKeys.list(w.page.businessId),
      queryFn: () => fetchTablesRaw(w.client, w.page.businessId),
      select: tablesSelect(w.page.currency),
      refetchInterval: () => w.floor.poll(TABLES_POLL.floor),
      refetchOnWindowFocus: true,
      enabled: w.page.access.read,
    },
    w.queryClient,
  );
}

export function tableStatsQuery(w: TablesWorkspace) {
  return {
    queryKey: tablesKeys.stats(w.page.businessId),
    queryFn: () => fetchTableStats(w.client, w.page.businessId),
    refetchInterval: () => w.floor.poll(TABLES_POLL.floor),
    refetchOnWindowFocus: true,
    enabled: w.page.access.read,
  };
}

/** One business day of bookings (≤ 100): the host rail, Next up and the timeline. */
export function dayReservationsQuery(w: TablesWorkspace, date: string) {
  return {
    queryKey: tablesKeys.reservationDay(w.page.businessId, date),
    queryFn: () => fetchDayReservations(w.client, w.page.businessId, date),
    refetchInterval: TABLES_POLL.reservations,
    refetchOnWindowFocus: true,
    enabled: w.page.access.reservations.read,
  };
}

export function reservationStatsQuery(w: TablesWorkspace) {
  return {
    queryKey: tablesKeys.reservationStats(w.page.businessId),
    queryFn: () => fetchReservationStats(w.client, w.page.businessId),
    refetchOnWindowFocus: true,
    enabled: w.page.access.reservations.read,
  };
}

export function waitlistQuery(w: TablesWorkspace) {
  return {
    queryKey: tablesKeys.waitlist(w.page.businessId),
    queryFn: () => fetchWaitlist(w.client, w.page.businessId),
    refetchInterval: () => w.queue.poll(TABLES_POLL.waitlist),
    refetchOnWindowFocus: true,
    enabled: w.page.access.waitlist.read,
  };
}

/** Floor events: tables, stats and today's bookings (a seat changes both, brief §10). */
export function refreshFloor(queryClient: QueryClient, businessId: string): void {
  void queryClient.invalidateQueries({ queryKey: tablesKeys.all(businessId) });
  void queryClient.invalidateQueries({ queryKey: tablesKeys.reservations(businessId) });
}

/** After a reservation write: every reservation view and the floor (TBL-FR-28). */
export function refreshReservations(queryClient: QueryClient, businessId: string): void {
  refreshFloor(queryClient, businessId);
}

export function refreshWaitlist(queryClient: QueryClient, businessId: string): void {
  void queryClient.invalidateQueries({ queryKey: tablesKeys.waitlist(businessId) });
  void queryClient.invalidateQueries({ queryKey: tablesKeys.all(businessId) });
}
