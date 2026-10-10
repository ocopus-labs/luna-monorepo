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

/** The events that move the home (analytics-brief §10). */
const HOME_EVENTS = [
  'order:created',
  'order:updated',
  'order:completed',
  'item:status',
  'table:updated',
] as const;

export interface HomeLiveHandle {
  readonly state: RoomState;
  /** For the ConnectionIndicator: live only once the join is acknowledged. */
  readonly indicator: 'idle' | 'connecting' | 'live' | 'reconnecting' | 'offline' | 'refused';
  /** True when the socket is not live (show "reconnecting", poll). */
  readonly down: boolean;
  /** `refetchInterval` for a fallback poll: `ms` unless refused for an auth reason. */
  poll: (ms: number) => number | false;
}

/**
 * The home's business room on `/orders` (analytics-brief §10): each event
 * refetches the live block (coalesced, 400 ms) and, for revenue roles, the
 * money overview (throttled to once per 5 s, so a rush hour never hammers
 * the API). `enabled` is false for any range but today: no subscription.
 */
export function useHomeLive(opts: {
  businessId: () => string | null;
  enabled: () => boolean;
  onLive: () => void;
  onMoney: () => void;
}): HomeLiveHandle {
  let liveTimer: ReturnType<typeof setTimeout> | null = null;
  let moneyTimer: ReturnType<typeof setTimeout> | null = null;
  let lastMoney = 0;

  const scheduleLive = () => {
    if (liveTimer) clearTimeout(liveTimer);
    liveTimer = setTimeout(() => {
      liveTimer = null;
      opts.onLive();
    }, 400);
  };
  const scheduleMoney = () => {
    if (moneyTimer) return;
    const wait = Math.max(0, 5_000 - (Date.now() - lastMoney));
    moneyTimer = setTimeout(() => {
      moneyTimer = null;
      lastMoney = Date.now();
      opts.onMoney();
    }, wait);
  };

  const room = useRoom(
    () => (browser ? ordersSocketManager(publicEnv().PUBLIC_API_BASE ?? '') : null),
    () => {
      const id = opts.businessId();
      return id && opts.enabled() ? { kind: 'business', id } : null;
    },
    () =>
      Object.fromEntries(
        HOME_EVENTS.map((name) => [
          name,
          () => {
            scheduleLive();
            if (name !== 'table:updated' && name !== 'item:status') scheduleMoney();
          },
        ]),
      ),
  );

  // One refetch when the room comes back live.
  let wasLive = false;
  $effect(() => {
    const live = room.state.live;
    if (live && !wasLive) {
      opts.onLive();
      opts.onMoney();
    }
    wasLive = live;
  });
  $effect(() => () => {
    if (liveTimer) clearTimeout(liveTimer);
    if (moneyTimer) clearTimeout(moneyTimer);
  });

  return {
    get state() {
      return room.state;
    },
    get indicator() {
      const s = room.state;
      return s.live ? 'live' : s.connection === 'live' ? 'connecting' : s.connection;
    },
    get down() {
      return !room.state.live;
    },
    poll(ms: number) {
      if (room.state.refusal && BLOCKING.has(room.state.refusal)) return false;
      return ms;
    },
  };
}
