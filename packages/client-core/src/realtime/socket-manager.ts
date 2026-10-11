/**
 * The shared socket manager (PRD 00 §9, FND-FR-57..61; PRD 04 ORD-FR-17, -18,
 * -59). One connection per namespace, opened lazily. Pages `acquire` a room
 * with their handlers and get a `release`; rooms are reference-counted, so
 * leaving the KDS never disconnects the socket the shell still uses. The
 * manager rejoins every wanted room on each (re)connect, maps join
 * acknowledgements to states, and only disconnects after the last room has
 * been released for `idleMs`, or on `dispose()` (logout / identity switch).
 *
 * Framework-free: the socket is injected (`SocketLike`), so the ref-counting
 * is unit-tested without a server. `ioSocketFactory` builds the real one.
 */

export type ConnectionState =
  'idle' | 'connecting' | 'live' | 'reconnecting' | 'offline' | 'refused';

/** Join ack codes (00 §9.1) that refuse a room. */
export type RefusalCode =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'BUSINESS_SUSPENDED'
  | 'BUSINESS_DELETED'
  | 'NOT_FOUND'
  | 'INVALID_BUSINESS_ID'
  | 'INVALID_SLUG'
  /** More than 10 `join:display` attempts a minute from this socket (BE-PUB-04). */
  | 'RATE_LIMITED'
  /** Refused at the handshake during platform maintenance (D17). */
  | 'MAINTENANCE'
  | (string & {});

export type RoomRef =
  | { readonly kind: 'business'; readonly id: string }
  | {
      readonly kind: 'display';
      readonly slug: string;
      /**
       * `public`: a public screen, judged by the server as a passer-by
       * whatever cookie the browser holds (BE-PUB-01). The staff hall board
       * leaves it out and is served as a member.
       */
      readonly audience?: 'public';
    };

export interface RoomState {
  /** The connection is up AND this room's join was acknowledged. */
  readonly live: boolean;
  readonly connection: ConnectionState;
  /** Set when the server refused the join; the page renders the matching state. */
  readonly refusal: RefusalCode | null;
  /**
   * Why the last connection attempt failed, when the server said
   * (`MAINTENANCE` from the handshake middleware, D17); null otherwise.
   */
  readonly connectError: string | null;
}

/** The slice of a socket.io client the manager uses. */
export interface SocketLike {
  readonly connected: boolean;
  on(event: string, fn: (...args: unknown[]) => void): unknown;
  off(event: string, fn: (...args: unknown[]) => void): unknown;
  emit(event: string, ...args: unknown[]): unknown;
  connect(): unknown;
  disconnect(): unknown;
}

export type EventHandlers = Readonly<Record<string, (payload: unknown) => void>>;

export interface RoomSubscription {
  /** Stop handling events and drop one reference to the room. Idempotent. */
  release(): void;
  readonly state: RoomState;
  /** Called with the current state now and on every change; returns an unsubscribe. */
  watch(fn: (state: RoomState) => void): () => void;
}

export interface SocketManager {
  acquire(room: RoomRef, handlers: EventHandlers): RoomSubscription;
  readonly connection: ConnectionState;
  /** Rooms currently held, with their reference counts (tests and diagnostics). */
  rooms(): ReadonlyMap<string, number>;
  /** Number of event listeners the manager has registered on the socket. */
  listenerCount(): number;
  /** Logout / identity switch: drop every room and close the socket. */
  dispose(): void;
  /**
   * Try to connect again now. socket.io doesn't retry by itself after a
   * handshake refusal (maintenance), so a page that knows it is over calls
   * this. A no-op while connected.
   */
  reconnect(): void;
}

