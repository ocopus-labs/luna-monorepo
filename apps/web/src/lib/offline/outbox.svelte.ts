import type { QueryClient } from '@tanstack/svelte-query';
import { m } from '@ocopus/i18n/messages';
import {
  OutboxCaptureError,
  STORAGE_KEYS,
  addOfflineApprovedDiscount,
  addOfflineTaking,
  offlineApprovedDiscountsFor,
  analyticsKeys,
  financeKeys,
  offlineTakingsFor,
  type OfflineTakings,
  browserStorage,
  readStored,
  removeStored,
  writeStored,
  createOutboxRuntime,
  createStaffClient,
  createHubFirstTransport,
  createSyncTransport,
  fetchOfflinePricingKit,
  fetchPosMenuRaw,
  inventoryKeys,
  offlineReducerContext,
  ordersKeys,
  posKeys,
  readStoredPricingKit,
  storePricingKit,
  tablesKeys,
  type CaptureInput,
  type CaptureLine,
  type CaptureResult,
  type LocalOrderView,
  type OutboxReviewRow,
  type OutboxRuntime,
  type OutboxStatusSnapshot,
} from '@ocopus/client-core';
import { hubLink } from '$lib/hub/hub.svelte';
import { countBucket, EINVOICE_OFFLINE_POLICY } from '@ocopus/domain/browser';
import { track } from '$lib/analytics/gate';
import {
  OFFLINE_COMMAND_VERSION,
  OFFLINE_ONLINE_GRANT,
  applyCommand,
  offlineGrantStaffEntry,
  type LocalOrder,
  type OfflineCommand,
  type OfflineGrantClaims,
  type ReducerContext,
} from '@ocopus/domain/browser';
import { appLock } from '$lib/device/app-lock.svelte';
import { reportOutboxPending } from '$lib/device/pairing';
import { readShared } from '$lib/device/profile.svelte';
import { publicEnv } from '$lib/env';
import { localAdapter } from '$lib/local/store';
import { persisted } from '$lib/local/persisted';
import { IS_SPA } from '$lib/platform';
import { apiFetch, deviceKeyStore } from '$lib/session/transport';
import { offlineDevice } from './device.svelte';
import { pinBridgeRuntime } from './pin-bridge';
import { reachability } from './reachability.svelte';
import { offlineWrite } from './write-gate.svelte';

/**
 * The till's offline outbox in the app (OFF-04, offline-write-brief §3,
 * §12): one `createOutboxRuntime` per shared device and business (exactly
 * one replayer, §3.5 rule 5), its status for the indicator and the sync
 * sheet, and the capture calls the POS and the KDS use when the server
 * can't be reached.
 *
 * Only the native shells on a device paired as shared to this business get
 * one (W11: the browser and the PWA never write offline). The SPA built for
 * the Playwright suite (`VITE_E2E_PIN_BRIDGE=1`) uses a test double of the
 * native store, like the PIN bridge.
 *
 * Online the till keeps its direct calls (server quotes, customers,
 * coupons, card and UPI); a sale goes through the outbox when the server
 * can't be reached, and so does anything later on an order that still has
 * unsent commands, so the server sees its commands in order.
 *
 * Android (NAT-12, offline-write-brief §11): the replayer here sends while
 * the app is open; a WorkManager job in `@ocopus/capacitor-store` sends
 * whatever is left after the app is backgrounded or killed. Both take the
 * plugin's drain lock around every batch. When the app comes back, the
 * orders the background drain touched get their local projection rebuilt.
 */

/** Kinds still allowed once the grant expired (§6.4, default 10). */
/** No second pricing-kit request within this window (perf-plan §2.1.8). */
const PRICING_MIN_GAP_MS = 60_000;

const AFTER_EXPIRY = new Set(['order.kot', 'kds.itemStatus', 'order.status', 'audit.event']);

export class OfflineBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OfflineBlockedError';
  }
}

/** The capture payload without the actor and grant (the outbox fills those in). */
export type OfflineCapture = Omit<CaptureInput, 'actorUserId' | 'grantId'>;

interface Authority {
  readonly actorUserId: string;
  readonly grantId: string;
}

function businessDay(tz: string | undefined, now = Date.now()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now);
  } catch {
    return new Date(now).toISOString().slice(0, 10);
  }
}

