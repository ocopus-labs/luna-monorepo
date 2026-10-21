import posthog from 'posthog-js/dist/module.slim.no-external';
import type { PostHogConfig } from 'posthog-js/dist/module.slim.no-external';
import type { ProductFlagValues } from '@ocopus/domain/browser';
import {
  sanitizeEvent,
  type AnalyticsTransport,
  type CaptureLike,
  type SanitizeContext,
} from '@ocopus/client-core/product-analytics';
import { clearPostHogStorage } from './gate';
import { guestRecordableRoute } from './replay-policy';
import {
  REPLAY_BLOCK_SELECTOR,
  createReplayControl,
  watchPrivateDom,
  type ReplayControl,
} from './replay-control';

/**
 * The full PostHog SDK (PostHog plan §1.1–§1.2), reached only through a
 * dynamic `import()` once the gate allows it: never in the first screen's
 * JS (the web build's bundle guard fails otherwise).
 *
 * `module.slim.no-external`: the SDK core without any extension (about half
 * the default bundle) and never loading a script from PostHog's CDN (the
 * Windows app's CSP allows only its own scripts, and nothing third-party
 * runs on a till). A sampled session (PR 4) also gets the replay
 * extension and the recorder from `./replay`, passed in at init.
 *
 * Everything automatic is off: autocapture, rage and dead clicks, heatmaps,
 * page views and page leaves, surveys, web experiments, performance,
 * console logs, the SDK's exception autocapture (the app's own listener
 * reports errors through the gate, `./errors`), the `/flags` call and the
 * remote config fetch (flags come evaluated from the API on the business
 * context; a sampled session's replay settings are set here). The app
 * sends page views itself, with the route template, and every event,
 * replay snapshots included, passes `sanitizeEvent` in `before_send`.
 *
 * Opted out by default (`opt_out_capturing_by_default`) and opted in right
 * after init: the gate only gets here for a person who consented, so the
 * SDK never captures on its own say-so (and `reset()`, which clears the
 * stored opt-in, is always followed by opting in again before a capture).
 */

/** The config snapshot (PostHog `defaults`) we build on; every override below still wins. */
export const POSTHOG_DEFAULTS = '2026-05-30' as const;

export interface PostHogTransportOptions {
  readonly key: string;
  /** Absolute capture origin (`https://eu.i.posthog.com`, a managed proxy), or `<origin>/ingest`. */
  readonly apiHost: string;
  /** PostHog's app (`https://eu.posthog.com`), for links when `apiHost` is a proxy. */
  readonly uiHost?: string;
  /** The staff person (empty for a guest). */
  readonly userId: string;
  /**
   * A guest who chose Allow on a guest page (PR 5): never identified
   * (`person_profiles: 'never'`, no bootstrap id; the SDK keeps a random
   * anonymous id in localStorage), no flags, and recorded only on the menus
   * (`guestRecordableRoute`).
   */
  readonly guest?: boolean;
  readonly flags?: ProductFlagValues;
  readonly sanitize: Pick<SanitizeContext, 'online' | 'origin'> & {
    /** The gate still allows sending (consent, not impersonated, …). */
    readonly allowed: () => boolean;
  };
  /** A sampled session: `./replay`'s extensions (the recorder is registered by importing it). */
  readonly replay?: { readonly extensions: NonNullable<PostHogConfig['__extensionClasses']> };
  /** Tests: the private-screen watcher (default: the page's DOM). */
  readonly watchPrivate?: Parameters<typeof createReplayControl>[1]['watchPrivate'];
}

/**
 * Every attribute the recorder sees is masked except these (layout and
 * state only): an `href`, `src`, `title`, `alt`, `aria-label`, `placeholder`,
 * `value` or `data-*` can carry a slug, an id, a name or an amount.
 */
const REPLAY_KEPT_ATTRIBUTES = new Set([
  'class',
  'style',
  'role',
  'type',
  'rel',
  'media',
  'disabled',
  'hidden',
  'width',
  'height',
  'viewbox',
  'd',
  'fill',
  'stroke',
  'stroke-width',
  'points',
  'tabindex',
  'dir',
  'lang',
  'xmlns',
  'colspan',
  'rowspan',
  'data-state',
  'data-slot',
  'data-side',
  'data-orientation',
  'data-private',
  'aria-hidden',
  'aria-expanded',
  'aria-selected',
  'aria-checked',
  'aria-pressed',
  'aria-disabled',
  'aria-current',
]);

