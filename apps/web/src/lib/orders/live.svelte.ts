import {
  ordersSocketManager,
  type OrderEventBatch,
  type OrderEventLike,
  type RoomState,
} from '@ocopus/client-core';
import { useRoom } from '@ocopus/client-core/svelte';
import { browser } from '$app/environment';
import { publicEnv } from '$lib/env';
import { hubLink } from '$lib/hub/hub.svelte';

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
 * What identifies one event, whichever path brought it (the cloud socket or
 * the LAN hub's relay, which re-serialises the same payload): the event, the
 * order and its version or status.
 */
export function orderEventKey(name: OrderEventName, payload: unknown): string {
  const p = (payload ?? {}) as Record<string, unknown>;
  const order = (p.order ?? p) as Record<string, unknown>;
  const id = order.id ?? p.orderId ?? '';
  const version = order.updatedAt ?? order.status ?? '';
  const items = Array.isArray(p.itemIds) ? p.itemIds.join(',') : (p.itemId ?? '');
  return `${name}|${String(id)}|${String(version)}|${String(items)}|${String(p.status ?? '')}`;
}

/**
 * Hold the business's `/orders` room for this screen (ORD-FR-17, -18, -59).
 * Events are coalesced (400 ms) into one refetch through `refresh`, which
 * gets the batch (when the first event arrived and what the events were, so
 * the screen refetches only what they can move, perf-plan §2.3); `onEvent`
 * sees each event first (sounds, optimistic patches). When the connection
 * comes back, `refresh` runs once with `reconnect`. A room that is already
 * live when the screen mounts (another screen holds it) refreshes nothing:
 * the screen's own queries are loading now. One that joins after the screen
 * loaded refreshes, since events may have been missed in between (perf PR 4).
 * `poll(ms)` is the fallback
 * interval for TanStack's `refetchInterval`: off while live, `ms` otherwise,
 * and off when the join was refused for an auth or suspension reason (the
 * page renders that state instead of polling into 403s, edge case 12).
 */
export function useOrdersLive(
  businessId: () => string | null,
  refresh: (batch: OrderEventBatch) => void,
  onEvent?: (name: OrderEventName, payload: unknown) => void,
): {
  readonly state: RoomState;
  /** For the Live indicator: live only once the join is acknowledged (FND-FR-59). */
  readonly indicator: RoomState['connection'];
  poll: (ms: number) => number | false;
} {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let batch: { since: number; events: OrderEventLike[] } | null = null;
  const schedule = (event: OrderEventLike) => {
    if (timer) clearTimeout(timer);
    batch ??= { since: Date.now(), events: [] };
    batch.events.push(event);
    timer = setTimeout(() => {
      timer = null;
      const done = batch!;
      batch = null;
      refresh({ since: done.since, events: done.events, reconnect: false });
    }, 400);
  };
  // LAN-01: on a till or kitchen screen with an outlet hub, the hub relays
  // the same events over the LAN (offline-write-brief §10.6). Each reaches
  // `onEvent` once (sounds, patches) whichever path brings it first.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a dedupe memo, not state
  const seen = new Map<string, number>();
  const firstTime = (name: OrderEventName, payload: unknown): boolean => {
    const now = Date.now();
    for (const [k, at] of seen) if (now - at > 15_000) seen.delete(k);
    const key = orderEventKey(name, payload);
    if (seen.has(key)) return false;
    seen.set(key, now);
    return true;
  };
  const deliver = (name: OrderEventName, payload: unknown) => {
    if (firstTime(name, payload)) onEvent?.(name, payload);
    schedule({ name, payload });
  };
  const handlers = () =>
    Object.fromEntries(
      ORDER_EVENTS.map((name) => [name, (payload: unknown) => deliver(name, payload)]),
    );
  $effect(() =>
    hubLink.onEvent((event) => {
      if (event.type !== 'cloud' || !businessId()) return;
      if ((ORDER_EVENTS as readonly string[]).includes(event.event)) {
        deliver(event.event as OrderEventName, event.data);
      }
    }),
  );

  const room = useRoom(
    () => (browser ? ordersSocketManager(publicEnv().PUBLIC_API_BASE ?? '') : null),
    () => {
      const id = businessId();
      return id ? { kind: 'business', id } : null;
    },
    handlers,
  );

  // The first observation never refreshes when the room is already live
  // (perf-plan §2.3): the screen's queries are fetching right now.
  let wasLive: boolean | null = null;
  $effect(() => {
    const live = room.state.live;
    const first = wasLive === null;
    if (live && !wasLive && !first && room.state.connection === 'live') {
      refresh({ since: Date.now(), events: [], reconnect: true });
    }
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
