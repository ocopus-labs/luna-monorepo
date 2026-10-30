import type { QueryClient, QueryFunctionContext, QueryKey } from '@tanstack/query-core';
import {
  menuForRole,
  toPersistedFloorAreas,
  toPersistedOrder,
  toPersistedTable,
} from '@ocopus/domain/browser';
import type { UiCapabilitySet } from '@ocopus/domain/browser';
import type { BusinessContext } from '../business/context';
import { toPersistedCapabilities, toPersistedContext } from './offline';
import {
  assertPersistable,
  mayPersistFor,
  type ReadPolicy,
  type ReadProjection,
} from '../query/classes';
import type { ReadCache } from './cache';

/**
 * Warm-boot persistence for class-A queries (READ-02/03, read-layer-brief
 * §4.2–§4.4): our own small per-query persister (the brief's fallback to
 * `experimental_createQueryPersister`, D-R1), so the namespace, the boot
 * gate, the projection and the cipher stay in one place.
 *
 * - The query function returns the **raw wire DTO**; screens parse in
 *   `select`. Before a value is written the policy's projection runs on that
 *   raw DTO (`menuForRole`, `toPersistedOrder`, `toPersistedTable`), so no
 *   guest contact, guest name, cost or commission field reaches a device.
 * - On the first run for a key (no data in memory) the persisted entry, if
 *   fresh, is returned at once and a network refetch is scheduled right
 *   after: the screen paints from the device, then from the server.
 * - `networkMode: 'offlineFirst'`: the restore runs with no network, and the
 *   refetch tries once before pausing.
 * - Only successful network responses are written. Never errors, never
 *   `setQueryData` results (those are optimistic; the write brief decides).
 */

/** In-memory life of a class-A query; the persisted copy outlives it (§4.2). */
export const CLASS_A_GC_MS = 30 * 60_000;

/**
 * RX-18 (CAT-10b): a query function that answers with the very object it
 * already holds (the menu after an empty delta) changed nothing, so its
 * saved copy is re-written at most this often instead of on every refetch
 * (a retail menu is MBs to serialise, encrypt and store). Under offline
 * readiness's 10-minute "saved recently" window, so the copy's age it shows
 * stays fresh.
 */
export const UNCHANGED_REWRITE_MS = 5 * 60_000;
/** When this tab last wrote each class-A key (`businessId` + key). */
const lastWrites = new Map<string, number>();

/** Where a class-A query's current data came from (§11 seam 7, the "saved" label). */
export interface ReadFreshness {
  readonly source: 'server' | 'persisted';
  /** When the data was produced by the server (persisted: when it was written). */
  readonly at: number;
  /** Unknown age (bad device clock): "saved earlier". */
  readonly unknownAge?: boolean;
}

const freshness = new Map<string, ReadFreshness>();
const freshnessListeners = new Set<() => void>();

const storageKey = (queryKey: QueryKey) => JSON.stringify(queryKey);

function setFreshness(queryKey: QueryKey, f: ReadFreshness): void {
  freshness.set(storageKey(queryKey), f);
  for (const l of freshnessListeners) l();
}

/** Freshness of one class-A key in this tab, or undefined when it never loaded. */
export function readFreshness(queryKey: QueryKey): ReadFreshness | undefined {
  return freshness.get(storageKey(queryKey));
}

export function onReadFreshness(fn: () => void): () => void {
  freshnessListeners.add(fn);
  return () => freshnessListeners.delete(fn);
}

/** Forget freshness (sign-out, business switch). */
export function resetReadFreshness(businessId?: string): void {
  lastWrites.clear();
  if (!businessId) freshness.clear();
  else
    for (const k of [...freshness.keys()]) if (JSON.parse(k)[1] === businessId) freshness.delete(k);
  for (const l of freshnessListeners) l();
}

// ── Projections on the wire DTO ───────────────────────────────────────────

const LIST_FIELDS = ['orders', 'tables', 'items', 'data', 'stations', 'states'] as const;

/** Apply `fn` to every element of a list response (bare array or `{ <list>: [...] }`). */
function mapList(raw: unknown, fn: (v: unknown) => unknown): unknown {
  if (Array.isArray(raw)) return raw.map(fn);
  if (!raw || typeof raw !== 'object') return raw;
  const record = raw as Record<string, unknown>;
  const out: Record<string, unknown> = { ...record };
  for (const f of LIST_FIELDS)
    if (Array.isArray(record[f])) out[f] = (record[f] as unknown[]).map(fn);
  return out;
}

