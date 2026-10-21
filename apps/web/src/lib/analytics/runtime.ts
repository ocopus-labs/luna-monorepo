import { detectRuntime } from '@ocopus/client-core';
import { productFlagsFrom } from '@ocopus/domain/browser';
import type { AnalyticsTransport } from '@ocopus/client-core/product-analytics';
import { idle, whenQuiet } from '$lib/perf/idle';
import { IS_SPA } from '$lib/platform';
import { afterBootMark, createLoader, firstInteraction } from './loader';

/**
 * The part of the staff wiring that only runs once a person has consented
 * (PostHog plan PR 3): when to load and which transport. Its own chunk, so
 * the till's first render carries only the gate and a few effects.
 */

/** After the first paint, an idle moment and the first tap or key (or 10 s); app builds also wait for the till/board and quiet reads. */
export async function ready(queryClient: { isFetching: () => number }): Promise<void> {
  await new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  await idle();
  await firstInteraction();
  if (IS_SPA) {
    await afterBootMark();
    await whenQuiet(queryClient);
  }
}

export interface RuntimeOptions {
  readonly key: string;
  /** `PUBLIC_POSTHOG_HOST`; empty = this origin's `/ingest`. */
  readonly host: string;
  /** `PUBLIC_POSTHOG_UI_HOST`. */
  readonly uiHost: string;
  /** `PUBLIC_POSTHOG_REPLAY_SAMPLE`. */
  readonly replaySample: number;
  /** The current route id. */
  readonly route: () => string | null;
  readonly userId: () => string | null;
  /** The current page's data (the tenant layout's `context.flags`). */
  readonly pageData: () => unknown;
  readonly online: () => boolean;
  readonly allowed: () => boolean;
}

export function load(o: RuntimeOptions): Promise<AnalyticsTransport> {
  return createLoader({
    runtime: () => detectRuntime(),
    flags: () => {
      const data = o.pageData() as { context?: { flags?: unknown } } | null;
      return productFlagsFrom(data?.context?.flags ?? null);
    },
    key: o.key,
    host: o.host || `${location.origin}/ingest`,
    uiHost: o.uiHost,
    replaySample: o.replaySample,
    route: o.route,
    userId: o.userId,
    origin: location.origin,
    online: o.online,
    allowed: o.allowed,
    importSdk: () => import('./posthog-client'),
    importLite: () => import('@ocopus/client-core/product-analytics'),
    importReplay: () => import('./replay'),
  })();
}
