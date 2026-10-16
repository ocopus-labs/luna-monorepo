import {
  detectRuntime,
  readStoredGrant,
  trustedGrantKeys,
  type HubSender,
} from '@ocopus/client-core';
import { HUB_DRAIN_WAIT_MS, verifySyncReceipt } from '@ocopus/domain/browser';
import { publicEnv } from '$lib/env';
import { localAdapter } from '$lib/local/store';
import { IS_SPA } from '$lib/platform';
import { readShared } from '$lib/device/profile.svelte';
import { reachability } from '$lib/offline/reachability.svelte';
import type { HubAuthority, HubBridge, HubClientStatus, HubEvent, HubServeStatus } from './types';

/**
 * The outlet LAN hub in the Windows and Android apps (LAN-01/02, NAT-13,
 * offline-write-brief §10).
 *
 * On a shared device paired to the open business:
 * - **the hub PC** (designated by a manager in Settings › Devices) serves:
 *   it relays the tills' outbox to the cloud, relays the cloud's order/KDS
 *   events to the LAN and keeps the outlet replica warm (all in Rust); its
 *   own screens follow the hub it runs like any till (`source: local`);
 * - **every other till or kitchen screen** finds the hub (mDNS, the last
 *   address, a typed address), pins its registered key and follows its
 *   events; its outbox goes through the hub first (`createHubFirstTransport`).
 *
 * LAN-02 (§10.5): when the cloud has been unreachable from the hub for more
 * than 40 s the hub becomes **authority** for new commands. Tills then keep
 * sending to it (it holds them and fans them out), read open orders, tables
 * and the menu from its replica (`hubReplica`), take outlet call labels
 * (`H12`) from it, and say "Offline — kitchen connected". Once the hub has
 * drained its outbox it says `cloud` ("drained") and reads go back to the
 * cloud. If the hub can't be reached while offline the till runs on its own
 * ("Kitchen link lost"), and KOTs always print at the till.
 *
 * With no hub designated it does nothing: the app talks to the cloud as
 * before. The Windows app runs it over its Tauri commands, the Android app
 * (NAT-13) over `@ocopus/capacitor-hub` (the same `HubBridge`; Android is
 * only ever a client); the browser build never talks to the hub. Only on a
 * device paired as shared: the hub trusts only the outlet's shared devices
 * (`devices/keys`) and the server never takes a relay from a personal one,
 * so an OFF-04b personal device sends directly (and its background drain
 * never yields to a hub).
 */
/** Which app shell can follow a hub here (the browser never does). */
export function hubRuntime(): 'tauri' | 'capacitor-android' | null {
  const runtime = detectRuntime();
  return runtime === 'tauri' || runtime === 'capacitor-android' ? runtime : null;
}

/** The shell's hub bridge, loaded only in that shell (plugin chunks stay out of the web build). */
async function loadBridge(): Promise<HubBridge> {
  if (hubRuntime() === 'capacitor-android') {
    return (await import('$lib/native/capacitor-hub')).hubBridge();
  }
  return (await import('$lib/native/tauri')).hubBridge();
}

class HubLink implements HubSender {
  /** This till's link (`none` until started, or with no hub). */
  client = $state<HubClientStatus | null>(null);
  /** The hub server, when this PC is the hub. */
  serving = $state<HubServeStatus | null>(null);
  /** Why serving failed (not designated any more, port in use, …). */
  serveError = $state<string | null>(null);
  /** LAN-02: who the connected hub says decides new commands. */
  authority = $state<HubAuthority | null>(null);
  /** LAN-02: commands the hub holds for the cloud. */
  queued = $state(0);
  /** LAN-02: the hub has drained for long enough that this till stops waiting. */
  #drainWaitOver = $state(false);

  #bridge: HubBridge | null = null;
  #businessId: string | null = null;
  #unlisten: Array<() => void> = [];
  #listeners = new Set<(event: HubEvent) => void>();
  #changes = new Set<() => void>();
  #poll: ReturnType<typeof setInterval> | null = null;
  #drainTimer: ReturnType<typeof setTimeout> | null = null;