/** The policy's projection over a raw response (brief §4.3). */
export function projectForPersist(
  projection: ReadProjection | undefined,
  raw: unknown,
  role: string | null,
): unknown {
  switch (projection) {
    case 'menuForRole':
      return menuForRole(raw, role);
    case 'orderNoPii':
      return mapList(raw, toPersistedOrder);
    case 'tableNoGuests':
      return mapList(raw, toPersistedTable);
    case 'floorNoSecrets':
      return toPersistedFloorAreas(raw);
    case 'shellContext':
      return raw && typeof raw === 'object' ? toPersistedContext(raw as BusinessContext) : raw;
    case 'capabilitySet':
      return raw && typeof raw === 'object' ? toPersistedCapabilities(raw as UiCapabilitySet) : raw;
    case 'paymentNoPii':
      return toPersistedPayments(raw);
    case 'outletsNoMoney':
      return toPersistedOutlets(raw);
    default:
      return raw;
  }
}

/**
 * Returned by a projection that doesn't recognise the shape it was given:
 * nothing is written (fail closed, OFF-04b).
 */
export const SKIP_PERSIST: unique symbol = Symbol('skip-persist');

/**
 * Payment row fields an owner's device may keep (OFF-04b): an allowlist, so
 * a field added to the DTO later (a payer VPA, a phone) is dropped until it
 * is reviewed here. The guest's name and gateway/transaction references are
 * written as null (the screen's columns stay in place).
 */
export const PAYMENT_ROW_KEPT = [
  'id',
  'orderId',
  'orderNumber',
  'paymentNumber',
  'amount',
  // QA P0-5: the tip on top (money, MANAGER+ devices only, no PII).
  'tipAmount',
  'currency',
  'method',
  'status',
  'selfReport',
  'gateway',
  'processedBy',
  'processedAt',
  'createdAt',
  'refundableAmount',
  'refundedAmount',
  'pendingRefundAmount',
  // UI-4d: the order's call number, the business's own invoice number and the
  // UPI check state (no personal data), so saved rows read as online.
  'dailyNumber',
  'invoiceNumber',
  'verification',
] as const;
export const PAYMENT_ROW_NULLED = [
  'customerName',
  'gatewayPaymentId',
  'transactionReference',
] as const;
const PAYMENT_LIST_KEPT = ['counts', 'currency', 'scope', 'total', 'window'] as const;

function pick(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (k in source) out[k] = source[k];
  return out;
}

/** `GET …/payments` for an owner's device: allowlisted fields only; anything else isn't written. */
export function toPersistedPayments(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return SKIP_PERSIST;
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.payments)) return SKIP_PERSIST;
  const rows: Record<string, unknown>[] = [];
  for (const row of record.payments as unknown[]) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return SKIP_PERSIST;
    const out = pick(row as Record<string, unknown>, PAYMENT_ROW_KEPT);
    for (const f of PAYMENT_ROW_NULLED) out[f] = null;
    rows.push(out);
  }
  return { ...pick(record, PAYMENT_LIST_KEPT), payments: rows };
}

/**
 * The account's outlets today on an owner's device (OFF-04b): names, open
 * state and order counts only. The copy is saved under the business on
 * screen, so a removal or demotion in another outlet wouldn't wipe it; it
 * therefore keeps no money at all (net sales, bills and the total go).
 */
export function toPersistedOutlets(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return SKIP_PERSIST;
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.outlets)) return SKIP_PERSIST;
  return {
    asOf: record.asOf,
    total: null,
    outlets: (record.outlets as unknown[]).flatMap((row) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return [];
      const r = row as Record<string, unknown>;
      return [
        {
          ...pick(r, [
            'businessId',
            'name',
            'slug',
            'type',
            'timeZone',
            'date',
            'isOpenNow',
            'orders',
            'role',
            'currency',
          ]),
          money: false,
          netSales: null,
          bills: null,
        },
      ];
    }),
  };
}

/** The server revision a persisted value came from (§11 seam 3), when it carries one. */
function revisionOf(raw: unknown): number | undefined {
  const r = (raw as { revision?: unknown } | null)?.revision;
  return typeof r === 'number' && Number.isFinite(r) ? r : undefined;
}

// ── The wrapper ───────────────────────────────────────────────────────────

export interface PersistableQuery<TRaw> {
  readonly queryKey: QueryKey;
  readonly queryFn: (ctx: QueryFunctionContext) => Promise<TRaw>;
}

export interface PersistedQueryOptions {
  readonly cache: ReadCache | null;
  readonly queryClient: QueryClient;
}

/**
 * Wrap a class-A query definition so it restores from and writes to the read
 * cache. Throws for a key that isn't class A (deny-by-default). With no
 * cache (SSR, store unavailable) it only adds the memory policy.
 */