export function maskReplayAttribute(name: string, value: string): string {
  const n = name.toLowerCase();
  // `rr_*` are the recorder's own layout notes (a blocked element's size and place).
  if (REPLAY_KEPT_ATTRIBUTES.has(n) || n.startsWith('rr_')) return value;
  // `_cssText` is the stylesheet the recorder inlined for a `<link>`: our own
  // CSS (tokens and utilities, no data). Masked, the replay has no styles.
  if (n === '_csstext') return value;
  // Our own built assets (stylesheets the recorder didn't inline) stay
  // loadable. The recorder hands us absolute URLs.
  if ((n === 'href' || n === 'src') && /^(?:https?:\/\/[^/?#]+)?\/_app\/[\w./-]+$/.test(value)) {
    return value;
  }
  return value ? '*' : value;
}

/** A sampled session's replay settings, normally fetched from PostHog; set locally instead. */
function preloadReplayConfig(key: string): void {
  const g = globalThis as { _POSTHOG_REMOTE_CONFIG?: Record<string, { config: unknown }> };
  g._POSTHOG_REMOTE_CONFIG = {
    ...g._POSTHOG_REMOTE_CONFIG,
    [key]: {
      config: {
        hasFeatureFlags: false,
        supportedCompression: ['gzip-js'],
        capturePerformance: false,
        autocaptureExceptions: false,
        heatmaps: false,
        surveys: false,
        sessionRecording: {
          endpoint: '/s/',
          consoleLogRecordingEnabled: false,
          recordCanvas: false,
          networkPayloadCapture: null,
          minimumDurationMilliseconds: 2_000,
          linkedFlag: null,
          urlTriggers: [],
          eventTriggers: [],
          urlBlocklist: [],
        },
      },
    },
  };
}

/** The `posthog.init` options (exported for the defaults/overrides test). */
export function posthogConfig(
  opts: PostHogTransportOptions,
  beforeSend: (event: CaptureLike) => CaptureLike | null,
): Partial<PostHogConfig> {
  return {
    defaults: POSTHOG_DEFAULTS,
    api_host: opts.apiHost,
    ui_host: opts.uiHost || null,
    persistence: 'localStorage',
    person_profiles: opts.guest ? 'never' : 'identified_only',
    opt_out_capturing_by_default: true,
    ...(!opts.guest && {
      bootstrap: {
        distinctID: opts.userId,
        isIdentifiedID: true,
        ...(opts.flags && { featureFlags: { ...opts.flags } }),
      },
    }),
    advanced_disable_flags: true,
    disable_external_dependency_loading: true,
    autocapture: false,
    rageclick: false,
    capture_dead_clicks: false,
    enable_heatmaps: false,
    capture_heatmaps: false,
    capture_pageview: false,
    capture_pageleave: false,
    disable_surveys: true,
    disable_product_tours: true,
    disable_conversations: true,
    disable_web_experiments: true,
    capture_performance: false,
    capture_exceptions: false,
    // The controller starts it (sampled sessions only), never the SDK.
    disable_session_recording: true,
    enable_recording_console_log: false,
    disable_scroll_properties: true,
    save_referrer: false,
    save_campaign_params: false,
    mask_all_text: true,
    mask_all_element_attributes: true,
    mask_personal_data_properties: true,
    custom_personal_data_properties: ['token', 'code', 'returnTo', 'invite', 't', 'lang'],
    session_recording: {
      maskAllInputs: true,
      maskTextSelector: '*',
      blockSelector: REPLAY_BLOCK_SELECTOR,
      maskAttributeFn: maskReplayAttribute,
      recordCrossOriginIframes: false,
      recordHeaders: false,
      recordBody: false,
      streamNetworkBody: false,
      captureJsonLd: false,
      collectFonts: false,
      maskCapturedNetworkRequestFn: () => null,
    },
    ...(opts.replay && { __extensionClasses: { ...opts.replay.extensions } }),
    before_send: (event) =>
      event ? (beforeSend(event as unknown as CaptureLike) as unknown as typeof event) : null,
  };
}

export function createPostHogTransport(opts: PostHogTransportOptions): AnalyticsTransport {
  let stopped = false;
  let route: string | null = null;
  const ctx: SanitizeContext = {
    online: () => !stopped && opts.sanitize.allowed() && opts.sanitize.online(),
    origin: opts.sanitize.origin,
    route: () => route,
  };
  if (opts.replay) preloadReplayConfig(opts.key);
  posthog.init(
    opts.key,
    posthogConfig(opts, (e) => sanitizeEvent(e, ctx)),
  );
  const optIn = () => {
    if (!stopped && !posthog.has_opted_in_capturing()) {
      posthog.opt_in_capturing({ captureEventName: false });
    }
  };
  optIn();

  let control: ReplayControl | null = null;
  if (opts.replay) {
    control = createReplayControl(
      {
        start: () => posthog.startSessionRecording(),
        stop: () => posthog.stopSessionRecording(),
      },
      {
        watchPrivate: opts.watchPrivate ?? watchPrivateDom(),
        ...(opts.guest && { recordable: guestRecordableRoute }),
      },
    );
  }

  return {
    capture(name, props, at) {
      if (stopped) return;
      posthog.capture(name, props, { timestamp: at });
    },
    identify(userId, person) {
      // A guest is never identified.
      if (opts.guest) return;
      // reset() clears the stored opt-in too: opt in again after it, never before.
      if (posthog.get_distinct_id() !== userId) posthog.reset();
      optIn();
      posthog.identify(userId, { ...person });
    },
    group(businessId, props) {
      if (opts.guest) return;
      posthog.group('business', businessId, { ...props });
    },
    reset() {
      control?.context({ allowed: false, route });
      posthog.reset();
    },
    optOut() {
      stopped = true;
      control?.context({ allowed: false, route });
      // reset() clears the stored consent too, so it goes first (posthog-js docs).
      posthog.reset({ resetDeviceID: true });
      posthog.opt_out_capturing();
      // The `defaults` snapshot debounces storage writes (250 ms): stop
      // persisting first, so a pending write can't put the ids back.
      posthog.set_config({ disable_persistence: true });
      clearPostHogStorage();
    },
    optIn() {
      stopped = false;
      posthog.set_config({ disable_persistence: false });
      posthog.opt_in_capturing({ captureEventName: false });
    },
    replayContext(next) {
      route = next.route;
      control?.context({ allowed: next.allowed && !stopped, route: next.route });
    },
  };
}
