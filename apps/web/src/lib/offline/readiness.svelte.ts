import type { QueryClient, QueryKey } from '@tanstack/svelte-query';
import { m } from '@ocopus/i18n/messages';
import {
  uiDateLocale,
  analyticsKeys,
  dateKey,
  fetchHome,
  fetchOverview,
  fetchOwnerAlerts,
  fetchOwnerToday,
  fetchPaymentList,
  fetchPaymentSummary,
  fetchPendingApprovals,
  financeKeys,
  isManagerRole,
  ownerKeys,
  type PaymentListFilters,
  fetchActiveOrdersRaw,
  fetchFavorites,
  fetchFloorAreasRaw,
  fetchOpenOrdersRaw,
  fetchPosMenuRawSince,
  fetchPosTablesRaw,
  fetchStationsRaw,
  fetchStockStates,
  fetchTablesRaw,
  floorKeys,
  inventoryKeys,
  ordersKeys,
  posKeys,
  tablesKeys,
  STORAGE_KEYS,
  browserStorage,
  readStored,
  readStoredPricingKit,
  writeStored,
  type PolicyClient,
  type PosMenuRaw,
} from '@ocopus/client-core';
import { uiCapabilities, type UiCapabilitySet } from '@ocopus/domain/browser';
import { persisted } from '$lib/local/persisted';
import { localAdapter, readCache } from '$lib/local/store';
import { IS_SPA } from '$lib/platform';
import { idle, whenQuiet } from '$lib/perf/idle';

interface StoredReadiness {
  ready: boolean;
  savedAt: number | null;
  missing: string[];
  at: number;
}

/**
 * "Make this device ready" (OFF-04 follow-up, read-layer-brief §3): in the
 * app builds, every time a business opens online (and on reconnect, after
 * the owner turns offline on, after an app update emptied the cache), save
 * in the background every class-A family the offline till, KDS, tables and
 * captain screens read, so a cold start without internet shows them even if
 * nobody opened those screens online.
 *
 * Each family goes through the same `persisted()` path the screens use (the
 * raw DTO, projected for the role: no guest data, no cost, no money totals
 * for STAFF; the read cache's boot gate and buster apply). One at a time, at
 * idle priority, only families the caller's capability set allows. The
 * change feed then keeps them fresh as it already does.
 */

export interface FamilyDef {
  readonly id: string;
  /** A human name for the readiness line ("the menu"). */
  readonly label: string;
  /** Needed to call the device ready for offline selling. */
  readonly required: boolean;
  readonly queryKey: QueryKey;
  readonly fetch: () => Promise<unknown>;
}

/** The default payments list on Payments for a period (same key the page builds). */
export function paymentsListFilters(day: string, pageSize = 20): PaymentListFilters {
  return {
    from: day,
    to: day,
    status: undefined,
    method: undefined,
    limit: pageSize,
    offset: 0,
  };
}

/** Today in the business time zone (`YYYY-MM-DD`). */
export function businessToday(timeZone: string | null | undefined, now = Date.now()): string {
  return dateKey(now, { timeZone: timeZone || 'Asia/Kolkata' });
}

/**
 * OFF-04b (read-layer-brief §3.4): on an owner's or manager's device, the
 * business figures the dashboard and Owner home show, so a cold start offline
 * draws them from the device. MANAGER+ only (never STAFF, never ACCOUNTANT),
 * each only when the caller's capability set allows the route; the persister
 * re-checks the role before it writes or shows anything.
 */
