import type { EventHandlers, RoomRef, RoomState, SocketManager } from '../realtime/socket-manager';

/**
 * Hold a realtime room for the lifetime of the calling component (FND-FR-57).
 * Must run during component init. The room is acquired in an effect and
 * released on teardown, so navigating away drops this page's handlers while
 * the shared socket stays up for everyone else. `state` is reactive: bind the
 * "Live" indicator and the fallback poll to it (FND-FR-59, -60).
 *
 * Handlers are read through the getter on every event, so they always see the
 * component's latest state without re-acquiring the room.
 */
export function useRoom(
  manager: () => SocketManager | null,
  room: () => RoomRef | null,
  handlers: () => EventHandlers,
): { readonly state: RoomState } {
  let state = $state<RoomState>({
    live: false,
    connection: 'idle',
    refusal: null,
    connectError: null,
  });

  $effect(() => {
    const m = manager();
    const r = room();
    if (!m || !r) {
      state = { live: false, connection: 'idle', refusal: null, connectError: null };
      return;
    }
    const names = Object.keys(handlers());
    const proxied: Record<string, (payload: unknown) => void> = {};
    for (const name of names) proxied[name] = (payload) => handlers()[name]?.(payload);
    const sub = m.acquire(r, proxied);
    const stop = sub.watch((s) => {
      state = s;
    });
    return () => {
      stop();
      sub.release();
    };
  });

  return {
    get state() {
      return state;
    },
  };
}

/** A ticking `now` (ms) shared by everything that shows elapsed time; one interval per call site. */
export function useNow(intervalMs = 1000): { readonly current: number } {
  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => {
      now = Date.now();
    }, intervalMs);
    return () => clearInterval(id);
  });
  return {
    get current() {
      return now;
    },
  };
}
