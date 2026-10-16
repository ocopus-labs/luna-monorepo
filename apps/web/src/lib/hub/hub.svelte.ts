import {
  detectRuntime,
  readStoredGrant,
  trustedGrantKeys,
  type HubSender,
} from '@ocopus/client-core';
import { verifySyncReceipt } from '@ocopus/domain/browser';
import { publicEnv } from '$lib/env';
import { localAdapter } from '$lib/local/store';
import { IS_SPA } from '$lib/platform';
import { readShared } from '$lib/device/profile.svelte';
import type { HubBridge, HubClientStatus, HubEvent, HubServeStatus } from './types';

/**
 * The outlet LAN hub in the Windows app (LAN-01, offline-write-brief §10).
 *
 * On a shared device paired to the open business:
 * - **the hub PC** (designated by a manager in Settings › Devices) serves:
 *   it relays the tills' outbox to the cloud, relays the cloud's order/KDS
 *   events to the LAN and keeps the outlet replica warm (all in Rust);
 * - **every other till or kitchen screen** finds the hub (mDNS, the last
 *   address, a typed address), pins its registered key and follows its
 *   events; its outbox goes through the hub first (`createHubFirstTransport`).
 *
 * With no hub designated it does nothing: the app talks to the cloud as
 * before. Only the Windows app runs it (NAT-13 brings Android); the browser
 * build never talks to the hub.
 */
class HubLink implements HubSender {
  /** This till's link (`none` until started, or with no hub). */
  client = $state<HubClientStatus | null>(null);
  /** The hub server, when this PC is the hub. */
  serving = $state<HubServeStatus | null>(null);
  /** Why serving failed (not designated any more, port in use, …). */
  serveError = $state<string | null>(null);

  #bridge: HubBridge | null = null;
  #businessId: string | null = null;
  #unlisten: Array<() => void> = [];
  #listeners = new Set<(event: HubEvent) => void>();
  #poll: ReturnType<typeof setInterval> | null = null;

  /** Only the Windows app, on a device paired as shared to this business. */
  supported(businessId: string): boolean {
    if (!IS_SPA || detectRuntime() !== 'tauri') return false;
    return readShared()?.business.id === businessId;
  }

  async start(businessId: string): Promise<void> {
    if (!this.supported(businessId)) return this.stop();
    if (this.#businessId === businessId && this.client) return;
    this.stop();
    this.#businessId = businessId;
    const { hubBridge } = await import('$lib/native/tauri');
    const bridge = hubBridge();
    this.#bridge = bridge;
    this.#unlisten.push(
      await bridge.onEvent((event) => {
        for (const fn of this.#listeners) fn(event);
      }),
      await bridge.onStatus((status) => {
        if (this.#businessId === businessId) this.client = status;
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
    const bridge = this.#bridge;
    if (bridge) {
      void bridge.clientStop().catch(() => undefined);
      if (this.serving) void bridge.serveStop().catch(() => undefined);
    }
    this.#bridge = null;
    this.#businessId = null;
    this.client = null;
    this.serving = null;
  }

  /** The cloud events the hub relays (`order:*`, `item:status`, …). */
  onEvent(fn: (event: HubEvent) => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  /** `HubSender`: the hub's send, only while connected for this business. */
  sender(businessId: string): ((body: string) => Promise<{ status: number; body: string }>) | null {
    const bridge = this.#bridge;
    if (!bridge || this.#businessId !== businessId || this.client?.state !== 'connected') {
      return null;
    }
    return (body) => bridge.send(body);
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
