import type { QueryClient } from '@tanstack/query-core';
import {
  CATALOG_CHANGED_SOCKET_EVENT,
  MEMBER_CHANGED_SOCKET_EVENT,
  MENU_PUBLISHED_SOCKET_EVENT,
  SETTINGS_CHANGED_SOCKET_EVENT,
  SUBSCRIPTION_PLAN_CHANGED_SOCKET_EVENT,
  parseCatalogChanged,
  parseMemberChanged,
  parseSettingsChanged,
} from '@ocopus/domain/browser';
import { catalogKeys } from '../catalog/api';
import { posKeys } from '../pos/api';
import { billingKeys } from '../billing/business-billing';
import type { EventHandlers } from '../realtime/socket-manager';

/**
 * The business room's shell-level signals (read-layer-brief §5.1, FND-FR-63):
 * one table that maps a socket event to the query keys it invalidates, so
 * pages don't each invent their own. Order, table, floor and stock events
 * stay with the screens that already handle them; these three are the ones
 * no screen listened to.
 *
 * Refetches are coalesced (≥ 250 ms, FND-FR-61) and only active queries
 * refetch; inactive ones are marked stale and refetch on next use.
 */

/** FND-FR-61: never refetch more often than this for a burst of signals. */
export const SIGNAL_COALESCE_MS = 250;

export interface BusinessSignalOptions {
  readonly queryClient: QueryClient;
  readonly businessId: () => string | null;
  /**
   * The plan changed: reload the business context and capability set (the
   * web invalidates its `app:business-context:<slug>` load). Toasting is the
   * caller's choice.
   */
  readonly onPlanChanged?: () => void;
  /** The menu was invalidated (published or edited elsewhere). */
  readonly onMenuChanged?: (reason: 'published' | 'changed') => void;
  /**
   * A versioned settings save committed (BE-READ-03): the web reloads the
   * business context; open settings forms compare the section versions.
   */
  readonly onSettingsChanged?: (change: {
    sections: readonly string[];
    versions: Readonly<Record<string, number>>;
  }) => void;
  /**
   * The caller's membership in a business moved (BE-READ-05, the per-user
   * room): any business, not only the open one. The web wipes that business
   * namespace and, for the open business, reloads the context.
   */
  readonly onMemberChanged?: (businessId: string) => void;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
}

export interface BusinessSignals {
  readonly handlers: EventHandlers;
  /** Drop a pending coalesced refetch (component teardown). */
  dispose(): void;
}

/** The revision a cached menu was fetched at, when the cached value carries one. */
function cachedRevision(client: QueryClient, businessId: string): number | null {
  const data = client.getQueryData(posKeys.menu(businessId)) as { revision?: unknown } | undefined;
  return typeof data?.revision === 'number' ? data.revision : null;
}

/** Handlers for `menu:published`, `catalog:changed` and `subscription:plan_changed`. */
export function businessSignalHandlers(opts: BusinessSignalOptions): BusinessSignals {
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let timer: unknown = null;
  let pending: { menu: boolean; favorites: boolean; reason: 'published' | 'changed' } | null = null;

  const flush = () => {
    timer = null;
    const job = pending;
    pending = null;
    const id = opts.businessId();
    if (!job || !id) return;
    const { queryClient } = opts;
    if (job.menu) {
      // The POS/storefront menu and every catalog list (CAT-FR-38).
      void queryClient.invalidateQueries({ queryKey: posKeys.menu(id) });
      void queryClient.invalidateQueries({ queryKey: catalogKeys.all(id) });
    }
    if (job.favorites) void queryClient.invalidateQueries({ queryKey: posKeys.favorites(id) });
    opts.onMenuChanged?.(job.reason);
  };

  const schedule = (job: { favorites: boolean; reason: 'published' | 'changed' }) => {
    pending = {
      menu: true,
      favorites: (pending?.favorites ?? false) || job.favorites,
      reason: pending?.reason === 'published' ? 'published' : job.reason,
    };
    if (timer === null) timer = setTimer(flush, SIGNAL_COALESCE_MS);
  };

  const forThisBusiness = (payload: unknown): boolean => {
    const id = opts.businessId();
    const from = (payload as { businessId?: unknown } | null)?.businessId;
    // The room is per business, so a payload without an id is still ours.
    return !!id && (from === undefined || from === id);
  };

  return {
    handlers: {
      [MENU_PUBLISHED_SOCKET_EVENT]: (payload) => {
        if (!forThisBusiness(payload)) return;
        // A publish may re-order favourites' items away: refresh both.
        schedule({ favorites: true, reason: 'published' });
      },
      [CATALOG_CHANGED_SOCKET_EVENT]: (payload) => {
        const change = parseCatalogChanged(payload);
        const id = opts.businessId();
        if (!change || !id || change.businessId !== id) return;
        const have = cachedRevision(opts.queryClient, id);
        // Our own write already refetched past it.
        if (have !== null && have >= change.revision) return;
        schedule({ favorites: false, reason: 'changed' });
      },
      [SETTINGS_CHANGED_SOCKET_EVENT]: (payload) => {
        const change = parseSettingsChanged(payload);
        const id = opts.businessId();
        if (!change || !id || change.businessId !== id) return;
        // The till's tender list is a settings slice (brief §5.1).
        if (change.sections.length === 0 || change.sections.includes('paymentMethods')) {
          void opts.queryClient.invalidateQueries({ queryKey: posKeys.settings(id) });
        }
        opts.onSettingsChanged?.({ sections: change.sections, versions: change.versions });
      },
      [MEMBER_CHANGED_SOCKET_EVENT]: (payload) => {
        const change = parseMemberChanged(payload);
        if (change) opts.onMemberChanged?.(change.businessId);
      },
      [SUBSCRIPTION_PLAN_CHANGED_SOCKET_EVENT]: (payload) => {
        const id = opts.businessId();
        if (!forThisBusiness(payload) || !id) return;
        void opts.queryClient.invalidateQueries({ queryKey: billingKeys.all(id) });
        opts.onPlanChanged?.();
      },
    },
    dispose() {
      if (timer !== null) clearTimer(timer);
      timer = null;
      pending = null;
    },
  };
}