class OfflineOutbox {
  runtime = $state.raw<OutboxRuntime | null>(null);
  status = $state.raw<OutboxStatusSnapshot | null>(null);
  /** Bumped on every capture and sync answer: local views re-read. */
  version = $state(0);
  /**
   * OFF-06: money this till took offline under the grant in force, per
   * tender. For the cap check before capture and the MANAGER-only line in
   * the sync sheet; never shown to staff.
   */
  takings = $state.raw<OfflineTakings | null>(null);
  #reportedPending: number | null = null;
  #reportTimer: ReturnType<typeof setTimeout> | null = null;
  #businessId: string | null = null;
  #role: string | null = null;
  #sessionUserId: string | null = null;
  #queryClient: QueryClient | null = null;
  #unsub: (() => void) | null = null;
  #starting: Promise<void> | null = null;
  #invalidate: ReturnType<typeof setTimeout> | null = null;
  #android: typeof import('$lib/native/capacitor-store') | null = null;
  #onVisible: (() => void) | null = null;
  #offHub: (() => void) | null = null;
  #synced = 0;
  #syncedTimer: ReturnType<typeof setTimeout> | null = null;

  /** Product analytics: one `outbox_synced` per burst, with the count bucketed. */
  #countSynced(): void {
    this.#synced++;
    if (this.#syncedTimer) return;
    this.#syncedTimer = setTimeout(() => {
      track('outbox_synced', { count: countBucket(this.#synced) });
      this.#synced = 0;
      this.#syncedTimer = null;
    }, 2_000);
  }

  get businessId(): string | null {
    return this.#businessId;
  }

  /**
   * This shell can keep an outbox: the apps, on a shared device paired here,
   * or (OFF-04b) the signed-in owner's or manager's own device.
   */
  supported(businessId: string, role: string | null = this.#role): boolean {
    if (!IS_SPA || pinBridgeRuntime() === null) return false;
    return offlineDevice.for(businessId, role) !== null;
  }

  /** The server can't be reached right now. */
  get offline(): boolean {
    return !reachability.online;
  }

  /** May this person sell offline right now (`canWriteOffline`, §6.8)? */
  get canSell(): boolean {
    return !!this.runtime && offlineWrite.gate?.ok === true;
  }

  /** The grant expired (or the clock went back): no new sales; reprints and KDS still work. */
  get afterExpiry(): boolean {
    const g = offlineWrite.gate;
    return !!this.runtime && !!g && !g.ok && g.reason === 'grant-expired' && !!g.claims;
  }

  get claims(): OfflineGrantClaims | null {
    return offlineWrite.gate?.claims ?? null;
  }

  async start(
    businessId: string,
    sessionUserId: string,
    queryClient: QueryClient,
    role: string | null = null,
  ): Promise<void> {
    this.#sessionUserId = sessionUserId;
    this.#queryClient = queryClient;
    const roleChanged = this.#role !== role;
    this.#role = role;
    if (this.#businessId === businessId && (this.runtime || this.#starting) && !roleChanged)
      return this.#starting ?? undefined;
    this.stop();
    await offlineDevice.load();
    const capture = this.supported(businessId, role) ? offlineDevice.for(businessId, role) : null;
    // OFF-04b: a personal device that may no longer capture here (the person
    // was demoted) still sends what it took: a drain-only outbox.
    const drain =
      !capture && this.#personalDrainId() && (readUnsent()[businessId] ?? 0) > 0
        ? { deviceId: this.#personalDrainId()!, kind: 'personal' as const }
        : null;
    // And other businesses' unsent sales on this phone keep sending.
    void this.#drainOthers(businessId);
    const device = capture ?? drain;
    if (!device) return;
    this.#businessId = businessId;
    this.drainOnly = !capture;
    this.#starting = this.#build(businessId, device).finally(() => (this.#starting = null));
    return this.#starting;
  }

  /**
   * True when the outbox only sends what is already on the device: no new
   * captures (the person may no longer sell offline here).
   */
  drainOnly = $state(false);

  /** May screens capture into the outbox (not drain-only)? */
  get capturing(): boolean {
    return !!this.runtime && !this.drainOnly;
  }

  /** This install's personal device id, in the app builds (never a shared till). */
  #personalDrainId(): string | null {
    if (!IS_SPA || pinBridgeRuntime() === null || readShared()) return null;
    return offlineDevice.personalId;
  }

  #drainers = new Map<string, { runtime: OutboxRuntime; unsub: () => void }>();

  /**
   * Personal devices (OFF-04b): every other business with unsent commands
   * here gets a drain-only outbox, so its sales send while another business
   * is open. Each goes when it has nothing left.
   */
  async #drainOthers(openBusinessId: string): Promise<void> {
    const deviceId = this.#personalDrainId();
    if (!deviceId) return;
    for (const [bid, count] of Object.entries(readUnsent())) {
      if (bid === openBusinessId || count <= 0 || this.#drainers.has(bid)) continue;
      const runtime = await this.#makeRuntime(bid, deviceId, { drain: true }).catch(() => null);
      if (!runtime) continue;
      if (this.#businessId === bid || this.#drainers.has(bid)) {
        runtime.dispose();
        continue;
      }
      // The store starts at zero before it has counted anything: skip it.
      const initial = runtime.status.get();
      const unsub = runtime.status.subscribe((s) => {
        if (s === initial) return;
        const left = s.pending + s.needsReview + s.failed;
        writeUnsent(bid, left);
        if (left === 0 && s.pending === 0) {
          const d = this.#drainers.get(bid);
          this.#drainers.delete(bid);
          queueMicrotask(() => {
            d?.unsub();
            d?.runtime.dispose();
          });
        }
      });
      this.#drainers.set(bid, { runtime, unsub });
      runtime.replayer.setOnline(reachability.online);
      void runtime.replayer.kick();
    }
  }

  async #makeRuntime(
    businessId: string,
    deviceId: string,
    opts: { drain: boolean },
  ): Promise<OutboxRuntime | null> {
    const keys = deviceKeyStore();
    if (!keys) return null;
    const [bridge, deviceKey, android] = await Promise.all([
      outboxBridge(),
      keys.load().catch(() => null),
      pinBridgeRuntime() === 'capacitor-android'
        ? import('$lib/native/capacitor-store').catch(() => null)
        : Promise.resolve(null),
    ]);
    if (!bridge || !deviceKey) return null;
    await bridge.open();
    const client = createStaffClient({ baseUrl: publicEnv().PUBLIC_API_BASE, fetch: apiFetch() });
    return createOutboxRuntime({
      bridge,
      businessId,
      deviceId,
      deviceKey,
      transport: createSyncTransport(client),
      context: () =>
        opts.drain
          ? Promise.reject(
              new OutboxCaptureError(
                'OUTBOX_ITEM_NOT_ON_MENU',
                'This device only sends what it already took here.',
              ),
            )
          : this.#context(businessId),
      clock: {
        now: () => {
          const c = appLock.clock;
          return c ? Math.max(Date.now(), c.highWater) + c.skewMs : Date.now();
        },
        status: () => {
          const c = appLock.clock;
          return {
            skewMs: c?.skewMs ?? 0,
            highWater: new Date(c?.highWater ?? Date.now()).toISOString(),
          };
        },
      },
      refs: () => null,
      capsFor: () => null,
      replayer: {
        ...(android && { lock: android.drainLock() }),
      },
    });
  }

  async #build(businessId: string, device: { deviceId: string }): Promise<void> {
    const keys = deviceKeyStore();
    if (!keys) return;
    const shared = device;
    const [bridge, deviceKey, android] = await Promise.all([
      outboxBridge(),
      keys.load().catch(() => null),
      pinBridgeRuntime() === 'capacitor-android'
        ? import('$lib/native/capacitor-store').catch(() => null)
        : Promise.resolve(null),
    ]);
    if (!bridge || !deviceKey || this.#businessId !== businessId) return;
    await bridge.open();
    // A client without the sign-in redirect: a 401 pauses the replayer.
    const client = createStaffClient({ baseUrl: publicEnv().PUBLIC_API_BASE, fetch: apiFetch() });
    const runtime = createOutboxRuntime({
      bridge,
      businessId,
      deviceId: shared.deviceId,
      deviceKey,
      // LAN-01: through the outlet hub when this till has one, else direct.
      transport: createHubFirstTransport(
        hubLink,
        createSyncTransport(client),
        hubLink.checkReceipt,
      ),
      context: () => this.#context(businessId),
      clock: {
        now: () => {
          const c = appLock.clock;
          return c ? Math.max(Date.now(), c.highWater) + c.skewMs : Date.now();
        },
        status: () => {
          const c = appLock.clock;
          return {
            skewMs: c?.skewMs ?? 0,
            highWater: new Date(c?.highWater ?? Date.now()).toISOString(),
          };
        },
      },
      refs: () => {
        const claims = this.claims;
        return claims ? { deviceCode: claims.deviceCode, day: businessDay(claims.tz) } : null;
      },
      capsFor: (actorUserId) => {
        const claims = this.claims;
        const staff = claims ? offlineGrantStaffEntry(claims, actorUserId) : null;
        return staff ? { orders: staff.caps.orders, tenders: staff.caps.tenders } : null;
      },
      // LAN-02: while the outlet hub is authority, its outlet-wide label (`H12`).
      hubCallLabel: (day) => hubLink.label(businessId, day),
      replayer: {
        onSynced: () => {
          this.#changed(true);
          this.#countSynced();
        },
        onRejected: () => this.#changed(false),
        // One sender at a time with the Android background drain (§3.5 rule 5).
        ...(android && { lock: android.drainLock() }),
        // LAN-02: what the hub holds isn't sent again while it is authority.
        holdHeld: () => hubLink.holdsHeld,
      },
    });
    if (this.#businessId !== businessId) {
      runtime.dispose();
      return;
    }
    this.runtime = runtime;
    // LAN-02: the hub took over or handed back: send what can go now.
    this.#offHub?.();
    this.#offHub = hubLink.onChange(() => this.setOnline(reachability.online));
    const initial = runtime.status.get();
    this.#unsub = runtime.status.subscribe((s) => {
      this.status = s;
      // OFF-04b: remembered per business, so another business (or a later
      // role) keeps draining what this device still holds. Not from the
      // store's starting zeros (nothing counted yet).
      if (s !== initial) writeUnsent(businessId, s.pending + s.needsReview + s.failed);
      this.#schedulePendingReport();
    });
    this.refreshTakings();
    runtime.replayer.setOnline(reachability.online || hubLink.hubAuthority);
    if (android) this.#startBackgroundDrain(android, businessId, shared.deviceId);
    void this.checkPricing(businessId);
    void this.#flushLockouts();
    void runtime.outbox.purge().catch(() => undefined);
  }

  #pricingFlight = new Map<string, Promise<void>>();
  #pricingAt = new Map<string, number>();

  /**
   * Online: keep the pricing kit fresh beside the grant (§3.8). One request
   * at a time per business, and none within a minute of the last one unless
   * the saved kit is missing or older than the grant's tax settings (perf-plan
   * §2.1.8: the business entry and the grant refresh both asked at boot).
   * `force` (the connection came back) always asks.
   */
  refreshPricing(businessId: string, opts: { force?: boolean } = {}): Promise<void> {
    const flying = this.#pricingFlight.get(businessId);
    if (flying) return flying;
    const run = this.#refreshPricing(businessId, opts.force === true).finally(() =>
      this.#pricingFlight.delete(businessId),
    );
    this.#pricingFlight.set(businessId, run);
    return run;
  }

  async #refreshPricing(businessId: string, force: boolean): Promise<void> {
    if (!force && Date.now() - (this.#pricingAt.get(businessId) ?? 0) < PRICING_MIN_GAP_MS) {
      await this.checkPricing(businessId);
      if (this.pricingProblem === null) return;
    }
    await offlineDevice.load();
    if (!this.supported(businessId)) return;
    const store = await localAdapter();
    if (!store) return;
    const client = createStaffClient({ baseUrl: publicEnv().PUBLIC_API_BASE, fetch: apiFetch() });
    const kit = await fetchOfflinePricingKit(client, businessId).catch(() => null);
    if (kit) {
      this.#pricingAt.set(businessId, Date.now());
      await storePricingKit(store, businessId, kit).catch(() => undefined);
    }
    await this.checkPricing(businessId);
  }

  /**
   * Why this till can't price a bill offline, or null (money review M1/M2):
   * no pricing kit saved (it would bill without tax), or one older than the
   * tax settings in the grant (a rate changed since). Offline sales wait
   * until it is fixed; it fixes itself the next time the till is online.
   */
  pricingProblem = $state<'missing' | 'stale' | null>(null);

  /**
   * OFF-05a: the public tracking prefix from the saved pricing kit; the
   * provisional bill prints it with the order's tracking token. Null when the
   * server has no public origin (the bill then says "at the counter").
   */
  trackingBase = $state<string | null>(null);

  async checkPricing(businessId = this.#businessId): Promise<void> {
    if (!businessId) return;
    const store = await localAdapter();
    const kit = store ? await readStoredPricingKit(store, businessId).catch(() => null) : null;
    this.trackingBase = typeof kit?.trackingBase === 'string' ? kit.trackingBase : null;
    const claims = this.claims;
    this.pricingProblem = !kit
      ? 'missing'
      : claims && typeof claims.taxVersion === 'number' && kit.taxVersion < claims.taxVersion
        ? 'stale'
        : null;
  }

  /**
   * The network came and went. LAN-02: with the outlet hub authority and
   * reachable, the till sends to the hub even while the cloud can't be
   * reached (it holds the commands and fans them out).
   */
  setOnline(online: boolean): void {
    const sendable = online || hubLink.hubAuthority;
    this.runtime?.replayer.setOnline(sendable);
    if (sendable) void this.runtime?.replayer.kick();
    for (const { runtime } of this.#drainers.values()) {
      runtime.replayer.setOnline(online);
      if (online) void runtime.replayer.kick();
    }
  }

  /**
   * Android: tell the background drain whose outbox this is, and pick up
   * what it did while the app was away (now and whenever the app returns).
   */
  #startBackgroundDrain(
    android: typeof import('$lib/native/capacitor-store'),
    businessId: string,
    deviceId: string,
  ): void {
    this.#android = android;
    const apiBase = publicEnv().PUBLIC_API_BASE;
    if (apiBase) {
      void android
        .configureBackgroundDrain({ apiBase, businessId, deviceId })
        .catch(() => undefined);
    }
    void this.#takeDrainReport();
    this.#onVisible = () => {
      if (document.visibilityState === 'visible') void this.#takeDrainReport();
    };
    document.addEventListener('visibilitychange', this.#onVisible);
  }

  async #takeDrainReport(): Promise<void> {
    const runtime = this.runtime;
    const android = this.#android;
    if (!runtime || !android) return;
    const report = await android.takeBackgroundDrainReport().catch(() => null);
    if (report?.orderIds.length) {
      await runtime.outbox.refreshOrders(report.orderIds).catch(() => undefined);
    }
    if (report) this.#changed(report.synced > 0);
    // Re-read the counts (and send anything still waiting).
    void runtime.replayer.kick();
  }

  stop(): void {
    this.#offHub?.();
    this.#offHub = null;
    if (this.#onVisible) document.removeEventListener('visibilitychange', this.#onVisible);
    this.#onVisible = null;
    this.#android = null;
    this.#unsub?.();
    this.#unsub = null;
    this.runtime?.dispose();
    this.runtime = null;
    this.status = null;
    this.#businessId = null;
    this.drainOnly = false;
    for (const { runtime, unsub } of this.#drainers.values()) {
      unsub();
      runtime.dispose();
    }
    this.#drainers.clear();
  }

  async #context(businessId: string): Promise<ReducerContext> {
    const qc = this.#queryClient;
    let menu: unknown = qc?.getQueryData(posKeys.menu(businessId));
    if (!menu && qc) {
      menu = await qc
        .fetchQuery(
          persisted(
            {
              queryKey: posKeys.menu(businessId),
              queryFn: () =>
                fetchPosMenuRaw(
                  createStaffClient({ baseUrl: publicEnv().PUBLIC_API_BASE, fetch: apiFetch() }),
                  businessId,
                ),
            },
            qc,
          ),
        )
        .catch(() => null);
    }
    const store = await localAdapter();
    const kit = store ? await readStoredPricingKit(store, businessId) : null;
    const ctx = offlineReducerContext(menu, kit);
    if (!ctx) {
      throw new OutboxCaptureError(
        'OUTBOX_ITEM_NOT_ON_MENU',
        "This device hasn't saved the menu yet. Connect once and it saves automatically.",
      );
    }
    return ctx;
  }

  #changed(synced: boolean): void {
    this.version += 1;
    if (!synced || !this.#queryClient || !this.#businessId) return;
    // The server's copies replace the device's estimates (one refetch per burst).
    if (this.#invalidate) clearTimeout(this.#invalidate);
    const qc = this.#queryClient;
    const id = this.#businessId;
    this.#invalidate = setTimeout(() => {
      void qc.invalidateQueries({ queryKey: posKeys.openOrders(id) });
      void qc.invalidateQueries({ queryKey: posKeys.tables(id) });
      void qc.invalidateQueries({ queryKey: tablesKeys.list(id) });
      void qc.invalidateQueries({ queryKey: ordersKeys.all(id) });
      void qc.invalidateQueries({ queryKey: inventoryKeys.stockStates(id) });
      // OFF-04b: the saved figures the device added its unsent sales onto
      // are replaced by the server's, which now hold them (no double count).
      void qc.invalidateQueries({ queryKey: ['biz', id, 'owner'] });
      void qc.invalidateQueries({ queryKey: analyticsKeys.all(id) });
      void qc.invalidateQueries({ queryKey: financeKeys.payments(id) });
    }, 500);
  }

  /** Who is acting, under which grant (§3.10 grant and actor). */
  authority(kind: CaptureInput['kind'], orderPending = false): Authority {
    if (!this.runtime) throw new OfflineBlockedError(m.offline_blocked_unsupported());
    const gate = offlineWrite.gate;
    if (!this.offline && this.#sessionUserId && orderPending) {
      // Online, on an order with unsent commands: same path, online rules.
      return { actorUserId: this.#sessionUserId, grantId: OFFLINE_ONLINE_GRANT };
    }
    if (gate?.ok) return { actorUserId: gate.staff.uid, grantId: gate.grantId };
    if (
      gate &&
      !gate.ok &&
      gate.reason === 'grant-expired' &&
      gate.claims &&
      AFTER_EXPIRY.has(kind)
    ) {
      const actor = appLock.activeUser;
      if (actor && offlineGrantStaffEntry(gate.claims, actor)) {
        return { actorUserId: actor, grantId: gate.claims.jti };
      }
    }
    if (gate && !gate.ok && gate.reason === 'grant-expired') {
      throw new OfflineBlockedError(m.offline_blocked_expired());
    }
    if (gate && !gate.ok && gate.reason === 'clock-back') {
      throw new OfflineBlockedError(m.offline_blocked_clock());
    }
    throw new OfflineBlockedError(m.offline_blocked_unlock());
  }

  /** Record one action; the replayer sends it as soon as the server answers. */
  async capture(
    input: OfflineCapture,
    opts: {
      orderPending?: boolean;
      /**
       * OFF-07: the amount of a discount above 20 % this command gives (own
       * caps or approved), counted against the grant's per-period limit.
       */
      discountAboveStaff?: number;
    } = {},
  ): Promise<CaptureResult> {
    const runtime = this.runtime;
    if (!runtime) throw new OfflineBlockedError(m.offline_blocked_unsupported());
    const who = this.authority(input.kind, opts.orderPending);
    // An approval only ever rides on an offline capture (§9): online, the
    // online rules (a server-verified PIN or a remote approval) apply.
    const approval = who.grantId !== OFFLINE_ONLINE_GRANT ? input.approval : undefined;
    const command = { ...input, ...who } as CaptureInput & { approval?: unknown };
    if (!approval) delete command.approval;
    const result = await runtime.capture(command as CaptureInput).catch((e: unknown) => {
      // TAX-3: a calm, translated line instead of the outbox's English one.
      if (e instanceof OutboxCaptureError && e.code === 'OUTBOX_B2B_SYNC_OVERDUE') {
        throw new OfflineBlockedError(
          m.offline_einvoice_blocked({ days: EINVOICE_OFFLINE_POLICY.blockAfterDays }),
        );
      }
      throw e;
    });
    if (who.grantId !== OFFLINE_ONLINE_GRANT) {
      if (input.kind === 'payment.record') {
        const paid = input.payload as { method: string; amount: number };
        this.#addTaking(who.grantId, paid.method, paid.amount);
      }
      // ORD-3: an instant sale's payments ride its create.
      if (input.kind === 'order.create') {
        const sale = (
          input.payload as { settle?: { payments: { method: string; amount: number }[] } }
        ).settle;
        for (const t of sale?.payments ?? []) {
          this.#addTaking(who.grantId, t.method, t.amount);
        }
      }
      if (opts.discountAboveStaff && opts.discountAboveStaff > 0) {
        this.#addApprovedDiscount(who.grantId, opts.discountAboveStaff);
      }
    }
    this.version += 1;
    return result;
  }

  /** OFF-07: discounts above 20 % this device gave under `grantId` (0 for another grant). */
  approvedDiscountsUsed(grantId: string | null | undefined): number {
    if (!grantId) return 0;
    return offlineApprovedDiscountsFor(
      readStored<unknown>(browserStorage(), STORAGE_KEYS.offlineApprovedDiscounts),
      grantId,
    ).amount;
  }

  #addApprovedDiscount(grantId: string, amount: number): void {
    const before = offlineApprovedDiscountsFor(
      readStored<unknown>(browserStorage(), STORAGE_KEYS.offlineApprovedDiscounts),
      grantId,
    );
    writeStored(
      browserStorage(),
      STORAGE_KEYS.offlineApprovedDiscounts,
      addOfflineApprovedDiscount(before, amount),
    );
  }

  /** OFF-06: re-read this grant's takings (a new grant starts at zero). */
  refreshTakings(): void {
    const grantId = this.claims?.jti;
    this.takings = grantId
      ? offlineTakingsFor(
          readStored<unknown>(browserStorage(), STORAGE_KEYS.offlineTakings),
          grantId,
        )
      : null;
  }

  #addTaking(grantId: string, method: string, amount: number): void {
    const before = offlineTakingsFor(
      readStored<unknown>(browserStorage(), STORAGE_KEYS.offlineTakings),
      grantId,
    );
    const next = addOfflineTaking(before, method, amount);
    writeStored(browserStorage(), STORAGE_KEYS.offlineTakings, next);
    this.takings = next;
  }

  /** OFF-06 (§8.3): report the unsent count with a heartbeat when it changes. */
  #schedulePendingReport(): void {
    const pending = this.unsent();
    if (pending === this.#reportedPending || this.offline) return;
    if (this.#reportTimer) clearTimeout(this.#reportTimer);
    this.#reportTimer = setTimeout(() => {
      this.#reportTimer = null;
      const now = this.unsent();
      void reportOutboxPending(now).then((ok) => {
        if (ok) this.#reportedPending = now;
      });
    }, 3_000);
  }

  /**
   * The bill the till shows offline (§3.8): the cart priced with the shared
   * pricing from the saved menu and the pricing kit. An estimate: the server
   * re-prices at sync. Null when the device has no menu saved.
   */
  async estimate(payload: {
    orderType: string;
    items: CaptureLine[];
    discount?: { type: 'percentage' | 'fixed'; value: number };
  }): Promise<LocalOrder | null> {
    const businessId = this.#businessId;
    if (!businessId || payload.items.length === 0) return null;
    const ctx = await this.#context(businessId).catch(() => null);
    if (!ctx) return null;
    const ids = payload.items.map((_, i) => `est-${i}`);
    const draft = {
      v: OFFLINE_COMMAND_VERSION,
      id: 'estimate',
      businessId,
      deviceId: 'estimate',
      seq: 1,
      prevHash: '',
      actorUserId: 'estimate',
      capturedAt: new Date().toISOString(),
      clock: { skewMs: 0, highWater: new Date().toISOString() },
      grantId: OFFLINE_ONLINE_GRANT,
      menuRevision: ctx.menu.revision,
      kind: 'order.create',
      dependsOn: [],
      payload: {
        ...payload,
        offline: { orderId: 'estimate', lineIds: ids },
      },
      sig: '',
    } as unknown as OfflineCommand;
    try {
      return applyCommand({}, draft, ctx)['estimate'] ?? null;
    } catch {
      return null;
    }
  }

  /** A server copy (open orders, KDS board) the device may now act on offline. */
  async adopt(raw: unknown): Promise<LocalOrderView | null> {
    const runtime = this.runtime;
    if (!runtime) return null;
    const view = await runtime.outbox.applyServerOrder(raw).catch(() => null);
    if (view) this.version += 1;
    return view;
  }

  async order(orderId: string): Promise<LocalOrderView | null> {
    return (await this.runtime?.outbox.order(orderId).catch(() => null)) ?? null;
  }

  async openOrders(): Promise<LocalOrderView[]> {
    return (await this.runtime?.outbox.openOrders().catch(() => [])) ?? [];
  }

  async review(): Promise<OutboxReviewRow[]> {
    return (await this.runtime?.outbox.review().catch(() => [])) ?? [];
  }

  /** Discard a rejected or failed command (a manager action, audited, §12.3). */
  async discard(commandId: string): Promise<void> {
    const runtime = this.runtime;
    if (!runtime) return;
    const who = this.authority('audit.event');
    await runtime.outbox.discard(commandId, who);
    this.version += 1;
  }

  /** How many commands haven't reached the server (unpair and sign-out warn on this). */
  unsent(): number {
    const s = this.status;
    return s ? s.pending + s.needsReview + s.failed : 0;
  }

  /** A PIN locked out (5 wrong tries): uploaded as `audit.event` (§6.5). */
  noteLockout(userId: string): void {
    const list = lockouts();
    list.push(userId);
    writeStored(browserStorage(), STORAGE_KEYS.offlinePinLockouts, list.slice(-20));
    void this.#flushLockouts();
  }

  async #flushLockouts(): Promise<void> {
    const runtime = this.runtime;
    const claims = this.claims;
    if (!runtime) return;
    const list = lockouts();
    const left: string[] = [];
    for (const userId of list) {
      const inGrant = claims ? offlineGrantStaffEntry(claims, userId) : null;
      const grantId =
        inGrant && claims
          ? claims.jti
          : userId === this.#sessionUserId && !this.offline
            ? OFFLINE_ONLINE_GRANT
            : null;
      if (!grantId) {
        left.push(userId);
        continue;
      }
      try {
        await runtime.capture({
          kind: 'audit.event',
          payload: { event: 'pin_lockout', count: 5 },
          actorUserId: userId,
          grantId,
        });
      } catch {
        left.push(userId);
      }
    }
    if (left.length) writeStored(browserStorage(), STORAGE_KEYS.offlinePinLockouts, left);
    else removeStored(browserStorage(), STORAGE_KEYS.offlinePinLockouts);
  }
}

