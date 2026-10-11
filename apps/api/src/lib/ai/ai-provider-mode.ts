/**
 * Which AI provider path this process may use (ai-assistant brief §10).
 *
 * `AI_PROVIDER_FAKE=1` swaps every provider for a scripted fake
 * (`modules/ai/testing/fake-provider.ts`) so tests, local development and the
 * screenshot harness exercise the real chat path — streaming, tool calls,
 * approvals, errors — without a single request to Groq, Cerebras or
 * OpenRouter. Same shape as `BILLING_GATEWAY=fake`.
 *
 * Two boot rules, both fail-closed:
 *  - the fake under `NODE_ENV=production` refuses to boot (a production
 *    assistant answering from a script is a correctness incident);
 *  - a *real* provider configured under `NODE_ENV=test` refuses to boot (a test
 *    run must never be able to spend provider tokens or send business data to
 *    a third party).
 *
 * Plain functions, no `@Injectable` (src/lib). Read per call so tests can set
 * the env.
 */

export const FAKE_AI_ENV = 'AI_PROVIDER_FAKE';

/**
 * Env vars whose presence means a real provider is reachable: the Cloudflare
 * gateway coordinates and each provider's own key. Mirrors
 * `modules/ai/provider-registry.ts` (`CF_*_ENV`, each `envVar`);
 * `ai-provider-mode.spec.ts` fails if the two drift.
 */
export const REAL_AI_PROVIDER_ENV_VARS = [
  'CF_AI_GATEWAY_ACCOUNT_ID',
  'CF_AI_GATEWAY_ID',
  'GROQ_API_KEY',
  'CEREBRAS_API_KEY',
  'OPENROUTER_API_KEY',
] as const;

type Env = Record<string, string | undefined>;

/** `AI_PROVIDER_FAKE` was asked for (`1` or `true`). */
export function wantsFakeAi(env: Env = process.env): boolean {
  const raw = (env[FAKE_AI_ENV] ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true';
}

/** The fake is in use: asked for, and not in production. */
export function isFakeAiActive(env: Env = process.env): boolean {
  return wantsFakeAi(env) && env.NODE_ENV !== 'production';
}

/** Any real provider configuration is present. */
export function realAiProviderConfigured(env: Env = process.env): string[] {
  return REAL_AI_PROVIDER_ENV_VARS.filter((name) => Boolean(env[name]));
}

/** Throws when the AI provider env breaks one of the two boot rules. */
export function assertAiProviderEnv(env: Env = process.env): void {
  if (wantsFakeAi(env) && env.NODE_ENV === 'production') {
    throw new Error(
      `${FAKE_AI_ENV} is set under NODE_ENV=production. The fake AI provider ` +
        'answers from a script and must never serve real businesses; unset it.',
    );
  }
  if (env.NODE_ENV === 'test') {
    const real = realAiProviderConfigured(env);
    if (real.length) {
      throw new Error(
        `A real AI provider is configured under NODE_ENV=test (${real.join(', ')}). ` +
          `Tests must never call AI providers: unset these and use ${FAKE_AI_ENV}=1.`,
      );
    }
  }
}
