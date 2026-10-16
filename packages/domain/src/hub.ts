/**
 * The outlet LAN hub (LAN-01, offline-write-brief §10, tauri-offline-brief
 * §3.9): one wired Windows app per business, designated by a manager, that
 * relays the tills' outbox commands to the cloud and the cloud's order/KDS
 * events to the LAN, and keeps an outlet replica warm from the change feed.
 *
 * The hub itself is Rust (`apps/desktop/src-tauri/src/hub`); these constants
 * and shapes are what the API, the web app's hub transport and the Rust side
 * agree on. The browser never talks to the hub: only the apps' native code
 * does, with the hub's registered key pinned.
 */

/** The hub's HTTPS + WebSocket port (configurable on the hub later). */
export const HUB_PORT = 47800;

/** The mDNS service type the hub advertises (`mdns-sd`). */
export const HUB_MDNS_SERVICE = '_luna-hub._tcp.local.';

/** Every hub route lives under this prefix. */
export const HUB_API_PREFIX = '/hub/v1';

/**
 * Hub routes. Every request carries the TAURI-03 device headers
 * (`DEVICE_HEADERS.id/timestamp/signature`) over
 * `deviceSigningPayload({ deviceId, timestamp, method, path })`, with `path`
 * the hub path below (no query string); the hub verifies them with the
 * cached `GET …/devices/keys` and refuses unknown or revoked devices.
 */
export const HUB_ROUTES = {
  /** Unsigned: `{ hubDeviceId, businessId, version }`, for discovery. */
  hello: `${HUB_API_PREFIX}/hello`,
  /** `POST` a sync batch (`{ commands }`); answered with the cloud's answer. */
  commands: `${HUB_API_PREFIX}/commands`,
  /** `GET` the outlet replica: `{ cursor, hubSeq, rows }`. */
  state: `${HUB_API_PREFIX}/state`,
  /** `GET ?since=<hubSeq>`: replica rows changed after `since`. */
  changes: `${HUB_API_PREFIX}/changes`,
  /** WebSocket upgrade: cloud order/KDS events relayed to the LAN. */
  ws: `${HUB_API_PREFIX}/ws`,
  /**
   * LAN-02: `POST { day }` while the hub is authority: the next outlet-wide
   * call label (`H12`), or 409 `HUB_NOT_AUTHORITY` when the cloud is.
   */
  labels: `${HUB_API_PREFIX}/labels`,
} as const;

/** How the hub signs the WebSocket upgrade (it has no route of its own). */
export const HUB_WS_SIGNING = { method: 'GET', path: HUB_ROUTES.ws } as const;

/** Most commands the hub forwards in one request (the API's batch limit). */
export const HUB_MAX_BATCH = 50;

/** How often the hub refreshes `devices/keys` while online. */
export const HUB_KEYS_REFRESH_MS = 60_000;

/** How often the hub reports its status with the device heartbeat. */
export const HUB_STATUS_REPORT_MS = 60_000;

/**
 * A device in the outlet trust list (`GET /business/:id/devices/keys`):
 * shared devices only, with their registered public keys, so the hub can
 * check every LAN request and the tills can pin the hub's key.
 */
export interface HubTrustedDevice {
  id: string;
  name: string;
  mode: string | null;
  platform: string;
  /** base64 SPKI DER (as registered, TAURI-03). */
  publicKey: string;
  keyAlgorithm: 'ed25519' | 'p256';
  isHub: boolean;
  revoked: boolean;
}

/** What the hub reports with its heartbeat (no PII). */
export interface HubStatusReport {
  running: boolean;
  /** LAN clients connected to the WebSocket. */
  clients: number;
  /** When the replica last caught up with the change feed (ISO), if ever. */
  replicaAt: string | null;
  /** Whether the mDNS advertisement is up. */
  mdns: boolean;
  /** Commands relayed since the hub started. */
  relayed: number;
}

