import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { AI_PROVIDERS, PROVIDERS_BY_SLUG } from './provider-registry';
import { isFakeAiActive } from 'src/lib/ai';
import { FAKE_MODEL_ID, FAKE_PROVIDER_SLUG } from './testing/fake-provider';
import type { ModelFailureReason } from './model-fallback';
import {
  ModelHealth,
  NOT_ZDR_TEXT,
  ZdrRegistry,
  type ModelRef,
  type ZdrStatus,
} from './model-health';
import {
  enabledModelsNowPaid,
  fetchOpenRouterModels,
  isFreeModel,
  usableOpenRouterModels,
  type OpenRouterModel,
} from './openrouter-catalog';

export { NOT_ZDR_TEXT, type ModelRef, type ZdrStatus } from './model-health';

/** Row shape the admin list returns: the stored row plus why it can't run. */
export interface CatalogModelView {
  id: string;
  providerSlug: string;
  modelId: string;
  label: string;
  modality: string;
  isFree: boolean;
  contextWindow: number | null;
  supportsTools: boolean;
  enabled: boolean;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
  /** Why the assistant is not using this model right now, or null. */
  issue: string | null;
}

type ModelRow = Omit<CatalogModelView, 'issue'>;

/** The assistant's models: text, and able to call tools. */
const ASSISTANT_MODEL = { modality: 'text', supportsTools: true } as const;

function isAssistantModel(row: ModelRow): boolean {
  return row.modality === 'text' && row.supportsTools;
}

@Injectable()
export class ModelCatalogService {
  private readonly logger = new Logger(ModelCatalogService.name);
  private readonly zdr = new ZdrRegistry((line) => this.logger.warn(line));
  private readonly health = new ModelHealth();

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

  /* ---------------------------------------------------------------------- *
   * Zero data retention and model health
   * ---------------------------------------------------------------------- */

  /** Re-read OpenRouter's ZDR list (see `ZdrRegistry`). */
  refreshZdr(): Promise<boolean> {
    return this.zdr.refresh();
  }

  zdrStatus(ref: ModelRef): ZdrStatus {
    return this.zdr.status(ref);
  }

  reportFailure(ref: ModelRef, reason: ModelFailureReason): void {
    this.health.fail(ref, reason);
  }

  reportSuccess(ref: ModelRef): void {
    this.health.recover(ref);
  }

  /** What Admin › AI shows beside a model the assistant is not using. */
  issueFor(ref: ModelRef): string | null {
    if (this.zdr.status(ref) === 'none') return NOT_ZDR_TEXT;
    return this.health.describe(ref);
  }

  private view(row: ModelRow): CatalogModelView {
    return { ...row, issue: this.issueFor(row) };
  }

  /* ---------------------------------------------------------------------- *
   * OpenRouter sync
   * ---------------------------------------------------------------------- */

  /**
   * Refresh the OpenRouter catalog from its public models API: free
   * tool-capable models, plus paid ones with a zero-data-retention endpoint
   * (`usableOpenRouterModels`). Paid models arrive disabled like every other;
   * nothing is spent until a platform admin switches one on.
   */
  async syncOpenRouter(): Promise<{ synced: number; skipped: number }> {
    const all = await fetchOpenRouterModels((line) => this.logger.warn(line));
    if (!all) return { synced: 0, skipped: 0 };

    const known = await this.zdr.refresh();
    const usable = usableOpenRouterModels(all, {
      known,
      status: (modelId) =>
        this.zdr.status({ providerSlug: 'openrouter', modelId }),
    });

    // A response that parses but yields nothing is far more likely to be a
    // changed payload shape than OpenRouter withdrawing every model at once.
    // Reconciling against it would disable the entire catalog, so treat it
    // as a failed sync and leave what is already there alone.
    if (!usable.length) {
      this.logger.warn(
        `OpenRouter model sync returned ${all.length} models but none usable — ` +
          'leaving the existing catalog untouched. The response shape may have changed.',
      );
      return { synced: 0, skipped: all.length };
    }

    const before = await this.prisma.aiModel.findMany({
      where: { providerSlug: 'openrouter' },
      select: { modelId: true, isFree: true, enabled: true },
    });
    for (const m of usable) await this.upsertOpenRouterModel(m);
    const switchedOff = await this.withdraw(
      usable.map((m) => m.id),
      enabledModelsNowPaid(usable, before),
    );

    const free = usable.filter(isFreeModel).length;
    this.logger.log(
      `OpenRouter catalog: ${usable.length} tool-capable models synced (${free} free, ${usable.length - free} paid with ZDR), ` +
        `${switchedOff} switched off (gone or no longer free), of ${all.length} total`,
    );
    return { synced: usable.length, skipped: all.length - usable.length };
  }

