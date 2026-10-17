import { isFakeAiActive } from './ai-provider-mode';

/**
 * Server-side kill switch for the assistant (compliance PR-1).
 *
 * The assistant sends business and guest data to third-party model providers.
 * Until those providers are named in the published privacy notice (and the
 * sub-processor list), no real business may use it, whatever a platform admin
 * enables in the panel. Two env vars, both fail-closed:
 *
 * - `AI_TENANT_ENABLE`: `all`, or a comma-separated list of business ids (an
 *   internal test business). Unset or anything else: the assistant is off for
 *   every business.
 * - `AI_PROVIDERS_DISCLOSED`: comma-separated provider slugs named in the
 *   published notice (`groq,cerebras,openrouter`). A provider not listed is
 *   never used, so enabling a new provider in the admin panel can't start
 *   sending data to it before the notice says so.
 *
 * `AI_PROVIDER_FAKE=1` (dev/test only) bypasses both: the scripted fake sends
 * nothing anywhere. Plain functions read per call, so tests can set the env.
 */

export const AI_TENANT_ENABLE_ENV = 'AI_TENANT_ENABLE';
export const AI_PROVIDERS_DISCLOSED_ENV = 'AI_PROVIDERS_DISCLOSED';

type Env = Record<string, string | undefined>;

function list(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Whether this business may use the assistant at all. */
export function aiTenantEnabled(
  restaurantId: string,
  env: Env = process.env,
): boolean {
  if (isFakeAiActive(env)) return true;
  const allowed = list(env[AI_TENANT_ENABLE_ENV]);
  if (allowed.some((v) => v.toLowerCase() === 'all')) return true;
  return allowed.includes(restaurantId);
}

/** The providers the published notice names (lower-cased slugs). */
export function disclosedProviders(env: Env = process.env): Set<string> {
  return new Set(
    list(env[AI_PROVIDERS_DISCLOSED_ENV]).map((s) => s.toLowerCase()),
  );
}

/**
 * The providers this business may send data to, after the kill switch:
 * none when the business isn't enabled, otherwise only disclosed ones.
 */
export function gateProviders<T extends { slug: string }>(
  restaurantId: string,
  providers: readonly T[],
  env: Env = process.env,
): T[] {
  if (isFakeAiActive(env)) return [...providers];
  if (!aiTenantEnabled(restaurantId, env)) return [];
  const disclosed = disclosedProviders(env);
  return providers.filter((p) => disclosed.has(p.slug.toLowerCase()));
}
