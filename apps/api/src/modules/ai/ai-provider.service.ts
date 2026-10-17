import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { isFakeAiActive } from 'src/lib/ai';
import {
  FAKE_PROVIDER,
  FAKE_PROVIDER_SLUG,
  createFakeModel,
} from './testing/fake-provider';
import {
  AI_PROVIDERS,
  PROVIDERS_BY_SLUG,
  CF_TOKEN_ENV,
  gatewayHeaders,
  isGatewayConfigured,
  providerPrivacyBody,
  resolveApiKey,
  resolveBaseUrl,
  type AiProviderDefinition,
} from './provider-registry';

/**
 * Health of a provider as the admin panel sees it. Derived state — only
 * HEALTHY / ERROR are persisted; the rest are computed from env on every read
 * so the panel never shows a stale "healthy" for a provider whose key was
 * pulled from the environment.
 */
export type ProviderStatus =
  | 'GATEWAY_UNCONFIGURED'
  | 'NO_KEY'
  | 'DISABLED'
  | 'UNTESTED'
  | 'HEALTHY'
  | 'ERROR';

export interface ProviderView {
  slug: string;
  label: string;
  modalities: string[];
  enabled: boolean;
  status: ProviderStatus;
  /** Name of the env var holding the key, so the panel can name what's missing. */
  envVar: string;
  hasKey: boolean;
  keyUrl: string;
  notes?: string;
  lastError: string | null;
  lastCheckAt: Date | null;
  modelCount: number;
  fallbackOrder: number;
}