  private async upsertOpenRouterModel(m: OpenRouterModel): Promise<void> {
    const isFree = isFreeModel(m);
    await this.prisma.aiModel.upsert({
      where: {
        providerSlug_modelId: { providerSlug: 'openrouter', modelId: m.id },
      },
      create: {
        providerSlug: 'openrouter',
        modelId: m.id,
        label: m.name ?? m.id,
        modality: 'text',
        isFree,
        contextWindow: m.context_length ?? null,
        supportsTools: true,
        // Disabled until an admin vets it (BE-AI-10, AI-11): a model a
        // provider just listed must not become the live model unasked.
        enabled: false,
      },
      update: {
        label: m.name ?? m.id,
        contextWindow: m.context_length ?? null,
        isFree,
        supportsTools: true,
      },
    });
  }

  /**
   * Switch off models OpenRouter no longer lists as usable, and ones that
   * stopped being free while on.
   *
   * Disabled rather than deleted. `enabled` and `isDefault` are operator
   * choices — the upserts are careful never to clobber them — and deleting
   * the row discards them just the same.
   */
  private async withdraw(
    liveIds: string[],
    nowPaid: string[],
  ): Promise<number> {
    const gone = await this.prisma.aiModel.updateMany({
      where: {
        providerSlug: 'openrouter',
        modelId: { notIn: liveIds },
        enabled: true,
      },
      data: { enabled: false, isFree: false, isDefault: false },
    });
    if (!nowPaid.length) return gone.count;
    await this.prisma.aiModel.updateMany({
      where: { providerSlug: 'openrouter', modelId: { in: nowPaid } },
      data: { enabled: false, isDefault: false },
    });
    return gone.count + nowPaid.length;
  }

  /* ---------------------------------------------------------------------- *
   * Admin
   * ---------------------------------------------------------------------- */

  /** `provider/model` of every enabled free-tier text model (compliance PR-1 boot warning). */
  async enabledFreeModels(): Promise<string[]> {
    const rows = await this.prisma.aiModel.findMany({
      where: { enabled: true, isFree: true, modality: 'text' },
      select: { providerSlug: true, modelId: true },
    });
    return rows.map((r) => `${r.providerSlug}/${r.modelId}`);
  }

  async listModels(providerSlug?: string): Promise<CatalogModelView[]> {
    await this.zdr.ensureFresh();
    const rows = await this.prisma.aiModel.findMany({
      where: providerSlug ? { providerSlug } : undefined,
      orderBy: [{ providerSlug: 'asc' }, { label: 'asc' }],
    });
    return rows.map((r) => this.view(r));
  }

  private async requireModel(id: string): Promise<ModelRow> {
    const row = await this.prisma.aiModel.findUnique({ where: { id } });
    if (!row) throw new NotFoundException(`Unknown AI model: ${id}`);
    return row;
  }

  /**
   * Switch a model on or off, keeping one sensible default per provider
   * (`rebalanceDefault`). A model OpenRouter can only serve outside the
   * zero-data-retention policy is refused (MODEL_NOT_ZDR): switching it on
   * would make every chat turn fail with a 404.
   */
  async setEnabled(id: string, enabled: boolean): Promise<CatalogModelView> {
    const row = await this.requireModel(id);
    if (enabled) await this.assertZdr(row);

    await this.prisma.$transaction(async (tx) => {
      await tx.aiModel.update({
        where: { id },
        data: enabled ? { enabled } : { enabled, isDefault: false },
      });
      if (isAssistantModel(row)) await this.rebalanceDefault(tx, row, enabled);
    });
    return this.view(await this.requireModel(id));
  }

