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

/** An event the hub relays to LAN clients over its WebSocket. */
export type HubEvent =
  /** A cloud Socket.IO event on `business:<id>` (already PII-free). */
  | { type: 'cloud'; event: string; data: unknown }
  /** Replica rows changed (`/hub/changes?since=` has them). */
  | { type: 'replica'; hubSeq: number }
  /** The hub's link to the cloud went up or down. */
  | { type: 'link'; cloud: 'up' | 'down' };

/** The cloud Socket.IO events the hub relays (order and KDS traffic). */
export const HUB_RELAYED_EVENTS = [
  'order:created',
  'order:updated',
  'item:status',
  'order:completed',
  'table:updated',
  'catalog:stock_state',
] as const;