@Injectable()
export class AiProviderService {
  private readonly logger = new Logger(AiProviderService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Ensure every registry provider has a row. Called on module init so the
   * admin panel is populated on a fresh install without a seed script.
   */
  async syncRegistry(): Promise<void> {
    for (const def of AI_PROVIDERS) {
      await this.prisma.aiProvider.upsert({
        where: { slug: def.slug },
        create: {
          slug: def.slug,
          label: def.label,
          modalities: def.modalities,
          enabled: false,
        },
        // Label/modalities are registry-owned; `enabled` is operator-owned and
        // must survive a redeploy, so it is deliberately not updated here.
        update: { label: def.label, modalities: def.modalities },
      });
    }
  }

  async list(): Promise<ProviderView[]> {
    const rows = await this.prisma.aiProvider.findMany({
      include: { _count: { select: { models: true } } },
    });
    const bySlug = new Map(rows.map((r) => [r.slug, r]));

    return AI_PROVIDERS.map((def) => {
      const row = bySlug.get(def.slug);
      return this.toView(def, row);
    }).sort((a, b) => a.fallbackOrder - b.fallbackOrder);
  }

  private toView(
    def: AiProviderDefinition,
    row?: {
      enabled: boolean;
      status: string;
      lastError: string | null;
      lastCheckAt: Date | null;
      _count?: { models: number };
    },
  ): ProviderView {
    const hasKey = !!resolveApiKey(def.slug);
    return {
      slug: def.slug,
      label: def.label,
      modalities: def.modalities,
      enabled: row?.enabled ?? false,
      status: this.deriveStatus(def.slug, row?.enabled ?? false, row?.status),
      envVar: def.envVar,
      hasKey,
      keyUrl: def.keyUrl,
      notes: def.notes,
      lastError: row?.lastError ?? null,
      lastCheckAt: row?.lastCheckAt ?? null,
      modelCount: row?._count?.models ?? 0,
      fallbackOrder: def.fallbackOrder,
    };
  }

  /**
   * Env-derived conditions outrank the persisted status: a provider whose key
   * was removed reads NO_KEY even if its last health check passed.
   */
  private deriveStatus(
    slug: string,
    enabled: boolean,
    persisted?: string,
  ): ProviderStatus {
    if (!isGatewayConfigured()) return 'GATEWAY_UNCONFIGURED';
    if (!resolveApiKey(slug)) return 'NO_KEY';
    if (!enabled) return 'DISABLED';
    if (persisted === 'HEALTHY' || persisted === 'ERROR') return persisted;
    return 'UNTESTED';
  }

  async setEnabled(slug: string, enabled: boolean): Promise<ProviderView> {
    const def = PROVIDERS_BY_SLUG.get(slug);
    if (!def) throw new NotFoundException(`Unknown AI provider: ${slug}`);

    const row = await this.prisma.aiProvider.update({
      where: { slug },
      data: { enabled },
      include: { _count: { select: { models: true } } },
    });
    return this.toView(def, row);
  }

  /**
   * Build an OpenAI-compatible client pointed at this provider's Cloudflare
   * gateway path. Returns null when the gateway or the key is unconfigured.
   */
  getClient(
    slug: string,
  ): ((modelId: string) => Exclude<LanguageModel, string>) | null {
    // AI_PROVIDER_FAKE=1 (dev/test only): a scripted in-process model, so no
    // request ever reaches a real provider.
    if (isFakeAiActive()) {
      return slug === FAKE_PROVIDER_SLUG
        ? (modelId: string) => createFakeModel(modelId)
        : null;
    }
    const baseURL = resolveBaseUrl(slug);
    const apiKey = resolveApiKey(slug);
    if (!baseURL || !apiKey) return null;
    const privacy = providerPrivacyBody(slug);
    return createOpenAICompatible({
      name: slug,
      baseURL,
      apiKey,
      // Gateway logging off for every request (compliance PR-1).
      headers: gatewayHeaders(),
      // Provider data-retention/training filters (OpenRouter), merged over
      // whatever the SDK built so a caller can't drop them.
      transformRequestBody: (body: Record<string, unknown>) =>
        Object.keys(privacy).length ? { ...body, ...privacy } : body,
    });
  }

  /**
   * Live check against the provider's /models endpoint through the gateway.
   * Cheaper and more reliable than a completion — it needs no model id and
   * burns no tokens, while still proving the key and the gateway path work.
   */
  async testConnection(
    slug: string,
  ): Promise<{ ok: boolean; status: ProviderStatus; error?: string }> {
    const def = PROVIDERS_BY_SLUG.get(slug);
    if (!def) throw new NotFoundException(`Unknown AI provider: ${slug}`);

    const baseURL = resolveBaseUrl(slug);
    if (!baseURL) {
      return { ok: false, status: 'GATEWAY_UNCONFIGURED' };
    }
    const apiKey = resolveApiKey(slug);
    if (!apiKey) return { ok: false, status: 'NO_KEY' };

    let ok = false;
    let error: string | undefined;
    try {
      const res = await fetch(`${baseURL}/models`, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          ...gatewayHeaders(),
        },
        signal: AbortSignal.timeout(10_000),
      });
      ok = res.ok;
      if (!ok) {
        error = `HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`;
        // A 401 with no gateway token is the single most likely
        // misconfiguration: Cloudflare turns authentication on by default for
        // the auto-created `default` gateway, and the raw upstream error does
        // not mention Cloudflare at all.
        if (res.status === 401 && !process.env[CF_TOKEN_ENV]) {
          error = `HTTP 401. This gateway may have Authentication enabled — set ${CF_TOKEN_ENV} to the token from Cloudflare → AI Gateway → Settings → Create authentication token. Original response: ${error}`;
        }
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }

    await this.prisma.aiProvider.update({
      where: { slug },
      data: {
        status: ok ? 'HEALTHY' : 'ERROR',
        lastError: ok ? null : (error ?? 'Unknown error'),
        lastCheckAt: new Date(),
      },
    });

    if (!ok)
      this.logger.warn(`AI provider ${slug} health check failed: ${error}`);
    return {
      ok,
      status: ok ? 'HEALTHY' : 'ERROR',
      error,
    };
  }

  /**
   * Providers eligible to serve a request, in fallback order: enabled, keyed,
   * and not currently in ERROR.
   */
  async getUsableProviders(): Promise<AiProviderDefinition[]> {
    // The fake replaces every real provider rather than joining them: with it
    // on, nothing may fall back to a real one.
    if (isFakeAiActive()) return [FAKE_PROVIDER];
    if (!isGatewayConfigured()) return [];
    const rows = await this.prisma.aiProvider.findMany({
      where: { enabled: true },
    });
    const enabled = new Map(rows.map((r) => [r.slug, r]));

    return AI_PROVIDERS.filter((def) => {
      const row = enabled.get(def.slug);
      if (!row) return false;
      if (!resolveApiKey(def.slug)) return false;
      return row.status !== 'ERROR';
    }).sort((a, b) => a.fallbackOrder - b.fallbackOrder);
  }
}