export function managerFamilies(
  businessId: string,
  capabilities: UiCapabilitySet,
  client: PolicyClient,
  opts: { role: string | null | undefined; timeZone: string | null | undefined },
): FamilyDef[] {
  if (!isManagerRole(opts.role)) return [];
  const caps = uiCapabilities(capabilities);
  const can = (id: Parameters<typeof caps.allowed>[0]) => caps.allowed(id);
  const today = businessToday(opts.timeZone);
  const out: FamilyDef[] = [];
  if (can('owner.today')) {
    out.push({
      id: 'owner-today',
      label: 'today’s figures',
      required: true,
      queryKey: ownerKeys.today(businessId),
      fetch: () => fetchOwnerToday(client, businessId),
    });
  }
  if (can('owner.approvals')) {
    out.push({
      id: 'owner-approvals',
      label: 'approvals',
      required: false,
      queryKey: ownerKeys.approvals(businessId),
      fetch: () => fetchPendingApprovals(client, businessId),
    });
  }
  if (can('owner.alerts')) {
    out.push({
      id: 'owner-alerts',
      label: 'alerts',
      required: false,
      queryKey: ownerKeys.alerts(businessId),
      fetch: () => fetchOwnerAlerts(client, businessId),
    });
  }
  out.push({
    id: 'home',
    label: 'the dashboard',
    required: true,
    queryKey: analyticsKeys.home(businessId, today, today),
    fetch: () => fetchHome(client, businessId, today, today),
  });
  if (can('home.money')) {
    out.push({
      id: 'overview',
      label: 'sales today',
      required: false,
      queryKey: analyticsKeys.overview(businessId, today, today),
      fetch: () => fetchOverview(client, businessId, today, today),
    });
  }
  if (can('payments.summary')) {
    out.push({
      id: 'payments-summary',
      label: 'payments',
      required: false,
      queryKey: financeKeys.paymentSummary(businessId, today, today),
      fetch: () => fetchPaymentSummary(client, businessId, today, today),
    });
    const filters = paymentsListFilters(today);
    out.push({
      id: 'payments',
      label: 'payments',
      required: false,
      queryKey: financeKeys.paymentList(businessId, filters),
      fetch: () => fetchPaymentList(client, businessId, filters),
    });
  }
  return out;
}

/** The families the offline screens read, for this caller. */
export function offlineFamilies(
  businessId: string,
  capabilities: UiCapabilitySet,
  client: PolicyClient,
  opts: {
    role?: string | null;
    timeZone?: string | null;
    personal?: boolean;
    /** RX-17: the menu this device holds (the query cache), so only the changes are fetched. */
    heldMenu?: () => PosMenuRaw | undefined;
  } = {},
): FamilyDef[] {
  const caps = uiCapabilities(capabilities);
  const can = (id: Parameters<typeof caps.allowed>[0]) => caps.allowed(id);
  const sell = can('pos.sell');
  const kds = can('kds.view');
  const tables = can('pos.tables.list') || can('tables.list');
  const out: FamilyDef[] = [];
  if (sell || kds || can('orders.list')) {
    out.push({
      id: 'menu',
      label: 'the menu',
      required: true,
      queryKey: posKeys.menu(businessId),
      fetch: () => fetchPosMenuRawSince(client, businessId, opts.heldMenu?.()),
    });
  }
  if (sell && can('pos.favorites')) {
    out.push({
      id: 'favorites',
      label: 'favourites',
      required: false,
      queryKey: posKeys.favorites(businessId),
      fetch: () => fetchFavorites(client, businessId),
    });
  }
  if (tables) {
    out.push({
      id: 'pos-tables',
      label: 'the tables',
      required: sell,
      queryKey: posKeys.tables(businessId),
      fetch: () => fetchPosTablesRaw(client, businessId),
    });
  }
  if (can('tables.list')) {
    out.push({
      id: 'tables',
      label: 'the floor',
      required: false,
      queryKey: tablesKeys.list(businessId),
      fetch: () => fetchTablesRaw(client, businessId),
    });
    out.push({
      id: 'floor-areas',
      label: 'the floor plan',
      required: false,
      queryKey: floorKeys.areas(businessId),
      fetch: () => fetchFloorAreasRaw(client, businessId),
    });
  }
  if (can('pos.openOrders')) {
    out.push({
      id: 'open-orders',
      label: 'open orders',
      required: sell,
      queryKey: posKeys.openOrders(businessId),
      fetch: () => fetchOpenOrdersRaw(client, businessId),
    });
  }
  if (can('inventory.stockStates')) {
    out.push({
      id: 'stock',
      label: 'stock',
      required: false,
      queryKey: inventoryKeys.stockStates(businessId),
      fetch: () => fetchStockStates(client, businessId),
    });
  }
  if (kds) {
    out.push({
      id: 'stations',
      label: 'kitchen stations',
      required: !sell,
      queryKey: ordersKeys.stations(businessId),
      fetch: () => fetchStationsRaw(client, businessId),
    });
    out.push({
      id: 'kds',
      label: 'the kitchen board',
      required: !sell,
      queryKey: ['biz', businessId, 'orders', 'kds', 'all'] as const,
      fetch: () => fetchActiveOrdersRaw(client, businessId, { stationId: null, kitchen: true }),
    });
  }
  // OFF-04b: an owner's or manager's own device also keeps the business
  // figures. A shared till doesn't (many people use it; its readiness is
  // the till's families only).
  if (opts.personal) {
    out.push(
      ...managerFamilies(businessId, capabilities, client, {
        role: opts.role,
        timeZone: opts.timeZone,
      }),
    );
  }
  return out;
}

