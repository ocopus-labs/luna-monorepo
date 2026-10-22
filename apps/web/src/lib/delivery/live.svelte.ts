import { ordersSocketManager, type RoomState } from '@ocopus/client-core';
import { useRoom } from '@ocopus/client-core/svelte';
import { DELIVERY_POLL_MS, DELIVERY_UPDATED_SOCKET_EVENT } from '@ocopus/domain/browser';
import { browser } from '$app/environment';
import { publicEnv } from '$lib/env';

/** Join refusals that stop the fallback poll: polling would only 403. */
const BLOCKING: ReadonlySet<string> = new Set([
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'BUSINESS_SUSPENDED',
  'BUSINESS_DELETED',
]);

/**
 * Board events on the `/orders` business room (brief §3.2, D10):
 * `delivery:updated` (BE-DLV-02) plus the order events, since a new online
 * delivery order or its acceptance changes a ticket.
 */
const EVENTS = [DELIVERY_UPDATED_SOCKET_EVENT, 'order:created', 'order:updated'] as const;

export interface DeliveryLive {
  readonly state: RoomState;
  /** For the ConnectionIndicator: live only once the join is acknowledged. */
  readonly indicator: RoomState['connection'];
  /** True while a socket outage makes the board stale (writes wait for it). */
  readonly offline: boolean;
  /** TanStack `refetchInterval`: off while live or refused for an auth reason, 15 s otherwise. */
  poll: () => number | false;
}

/**
 * The dispatch board's live room. Events coalesce (400 ms) into one uncached
 * refetch; while the socket isn't live the board polls every 15 s (the
 * query's `refetchInterval`), and it refetches once on reconnect.
 */
export function useDeliveryLive(businessId: () => string | null, refresh: () => void): DeliveryLive {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      refresh();
    }, 400);
  };
  const room = useRoom(
    () => (browser ? ordersSocketManager(publicEnv().PUBLIC_API_BASE ?? '') : null),
    () => {
      const id = businessId();
      return id ? { kind: 'business', id } : null;
    },
    () => Object.fromEntries(EVENTS.map((name) => [name, () => schedule()])),
  );
  let wasLive = false;
  $effect(() => {
    const live = room.state.live;
    if (live && !wasLive) refresh();
    wasLive = live;
  });
  $effect(() => () => {
    if (timer) clearTimeout(timer);
  });
  return {
    get state() {
      return room.state;
    },
    get indicator() {
      const s = room.state;
      return s.live ? 'live' : s.connection === 'live' ? 'connecting' : s.connection;
    },
    get offline() {
      return room.state.connection === 'offline';
    },
    poll() {
      if (room.state.live) return false;
      if (room.state.refusal && BLOCKING.has(room.state.refusal)) return false;
      return DELIVERY_POLL_MS;
    },
  };
}