/**
 * Who decides new commands for the outlet (LAN-02, offline-write-brief §10.5):
 *
 * - `cloud`: the hub relays at once (LAN-01); tills read from the cloud.
 * - `hub`: the cloud has been unreachable from the hub for more than
 *   {@link HUB_TAKEOVER_MS}. The hub takes every till's commands into its
 *   durable outbox, applies them to its replica with the domain reducer in
 *   arrival order (that serialises the tills) and fans the result out.
 * - `draining`: the cloud is back and the hub is sending its outbox (in
 *   order, {@link HUB_MAX_BATCH} at a time, with `via`). New commands still
 *   queue behind it; authority returns to the cloud only once it is empty
 *   (the hub then says `cloud`, which is the "drained" signal).
 */
export type HubAuthority = 'cloud' | 'hub' | 'draining';

/** How long the cloud must be unreachable from the hub before it takes over. */
export const HUB_TAKEOVER_MS = 40_000;

/** Outlet-wide call labels the hub hands out while it is authority (`H12`). */
export const HUB_CALL_LABEL_PREFIX = 'H';

/**
 * The outbox code a till puts on a command the hub holds for it (still
 * `pending`: not on the cloud yet). While the hub is authority the till
 * doesn't send it again; once the hub hands authority back (or is lost and
 * the till reaches the cloud itself) it is sent like any other and comes
 * back `replayed` when the hub's drain got there first.
 */
export const HUB_HELD_CODE = 'HUB_HELD';

/**
 * After this long with the cloud reachable from the till while the hub still
 * says `draining`, the till stops waiting and sends its held commands itself
 * (the server dedupes by command id, so nothing applies twice).
 */
export const HUB_DRAIN_WAIT_MS = 120_000;

/**
 * The hub's answer to a batch while it is authority (HTTP 202): every
 * command is held in its durable outbox. No cloud receipt (the cloud hasn't
 * seen them); the till keeps its own copies until the cloud answers them.
 */
export interface HubHeldAnswer {
  hub: { authority: Exclude<HubAuthority, 'cloud'>; hubDeviceId: string; queued: number };
  results: Array<{ id: string; outcome: 'held' }>;
}

/** True for a well-formed {@link HubHeldAnswer} covering exactly `ids`. */
export function isHubHeldAnswer(v: unknown, ids: readonly string[]): v is HubHeldAnswer {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  const hub = o.hub as Record<string, unknown> | undefined;
  if (!hub || (hub.authority !== 'hub' && hub.authority !== 'draining')) return false;
  if (!Array.isArray(o.results) || o.results.length !== ids.length) return false;
  const want = new Set(ids.map((i) => i.toLowerCase()));
  for (const r of o.results as Array<Record<string, unknown>>) {
    if (!r || r.outcome !== 'held' || typeof r.id !== 'string') return false;
    if (!want.delete(r.id.toLowerCase())) return false;
  }
  return want.size === 0;
}

/** An event the hub relays to LAN clients over its WebSocket. */
export type HubEvent =
  /** A cloud Socket.IO event on `business:<id>` (already PII-free). */
  | { type: 'cloud'; event: string; data: unknown }
  /** Replica rows changed (`/hub/changes?since=` has them). */
  | { type: 'replica'; hubSeq: number }
  /** The hub's link to the cloud went up or down. */
  | { type: 'link'; cloud: 'up' | 'down' }
  /** LAN-02: who is authority now, and how many commands the hub still holds. */
  | { type: 'authority'; authority: HubAuthority; queued: number }
  /**
   * LAN-02: an order the hub changed while authority (its replica copy, the
   * server's order DTO shape, PII-free), as `order:created|updated`.
   */
  | { type: 'hub'; event: 'order:created' | 'order:updated'; data: unknown };

/** The cloud Socket.IO events the hub relays (order and KDS traffic). */
export const HUB_RELAYED_EVENTS = [
  'order:created',
  'order:updated',
  'item:status',
  'order:completed',
  'table:updated',
  'catalog:stock_state',
] as const;