export interface Readiness {
  /** Every required family is saved on this device. */
  readonly ready: boolean;
  /** The oldest save among the required families (epoch ms), or null. */
  readonly savedAt: number | null;
  /** Required families not saved yet ("the menu"). */
  readonly missing: readonly string[];
  /** A save is running. */
  readonly saving: boolean;
}

/** Don't run the whole set again within this window (several triggers at boot). */
const MIN_GAP_MS = 60_000;

/**
 * Perf PR 4 (perf-plan §2.6.10): a family the device's read cache wrote this
 * recently, in this launch or an earlier one, isn't fetched again on a cold
 * start (the cache's own `writtenAt` is the persisted "last run", so a wipe
 * after a role change refetches at once). The change feed keeps saved
 * families current while online, and a reconnect (`force`) saves everything.
 */
export const READINESS_FRESH_MS = 10 * 60_000;

/** Should the family be fetched now? Not when the read cache wrote it within the window. */
export function familyIsFresh(writtenAt: number | undefined, now: number): boolean {
  return writtenAt !== undefined && now - writtenAt < READINESS_FRESH_MS;
}

/** The families the read cache doesn't hold, or wrote longer than the window ago. */
async function staleFamilies(
  businessId: string,
  families: readonly FamilyDef[],
): Promise<readonly FamilyDef[]> {
  const cache = readCache;
  if (!cache) return families;
  const now = Date.now();
  const hits = await Promise.all(
    families.map((f) => cache.read(businessId, JSON.stringify(f.queryKey)).catch(() => undefined)),
  );
  return families.filter((_, i) => !familyIsFresh(hits[i]?.writtenAt, now));
}

function storedReadiness(): Record<string, StoredReadiness> {
  return (
    readStored<Record<string, StoredReadiness>>(browserStorage(), STORAGE_KEYS.offlineReadiness) ??
    {}
  );
}

class OfflineReadiness {
  byBusiness = $state<Record<string, Readiness>>({});
  #lastRun = new Map<string, number>();
  #running = new Map<string, Promise<void>>();

  get supported(): boolean {
    return IS_SPA && !!readCache?.enabled;
  }

  /** Save every family the offline screens need (background, one at a time). */
  prepare(
    businessId: string,
    families: readonly FamilyDef[],
    queryClient: QueryClient,
    opts: { force?: boolean; needsPricing?: boolean } = {},
  ): Promise<void> {
    if (!this.supported) return Promise.resolve();
    const running = this.#running.get(businessId);
    if (running) return running;
    const last = this.#lastRun.get(businessId) ?? 0;
    const pricing = { needsPricing: opts.needsPricing === true };
    if (!opts.force && Date.now() - last < MIN_GAP_MS)
      return this.inspect(businessId, families, pricing);
    const run = (async () => {
      // After the first screen's own requests (perf-plan §2.6.10): this is
      // background work and mustn't queue ahead of what the person sees.
      if (!opts.force) await whenQuiet(queryClient);
      this.#set(businessId, { saving: true });
      // What the device saved recently is skipped (one pass over the cache).
      const due = opts.force ? families : await staleFamilies(businessId, families);
      for (const f of due) {
        await idle();
        // A family the screen already holds in memory is refreshed only when stale.
        await queryClient
          .prefetchQuery(
            persisted({ queryKey: f.queryKey, queryFn: f.fetch, staleTime: 30_000 }, queryClient),
          )
          .catch(() => undefined);
      }
      this.#lastRun.set(businessId, Date.now());
      await this.inspect(businessId, families, pricing);
    })().finally(() => {
      this.#running.delete(businessId);
      this.#set(businessId, { saving: false });
    });
    this.#running.set(businessId, run);
    return run;
  }

