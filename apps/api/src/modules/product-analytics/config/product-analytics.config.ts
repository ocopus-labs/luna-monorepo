/**
 * Product analytics env (PostHog plan §1.7, §2). Plain functions so
 * `validateEnv()` in `main.ts` can check them before Nest boots, and read
 * per call so tests can pass their own env.
 *
 * - `POSTHOG_KEY` unset → off: no client, no timers, nothing sent.
 * - `POSTHOG_KEY` under `NODE_ENV=test` → refuses to boot (a test run must
 *   never send anything to a third party), like `assertAiProviderEnv`.
 * - `POSTHOG_HOST` must be an https origin, always (a local stub sink for a
 *   bench uses a self-signed cert trusted with `NODE_EXTRA_CA_CERTS`).
 * - `POSTHOG_FLAGS_KEY` (a project secret key, `phs_…`, or a personal key
 *   with flag read access) turns on local flag evaluation; unset = every
 *   flag at its `PRODUCT_FLAGS` default.
 * - `POSTHOG_PERSONAL_API_KEY` + `POSTHOG_PROJECT_ID` (+ `POSTHOG_APP_HOST`,
 *   default `https://eu.posthog.com`) let the erasure job delete a staff
 *   member's person and events (PostHog plan PR 6). Independent of
 *   `POSTHOG_KEY`: events sent while capture was on must still be erasable
 *   after it is turned off. Unset = each erasure job fails at once with a
 *   clear error and a `user.analytics_erasure_failed` audit row. The key is
 *   refused under `NODE_ENV=test`, the project id must be numeric and the
 *   app host a bare https origin.
 */

export const DEFAULT_POSTHOG_HOST = 'https://eu.i.posthog.com';
export const DEFAULT_POSTHOG_APP_HOST = 'https://eu.posthog.com';

type Env = Record<string, string | undefined>;

export interface ProductAnalyticsConfig {
  /** Project API key (`phc_…`), public by design. */
  readonly key: string;
  /** Ingestion origin, no trailing slash. */
  readonly host: string;
  /** Local flag evaluation credential; null = defaults only. */
  readonly flagsKey: string | null;
}

function value(env: Env, name: string): string | null {
  const v = env[name]?.trim();
  return v ? v : null;
}

function httpsOrigin(env: Env, name: string, fallback: string): string {
  const raw = value(env, name) ?? fallback;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} is not a URL (${raw}).`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(
      `${name} must be a bare origin (no credentials, query or hash).`,
    );
  }
  if (url.protocol !== 'https:') {
    throw new Error(
      `${name} must use https (got ${url.protocol}//${url.host}).`,
    );
  }
  return url.origin;
}

function hostOf(env: Env): string {
  return httpsOrigin(env, 'POSTHOG_HOST', DEFAULT_POSTHOG_HOST);
}

/** What the person-delete job needs (PostHog's private API). */
export interface PersonDeleteConfig {
  /** Personal API key (`phx_…`) with `person:write` only. */
  readonly personalKey: string;
  /** Numeric project id. */
  readonly projectId: string;
  /** PostHog app origin (not the ingestion host), no trailing slash. */
  readonly appHost: string;
}

/** Throws when a set person-delete variable breaks a boot rule. */
function assertPersonDeleteEnv(env: Env): void {
  if (value(env, 'POSTHOG_PERSONAL_API_KEY') && env.NODE_ENV === 'test') {
    throw new Error(
      'POSTHOG_PERSONAL_API_KEY is set under NODE_ENV=test. Tests must never ' +
        'call PostHog: unset it.',
    );
  }
  const projectId = value(env, 'POSTHOG_PROJECT_ID');
  if (projectId && !/^\d+$/.test(projectId)) {
    throw new Error(
      `POSTHOG_PROJECT_ID must be the numeric project id (got ${projectId}).`,
    );
  }
  if (value(env, 'POSTHOG_APP_HOST')) {
    httpsOrigin(env, 'POSTHOG_APP_HOST', DEFAULT_POSTHOG_APP_HOST);
  }
}

/**
 * The person-delete config, or the reason it can't run (both unset is not a
 * boot error: erasure jobs fail with this reason instead).
 */
export function personDeleteConfig(
  env: Env = process.env,
): { config: PersonDeleteConfig } | { error: string } {
  try {
    assertPersonDeleteEnv(env);
  } catch (err) {
    return { error: (err as Error).message };
  }
  const personalKey = value(env, 'POSTHOG_PERSONAL_API_KEY');
  const projectId = value(env, 'POSTHOG_PROJECT_ID');
  if (!personalKey || !projectId) {
    return {
      error:
        'PostHog person delete is not configured: set POSTHOG_PERSONAL_API_KEY ' +
        '(person:write) and POSTHOG_PROJECT_ID, then re-queue the erasure ' +
        '(docs/compliance/posthog.md).',
    };
  }
  return {
    config: {
      personalKey,
      projectId,
      appHost: httpsOrigin(env, 'POSTHOG_APP_HOST', DEFAULT_POSTHOG_APP_HOST),
    },
  };
}

/**
 * True when this API has nothing to do with PostHog at all: none of
 * `POSTHOG_KEY`, `POSTHOG_PERSONAL_API_KEY`, `POSTHOG_PROJECT_ID` is set
 * (dev, test, CI, production before go-live). Erasure jobs then complete as
 * a no-op instead of flagging every erasure as failed.
 */
export function postHogFullyOff(env: Env = process.env): boolean {
  return (
    !value(env, 'POSTHOG_KEY') &&
    !value(env, 'POSTHOG_PERSONAL_API_KEY') &&
    !value(env, 'POSTHOG_PROJECT_ID')
  );
}

/**
 * A boot warning (never a refusal) when PostHog is partly configured, so
 * staff erasures here would be flagged as failed at PostHog; null otherwise.
 */
export function personDeleteWarning(env: Env = process.env): string | null {
  if (postHogFullyOff(env)) return null;
  const cfg = personDeleteConfig(env);
  if (!('error' in cfg)) return null;
  return (
    `${cfg.error} Until then every staff erasure here records ` +
    'user.analytics_erasure_failed (PostHog is partly configured).'
  );
}

/** Throws when the product analytics env would break a boot rule. */
export function assertProductAnalyticsEnv(env: Env = process.env): void {
  assertPersonDeleteEnv(env);
  if (!value(env, 'POSTHOG_KEY')) return;
  if (env.NODE_ENV === 'test') {
    throw new Error(
      'POSTHOG_KEY is set under NODE_ENV=test. Tests must never send product ' +
        'analytics to a third party: unset it.',
    );
  }
  hostOf(env);
}

/** The client config, or null when product analytics is off. */
export function productAnalyticsConfig(
  env: Env = process.env,
): ProductAnalyticsConfig | null {
  const key = value(env, 'POSTHOG_KEY');
  if (!key) return null;
  assertProductAnalyticsEnv(env);
  return { key, host: hostOf(env), flagsKey: value(env, 'POSTHOG_FLAGS_KEY') };
}
