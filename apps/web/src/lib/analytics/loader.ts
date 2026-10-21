import type { ClientRuntime } from '@ocopus/client-core';
import type { ProductFlagValues } from '@ocopus/domain/browser';
import type { AnalyticsTransport } from '@ocopus/client-core/product-analytics';
import type { PostHogTransportOptions } from './posthog-client';
import { replayRate, sampleReplay, type SampleDeps } from './replay-policy';

/**
 * Which transport this page gets, and when (PostHog plan §1.1, decision
 * 2026-10-21). Pure apart from the injected imports and timers, so the
 * rules are unit-tested.
 *
 * - The Android app never loads posthog-js: the lite transport (about a
 *   kilobyte, no SDK, no storage) sends its events, unless the API turned
 *   `replay_android` on for this person or business (PR 4 records then).
 * - Everywhere else (web, PWA, Windows) the full SDK, from its own chunk.
 * - Session replay (PR 4): whether this tab records is decided here, before
 *   anything replay-related is imported (`replayRate`, `sampleReplay`); only
 *   a sampled tab imports `./replay` (the recorder), next to the SDK, and
 *   hands it to the SDK's init. A replay chunk that fails to load costs the
 *   recording, never the events.
 */

export function useLiteTransport(runtime: ClientRuntime, flags: ProductFlagValues): boolean {
  return runtime === 'capacitor-android' && !flags.replay_android;
}

export interface LoaderDeps {
  readonly runtime: () => ClientRuntime;
  readonly flags: () => ProductFlagValues;
  readonly key: string;
  /** The capture origin (absolute; `<origin>/ingest` on the web). */
  readonly host: string;
  /** PostHog's app origin for links (`PUBLIC_POSTHOG_UI_HOST`). */
  readonly uiHost?: string;
  readonly userId: () => string | null;
  readonly origin: string;
  readonly online: () => boolean;
  readonly allowed: () => boolean;
  readonly importSdk: () => Promise<{
    createPostHogTransport: (o: PostHogTransportOptions) => AnalyticsTransport;
  }>;
  readonly importLite: () => Promise<typeof import('@ocopus/client-core/product-analytics')>;
  /** `PUBLIC_POSTHOG_REPLAY_SAMPLE` (web, PWA, Windows). */
  readonly replaySample?: number;
  /** The route the tab is on as the SDK loads (a kitchen display start isn't sampled). */
  readonly route?: () => string | null;
  readonly importReplay?: () => Promise<{
    replayExtensions: NonNullable<PostHogTransportOptions['replay']>['extensions'];
  }>;
  readonly sample?: SampleDeps;
}

export function createLoader(deps: LoaderDeps): () => Promise<AnalyticsTransport> {
  return async () => {
    const flags = deps.flags();
    const runtime = deps.runtime();
    if (useLiteTransport(runtime, flags)) {
      const lite = await deps.importLite();
      const ctx = { online: () => deps.allowed() && deps.online(), origin: deps.origin };
      return lite.createLiteTransport({
        key: deps.key,
        host: deps.host,
        online: ctx.online,
        sanitize: (e) => lite.sanitizeEvent(e, ctx),
      });
    }
    const sampled =
      !!deps.importReplay &&
      sampleReplay(
        replayRate(runtime, flags, deps.replaySample ?? 0),
        deps.route?.() ?? null,
        deps.sample,
      );
    const [{ createPostHogTransport }, replay] = await Promise.all([
      deps.importSdk(),
      sampled ? deps.importReplay!().catch(() => null) : null,
    ]);
    return createPostHogTransport({
      key: deps.key,
      apiHost: deps.host,
      uiHost: deps.uiHost,
      ...(replay && { replay: { extensions: replay.replayExtensions } }),
      userId: deps.userId() ?? '',
      flags,
      sanitize: { online: deps.online, origin: deps.origin, allowed: deps.allowed },
    });
  };
}

/** Resolves on the first pointerdown or keydown, or after `ms`. */
export function firstInteraction(ms = 10_000, target: EventTarget = globalThis): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      target.removeEventListener('pointerdown', done, true);
      target.removeEventListener('keydown', done, true);
      resolve();
    };
    const timer = setTimeout(done, ms);
    target.addEventListener('pointerdown', done, { capture: true, passive: true });
    target.addEventListener('keydown', done, { capture: true, passive: true });
  });
}

/**
 * The app builds: resolves once the till or the kitchen board has painted
 * its first real content (the `pos_menu_visible` / `kds_board_visible`
 * performance marks `markBoot` sets), or after `ms` on any other screen.
 */
export function afterBootMark(ms = 15_000): Promise<void> {
  const names = new Set(['pos_menu_visible', 'kds_board_visible']);
  return new Promise((resolve) => {
    let observer: PerformanceObserver | null = null;
    const done = () => {
      clearTimeout(timer);
      observer?.disconnect();
      resolve();
    };
    const timer = setTimeout(done, ms);
    try {
      if (performance.getEntriesByType('mark').some((e) => names.has(e.name))) return done();
      observer = new PerformanceObserver((list) => {
        if (list.getEntries().some((e) => names.has(e.name))) done();
      });
      observer.observe({ type: 'mark' });
    } catch {
      // No PerformanceObserver: the timer decides.
    }
  });
}