/** OFF-04b: unsent commands per business on this device (`offline-unsent`). */
function readUnsent(): Record<string, number> {
  const v = readStored<unknown>(browserStorage(), STORAGE_KEYS.offlineUnsent);
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: Record<string, number> = {};
  for (const [k, n] of Object.entries(v as Record<string, unknown>)) {
    if (typeof n === 'number' && Number.isFinite(n) && n > 0) out[k] = n;
  }
  return out;
}

function writeUnsent(businessId: string, count: number): void {
  const all = readUnsent();
  if ((all[businessId] ?? 0) === count) return;
  if (count > 0) all[businessId] = count;
  else delete all[businessId];
  if (Object.keys(all).length) writeStored(browserStorage(), STORAGE_KEYS.offlineUnsent, all);
  else removeStored(browserStorage(), STORAGE_KEYS.offlineUnsent);
}

/** Lockouts waiting to upload (the storage registry's `offline-pin-lockouts`). */
function lockouts(): string[] {
  const v = readStored<unknown>(browserStorage(), STORAGE_KEYS.offlinePinLockouts);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(-20) : [];
}

export const offlineOutbox = new OfflineOutbox();

/** Cart lines → capture lines (the sync DTO's allow-list: no name, price or override). */
export function captureLines(
  items: readonly {
    menuItemId: string;
    quantity: number;
    modifiers?: unknown;
    variantId?: string;
    discount?: { type: 'percentage' | 'fixed'; value: number };
    soldBy?: string;
  }[],
): CaptureLine[] {
  return items.map((i) => ({
    menuItemId: i.menuItemId,
    quantity: i.quantity,
    ...(i.modifiers ? { modifiers: i.modifiers as CaptureLine['modifiers'] } : {}),
    // CAT-9 / RX-20: the variant, the line's discount and its seller.
    ...(i.variantId ? { variantId: i.variantId } : {}),
    ...(i.discount ? { discount: i.discount } : {}),
    ...(i.soldBy ? { soldBy: i.soldBy } : {}),
  }));
}

/** The store bridge the outbox writes to, for this shell. */
async function outboxBridge() {
  const runtime = pinBridgeRuntime();
  if (runtime === 'tauri') return (await import('$lib/native/tauri')).storeBridge();
  if (runtime === 'capacitor-android') {
    return (await import('$lib/native/capacitor-store')).storeBridge();
  }
  if (import.meta.env.VITE_E2E_PIN_BRIDGE === '1' && runtime === 'e2e') {
    return (await import('./e2e-store-bridge')).e2eStoreBridge();
  }
  return null;
}
