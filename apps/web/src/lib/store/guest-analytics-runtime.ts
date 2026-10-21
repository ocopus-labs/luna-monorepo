import { page } from '$app/state';
import type { AnalyticsTransport, SanitizeContext } from '@ocopus/client-core/product-analytics';
import { publicEnv } from '$lib/env';
import { idle } from '$lib/perf/idle';
import type { PostHogTransportOptions } from '$lib/analytics/posthog-client';
import { guestRecordableRoute, sampleReplay, type SampleDeps } from '$lib/analytics/replay-policy';
import { GuestEngine } from './guest-analytics-engine';
import { guestAnalytics, type GuestSink } from './guest-analytics.svelte';

/**
 * The guest pages' transports (PostHog plan §1.12, PR 5), loaded by the
 * guest gate only after the page is idle. Its own chunk, so a guest page's
 * first render carries only the gate.
 *
 * - `lite`: the cookieless beacon (`createLiteTransport({ cookieless })`),
 *   every event through `sanitizeEvent` (route-template URLs).
 * - `sdk`: the same no-external slim SDK as the staff apps, in guest mode
 *   (never identified, `person_profiles: 'never'`, no flags). Replay is
 *   decided before the recorder is imported: `PUBLIC_POSTHOG_GUEST_REPLAY_SAMPLE`
 *   (0.05) per tab, and only when the tab starts on a menu.
 */

export interface GuestLoadOptions {
  readonly key: string;
  /** Absolute capture origin, or `<origin>/ingest`. */
  readonly host: string;
  readonly uiHost?: string;
  readonly replaySample: number;
  readonly route: () => string | null;
  /** Still allowed to send through the SDK (the guest's Allow holds). */
  readonly granted: () => boolean;
  readonly online?: () => boolean;
  readonly origin?: string;
  readonly importLite?: () => Promise<typeof import('@ocopus/client-core/product-analytics')>;
  readonly importSdk?: () => Promise<{
    createPostHogTransport: (o: PostHogTransportOptions) => AnalyticsTransport;
  }>;
  readonly importReplay?: () => Promise<{
    replayExtensions: NonNullable<PostHogTransportOptions['replay']>['extensions'];
  }>;
  readonly sample?: SampleDeps;
}

const navigatorOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false;

export async function loadGuestTransport(
  mode: 'lite' | 'sdk',
  o: GuestLoadOptions,
): Promise<AnalyticsTransport> {
  const online = o.online ?? navigatorOnline;
  const origin = o.origin ?? location.origin;
  if (mode === 'lite') {
    const lite = await (o.importLite ?? (() => import('@ocopus/client-core/product-analytics')))();
    const ctx: SanitizeContext = { online, origin, route: o.route };
    return lite.createLiteTransport({
      key: o.key,
      host: o.host,
      cookieless: true,
      lib: 'luna-guest',
      online,
      sanitize: (e) => lite.sanitizeEvent(e, ctx),
    });
  }
  const sampled = sampleReplay(o.replaySample, o.route(), {
    recordable: guestRecordableRoute,
    key: 'ocopus:guest-replay-sample',
    ...o.sample,
  });
  const [{ createPostHogTransport }, replay] = await Promise.all([
    (o.importSdk ?? (() => import('$lib/analytics/posthog-client')))(),
    sampled
      ? (o.importReplay ?? (() => import('$lib/analytics/replay')))().catch(() => null)
      : null,
  ]);
  return createPostHogTransport({
    key: o.key,
    apiHost: o.host,
    uiHost: o.uiHost,
    guest: true,
    userId: '',
    ...(replay && { replay: { extensions: replay.replayExtensions } }),
    sanitize: { online, origin, allowed: o.granted },
  });
}

/** After the first paint, at idle: the engine, loading transports with this page's env and route. */
export async function start(): Promise<GuestSink> {
  await new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  await idle();
  const env = publicEnv();
  return new GuestEngine({
    choice: () => guestAnalytics.choice,
    load: (mode) =>
      loadGuestTransport(mode, {
        key: env.PUBLIC_POSTHOG_KEY,
        host: env.PUBLIC_POSTHOG_HOST || `${location.origin}/ingest`,
        uiHost: env.PUBLIC_POSTHOG_UI_HOST,
        replaySample: env.PUBLIC_POSTHOG_GUEST_REPLAY_SAMPLE,
        route: () => page.route.id,
        granted: () => guestAnalytics.choice === 'granted',
      }),
  });
}
