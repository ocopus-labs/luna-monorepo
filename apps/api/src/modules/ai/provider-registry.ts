/**
 * AI provider registry.
 *
 * Every provider is reached through Cloudflare AI Gateway, which is a pure
 * BYOK proxy: we send our own provider key as the Bearer token and Cloudflare
 * adds caching, rate limiting and per-request analytics at no cost. The 5%
 * Cloudflare markup applies only to their Unified Billing path, which we do
 * not use.
 *
 * Every provider below speaks the OpenAI wire format, so a single
 * `createOpenAICompatible` client covers all of them and swapping gateways
 * later is a baseURL change rather than a code change.
 *
 * Ordering matters — `fallbackOrder` is the rung order the chat service walks
 * when a provider is disabled, unconfigured or failing. Groq and Cerebras sit
 * in front of OpenRouter because OpenRouter's free tier is globally capped at
 * 20 req/min and 50 req/day per account, which cannot carry tenant traffic.
 */

export type AiModality = 'text' | 'transcription' | 'speech';

export interface AiProviderDefinition {
  /** Stable id — matches AiProvider.slug and the Cloudflare gateway path segment. */
  slug: string;
  label: string;
  /** Env var holding this provider's own API key, sent as the Bearer token. */
  envVar: string;
  modalities: AiModality[];
  /** Lower runs first. */
  fallbackOrder: number;
  /**
   * Hard cap on tools per request. Groq rejects >128 with
   * `'tools' : maximum number of items is 128`. Set a little under each
   * provider's real limit so a tool added later doesn't silently break chat.
   */
  maxTools: number;
  /**
   * Models to seed when the catalog has never been synced. OpenRouter is
   * synced live from its models API instead (see model-catalog.service.ts);
   * Groq and Cerebras publish no free/paid flag, so their free-tier models
   * are listed here explicitly.
   */
  seedModels: SeedModel[];
  /** Docs URL surfaced in the admin panel next to the missing-key warning. */
  keyUrl: string;
  notes?: string;
}

export interface SeedModel {
  modelId: string;
  label: string;
  modality: AiModality;
  isFree: boolean;
  contextWindow?: number;
  supportsTools: boolean;
  isDefault?: boolean;
}

/** Cloudflare gateway coordinates. Both required before any provider resolves. */
export const CF_ACCOUNT_ENV = 'CF_AI_GATEWAY_ACCOUNT_ID';
export const CF_GATEWAY_ENV = 'CF_AI_GATEWAY_ID';
/**
 * Token for an Authenticated Gateway. Cloudflare enables authentication by
 * default on the auto-created `default` gateway, in which case every request
 * needs this alongside the provider key. Optional — gateways with
 * authentication turned off do not need it, and sending it anyway is harmless.
 */
export const CF_TOKEN_ENV = 'CF_AIG_TOKEN';

export const AI_PROVIDERS: AiProviderDefinition[] = [
  {
    slug: 'groq',
    label: 'Groq',
    envVar: 'GROQ_API_KEY',
    modalities: ['text', 'transcription'],
    fallbackOrder: 10,
    maxTools: 120,
    keyUrl: 'https://console.groq.com/keys',
    notes:
      'Free tier, high throughput. Primary rung — most generous free limits of the three.',
    seedModels: [
      {
        modelId: 'llama-3.3-70b-versatile',
        label: 'Llama 3.3 70B Versatile',
        modality: 'text',
        isFree: true,
        contextWindow: 131072,
        supportsTools: true,
        isDefault: true,
      },
      {
        modelId: 'openai/gpt-oss-120b',
        label: 'GPT-OSS 120B',
        modality: 'text',
        isFree: true,
        contextWindow: 131072,
        supportsTools: true,
      },
      {
        modelId: 'llama-3.1-8b-instant',
        label: 'Llama 3.1 8B Instant',
        modality: 'text',
        isFree: true,
        contextWindow: 131072,
        supportsTools: true,
      },
      {
        modelId: 'whisper-large-v3-turbo',
        label: 'Whisper Large v3 Turbo',
        modality: 'transcription',
        isFree: true,
        supportsTools: false,
      },
    ],
  },
  {
    slug: 'cerebras',
    label: 'Cerebras',
    envVar: 'CEREBRAS_API_KEY',
    modalities: ['text'],
    fallbackOrder: 20,
    maxTools: 120,
    keyUrl: 'https://cloud.cerebras.ai',
    notes: 'Free tier, very low latency. Second rung.',
    seedModels: [
      {
        modelId: 'gpt-oss-120b',
        label: 'GPT-OSS 120B',
        modality: 'text',
        isFree: true,
        contextWindow: 131072,
        supportsTools: true,
        isDefault: true,
      },
      {
        modelId: 'llama-3.3-70b',
        label: 'Llama 3.3 70B',
        modality: 'text',
        isFree: true,
        contextWindow: 131072,
        supportsTools: true,
      },
      {
        modelId: 'qwen-3-32b',
        label: 'Qwen 3 32B',
        modality: 'text',
        isFree: true,
        contextWindow: 131072,
        supportsTools: true,
      },
    ],
  },
  {
    slug: 'openrouter',
    label: 'OpenRouter',
    envVar: 'OPENROUTER_API_KEY',
    modalities: ['text'],
    fallbackOrder: 30,
    maxTools: 120,
    keyUrl: 'https://openrouter.ai/keys',
    notes:
      'Every request is routed to zero-data-retention endpoints only, so models without one (stealth/preview models) are refused. Free models are capped at 20 req/min and 50 req/day per account until $10 of credits are bought (then 1000/day); paid ZDR models need credits.',
    // Synced live from https://openrouter.ai/api/v1/models: tool-capable
    // models that are free, or paid with an endpoint in /endpoints/zdr.
    seedModels: [
      {
        modelId: 'openrouter/free',
        label: 'OpenRouter Auto (free)',
        modality: 'text',
        isFree: true,
        contextWindow: 200000,
        supportsTools: true,
        isDefault: true,
      },
    ],
  },
];

