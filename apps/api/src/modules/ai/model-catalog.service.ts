import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { AI_PROVIDERS, PROVIDERS_BY_SLUG } from './provider-registry';
import { isFakeAiActive } from 'src/lib/ai';
import { FAKE_MODEL_ID, FAKE_PROVIDER_SLUG } from './testing/fake-provider';

/** Shape of the entries returned by https://openrouter.ai/api/v1/models. */
interface OpenRouterModel {
  id: string;
  name?: string;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string };
  supported_parameters?: string[];
}

@Injectable()
export class ModelCatalogService {
  private readonly logger = new Logger(ModelCatalogService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Seed registry-declared models for providers that publish no catalog API. */
  async seedStaticModels(): Promise<void> {
    for (const def of AI_PROVIDERS) {
      for (const m of def.seedModels) {
        await this.prisma.aiModel.upsert({
          where: {
            providerSlug_modelId: {
              providerSlug: def.slug,
              modelId: m.modelId,
            },
          },
          create: {
            providerSlug: def.slug,
            modelId: m.modelId,
            label: m.label,
            modality: m.modality,
            isFree: m.isFree,
            contextWindow: m.contextWindow ?? null,
            supportsTools: m.supportsTools,
            isDefault: m.isDefault ?? false,
            // New models arrive disabled (BE-AI-10, AI-11): a platform admin
            // switches each one on in Admin › AI.
            enabled: false,
          },
          // `enabled` is operator-owned — never clobber it on resync.
          update: {
            label: m.label,
            modality: m.modality,
            isFree: m.isFree,
            contextWindow: m.contextWindow ?? null,
            supportsTools: m.supportsTools,
          },
        });
      }
    }
  }

  /**
   * Refresh the OpenRouter catalog from its public models API.
   *
   * Filtered to models that are BOTH free and tool-capable: free because that
   * is the only reason OpenRouter is in the stack, and tool-capable because
   * the assistant is useless without MCP tool calls — of ~17 free models only
   * ~14 support tools, and routing to one of the other three fails at call
   * time rather than at selection time.
   *
   * The endpoint needs no authentication.
   */
  async syncOpenRouter(): Promise<{ synced: number; skipped: number }> {
    let payload: { data?: OpenRouterModel[] };
    try {
      const res = await fetch('https://openrouter.ai/api/v1/models', {
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        this.logger.warn(`OpenRouter model sync failed: HTTP ${res.status}`);
        return { synced: 0, skipped: 0 };
      }
      payload = (await res.json()) as { data?: OpenRouterModel[] };
    } catch (e) {
      this.logger.warn(
        `OpenRouter model sync failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      return { synced: 0, skipped: 0 };
    }

    const all = payload.data ?? [];
    // Pricing values are strings ('0'), not numbers — compare as strings.
    const usable = all.filter(
      (m) =>
        m.pricing?.prompt === '0' &&
        m.pricing?.completion === '0' &&
        m.supported_parameters?.includes('tools'),
    );

    // A response that parses but yields nothing is far more likely to be a
    // changed payload shape than OpenRouter withdrawing every free model at
    // once. Reconciling against it would disable the entire catalog, so treat
    // it as a failed sync and leave what is already there alone.
    if (!usable.length) {
      this.logger.warn(
        `OpenRouter model sync returned ${all.length} models but none usable — ` +
          'leaving the existing catalog untouched. The response shape may have changed.',
      );
      return { synced: 0, skipped: all.length };
    }

    for (const m of usable) {
      await this.prisma.aiModel.upsert({
        where: {
          providerSlug_modelId: { providerSlug: 'openrouter', modelId: m.id },
        },
        create: {
          providerSlug: 'openrouter',
          modelId: m.id,
          label: m.name ?? m.id,
          modality: 'text',
          isFree: true,
          contextWindow: m.context_length ?? null,
          supportsTools: true,
          // Disabled until an admin vets it (BE-AI-10, AI-11): a model a
          // provider just listed must not become the live model unasked.
          enabled: false,
        },
        update: {
          label: m.name ?? m.id,
          contextWindow: m.context_length ?? null,
          isFree: true,
          supportsTools: true,
        },
      });
    }

    // Withdraw models OpenRouter no longer offers for free, so the picker
    // cannot route to something that has since started charging.
    //
    // Disabled rather than deleted. `enabled` and `isDefault` are operator
    // choices — the upserts above are careful never to clobber them — and
    // deleting the row discards them just the same. A model that stops being
    // free for one sync and returns the next would otherwise come back
    // disabled, silently changing which model the assistant runs.
    const liveIds = usable.map((m) => m.id);
    const withdrawn = await this.prisma.aiModel.updateMany({
      where: {
        providerSlug: 'openrouter',
        modelId: { notIn: liveIds },
        enabled: true,
      },
      data: { enabled: false, isFree: false, isDefault: false },
    });

    this.logger.log(
      `OpenRouter catalog: ${usable.length} free tool-capable models synced, ${withdrawn.count} no longer free and disabled (of ${all.length} total)`,
    );
    return { synced: usable.length, skipped: all.length - usable.length };
  }

  /** `provider/model` of every enabled free-tier text model (compliance PR-1 boot warning). */
  async enabledFreeModels(): Promise<string[]> {
    const rows = await this.prisma.aiModel.findMany({
      where: { enabled: true, isFree: true, modality: 'text' },
      select: { providerSlug: true, modelId: true },
    });
    return rows.map((r) => `${r.providerSlug}/${r.modelId}`);
  }

  async listModels(providerSlug?: string) {
    return this.prisma.aiModel.findMany({
      where: providerSlug ? { providerSlug } : undefined,
      orderBy: [{ providerSlug: 'asc' }, { label: 'asc' }],
    });
  }

  async setEnabled(id: string, enabled: boolean) {
    return this.prisma.aiModel.update({ where: { id }, data: { enabled } });
  }

  /**
   * Resolve the model to use for a provider: the operator-marked default if
   * one is enabled, otherwise the widest-context enabled tool-capable model.
   */
  async resolveModel(providerSlug: string): Promise<string | null> {
    if (isFakeAiActive()) {
      return providerSlug === FAKE_PROVIDER_SLUG ? FAKE_MODEL_ID : null;
    }
    const def = PROVIDERS_BY_SLUG.get(providerSlug);
    if (!def) return null;

    const candidates = await this.prisma.aiModel.findMany({
      where: {
        providerSlug,
        enabled: true,
        modality: 'text',
        supportsTools: true,
      },
      orderBy: [{ isDefault: 'desc' }, { contextWindow: 'desc' }],
      take: 1,
    });
    return candidates[0]?.modelId ?? null;
  }
}