export interface SocketManagerOptions {
  create: () => SocketLike;
  /** Disconnect this long after the last room is released (FND-FR-57: 30 s). */
  idleMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

const roomKey = (room: RoomRef) =>
  room.kind === 'business' ? `business:${room.id}` : `display:${room.slug}`;
const displayArg = (room: { slug: string; audience?: 'public' }) =>
  room.audience === 'public' ? { slug: room.slug, audience: 'public' } : room.slug;
const joinEvent = (room: RoomRef): [string, unknown] =>
  room.kind === 'business' ? ['join:business', room.id] : ['join:display', displayArg(room)];
const leaveEvent = (room: RoomRef): [string, unknown] =>
  room.kind === 'business' ? ['leave:business', room.id] : ['leave:display', displayArg(room)];

/** Read a refusal code out of whatever the server acked (`{event:'error', data:{code}}` or `{code}`). */
export function ackRefusal(ack: unknown): RefusalCode | null {
  if (!ack || typeof ack !== 'object') return null;
  const a = ack as { event?: unknown; data?: unknown; code?: unknown; error?: unknown };
  if (a.event === 'error' && a.data && typeof a.data === 'object') {
    const code = (a.data as { code?: unknown }).code;
    return typeof code === 'string' ? code : 'FORBIDDEN';
  }
  if (typeof a.code === 'string' && a.event !== 'joined' && a.event !== 'joined:display')
    return a.code;
  if (
    a.error &&
    typeof a.error === 'object' &&
    typeof (a.error as { code?: unknown }).code === 'string'
  ) {
    return (a.error as { code: string }).code;
  }
  return null;
}

interface RoomEntry {
  readonly ref: RoomRef;
  count: number;
  joined: boolean;
  refusal: RefusalCode | null;
  readonly subs: Set<{ handlers: EventHandlers; watchers: Set<(s: RoomState) => void> }>;
}

export function createSocketManager(options: SocketManagerOptions): SocketManager {
  const idleMs = options.idleMs ?? 30_000;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer =
    options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const rooms = new Map<string, RoomEntry>();
  /** event name → the one dispatcher registered on the socket for it, and how many rooms use it. */
  const dispatchers = new Map<string, { fn: (...args: unknown[]) => void; uses: number }>();
  let socket: SocketLike | null = null;
  let connection: ConnectionState = 'idle';
  let everConnected = false;
  let connectError: string | null = null;
  let idleTimer: unknown = null;
  const lifecycle: [string, (...args: unknown[]) => void][] = [];

  const stateOf = (entry: RoomEntry): RoomState => ({
    live: connection === 'live' && entry.joined && entry.refusal === null,
    connection: entry.refusal ? 'refused' : connection,
    refusal: entry.refusal,
    connectError,
  });
  const notify = (entry: RoomEntry) => {
    const st = stateOf(entry);
    for (const sub of entry.subs) for (const w of sub.watchers) w(st);
  };
  const notifyAll = () => rooms.forEach(notify);

  function join(entry: RoomEntry) {
    if (!socket?.connected) return;
    const [event, arg] = joinEvent(entry.ref);
    socket.emit(event, arg, (ack: unknown) => {
      if (!rooms.has(roomKey(entry.ref))) return;
      const refusal = ackRefusal(ack);
      entry.refusal = refusal;
      entry.joined = refusal === null;
      notify(entry);
    });
  }

  function ensureSocket(): SocketLike {
    if (socket) return socket;
    const s = options.create();
    socket = s;
    connection = 'connecting';
    const on = (event: string, fn: (...args: unknown[]) => void) => {
      s.on(event, fn);
      lifecycle.push([event, fn]);
    };
    on('connect', () => {
      everConnected = true;
      connectError = null;
      connection = 'live';
      for (const entry of rooms.values()) {
        entry.joined = false;
        entry.refusal = null;
        join(entry);
      }
      notifyAll();
    });
    on('disconnect', () => {
      connection = everConnected ? 'reconnecting' : 'offline';
      for (const entry of rooms.values()) entry.joined = false;
      notifyAll();
    });
    on('connect_error', (err) => {
      connection = everConnected ? 'reconnecting' : 'offline';
      const message = (err as { message?: unknown } | undefined)?.message;
      connectError = message === 'MAINTENANCE' ? 'MAINTENANCE' : null;
      notifyAll();
    });
    // NestJS answers a join with an event (`joined`, `joined:display`, or
    // `error {code}`) rather than the ack callback when the handler returns
    // `{ event, data }`; accept both.
    const confirm = (key: string) => {
      const entry = rooms.get(key);
      if (!entry) return;
      entry.joined = true;
      entry.refusal = null;
      notify(entry);
    };
    on('joined', (data) => {
      const id = (data as { businessId?: unknown } | undefined)?.businessId;
      if (typeof id === 'string') confirm(`business:${id}`);
    });
    on('joined:display', (data) => {
      const slug = (data as { slug?: unknown } | undefined)?.slug;
      if (typeof slug === 'string') confirm(`display:${slug}`);
    });
    on('error', (data) => {
      const code = ackRefusal({ event: 'error', data });
      if (!code) return;
      // The refusal belongs to a join still waiting for its answer.
      for (const entry of rooms.values()) {
        if (!entry.joined && entry.refusal === null) {
          entry.refusal = code;
          notify(entry);
        }
      }
    });
    s.connect();
    return s;
  }

  function addHandlers(handlers: EventHandlers) {
    const s = ensureSocket();
    for (const event of Object.keys(handlers)) {
      const existing = dispatchers.get(event);
      if (existing) {
        existing.uses += 1;
        continue;
      }
      const fn = (payload: unknown) => {
        for (const entry of rooms.values()) {
          if (!entry.joined) continue;
          for (const sub of entry.subs) sub.handlers[event]?.(payload);
        }
      };
      dispatchers.set(event, { fn, uses: 1 });
      s.on(event, fn as (...args: unknown[]) => void);
    }
  }

  function removeHandlers(handlers: EventHandlers) {
    for (const event of Object.keys(handlers)) {
      const d = dispatchers.get(event);
      if (!d) continue;
      d.uses -= 1;
      if (d.uses <= 0) {
        socket?.off(event, d.fn as (...args: unknown[]) => void);
        dispatchers.delete(event);
      }
    }
  }

  function closeSocket() {
    if (!socket) return;
    for (const [event, fn] of lifecycle) socket.off(event, fn);
    lifecycle.length = 0;
    for (const [event, d] of dispatchers) socket.off(event, d.fn as (...args: unknown[]) => void);
    dispatchers.clear();
    socket.disconnect();
    socket = null;
    connection = 'idle';
    everConnected = false;
    connectError = null;
  }

  function scheduleIdle() {
    if (rooms.size > 0 || idleTimer !== null) return;
    idleTimer = setTimer(() => {
      idleTimer = null;
      if (rooms.size === 0) closeSocket();
    }, idleMs);
  }

  return {
    acquire(room, handlers) {
      if (idleTimer !== null) {
        clearTimer(idleTimer);
        idleTimer = null;
      }
      const key = roomKey(room);
      let entry = rooms.get(key);
      const isNew = !entry;
      if (!entry) {
        entry = { ref: room, count: 0, joined: false, refusal: null, subs: new Set() };
        rooms.set(key, entry);
      }
      entry.count += 1;
      const sub = { handlers, watchers: new Set<(s: RoomState) => void>() };
      entry.subs.add(sub);
      addHandlers(handlers);
      if (isNew) join(entry);
      let released = false;
      const held = entry;
      return {
        release() {
          if (released) return;
          released = true;
          held.subs.delete(sub);
          sub.watchers.clear();
          removeHandlers(handlers);
          held.count -= 1;
          if (held.count <= 0) {
            rooms.delete(key);
            if (socket?.connected && held.joined) {
              const [event, arg] = leaveEvent(held.ref);
              socket.emit(event, arg);
            }
            scheduleIdle();
          }
        },
        get state() {
          return stateOf(held);
        },
        watch(fn) {
          sub.watchers.add(fn);
          fn(stateOf(held));
          return () => sub.watchers.delete(fn);
        },
      };
    },
    get connection() {
      return connection;
    },
    rooms: () => new Map([...rooms].map(([k, e]) => [k, e.count])),
    listenerCount: () => lifecycle.length + dispatchers.size,
    reconnect() {
      if (socket && !socket.connected) socket.connect();
    },
    dispose() {
      if (idleTimer !== null) {
        clearTimer(idleTimer);
        idleTimer = null;
      }
      rooms.clear();
      closeSocket();
    },
  };
}
