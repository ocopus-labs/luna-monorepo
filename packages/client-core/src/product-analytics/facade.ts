import type {
  ProductEventFrom,
  ProductEventProps,
  ProductEventSource,
} from '@ocopus/domain/browser';

/**
 * The typed side of product analytics (PostHog plan §1.1, §1.5): what a
 * screen may call, and what a transport (the full SDK or the lite beacon)
 * must do. Nothing here sends anything.
 */

/** Person properties (the only ones; `sanitizeEvent` enforces it). */
export interface ProductPersonProps {
  readonly platform: string;
  readonly distribution: string;
  readonly locale: string;
}

/** The `business` group's properties. */
export interface ProductGroupProps {
  readonly business_type: string;
  readonly plan_tier: string;
}

/** One way out: the full SDK (web, PWA, Windows) or the lite beacon (Android). */
export interface AnalyticsTransport {
  /** An event, with the time it happened (it may be sent later). */
  capture(event: string, props: Record<string, unknown>, at: Date): void;
  identify(userId: string, person: ProductPersonProps): void;
  group(businessId: string, props: ProductGroupProps): void;
  /** Forget who this is (sign-out, another person on a shared device). */
  reset(): void;
  /** Consent withdrawn: forget, stop, clear what the transport stored. */
  optOut(): void;
  /** Consent given again after `optOut`. */
  optIn(): void;
  /**
   * Session replay (PR 4): whether the gate allows sending right now
   * (consent, not impersonated, not the console, online) and the current
   * route id (null off the staff screens). Only a transport that records
   * implements it; it stops and restarts the recorder from these.
   */
  replayContext?(ctx: { allowed: boolean; route: string | null }): void;
}

/** The props argument: optional when the event declares none. */
export type TrackArgs<E extends ProductEventFrom<ProductEventSource>> =
  keyof ProductEventProps<E> extends never
    ? [props?: ProductEventProps<E>]
    : [props: ProductEventProps<E>];

/**
 * `track(name, props)` typed by the catalog for one source: an event outside
 * `PRODUCT_EVENTS`, or a property it doesn't declare, doesn't compile.
 */
export function typedTrack<S extends ProductEventSource>(
  send: (name: string, props: Record<string, unknown>) => void,
): <E extends ProductEventFrom<S>>(name: E, ...args: TrackArgs<E>) => void {
  return (name, ...args) => send(name, (args[0] ?? {}) as Record<string, unknown>);
}

/** `$exception_list` for an error (type and message; scrubbed on the way out). */
export function exceptionProps(error: unknown): Record<string, unknown> {
  const e = error instanceof Error ? error : null;
  return {
    $exception_level: 'error',
    $exception_list: [
      {
        type: e?.name || 'Error',
        value: e?.message ?? (typeof error === 'string' ? error : 'Unknown error'),
        mechanism: { handled: true, synthetic: !e, type: 'generic' },
      },
    ],
  };
}
