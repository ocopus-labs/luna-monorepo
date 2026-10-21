import type { ProductEventFrom } from '@ocopus/domain/browser';
import type {
  AnalyticsTransport,
  ErrorHint,
  ProductGroupProps,
  ProductPersonProps,
  TrackArgs,
} from '@ocopus/client-core/product-analytics';

/**
 * The product analytics gate (PostHog plan §1.1): the only analytics code in
 * the first screen's JS. It holds the consent state and a small ring of
 * events, and never imports posthog-js (or the lite transport) itself: a
 * transport is loaded through `configure`'s `load()` only once every
 * condition holds (key set, the person consented, not an admin acting as
 * them, not the platform console, the device online), after `ready()`.
 *
 * Without consent every call is dropped, never buffered. With consent and no
 * transport yet, up to 50 events and 10 errors wait; nothing waits offline.
 * Revoking consent opts the transport out (forgets the person and clears
 * what it stored) and empties the ring.
 *
 * Errors (PR 4): `captureError` takes uncaught errors, rejections and
 * SvelteKit's `handleError` from the first script on, before anyone knows
 * who is signed in. While consent is still unknown (no person yet, or
 * a consented person before the key is read) up to 10 wait as plain strings; they go once the person turns
 * out to have consented and are dropped the moment the answer is no (or an
 * admin acts as them, the console, offline). Each error fingerprint is sent
 * at most once a minute, and at most 20 errors a minute in all.
 */

interface Command {
  readonly kind: 'event' | 'error';
  readonly name: string;
  readonly props: Record<string, unknown>;
  readonly at: Date;
}

export interface GateEnv {
  /** Resolves when it's time to load (idle, first interaction, …). */
  readonly ready: () => Promise<void>;
  /** Loads a transport (a dynamic import); called at most once per page. */
  readonly load: () => Promise<AnalyticsTransport>;
  readonly person: () => ProductPersonProps;
}

/**
 * An error as plain strings (client-core's `ErrorHint`, which turns it into
 * `$exception_list` on the way out). Kept here, not imported: the gate is
 * in every route's first JS, and the client-core analytics module (the
 * sanitiser, the catalogs) must stay in the lazy chunks.
 */
function errorHint(error: unknown, handled: boolean, mechanism: string): ErrorHint {
  const e =
    error && typeof error === 'object'
      ? (error as { name?: unknown; message?: unknown; stack?: unknown })
      : null;
  const value =
    e && 'message' in e
      ? String(e.message ?? '')
      : typeof error === 'string'
        ? error
        : 'Non-Error value thrown';
  return {
    type: (typeof e?.name === 'string' && e.name) || 'Error',
    value: value.slice(0, 1_000),
    stack: typeof e?.stack === 'string' ? e.stack.slice(0, 8_000) : '',
    handled,
    mechanism,
  };
}

const MAX_EVENTS = 50;
const MAX_ERRORS = 10;
/** Client exception rate limit: one per fingerprint a minute, 20 a minute in all. */
const ERROR_WINDOW_MS = 60_000;
const MAX_ERRORS_PER_WINDOW = 20;

export class AnalyticsGate {
  #env: GateEnv | null = null;
  #consent = false;
  #user: string | null = null;
  #impersonated = false;
  #admin = false;
  #online = true;
  #ring: Command[] = [];
  #transport: AnalyticsTransport | null = null;
  #loading: Promise<void> | null = null;
  #identified: string | null = null;
  #optedOut = false;
  #group: { id: string; props: ProductGroupProps; role: string } | null = null;
  #groupSent: string | null = null;
  #route: string | null = null;
  #errorSeen = new Map<string, number>();
  #errorTimes: number[] = [];
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** Turn analytics on for this page (a key is set). Without it nothing ever loads. */
  configure(env: GateEnv): void {
    this.#env = env;
    this.#maybeLoad();
  }

  /** Whether events may be sent (or held for the transport) now. */
  get allowed(): boolean {
    return (
      !!this.#env &&
      this.#consent &&
      !!this.#user &&
      !this.#impersonated &&
      !this.#admin &&
      this.#online
    );
  }