  /** What this device has saved for the business right now. */
  async inspect(
    businessId: string,
    families: readonly FamilyDef[],
    opts: { needsPricing?: boolean } = {},
  ): Promise<void> {
    const cache = readCache;
    if (!cache) return;
    let oldest: number | null = null;
    const missing: string[] = [];
    for (const f of families.filter((x) => x.required)) {
      const hit = await cache.read(businessId, JSON.stringify(f.queryKey)).catch(() => undefined);
      if (!hit) missing.push(f.label);
      else oldest = oldest === null ? hit.writtenAt : Math.min(oldest, hit.writtenAt);
    }
    // A till that sells offline also needs the tax settings it prices with.
    if (opts.needsPricing) {
      const store = await localAdapter();
      const kit = store ? await readStoredPricingKit(store, businessId).catch(() => null) : null;
      if (!kit) missing.push('the tax settings');
    }
    const ready = missing.length === 0 && families.some((f) => f.required);
    this.#set(businessId, { ready, savedAt: ready ? oldest : null, missing });
    // Remembered for Account › This device (outside the business shell, where
    // the business's cache namespace isn't open).
    const all = storedReadiness();
    writeStored(browserStorage(), STORAGE_KEYS.offlineReadiness, {
      ...all,
      [businessId]: { ready, savedAt: ready ? oldest : null, missing, at: Date.now() },
    });
  }

  /** What the business shell last found saved for this business, or undefined. */
  remembered(businessId: string): Readiness | undefined {
    const all = readStored<Record<string, StoredReadiness>>(
      browserStorage(),
      STORAGE_KEYS.offlineReadiness,
    );
    const r = all?.[businessId];
    if (!r || typeof r.ready !== 'boolean') return undefined;
    return {
      ready: r.ready,
      savedAt: typeof r.savedAt === 'number' ? r.savedAt : null,
      missing: Array.isArray(r.missing) ? r.missing.filter((m) => typeof m === 'string') : [],
      saving: false,
    };
  }

  #set(businessId: string, patch: Partial<Readiness>): void {
    const prev = this.byBusiness[businessId] ?? {
      ready: false,
      savedAt: null,
      missing: [],
      saving: false,
    };
    this.byBusiness = { ...this.byBusiness, [businessId]: { ...prev, ...patch } };
  }
}

export const offlineReadiness = new OfflineReadiness();

/**
 * The words for each family's `label` (stored in English with the device's
 * readiness, so they are looked up when shown). An unknown label stays as is.
 */
const MISSING_WORDS: Readonly<Record<string, () => string>> = {
  alerts: m.offline_saved_alerts,
  approvals: m.offline_saved_approvals,
  favourites: m.offline_saved_favourites,
  'kitchen stations': m.offline_saved_stations,
  'open orders': m.offline_saved_open_orders,
  payments: m.offline_saved_payments,
  'sales today': m.offline_saved_sales_today,
  stock: m.offline_saved_stock,
  'the dashboard': m.offline_saved_dashboard,
  'the floor': m.offline_saved_floor,
  'the floor plan': m.offline_saved_floor_plan,
  'the kitchen board': m.offline_saved_kitchen_board,
  'the menu': m.offline_saved_menu,
  'the tables': m.offline_saved_tables,
  'today’s figures': m.offline_saved_today_figures,
  'the tax settings': m.offline_saved_tax_settings,
};

/** "Ready for offline · saved 14:02" / "Not ready — connect once to save the menu". */
export function readinessText(r: Readiness | undefined, timeZone?: string): string {
  if (!r) return m.offline_ready_checking();
  if (r.ready && r.savedAt) {
    let at: string;
    try {
      at = new Intl.DateTimeFormat(uiDateLocale(), {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone,
      }).format(r.savedAt);
    } catch {
      return m.offline_ready();
    }
    return m.offline_ready_saved({ time: at });
  }
  if (r.saving) return m.offline_ready_saving();
  const what = r.missing.length
    ? r.missing.map((l) => MISSING_WORDS[l]?.() ?? l).join(', ')
    : m.offline_saved_menu();
  return m.offline_ready_missing({ what });
}
