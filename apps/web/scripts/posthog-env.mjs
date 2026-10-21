/**
 * The app builds' product analytics settings (PostHog plan §1.8): an app has
 * no server to answer `/ingest`, so with `PUBLIC_POSTHOG_KEY` set,
 * `PUBLIC_POSTHOG_HOST` must be an absolute https origin
 * (`https://eu.i.posthog.com`). `build-spa.mjs` fails on the problem this
 * returns; null when the settings are fine (or analytics is off).
 */
/** @param {Record<string, string | undefined>} env @returns {string | null} */
export function spaPosthogProblem(env) {
  const key = (env.PUBLIC_POSTHOG_KEY ?? '').trim();
  if (!key) return null;
  const host = (env.PUBLIC_POSTHOG_HOST ?? '').trim().replace(/\/+$/, '');
  if (!/^https:\/\/[^/]+$/.test(host)) {
    return 'PUBLIC_POSTHOG_KEY is set but PUBLIC_POSTHOG_HOST is not an absolute https origin (e.g. https://eu.i.posthog.com): the app builds have no /ingest.';
  }
  return null;
}
