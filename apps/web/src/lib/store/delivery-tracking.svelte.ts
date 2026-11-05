import { fetchRoute, pathFrom, type LatLng, type Route } from '@ocopus/ui/maps';
import {
  forgetCachedRoute,
  nextAnnouncement,
  readCachedRoute,
  routeDecision,
  saveCachedRoute,
  sweepCachedRoutes,
  trackingEta,
  trackingSummary,
  type Announced,
  type CachedRoute,
  type TrackingView,
} from './delivery-tracking';

type SessionStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & Partial<Pick<Storage, 'key' | 'length'>>;

export interface DeliveryTrackingDeps {
  /** Mapbox public token; null = no route (the Leaflet fallback). */
  token: string | null;
  fetchRoute?: typeof fetchRoute;
  store?: SessionStore | null;
  now?: () => number;
}

function sessionStore(): SessionStore | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

/**
 * The tracker's live state for one page (MAP-5): the route (asked for by
 * the rules in `delivery-tracking.ts`), the ETA summary and the polite live
 * region. Fed by the page's existing poll (`update(view)` on every fresh
 * order); paused while the tab is hidden: no route request, no
 * announcement, and the next visible update catches up.
 */
export class DeliveryTracking {
  view = $state.raw<TrackingView | null>(null);
  route = $state.raw<Route | null>(null);
  hidden = $state(false);
  announced = $state.raw<Announced | null>(null);

  readonly #token: string | null;
  readonly #fetch: typeof fetchRoute;
  readonly #store: SessionStore | null;
  readonly #now: () => number;
  #cached: CachedRoute | null = null;
  #lastTryAt: number | null = null;
  #inFlight: AbortController | null = null;
  #restoredFor: string | null = null;

  constructor(deps: DeliveryTrackingDeps) {
    this.#token = deps.token;
    this.#fetch = deps.fetchRoute ?? fetchRoute;
    this.#store = deps.store === undefined ? sessionStore() : deps.store;
    this.#now = deps.now ?? Date.now;
  }

  /** The line to draw: from the rider on, only while on the way with a point. */
  get path(): LatLng[] | null {
    const rider = this.view?.phase === 'on_the_way' ? this.view.rider : null;
    return rider && this.route ? pathFrom(rider, this.route.path) : null;
  }

  get summary(): string | null {
    const v = this.view;
    return v ? trackingSummary(v, trackingEta(v, this.route)) : null;
  }

  /** What the live region holds (changes politely, not on every ping). */
  get announcement(): string {
    return this.announced?.text ?? '';
  }

  /** A fresh order view from the poll. */
  update(view: TrackingView | null): void {
    const previous = this.view;
    if (previous && view?.orderId !== previous.orderId) this.#reset(previous);
    this.view = view;
    if (!view) return;
    this.#restore(view);
    if (this.hidden) return;
    this.#announce(view);
    this.#syncRoute(view);
  }

  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    if (!hidden && this.view) this.update(this.view);
  }

  /** Follow the tab's visibility; returns the cleanup. */
  watchVisibility(): () => void {
    if (typeof document === 'undefined') return () => undefined;
    const on = () => this.setHidden(document.hidden);
    on();
    document.addEventListener('visibilitychange', on);
    return () => {
      document.removeEventListener('visibilitychange', on);
      this.#inFlight?.abort();
    };
  }

  /** Once per order: this tab's cached route, after clearing any other order's. */
  #restore(view: TrackingView): void {
    if (this.#restoredFor === view.orderId) return;
    this.#restoredFor = view.orderId;
    const store = this.#store;
    if (store?.key && store.length !== undefined) {
      sweepCachedRoutes(store as Parameters<typeof sweepCachedRoutes>[0], view.orderId, this.#now());
    }
    const c = readCachedRoute(store, view.orderId, this.#now());
    if (!c) return;
    this.#cached = c;
    this.route = c.route;
    // A route from this tab's last visit counts as the last try.
    this.#lastTryAt = c.at;
  }

  #reset(previous: TrackingView): void {
    forgetCachedRoute(this.#store, previous.orderId);
    this.#restoredFor = null;
    this.#inFlight?.abort();
    this.#inFlight = null;
    this.#cached = null;
    this.#lastTryAt = null;
    this.route = null;
    this.announced = null;
  }

  #announce(view: TrackingView): void {
    this.announced = nextAnnouncement(this.announced, this.summary, view.phase, this.#now());
  }

  #syncRoute(view: TrackingView): void {
    const decision = routeDecision(view, this.#cached, this.#lastTryAt, this.#now());
    if (decision === 'drop') return this.#drop(view);
    if (decision === 'fetch' && this.#idle()) void this.#load(view);
  }

  /** A token and nothing in flight. */
  #idle(): boolean {
    return this.#token !== null && this.#inFlight === null;
  }

  /** Not on the way (any more): no line, no cache, no request. */
  #drop(view: TrackingView): void {
    if (this.#cached || this.route) forgetCachedRoute(this.#store, view.orderId);
    this.#inFlight?.abort();
    this.#inFlight = null;
    this.#cached = null;
    this.route = null;
  }

  /** The answer is still wanted: the same order, still on the way. */
  #stillOnTheWay(asked: TrackingView): boolean {
    return this.view?.orderId === asked.orderId && this.view.phase === 'on_the_way';
  }

  /** `routeDecision` said fetch: on the way, with a rider point and an area. */
  async #load(view: TrackingView): Promise<void> {
    const ctrl = new AbortController();
    this.#inFlight = ctrl;
    this.#lastTryAt = this.#now();
    const route = await this.#fetch(this.#token!, view.rider!, view.area!, { signal: ctrl.signal });
    if (this.#inFlight !== ctrl) return;
    this.#inFlight = null;
    // A failure keeps the old line (if any) and waits out the gap.
    if (!route || !this.#stillOnTheWay(view)) return;
    const entry = { orderId: view.orderId, route, at: this.#now() };
    this.#cached = entry;
    this.route = route;
    saveCachedRoute(this.#store, entry);
    this.#announce(this.view!);
  }
}