export const PROVIDERS_BY_SLUG = new Map(AI_PROVIDERS.map((p) => [p.slug, p]));

/**
 * Base URL for a provider through the Cloudflare gateway.
 * Returns null when the gateway coordinates are not configured, which the
 * admin panel surfaces as a setup prompt rather than a runtime error.
 *
 * The `/v1` suffix is what makes the path OpenAI-compatible — Cloudflare
 * forwards `<base>/chat/completions` to the upstream provider unchanged.
 */
export function resolveBaseUrl(slug: string): string | null {
  const accountId = process.env[CF_ACCOUNT_ENV];
  const gatewayId = process.env[CF_GATEWAY_ENV];
  if (!accountId || !gatewayId) return null;
  if (!PROVIDERS_BY_SLUG.has(slug)) return null;
  return `https://gateway.ai.cloudflare.com/v1/${accountId}/${gatewayId}/${slug}/v1`;
}

/** The provider's own API key from env, or null when unset. */
export function resolveApiKey(slug: string): string | null {
  const def = PROVIDERS_BY_SLUG.get(slug);
  if (!def) return null;
  return process.env[def.envVar] || null;
}

export function isGatewayConfigured(): boolean {
  return !!(process.env[CF_ACCOUNT_ENV] && process.env[CF_GATEWAY_ENV]);
}

/**
 * Extra headers every gateway request needs. Carries the Authenticated Gateway
 * token when one is configured; the provider's own key is sent separately as
 * the standard `Authorization: Bearer`.
 */
export function gatewayHeaders(): Record<string, string> {
  const token = process.env[CF_TOKEN_ENV];
  return {
    ...GATEWAY_PRIVACY_HEADERS,
    ...(token ? { 'cf-aig-authorization': `Bearer ${token}` } : {}),
  };
}

/**
 * Sent on every gateway request (compliance PR-1). Cloudflare AI Gateway logs
 * each request with its prompt and response by default; `cf-aig-collect-log:
 * false` skips the log for this request whatever the gateway's setting, and
 * `cf-aig-skip-cache` keeps a response from being served from (or relied on
 * in) the gateway cache, which is off by default anyway.
 * https://developers.cloudflare.com/ai-gateway/observability/logging/ and
 * https://developers.cloudflare.com/ai-gateway/features/caching/
 */
export const GATEWAY_PRIVACY_HEADERS: Readonly<Record<string, string>> = {
  'cf-aig-collect-log': 'false',
  'cf-aig-skip-cache': 'true',
};

/**
 * Provider-specific request body additions for data protection
 * (compliance PR-1), applied by `AiProviderService.getClient`.
 *
 * - OpenRouter: route only to endpoints that neither store prompts
 *   non-transiently nor train on them (`data_collection: "deny"`) and that
 *   have a Zero Data Retention policy (`zdr: true`). Both filters apply to
 *   fallbacks too, so fallbacks stay on; a request no compliant endpoint can
 *   serve fails, and the chat service moves to the next provider.
 *   https://openrouter.ai/docs/features/provider-routing
 * - Groq and Cerebras take no per-request flag. Groq keeps no inference data
 *   by default but may log for abuse monitoring up to 30 days unless Zero
 *   Data Retention is switched on in the organisation's Data Controls
 *   (https://console.groq.com/docs/your-data); Cerebras states it retains no
 *   inputs or outputs. Both are account settings: see docs/DATA-COMPLIANCE-AUDIT.md.
 */
export function providerPrivacyBody(slug: string): Record<string, unknown> {
  if (slug === 'openrouter') {
    return { provider: { data_collection: 'deny', zdr: true } };
  }
  return {};
}

export function isGatewayAuthenticated(): boolean {
  return !!process.env[CF_TOKEN_ENV];
}