export function persistentQuery<TRaw, TDef extends PersistableQuery<TRaw>>(
  def: TDef,
  opts: PersistedQueryOptions,
): TDef & {
  gcTime: number;
  networkMode: 'offlineFirst';
  meta: { readClass: ReadPolicy['class'] };
} {
  const policy: ReadPolicy = assertPersistable(def.queryKey);
  const { cache, queryClient } = opts;
  const base = {
    // A reconnect is handled by the sync-state catch-up (§5.3): volatile
    // families always, stable ones only when their version moved. TanStack's
    // own "refetch everything stale on reconnect" would undo that.
    refetchOnReconnect: false,
    ...def,
    gcTime: CLASS_A_GC_MS,
    networkMode: 'offlineFirst' as const,
    meta: { readClass: policy.class },
  };
  const businessId = def.queryKey[1];
  if (!cache || typeof businessId !== 'string') return base;
  const key = storageKey(def.queryKey);
  const maxAge = policy.maxAgeMs ?? 0;

  const queryFn = async (ctx: QueryFunctionContext): Promise<TRaw> => {
    const inMemory = queryClient.getQueryState(ctx.queryKey)?.data !== undefined;
    if (!inMemory && cache.enabled) {
      let hit = await cache.read<TRaw>(businessId, key);
      // OFF-04b: owner figures are shown from the device only for a MANAGER+
      // namespace (the gate has opened, so the reconciled role is known).
      if (hit && !mayPersistFor(policy, cache.roleFor(businessId))) hit = undefined;
      if (hit && queryClient.getQueryState(ctx.queryKey)?.data === undefined) {
        setFreshness(ctx.queryKey, {
          source: 'persisted',
          at: hit.writtenAt,
          ...(hit.age === null ? { unknownAge: true } : {}),
        });
        // Paint from the device now; ask the server right after.
        setTimeout(() => {
          void queryClient
            .refetchQueries({ queryKey: ctx.queryKey, exact: true, type: 'all' })
            .catch(() => undefined);
        }, 0);
        return hit.value;
      }
    }
    const held = queryClient.getQueryState(ctx.queryKey)?.data;
    const raw = await def.queryFn(ctx);
    const at = cache.now();
    setFreshness(ctx.queryKey, { source: 'server', at });
    const writeKey = `${businessId}
${key}`;
    // RX-18: the same object back = nothing changed; skip the rewrite while
    // this tab's last write of it is recent.
    const unchanged =
      held !== undefined &&
      raw === held &&
      at - (lastWrites.get(writeKey) ?? Number.NEGATIVE_INFINITY) < UNCHANGED_REWRITE_MS;
    const projected =
      maxAge > 0 && cache.enabled && !unchanged
        ? projectForPersist(policy.projection, raw, cache.roleFor(businessId))
        : SKIP_PERSIST;
    if (projected !== SKIP_PERSIST) {
      const rev = revisionOf(raw);
      void cache
        .write(
          businessId,
          key,
          projected,
          maxAge,
          rev !== undefined ? { revision: rev } : undefined,
          // OFF-04b: a `persistFor` family is written only for a MANAGER+ namespace.
          policy.class === 'A' ? undefined : (r) => mayPersistFor(policy, r),
        )
        .then((ok) => {
          if (ok) lastWrites.set(writeKey, at);
        })
        .catch(() => false);
    }
    return raw;
  };

  return { ...base, queryFn };
}

/**
 * Another tab wrote `key` (BroadcastChannel notice, §5.6): if this tab shows
 * that query, re-read it from the store, no network. A newer copy in memory
 * wins.
 */
export async function adoptPersisted(
  cache: ReadCache,
  queryClient: QueryClient,
  businessId: string,
  key: string,
): Promise<boolean> {
  let queryKey: QueryKey;
  try {
    queryKey = JSON.parse(key) as QueryKey;
  } catch {
    return false;
  }
  const query = queryClient.getQueryCache().find({ queryKey, exact: true });
  if (!query || !query.isActive()) return false;
  const policy = assertPersistable(queryKey);
  if (!mayPersistFor(policy, cache.roleFor(businessId))) return false;
  if (
    policy.projection === 'orderNoPii' ||
    policy.projection === 'tableNoGuests' ||
    policy.projection === 'floorNoSecrets' ||
    policy.projection === 'paymentNoPii' ||
    policy.projection === 'outletsNoMoney'
  ) {
    // The stored copy is stripped (no guest name): keep this tab's fuller
    // copy and let its next socket event or focus refetch it.
    await queryClient.invalidateQueries({ queryKey, exact: true, refetchType: 'none' });
    return false;
  }
  const hit = await cache.read(businessId, key);
  if (!hit) return false;
  const skew = cache.now() - Date.now();
  if (query.state.dataUpdatedAt >= hit.writtenAt - skew) return false;
  queryClient.setQueryData(queryKey, hit.value, { updatedAt: hit.writtenAt - skew });
  setFreshness(queryKey, { source: 'server', at: hit.writtenAt });
  return true;
}
