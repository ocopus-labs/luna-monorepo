import posthog from 'posthog-js/dist/module.slim.no-external';
import type { ProductFlagValues } from '@ocopus/domain/browser';
import {
  sanitizeEvent,
  type AnalyticsTransport,
  type CaptureLike,
  type SanitizeContext,
} from '@ocopus/client-core/product-analytics';
import { clearPostHogStorage } from './gate';

/**
 * The full PostHog SDK (PostHog plan §1.1–§1.2), reached only through a
 * dynamic `import()` once the gate allows it: never in the first screen's
 * JS (the web build's bundle guard fails otherwise).
 *
 * `module.slim.no-external`: the SDK core without any extension (about half
 * the default bundle) and never loading a script from PostHog's CDN (the
 * Windows app's CSP allows only its own scripts, and nothing third-party
 * runs on a till). PR 4 adds the replay and error extensions it needs.
 *
 * Everything automatic is off: autocapture, rage and dead clicks, heatmaps,
 * page views and page leaves, surveys, web experiments, performance, replay,
 * exception autocapture, the `/flags` call (flags come evaluated from the
 * API on the business context). The app sends page views itself, with the
 * route template, and every event passes `sanitizeEvent` in `before_send`.
 */

export interface PostHogTransportOptions {
  readonly key: string;
  /** Absolute capture origin (`https://eu.i.posthog.com`), or `<origin>/ingest` on the web. */
  readonly apiHost: string;
  readonly userId: string;
  readonly flags?: ProductFlagValues;
  readonly sanitize: Pick<SanitizeContext, 'online' | 'origin'> & {
    /** The gate still allows sending (consent, not impersonated, …). */
    readonly allowed: () => boolean;
  };
}

export function createPostHogTransport(opts: PostHogTransportOptions): AnalyticsTransport {
  let stopped = false;
  const ctx: SanitizeContext = {
    online: () => !stopped && opts.sanitize.allowed() && opts.sanitize.online(),
    origin: opts.sanitize.origin,
  };
  posthog.init(opts.key, {
    api_host: opts.apiHost,
    ui_host: null,
    persistence: 'localStorage',
    person_profiles: 'identified_only',
    bootstrap: {
      distinctID: opts.userId,
      isIdentifiedID: true,
      ...(opts.flags && { featureFlags: { ...opts.flags } }),
    },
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
    disable_session_recording: true,
    enable_recording_console_log: false,
    disable_scroll_properties: true,
    save_referrer: false,
    save_campaign_params: false,
    mask_all_text: true,
    mask_all_element_attributes: true,
    mask_personal_data_properties: true,
    custom_personal_data_properties: ['token', 'code', 'returnTo', 'invite', 't', 'lang'],
    before_send: (event) =>
      event
        ? (sanitizeEvent(event as unknown as CaptureLike, ctx) as unknown as typeof event)
        : null,
  });

  return {
    capture(name, props, at) {
      if (stopped) return;
      posthog.capture(name, props, { timestamp: at });
    },
    identify(userId, person) {
      if (posthog.get_distinct_id() !== userId) posthog.reset();
      posthog.identify(userId, { ...person });
    },
    group(businessId, props) {
      posthog.group('business', businessId, { ...props });
    },
    reset() {
      posthog.reset();
    },
    optOut() {
      stopped = true;
      // reset() clears the stored consent too, so it goes first (posthog-js docs).
      posthog.reset({ resetDeviceID: true });
      posthog.opt_out_capturing();
      clearPostHogStorage();
    },
    optIn() {
      stopped = false;
      posthog.opt_in_capturing();
    },
  };
}