  /**
   * Consent can't be known yet (nobody signed in yet, or a consented person
   * before the key is read) and nothing already rules sending out: errors
   * may wait for the answer.
   */
  get #undecided(): boolean {
    const unknown = !this.#user || (this.#consent && !this.#env);
    return unknown && !this.#impersonated && !this.#admin && this.#online;
  }

  /** Whether a transport was ever loaded on this page (tests, the e2e smoke). */
  get loaded(): boolean {
    return !!this.#transport;
  }

  /**
   * Who is signed in and whether they consented. Another person on this
   * device (a shared till, a PIN switch) resets the transport first; a null
   * consent means "unknown", which keeps the same person's last answer and
   * is a no for anyone new.
   */
  setUser(userId: string | null, consented: boolean | null): void {
    if (userId !== this.#user) {
      if (this.#user !== null) this.#forget();
      this.#user = userId;
      this.#consent = !!consented && !!userId;
    } else if (consented !== null) {
      this.setConsent(consented);
      return;
    }
    this.#sync();
  }

  /** The person granted or withdrew analytics consent (Account › Privacy, /consent). */
  setConsent(granted: boolean): void {
    if (granted === this.#consent) return;
    this.#consent = granted;
    if (!granted) {
      this.#ring = [];
      this.#identified = null;
      this.#groupSent = null;
      if (this.#transport && !this.#optedOut) {
        this.#transport.optOut();
        this.#optedOut = true;
      }
    }
    this.#sync();
  }

  /** An admin acting as this person, or the platform console: never. */
  setBlocked(blocked: { impersonated: boolean; admin: boolean }): void {
    this.#impersonated = blocked.impersonated;
    this.#admin = blocked.admin;
    if (!this.allowed && !this.#undecided) this.#ring = [];
    this.#sync();
  }

  setOnline(online: boolean): void {
    this.#online = online;
    if (!online) this.#ring = [];
    this.#sync();
  }

  /** The open business (group `business` by id) and the person's role in it. */
  setBusiness(business: { id: string; props: ProductGroupProps; role: string } | null): void {
    this.#group = business;
    this.#sync();
  }

  /** The current route id; stamped on every event at the moment it happens. */
  pageview(routeId: string | null): void {
    const prev = this.#route;
    this.#route = routeId;
    this.#push('event', '$pageview', prev ? { __prev: prev } : {});
    this.#replay();
  }

  /** The staff screens closed (sign-out, a public or sign-in page): no route, so no recording. */
  leave(): void {
    this.#route = null;
    this.#replay();
  }

  track<E extends ProductEventFrom<'staff'>>(name: E, ...args: TrackArgs<E>): void {
    this.#push('event', name, (args[0] ?? {}) as Record<string, unknown>);
  }

  captureException(props: Record<string, unknown>): void {
    const list = props.$exception_list;
    const first = Array.isArray(list)
      ? (list[0] as Record<string, unknown> | undefined)
      : undefined;
    if (!this.#allowError(`${String(first?.type)}:${String(first?.value)}`)) return;
    this.#push('error', '$exception', props);
  }

  /**
   * An uncaught error or rejection (`$lib/analytics/errors`), or one SvelteKit
   * reports (`hooks.client.ts`). Kept as strings, so nothing holds the error.
   */
  captureError(error: unknown, mechanism = 'generic', handled = false): void {
    if (!this.allowed && !this.#undecided) return;
    const hint = errorHint(error, handled, mechanism);
    const top = /\n\s*(?:at )?(.*)/.exec(hint.stack)?.[1] ?? '';
    if (!this.#allowError(`${hint.type}:${hint.value.slice(0, 200)}:${top.slice(0, 200)}`)) return;
    this.#push('error', '$exception', { __error: hint });
  }

  /** Sign-out: forget the person; the next one starts without consent. */
  reset(): void {
    this.#forget();
    this.#user = null;
    this.#consent = false;
    this.#group = null;
  }

  /** The rate limit: false drops the error. */
  #allowError(fingerprint: string): boolean {
    const now = this.#now();
    this.#errorTimes = this.#errorTimes.filter((t) => now - t < ERROR_WINDOW_MS);
    const last = this.#errorSeen.get(fingerprint);
    if (last !== undefined && now - last < ERROR_WINDOW_MS) return false;
    if (this.#errorTimes.length >= MAX_ERRORS_PER_WINDOW) return false;
    if (this.#errorSeen.size > 200) this.#errorSeen.clear();
    this.#errorSeen.set(fingerprint, now);
    this.#errorTimes.push(now);
    return true;
  }

  #push(kind: Command['kind'], name: string, props: Record<string, unknown>): void {
    if (!this.allowed && !(kind === 'error' && this.#undecided)) return;
    const cmd: Command = {
      kind,
      name,
      props: {
        ...props,
        ...(this.#route && { __route: this.#route }),
        ...(this.#group && { role: this.#group.role }),
      },
      at: new Date(),
    };
    if (this.#transport && this.#identified === this.#user) {
      this.#send(cmd);
      return;
    }
    const same = this.#ring.filter((c) => c.kind === kind);
    if (same.length >= (kind === 'error' ? MAX_ERRORS : MAX_EVENTS)) {
      this.#ring.splice(this.#ring.indexOf(same[0]!), 1);
    }
    this.#ring.push(cmd);
    this.#maybeLoad();
  }

  /** Tell the transport whether it may record now, and where (PR 4 replay). */
  #replay(): void {
    try {
      this.#transport?.replayContext?.({ allowed: this.allowed, route: this.#route });
    } catch {
      // Replay never breaks a screen.
    }
  }

  #send(cmd: Command): void {
    try {
      this.#transport?.capture(cmd.name, cmd.props, cmd.at);
    } catch {
      // Analytics never breaks a screen.
    }
  }

  #forget(): void {
    this.#ring = [];
    this.#identified = null;
    this.#groupSent = null;
    try {
      this.#transport?.reset();
    } catch {
      // Nothing to forget.
    }
  }

  #maybeLoad(): void {
    if (!this.allowed || this.#transport || this.#loading || !this.#env) return;
    const env = this.#env;
    this.#loading = (async () => {
      try {
        await env.ready();
        if (!this.allowed) return;
        this.#transport = await env.load();
      } catch {
        // Couldn't load (offline, blocked): try again on the next event.
      } finally {
        this.#loading = null;
      }
      this.#sync();
    })();
  }

  /** Bring the transport in line with the state, then send what waited. */
  #sync(): void {
    const t = this.#transport;
    this.#replay();
    if (!this.allowed) {
      // Consent is known to be no (or sending is ruled out): waiting errors go.
      if (!this.#undecided) this.#ring = [];
      this.#maybeLoad();
      return;
    }
    if (!t) return this.#maybeLoad();
    try {
      if (this.#optedOut) {
        t.optIn();
        this.#optedOut = false;
      }
      if (this.#identified !== this.#user && this.#env) {
        t.identify(this.#user!, this.#env.person());
        this.#identified = this.#user;
      }
      if (this.#group && this.#groupSent !== this.#group.id) {
        t.group(this.#group.id, this.#group.props);
        this.#groupSent = this.#group.id;
      }
    } catch {
      return;
    }
    const waiting = this.#ring;
    this.#ring = [];
    for (const cmd of waiting) this.#send(cmd);
  }
}

/**
 * PostHog's own storage keys (`ph_<key>_…`) in this tab's web storage; its
 * opt-out marker (`__ph_opt_in_out_…`) stays so a withdrawn person stays out.
 */
export function clearPostHogStorage(): void {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    try {
      const storage = globalThis[name] as Storage | undefined;
      if (!storage) continue;
      for (const key of Object.keys(storage)) if (key.startsWith('ph_')) storage.removeItem(key);
    } catch {
      // Storage unavailable.
    }
  }
}

/** This tab's gate. */
export const productAnalytics = new AnalyticsGate();

/** A staff catalog event (`PRODUCT_EVENTS`); typed, so nothing else compiles. */
export function track<E extends ProductEventFrom<'staff'>>(name: E, ...args: TrackArgs<E>): void {
  productAnalytics.track(name, ...args);
}
