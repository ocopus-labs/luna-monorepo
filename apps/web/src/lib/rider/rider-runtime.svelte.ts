import {
  ApiError,
  browserStorage,
  createPublicClient,
  createRiderQueue,
  fetchRiderJob,
  riderQueueStorage,
  riderShareFlag,
  sendRiderLocation,
  sendRiderMove,
  stopRiderLocation,
  toPresentedError,
  type PolicyClient,
  type RiderJob,
  type RiderMove,
} from '@ocopus/client-core';
import {
  RIDER_LOCATION_INTERVAL_MS,
  RIDER_LOCATION_MAX_ACCURACY_M,
  riderLocationAccepted,
  riderMovesFrom,
  riderNextMove,
} from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import { guestApiBase } from '$lib/guest-host';

/**
 * The rider page's live state (CX7, plan §6.2): the job, the status moves
 * through an offline retry queue (kept in local storage per link, shown as
 * "Not sent yet — retrying" until the server has them), and the live
 * location switch (`watchPosition` while on and the page is open, a point
 * at most every 15 s, only the latest kept by the server, cleared when
 * switched off). Every call carries only the link's token.
 */

export class RiderRuntime {
  job = $state<RiderJob | null>(null);
  /** Moves tapped but not confirmed by the server yet. */
  pending = $state(0);
  /** The last tapped status the server hasn't confirmed: shown at once. */
  optimistic = $state<string | null>(null);
  /** The last flush couldn't reach the server. */
  waiting = $state(false);
  /** A move the server refused (moved meanwhile, link gone), in words. */
  refused = $state<string | null>(null);
  online = $state(true);
  /** The page couldn't load or refresh the job. */
  failed = $state(false);
  expired = $state(false);
  missing = $state(false);

  sharing = $state(false);
  shareError = $state<string | null>(null);
  lastSentAt = $state<number | null>(null);

  readonly #client: PolicyClient;
  readonly #queue;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #watch: number | null = null;
  #latest: GeolocationPosition | null = null;
  #tick: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly token: string,
    initial: RiderJob | null,
  ) {
    this.job = initial;
    this.#client = createPublicClient({ baseUrl: guestApiBase() });
    this.#queue = createRiderQueue({
      storage: riderQueueStorage(browserStorage(), token),
      send: (move) => sendRiderMove(this.#client, this.token, move),
    });
    this.pending = this.#queue.pending().length;
    this.optimistic = this.#queue.pending().at(-1)?.status ?? null;
  }

  /** What the page shows: the server's job with any queued moves applied on top. */
  get view(): RiderJob | null {
    const j = this.job;
    if (!j) return null;
    const status = this.optimistic;
    if (!status || status === j.status) return j;
    const ended = status === 'delivered' || status === 'failed';
    return {
      ...j,
      status,
      state: ended ? 'ended' : j.state,
      moves: [...riderMovesFrom(status)],
      next: riderNextMove(status),
    };
  }

  start(): () => void {
    this.online = navigator.onLine;
    const up = () => {
      this.online = true;
      void this.flush();
      void this.refresh();
    };
    const down = () => (this.online = false);
    const visible = () => {
      if (!document.hidden) void this.refresh();
    };
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    document.addEventListener('visibilitychange', visible);
    if (this.pending > 0) void this.flush();
    if (!this.job) void this.refresh();
    // The switch survives a reload of this link on this phone.
    if (riderShareFlag(browserStorage(), this.token).read()) this.setSharing(true);
    const poll = setInterval(() => {
      if (!document.hidden) void this.refresh();
    }, 30_000);
    return () => {
      clearInterval(poll);
      clearTimeout(this.#retry);
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
      document.removeEventListener('visibilitychange', visible);
      this.#stopWatch();
    };
  }

  async refresh(): Promise<void> {
    try {
      const next = await fetchRiderJob(this.#client, this.token);
      this.job = next;
      this.failed = false;
      if (next.state === 'ended' && this.sharing) this.setSharing(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'RIDER_LINK_EXPIRED') this.expired = true;
      else if (err instanceof ApiError && err.status === 404) this.missing = true;
      else this.failed = true;
      if (this.expired || this.missing) this.#stopWatch();
    }
  }

  /** Tap a status: shown at once, sent now or as soon as the network is back. */
  move(move: RiderMove): Promise<void> {
    this.refused = null;
    this.#queue.enqueue(move);
    this.pending = this.#queue.pending().length;
    this.optimistic = move.status;
    if ((move.status === 'delivered' || move.status === 'failed') && this.sharing) this.setSharing(false);
    return this.flush();
  }

  async flush(): Promise<void> {
    clearTimeout(this.#retry);
    const out = await this.#queue.flush();
    this.pending = this.#queue.pending().length;
    if (this.pending === 0 && out.kind !== 'waiting') this.optimistic = null;
    if (out.kind === 'sent') {
      this.job = out.job;
      this.waiting = false;
    } else if (out.kind === 'waiting') {
      this.waiting = true;
      this.#retry = setTimeout(() => void this.flush(), out.retryInMs);
    } else if (out.kind === 'refused') {
      this.waiting = false;
      this.optimistic = this.#queue.pending().at(-1)?.status ?? null;
      this.refused = toPresentedError(out.error).message;
      if (out.error.code === 'RIDER_LINK_EXPIRED') this.expired = true;
      await this.refresh();
    }
  }

  // ── Live location ──

  setSharing(on: boolean): void {
    this.shareError = null;
    riderShareFlag(browserStorage(), this.token).write(on);
    if (!on) {
      const was = this.sharing;
      this.sharing = false;
      this.#stopWatch();
      if (was) void stopRiderLocation(this.#client, this.token).catch(() => undefined);
      return;
    }
    if (!('geolocation' in navigator)) {
      this.shareError = m.rider_location_unsupported();
      return;
    }
    this.sharing = true;
    this.#watch = navigator.geolocation.watchPosition(
      (pos) => {
        this.#latest = pos;
        void this.#maybeSend();
      },
      (err) => {
        this.shareError = err.code === err.PERMISSION_DENIED ? m.rider_location_blocked() : m.rider_location_failed();
        if (err.code === err.PERMISSION_DENIED) {
          this.sharing = false;
          this.#stopWatch();
        }
      },
      { enableHighAccuracy: true, maximumAge: 10_000, timeout: 30_000 },
    );
    // A still rider doesn't fire watchPosition; resend the last fix on a timer.
    this.#tick = setInterval(() => void this.#maybeSend(), RIDER_LOCATION_INTERVAL_MS);
  }

  async #maybeSend(): Promise<void> {
    const pos = this.#latest;
    const status = this.view?.status ?? '';
    if (!pos || !this.sharing || !riderLocationAccepted(status) || !this.online || document.hidden) return;
    if (pos.coords.accuracy > RIDER_LOCATION_MAX_ACCURACY_M) return;
    const now = Date.now();
    if (this.lastSentAt && now - this.lastSentAt < RIDER_LOCATION_INTERVAL_MS - 500) return;
    this.lastSentAt = now;
    try {
      await sendRiderLocation(this.#client, this.token, {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
      });
    } catch {
      // A missed point is fine: the next one replaces it.
    }
  }

  #stopWatch(): void {
    if (this.#watch !== null) navigator.geolocation.clearWatch(this.#watch);
    this.#watch = null;
    clearInterval(this.#tick);
  }
}
