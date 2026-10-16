import type { HubEvent } from '@ocopus/domain/browser';

export type { HubEvent };

/** The hub server on this PC (`hub_serve_status`, Rust `HubStatus`). */
export interface HubServeStatus {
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
}

/** This till's or KDS's link to the hub (`hub_client_status`). */
export interface HubClientStatus {
  state: 'none' | 'self' | 'searching' | 'connected';
  hubDeviceId: string | null;
  address: string | null;
  source: 'mdns' | 'last' | 'typed' | null;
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
  onEvent(handler: (event: HubEvent) => void): Promise<() => void>;
  onStatus(handler: (status: HubClientStatus) => void): Promise<() => void>;
}
