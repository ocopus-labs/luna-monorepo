import type { HubAuthority, HubEvent } from '@ocopus/domain/browser';

export type { HubAuthority, HubEvent };

/** The hub server on this PC (`hub_serve_status`, Rust `HubStatus`). */
export interface HubServeStatus {
  /** LAN-02: who decides new commands (`cloud`, `hub`, `draining`). */
  authority: HubAuthority;
  /** LAN-02: commands the hub holds for the cloud. */
  queued: number;
  /** LAN-02: when the authority last changed (Unix ms). */
  authoritySince: number;
  /** LAN-02: since when the cloud hasn't answered the hub (Unix ms). */
  cloudDownSince: number | null;
  running: boolean;
  /** Still the designated hub per the last `devices/keys`. */
  designated: boolean;
  clients: number;
  relayed: number;
  /** Its own link to the cloud's live events. */
  cloud: boolean;
  mdns: boolean;
  hubSeq: number;
  /** Unix ms the replica last caught up. */
  replicaAt: number | null;
  addresses: string[];
  /** RX-18: the menu revision the hub prices with (absent on an older hub). */
  menuRevision?: number | null;
  /** RX-18: menu refreshes answered by a delta (incl. nothing changed). */
  menuDeltas?: number;
  /** RX-18: refreshes that refetched the whole menu (gap, full, projection, error). */
  menuResyncs?: number;
  /** RX-18: `delta`, `unchanged`, `full` or `resync:<reason>`. */
  menuLastSync?: string | null;
  menuAt?: number | null;
}

/** This till's or KDS's link to the hub (`hub_client_status`). */
export interface HubClientStatus {
  state: 'none' | 'self' | 'searching' | 'connected';
  hubDeviceId: string | null;
  address: string | null;
  /** `local`: the hub PC's own screens following the hub it runs (LAN-02). */
  source: 'mdns' | 'last' | 'typed' | 'local' | null;
}

/** The Tauri commands behind the hub (`$lib/native/tauri` `hubBridge`). */
export interface HubBridge {
  serveStart(businessId: string): Promise<HubServeStatus>;
  serveStop(): Promise<void>;
  serveStatus(): Promise<HubServeStatus | null>;
  clientStart(businessId: string): Promise<HubClientStatus>;
  clientStop(): Promise<void>;
  clientStatus(): Promise<HubClientStatus>;
  send(body: string): Promise<{ status: number; body: string }>;
  setAddress(businessId: string, address: string | null): Promise<void>;
  /** LAN-02: the next outlet call label (`H12`) while the hub is authority. */
  label(day: string): Promise<string | null>;
  /** LAN-02: the replica (`since` null) or its changes after `since` (JSON text). */
  read(since: number | null): Promise<{ status: number; body: string }>;
  onEvent(handler: (event: HubEvent) => void): Promise<() => void>;
  onStatus(handler: (status: HubClientStatus) => void): Promise<() => void>;
}
