import {
  ordersSocketManager,
  parseWaitlist,
  waitlistSocketManager,
  type RoomState,
  type WaitlistEntryView,
} from '@ocopus/client-core';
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

/** Floor events: the order events (TBL-FR-05) and BE-TBL-03's `table:updated`. */
const FLOOR_EVENTS = [
  'order:created',
  'order:updated',
  'order:completed',
  'table:updated',
] as const;

export interface LiveHandle {
  readonly state: RoomState;
  /** For the ConnectionIndicator: live only once the join is acknowledged (FND-FR-59). */
  readonly indicator: RoomState['connection'];
  /** TanStack `refetchInterval`: off while live or refused for an auth reason, `ms` otherwise. */
  poll: (ms: number) => number | false;
}

function handle(room: { readonly state: RoomState }): LiveHandle {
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

/** Run `fn` once when the room comes back live (one refetch on reconnect). */
function onReconnect(room: { readonly state: RoomState }, fn: () => void) {
  let wasLive = false;
  $effect(() => {
    const live = room.state.live;
    if (live && !wasLive) fn();
    wasLive = live;
  });
}

/**
 * The floor's business room on `/orders` (TBL-FR-05; brief §10). Events are
 * coalesced (400 ms) into one uncached refetch; `onOrder` sees the order id
 * so the details panel can refresh its own order.
 */
export function useFloorLive(
  businessId: () => string | null,
  refresh: () => void,
  onOrder?: (orderId: string | null) => void,
): LiveHandle {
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
    () =>
      Object.fromEntries(
        FLOOR_EVENTS.map((name) => [
          name,
          (payload: unknown) => {
            const p = payload as { orderId?: unknown; id?: unknown } | null;
            if (name !== 'table:updated')
              onOrder?.(
                typeof p?.orderId === 'string'
                  ? p.orderId
                  : typeof p?.id === 'string'
                    ? p.id
                    : null,
              );
            schedule();
          },
        ]),
      ),
  );
  onReconnect(room, refresh);
  $effect(() => () => {
    if (timer) clearTimeout(timer);
  });
  return handle(room);
}

/**
 * The waitlist room on `/waitlist` (TBL-FR-32, -33): `waitlist:updated`
 * carries the whole active queue, which replaces the cached one.
 */
export function useWaitlistLive(
  businessId: () => string | null,
  onQueue: (queue: WaitlistEntryView[]) => void,
  refresh: () => void,
): LiveHandle {
  const room = useRoom(
    () => (browser ? waitlistSocketManager(publicEnv().PUBLIC_API_BASE ?? '') : null),
    () => {
      const id = businessId();
      return id ? { kind: 'business', id } : null;
    },
    () => ({ 'waitlist:updated': (payload: unknown) => onQueue(parseWaitlist(payload)) }),
  );
  onReconnect(room, refresh);
  return handle(room);
}