  /** The Windows or Android app, on a device paired as shared to this business. */
  supported(businessId: string): boolean {
    if (!IS_SPA || hubRuntime() === null) return false;
    return readShared()?.business.id === businessId;
  }

  /** Connected to the outlet hub right now. */
  get connected(): boolean {
    return this.client?.state === 'connected';
  }

  /** LAN-02: the hub is authority (or draining) and this device reaches it. */
  get hubAuthority(): boolean {
    return this.connected && (this.authority === 'hub' || this.authority === 'draining');
  }

  /** A hub is designated for this till (it may or may not be reachable). */
  get designated(): boolean {
    const s = this.client?.state;
    return s === 'searching' || s === 'connected';
  }

  /** A hub is designated but this device can't reach it. */
  get lost(): boolean {
    return this.client?.state === 'searching';
  }

  /**
   * LAN-02: commands the hub holds are not sent again while it is authority.
   * After {@link HUB_DRAIN_WAIT_MS} of the hub still draining while this till
   * reaches the cloud itself, the till sends them directly (the server
   * dedupes by command id).
   */
  get holdsHeld(): boolean {
    return this.hubAuthority && !(this.#drainWaitOver && reachability.online);
  }

  /** For the indicator (§12.2): the hub's part while this device is offline. */
  indicator(offline: boolean): 'authority' | 'lost' | null {
    if (!offline) return null;
    if (this.hubAuthority) return 'authority';
    if (this.lost) return 'lost';
    return null;
  }

  async start(businessId: string): Promise<void> {
    if (!this.supported(businessId)) return this.stop();
    if (this.#businessId === businessId && this.client) return;
    this.stop();
    this.#businessId = businessId;
    const bridge = await loadBridge();
    if (this.#businessId !== businessId) return;
    this.#bridge = bridge;
    this.#unlisten.push(
      await bridge.onEvent((event) => {
        if (event.type === 'authority') this.#setAuthority(event.authority, event.queued);
        for (const fn of this.#listeners) fn(event);
      }),
      await bridge.onStatus((status) => {
        if (this.#businessId !== businessId) return;
        this.client = status;
        // A lost link: whatever the hub said no longer holds.
        if (status.state !== 'connected') this.#setAuthority(null, 0);
        else this.#notify();
      }),
    );
    try {
      const status = await bridge.clientStart(businessId);
      if (this.#businessId !== businessId) return;
      this.client = status;
      if (status.state === 'self') await this.#serve(bridge, businessId);
    } catch {
      // No session, offline with nothing cached: the till works as before.
      this.client = { state: 'none', hubDeviceId: null, address: null, source: null };
    }
  }

  #setAuthority(next: HubAuthority | null, queued: number): void {
    const was = this.authority;
    this.authority = next;
    this.queued = queued;
    if (next === 'draining' && was !== 'draining') {
      this.#drainWaitOver = false;
      if (this.#drainTimer) clearTimeout(this.#drainTimer);
      this.#drainTimer = setTimeout(() => {
        this.#drainTimer = null;
        if (this.authority === 'draining') {
          this.#drainWaitOver = true;
          this.#notify();
        }
      }, HUB_DRAIN_WAIT_MS);
    } else if (next !== 'draining') {
      if (this.#drainTimer) clearTimeout(this.#drainTimer);
      this.#drainTimer = null;
      this.#drainWaitOver = false;
    }
    if (was !== next) this.#notify();
  }

  #notify(): void {
    for (const fn of this.#changes) fn();
  }

  async #serve(bridge: HubBridge, businessId: string): Promise<void> {
    try {
      this.serving = await bridge.serveStart(businessId);
      this.serveError = null;
    } catch (error) {
      const e = error as { code?: string };
      this.serveError = typeof e?.code === 'string' ? e.code : 'HUB_FAILED';
    }
    this.#poll = setInterval(() => {
      void bridge
        .serveStatus()
        .then((s) => {
          if (this.#businessId !== businessId) return;
          this.serving = s;
          // A manager moved the hub to another PC: stop serving, follow it.
          if (s && !s.designated) void this.refresh();
        })
        .catch(() => undefined);
    }, 15_000);
  }

  /** Re-read who the hub is (after a manager designates or clears one). */
  async refresh(): Promise<void> {
    const businessId = this.#businessId;
    if (!businessId) return;
    this.#businessId = null;
    this.client = null;
    await this.start(businessId);
  }

  stop(): void {
    for (const off of this.#unlisten) off();
    this.#unlisten = [];
    if (this.#poll) clearInterval(this.#poll);
    this.#poll = null;
    if (this.#drainTimer) clearTimeout(this.#drainTimer);
    this.#drainTimer = null;
    const bridge = this.#bridge;
    if (bridge) {
      void bridge.clientStop().catch(() => undefined);
      if (this.serving) void bridge.serveStop().catch(() => undefined);
    }
    this.#bridge = null;
    this.#businessId = null;
    this.client = null;
    this.serving = null;
    this.authority = null;
    this.queued = 0;
    this.#drainWaitOver = false;
    this.#notify();
  }

  /** The hub's events (`cloud` relays, `authority`, `hub` orders, `replica`). */
  onEvent(fn: (event: HubEvent) => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  /** LAN-02: called whenever the link or the authority changes. */
  onChange(fn: () => void): () => void {
    this.#changes.add(fn);
    return () => this.#changes.delete(fn);
  }

  /**
   * `HubSender`: the hub's send, only while connected for this business.
   * Not once this till stopped waiting for a drain and reaches the cloud
   * itself: then the batch goes direct.
   */
  sender(businessId: string): ((body: string) => Promise<{ status: number; body: string }>) | null {
    const bridge = this.#bridge;
    if (!bridge || this.#businessId !== businessId || !this.connected) return null;
    if (this.authority === 'draining' && this.#drainWaitOver && reachability.online) return null;
    return (body) => bridge.send(body);
  }

  /** LAN-02: the next outlet call label while the hub is authority, else null. */
  async label(businessId: string, day: string): Promise<string | null> {
    const bridge = this.#bridge;
    if (!bridge || this.#businessId !== businessId || !this.hubAuthority) return null;
    return bridge.label(day).catch(() => null);
  }

  /** LAN-02: the hub's replica (`since` null) or its changes after `since`. */
  async read(businessId: string, since: number | null): Promise<unknown> {
    const bridge = this.#bridge;
    if (!bridge || this.#businessId !== businessId || !this.connected) return null;
    const res = await bridge.read(since);
    if (res.status !== 200) return null;
    try {
      return JSON.parse(res.body) as unknown;
    } catch {
      return null;
    }
  }

  /**
   * `HubReceiptCheck`: the hub's answer counts only with the cloud's
   * signature over it (the grant keys this device trusts, this hub's id).
   * No stored grant = no keys = the batch goes direct.
   */
  checkReceipt = async (
    businessId: string,
    answer: unknown,
    commandIds: readonly string[],
  ): Promise<boolean> => {
    const via = this.client?.hubDeviceId;
    if (!via || this.#businessId !== businessId) return false;
    const store = await localAdapter();
    const stored = store ? await readStoredGrant(store, businessId) : null;
    if (!stored) return false;
    const keys = trustedGrantKeys(stored.keys, publicEnv().PUBLIC_OFFLINE_GRANT_KEYS);
    return verifySyncReceipt(answer, keys, { businessId, via, commandIds });
  };

  /** The hub PC's address a person typed (`192.168.1.20`), or none. */
  async setAddress(address: string | null): Promise<void> {
    const businessId = this.#businessId;
    if (!businessId || !this.#bridge) throw new Error('The hub isn’t available on this device.');
    await this.#bridge.setAddress(businessId, address);
  }
}

export const hubLink = new HubLink();
