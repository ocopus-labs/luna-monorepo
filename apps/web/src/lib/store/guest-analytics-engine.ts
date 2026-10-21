import type { AnalyticsTransport } from '@ocopus/client-core/product-analytics';
import type { GuestChoice, GuestSink } from './guest-analytics.svelte';

/**
 * Which transport a guest event takes (PostHog plan §1.12, PR 5). Lazy: the
 * first-render gate (`./guest-analytics.svelte`) queues calls until the page
 * is idle, then starts this (from `./guest-analytics-runtime`) and replays
 * them in order.
 *
 * - No choice yet, or "No thanks": the cookieless beacon.
 * - "Allow": the full SDK, started only on a menu (`sdkRoute`). On a
 *   checkout, the tracker or a `/t/<code>` link the cookieless beacon counts
 *   instead; an SDK already running there carries on but doesn't record
 *   (`replayContext`, `guestRecordableRoute`).
 * - "No thanks" after Allow opts the running SDK out (it forgets its id and
 *   clears its storage); Allow again opts it back in.
 */

type Mode = 'lite' | 'sdk';

interface Command {
  readonly mode: Mode;
  readonly name: string;
  readonly props: Record<string, unknown>;
  readonly at: Date;
}

const MAX_EVENTS = 50;

/** The menus: the only guest pages the full SDK starts on (and may record). */
export function sdkRoute(routeId: string | null): boolean {
  return routeId === '/(store)/order/[slug]/[table]' || routeId === '/(store)/order-online/[slug]';
}

export interface GuestEngineOptions {
  readonly choice: () => GuestChoice | null;
  /** Imports and starts a transport; called at most once per mode while it succeeds. */
  readonly load: (mode: Mode) => Promise<AnalyticsTransport>;
}

export class GuestEngine implements GuestSink {
  #route: string | null = null;
  #ring: Command[] = [];
  #transports: Partial<Record<Mode, AnalyticsTransport>> = {};
  #loading = new Set<Mode>();
  #sdkOptedOut = false;

  constructor(private readonly o: GuestEngineOptions) {}

  route(routeId: string | null): void {
    this.#route = routeId;
    this.#replay();
  }

  event(name: string, props: Record<string, unknown>, at: Date, routeId: string | null): void {
    const granted = this.o.choice() === 'granted';
    const mode: Mode = granted && (this.#transports.sdk || sdkRoute(routeId)) ? 'sdk' : 'lite';
    if (this.#ring.length >= MAX_EVENTS) this.#ring.shift();
    this.#ring.push({ mode, name, props, at });
    this.#flush();
  }

  choose(granted: boolean): void {
    const sdk = this.#transports.sdk;
    // Waiting full-SDK events belong to an Allow that no longer holds.
    if (!granted) this.#ring = this.#ring.filter((c) => c.mode === 'lite');
    try {
      if (sdk && !granted && !this.#sdkOptedOut) {
        sdk.optOut();
        this.#sdkOptedOut = true;
      } else if (sdk && granted && this.#sdkOptedOut) {
        sdk.optIn();
        this.#sdkOptedOut = false;
      }
    } catch {
      // Analytics never breaks a page.
    }
    this.#replay();
  }

  /** Tests: whether a transport of this mode was started. */
  loaded(mode: Mode): boolean {
    return !!this.#transports[mode];
  }

  #flush(): void {
    const waiting: Command[] = [];
    for (const cmd of this.#ring) {
      const t = this.#transports[cmd.mode];
      if (!t) {
        waiting.push(cmd);
        this.#load(cmd.mode);
        continue;
      }
      try {
        t.capture(cmd.name, cmd.props, cmd.at);
      } catch {
        // Analytics never breaks a page.
      }
    }
    this.#ring = waiting;
  }

  #load(mode: Mode): void {
    if (this.#transports[mode] || this.#loading.has(mode)) return;
    // The guest said no meanwhile: never start the SDK.
    if (mode === 'sdk' && this.o.choice() !== 'granted') {
      this.#ring = this.#ring.filter((c) => c.mode !== 'sdk');
      return;
    }
    this.#loading.add(mode);
    void this.o
      .load(mode)
      .then(
        (t) => {
          if (mode === 'sdk' && this.o.choice() !== 'granted') {
            // Answered No while it loaded.
            t.optOut();
            this.#sdkOptedOut = true;
          }
          this.#transports[mode] = t;
        },
        () => {
          // Couldn't load (offline, blocked): the next event tries again.
          this.#ring = this.#ring.filter((c) => c.mode !== mode);
        },
      )
      .finally(() => {
        this.#loading.delete(mode);
        this.#replay();
        this.#flush();
      });
  }

  /** Tell a running SDK where the guest is and whether it may record. */
  #replay(): void {
    try {
      this.#transports.sdk?.replayContext?.({
        allowed: this.o.choice() === 'granted',
        route: this.#route,
      });
    } catch {
      // Replay never breaks a page.
    }
  }
}
