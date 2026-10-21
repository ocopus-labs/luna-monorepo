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
 */

export const DEFAULT_POSTHOG_HOST = 'https://eu.i.posthog.com';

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

function hostOf(env: Env): string {
  const raw = value(env, 'POSTHOG_HOST') ?? DEFAULT_POSTHOG_HOST;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`POSTHOG_HOST is not a URL (${raw}).`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(
      'POSTHOG_HOST must be a bare origin (no credentials, query or hash).',
    );
  }
  if (url.protocol !== 'https:') {
    throw new Error(
      `POSTHOG_HOST must use https (got ${url.protocol}//${url.host}).`,
    );
  }
  return url.origin;
}

/** Throws when the product analytics env would break a boot rule. */
export function assertProductAnalyticsEnv(env: Env = process.env): void {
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
