import type { ProductEventFrom } from '@ocopus/domain/browser';

/**
 * The site's analytics sender (PostHog plan PR 5): PostHog's capture API
 * with no SDK, a few hundred bytes, in the one script every page loads.
 * Types come from the product-event catalog; the code is ours, because
 * client-core's lite transport (with its sanitiser and the catalog it
 * checks against) is several times this page's 1 KB JS budget.
 *
 * - No choice yet, or "No thanks": cookieless. PostHog's sentinel id
 *   (`$posthog_cookieless`, `$cookieless_mode: true`): nothing is stored on
 *   the device and PostHog counts the visit with a daily-salted hash of the
 *   address, user agent and host (needs "Cookieless server hash mode" on in
 *   the PostHog project). The user agent and host are its inputs.
 * - "Allow": the random id the prompt saved in `luna:analytics`
 *   (`{ v, granted, id }`, asked again when `v`, the privacy notice
 *   version, changes). Still no person profile.
 * - The URL is the page's path plus the allowlisted UTM keys; the referrer
 *   only its origin. Nothing about the person, no IP kept (project setting).
 * - JSON as `text/plain` through `sendBeacon` (the Plausible beacon sent
 *   `text/plain` too): no preflight, and it outlives the page. PostHog's
 *   capture endpoint reads the body as JSON whatever the type (posthog-js
 *   sends `text/plain` for its gzip bodies).
 */

export type SiteEvent = ProductEventFrom<'marketing'> | '$pageview';
export type Track = (event: SiteEvent, props?: Record<string, string>) => void;

/** Where the visitor's choice is kept. */
export const CHOICE_KEY = 'luna:analytics';
export const COOKIELESS = '$posthog_cookieless';

export interface Choice {
  v?: string;
  granted?: boolean;
  id?: string;
}

/** This device's answer (null: none, or storage blocked). */
export function readChoice(): Choice | null {
  try {
    return JSON.parse(localStorage[CHOICE_KEY]) as Choice | null;
  } catch {
    return null;
  }
}

/**
 * `track(event, props)`. `id` is the page's identity, read once at load
 * (an Allow takes effect from the next page), `page` its fixed
 * properties (`$current_url`, `$host`, `$pathname`, `$referring_domain`,
 * `$raw_user_agent`, `$process_person_profile: false`), built once by
 * site.ts. Sent with `navigator.sendBeacon`: a `text/plain` POST
 * (CORS-simple, no preflight) that survives the click leaving the page.
 */
export function beacon(
  key: string | undefined,
  /** PostHog's capture endpoint (`<host>/i/v0/e/`, from `data-ph-url`). */
  url: string | undefined,
  /** The kept random id (falsy: cookieless). */
  id: string | false | null | undefined,
  page: Record<string, unknown>,
): Track {
  return (event, props) => {
    if (!key) return;
    navigator.sendBeacon(
      url!,
      JSON.stringify({
        token: key,
        event,
        distinct_id: id || COOKIELESS,
        // `false` once there's an id: PostHog only hashes when it's truthy.
        properties: { ...props, ...page, $cookieless_mode: !id },
      }),
    );
  };
}