  private async assertZdr(row: ModelRow): Promise<void> {
    await this.zdr.ensureFresh();
    if (this.zdr.status(row) !== 'none') return;
    throw new BadRequestException({
      code: 'MODEL_NOT_ZDR',
      message: `${row.label} can’t be switched on: it has no zero-data-retention endpoint on OpenRouter, and the assistant only sends business data to providers that keep none. Pick a model without this warning.`,
    });
  }

  /**
   * When the provider has no enabled default left: the model just switched
   * on becomes it (the admin's latest choice is the one that runs), or,
   * after switching one off, the widest-context enabled model does. Stale
   * flags on disabled rows are cleared so the catalog never shows a default
   * nobody can use.
   */
  private async rebalanceDefault(
    tx: Prisma.TransactionClient,
    row: ModelRow,
    enabled: boolean,
  ): Promise<void> {
    const scope = { providerSlug: row.providerSlug, ...ASSISTANT_MODEL };
    const current = await tx.aiModel.findFirst({
      where: { ...scope, enabled: true, isDefault: true },
      select: { id: true },
    });
    if (current) return;

    const next = enabled
      ? { id: row.id }
      : await tx.aiModel.findFirst({
          where: { ...scope, enabled: true },
          orderBy: [{ contextWindow: 'desc' }, { label: 'asc' }],
          select: { id: true },
        });
    await tx.aiModel.updateMany({
      where: { providerSlug: row.providerSlug, isDefault: true },
      data: { isDefault: false },
    });
    if (next) {
      await tx.aiModel.update({
        where: { id: next.id },
        data: { isDefault: true },
      });
    }
  }

  /**
   * Make an enabled tool-capable text model its provider's default: the one
   * the assistant tries first.
   */
  async setDefault(id: string): Promise<CatalogModelView> {
    const row = await this.requireModel(id);
    const usable = row.enabled && isAssistantModel(row);
    if (!usable) {
      throw new BadRequestException({
        code: 'MODEL_NOT_DEFAULTABLE',
        message:
          'Only a model that is switched on and can use tools can be the default.',
      });
    }
    await this.prisma.$transaction([
      this.prisma.aiModel.updateMany({
        where: { providerSlug: row.providerSlug, isDefault: true },
        data: { isDefault: false },
      }),
      this.prisma.aiModel.update({ where: { id }, data: { isDefault: true } }),
    ]);
    return this.view({ ...row, isDefault: true });
  }

  /* ---------------------------------------------------------------------- *
   * Resolution
   * ---------------------------------------------------------------------- */

  /**
   * The models to try for a provider, in order: the operator-marked default,
   * then the widest-context enabled tool-capable models. Models OpenRouter
   * can't serve under the ZDR policy are left out; models in a failure
   * cooldown go to the back rather than out, so a provider whose every
   * model failed recently is still tried once more.
   */
  async resolveCandidates(providerSlug: string, limit = 3): Promise<string[]> {
    if (isFakeAiActive()) {
      return providerSlug === FAKE_PROVIDER_SLUG ? [FAKE_MODEL_ID] : [];
    }
    if (!PROVIDERS_BY_SLUG.has(providerSlug)) return [];
    // Never awaited on the chat path: a stale list is refreshed in the
    // background, and a 404 from a model it would have caught still falls
    // back and cools down.
    void this.zdr.ensureFresh();

    const rows = await this.prisma.aiModel.findMany({
      where: { providerSlug, enabled: true, ...ASSISTANT_MODEL },
      orderBy: [{ isDefault: 'desc' }, { contextWindow: 'desc' }],
      select: { providerSlug: true, modelId: true },
    });
    const usable = rows.filter((r) => this.zdr.status(r) !== 'none');
    const fresh = usable.filter((r) => !this.health.coolingDown(r));
    const cooled = usable.filter((r) => this.health.coolingDown(r));
    return [...fresh, ...cooled].slice(0, limit).map((r) => r.modelId);
  }

  /** The first model `resolveCandidates` would try, or null. */
  async resolveModel(providerSlug: string): Promise<string | null> {
    return (await this.resolveCandidates(providerSlug, 1))[0] ?? null;
  }
}
