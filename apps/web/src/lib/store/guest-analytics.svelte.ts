import { GUEST_ANALYTICS_NOTICE_VERSION, type ProductEventFrom } from '@ocopus/domain/browser';
import type { TrackArgs } from '@ocopus/client-core/product-analytics';

/**
 * Guest page product analytics (PostHog plan §1.12, PR 5): the only part in
 * a guest page's first JS. It keeps the guest's choice and queues up to 50
 * calls; once the page is idle it starts the engine
 * (`./guest-analytics-engine`, lazy), which picks and imports a transport:
 *
 * - No choice yet, or "No thanks": the lite transport in cookieless mode
 *   (no id, nothing stored on the device, PostHog's server hash counts the
 *   visit). Route-template URLs only.
 * - "Allow": the full SDK, never identified (`person_profiles: 'never'`), a
 *   random anonymous id in localStorage, sampled replay on the menus only.
 *   The SDK is only started on a menu: on a checkout, the tracker
 *   (`/order/track/<token>`) or a `/t/<code>` link the cookieless beacon
 *   counts instead, and an SDK already running there doesn't record.
 *
 * The choice lives in localStorage (`ocopus:guest-analytics`,
 * `{ v, granted }`) and is asked again when `GUEST_ANALYTICS_NOTICE_VERSION` changes.
 * There is no server record: the guest is anonymous. No flags on guest pages.
 * With `PUBLIC_POSTHOG_KEY` empty nothing is configured, the prompt never
 * shows and every call is dropped.
 */

export const GUEST_ANALYTICS_KEY = 'ocopus:guest-analytics';

export type GuestChoice = 'granted' | 'denied';

/** The stored choice for this notice version; null = ask (or storage blocked). */
export function readGuestChoice(): GuestChoice | null {
  try {
    const saved = JSON.parse(localStorage.getItem(GUEST_ANALYTICS_KEY) ?? 'null') as {
      v?: unknown;
      granted?: unknown;
    } | null;
    if (saved?.v !== GUEST_ANALYTICS_NOTICE_VERSION || typeof saved.granted !== 'boolean') return null;
    return saved.granted ? 'granted' : 'denied';
  } catch {
    return null;
  }
}

export function writeGuestChoice(granted: boolean): void {
  try {
    localStorage.setItem(GUEST_ANALYTICS_KEY, JSON.stringify({ v: GUEST_ANALYTICS_NOTICE_VERSION, granted }));
  } catch {
    // Not kept: this page still honours it; the next visit asks again.
  }
}

/** What the lazy engine does with the calls (`GuestEngine`). */
export interface GuestSink {
  route(routeId: string | null): void;
  event(name: string, props: Record<string, unknown>, at: Date, routeId: string | null): void;
  choose(granted: boolean): void;
}

export interface GuestAnalyticsEnv {
  /** At idle: import and start the engine (once; again after a failure). */
  readonly start: () => Promise<GuestSink>;
  /** The route the page opened on (events before the first page view carry it). */
  readonly route?: string | null;
}

const MAX_QUEUED = 50;

export class GuestAnalytics {
  /** The guest's choice on this device; null = not asked yet. */
  choice = $state<GuestChoice | null>(null);
  /** A key is set: the prompt may ask. */
  enabled = $state(false);

  #env: GuestAnalyticsEnv | null = null;
  #route: string | null = null;
  #sink: GuestSink | null = null;
  #queue: ((s: GuestSink) => void)[] = [];
  #starting = false;

  /** Whether the prompt should ask. */
  get asking(): boolean {
    return this.enabled && this.choice === null;
  }

  configure(env: GuestAnalyticsEnv): void {
    this.#env = env;
    this.#route = env.route ?? null;
    this.choice = readGuestChoice();
    this.enabled = true;
  }

  /** The guest answered the prompt (or changed it on the notice). */
  choose(granted: boolean): void {
    if (!this.#env) return;
    writeGuestChoice(granted);
    this.choice = granted ? 'granted' : 'denied';
    this.#call((s) => s.choose(granted));
  }

  /** A guest page was shown (route id, never the URL). */
  pageview(routeId: string | null): void {
    const prev = this.#route !== routeId ? this.#route : null;
    this.#route = routeId;
    this.#call((s) => s.route(routeId));
    this.#event('$pageview', prev ? { __prev: prev } : {});
  }

  track<E extends ProductEventFrom<'guest'>>(name: E, ...args: TrackArgs<E>): void {
    this.#event(name, (args[0] ?? {}) as Record<string, unknown>);
  }

  #event(name: string, props: Record<string, unknown>): void {
    const route = this.#route;
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a timestamp, never mutated or rendered
    const at = new Date();
    this.#call((s) => s.event(name, { ...props, ...(route && { __route: route }) }, at, route));
  }

  #call(fn: (s: GuestSink) => void): void {
    if (!this.#env || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    if (this.#sink) return void fn(this.#sink);
    if (this.#queue.length < MAX_QUEUED) this.#queue.push(fn);
    if (this.#starting) return;
    this.#starting = true;
    this.#env.start().then(
      (sink) => {
        this.#sink = sink;
        for (const f of this.#queue.splice(0)) f(sink);
      },
      () => {
        // Couldn't load (offline, blocked): the next call tries again.
        this.#queue = [];
        this.#starting = false;
      },
    );
  }
}

/** This tab's guest analytics. */
export const guestAnalytics = new GuestAnalytics();

/** A guest catalog event (`PRODUCT_EVENTS`); typed, so nothing else compiles. */
export function guestTrack<E extends ProductEventFrom<'guest'>>(
  name: E,
  ...args: TrackArgs<E>
): void {
  guestAnalytics.track(name, ...args);
}
