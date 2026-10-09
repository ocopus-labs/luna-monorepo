import { ordersSocketManager, type RoomState } from '@ocopus/client-core';
import { useRoom } from '@ocopus/client-core/svelte';
import { browser } from '$app/environment';
import { publicEnv } from '$lib/env';

/** Join refusals that stop the fallback poll: polling would only 403. */
const BLOCKING: ReadonlySet<string> = new Set([
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'BUSINESS_SUSPENDED',
  'BUSINESS_DELETED',
]);

export type OrderEventName = 'order:created' | 'order:updated' | 'order:completed' | 'item:status';
export const ORDER_EVENTS: readonly OrderEventName[] = [
  'order:created',
  'order:updated',
  'order:completed',
  'item:status',
];

/**
 * Hold the business's `/orders` room for this screen (ORD-FR-17, -18, -59).
 * Events are coalesced (400 ms) into one uncached refetch through `refresh`;
 * `onEvent` sees each event first (sounds, optimistic patches). When the
 * connection comes back, `refresh` runs once. `poll(ms)` is the fallback
 * interval for TanStack's `refetchInterval`: off while live, `ms` otherwise,
 * and off when the join was refused for an auth or suspension reason (the
 * page renders that state instead of polling into 403s, edge case 12).
 */
export function useOrdersLive(
  businessId: () => string | null,
  refresh: () => void,
  onEvent?: (name: OrderEventName, payload: unknown) => void,
): {
  readonly state: RoomState;
  /** For the Live indicator: live only once the join is acknowledged (FND-FR-59). */
  readonly indicator: RoomState['connection'];
  poll: (ms: number) => number | false;
} {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      refresh();
    }, 400);
  };
  const handlers = () =>
    Object.fromEntries(
      ORDER_EVENTS.map((name) => [
        name,
        (payload: unknown) => {
          onEvent?.(name, payload);
          schedule();
        },
      ]),
    );

  const room = useRoom(
    () => (browser ? ordersSocketManager(publicEnv().PUBLIC_API_BASE ?? '') : null),
    () => {
      const id = businessId();
      return id ? { kind: 'business', id } : null;
    },
    handlers,
  );

  let wasLive = false;
  $effect(() => {
    const live = room.state.live;
    if (live && !wasLive && room.state.connection === 'live') refresh();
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
    poll(ms: number) {
      if (room.state.live) return false;
      if (room.state.refusal && BLOCKING.has(room.state.refusal)) return false;
      return ms;
    },
  };
}
