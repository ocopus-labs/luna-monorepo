import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { AI_PROVIDERS, PROVIDERS_BY_SLUG } from './provider-registry';
import { isFakeAiActive } from 'src/lib/ai';
import { FAKE_MODEL_ID, FAKE_PROVIDER_SLUG } from './testing/fake-provider';
import {
  COOLDOWN_MS,
  MODEL_FAILURE_TEXT,
  type ModelFailureReason,
} from './model-fallback';

/** Shape of the entries returned by https://openrouter.ai/api/v1/models. */
interface OpenRouterModel {
  id: string;
  name?: string;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string };
  supported_parameters?: string[];
}

/** Shape of the entries returned by https://openrouter.ai/api/v1/endpoints/zdr. */
interface OpenRouterZdrEndpoint {
  model_id?: string;
  supported_parameters?: string[];
}

const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
const OPENROUTER_ZDR_URL = 'https://openrouter.ai/api/v1/endpoints/zdr';
/** The ZDR list changes when providers change terms: hours, not seconds. */
const ZDR_TTL_MS = 6 * 60 * 60_000;

/**
 * OpenRouter's own routers (`openrouter/free`, `openrouter/auto`) pick an
 * endpoint per request *within* the data policy we send, so they never fail
 * the ZDR filter on their own account.
 */
function isOpenRouterRouter(modelId: string): boolean {
  return modelId.startsWith('openrouter/');
}

/** Whether a model can be reached under the zero-data-retention routing. */
export type ZdrStatus = 'ok' | 'none' | 'unknown';

export const NOT_ZDR_TEXT =
  'No zero-data-retention endpoint on OpenRouter, so the assistant can’t send business data to it.';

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

interface ModelHealth {
  reason: ModelFailureReason;
  at: Date;
  until: number;
}

@Injectable()
export class ModelCatalogService {
  private readonly logger = new Logger(ModelCatalogService.name);

  /** Model ids with at least one tool-capable ZDR endpoint (OpenRouter). */
  private zdr: { ids: ReadonlySet<string>; at: number } | null = null;
  private zdrLoading: Promise<void> | null = null;
  /**
   * Recent failures, `provider/model` → reason. In memory on purpose: a
   * cooldown is minutes long, and a restart that forgets one costs a single
   * failed attempt before it is learned again.
   */
  private readonly health = new Map<string, ModelHealth>();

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
   * Zero data retention (compliance PR-1)
   * ---------------------------------------------------------------------- */

  /**
   * Refresh the set of OpenRouter models that have a tool-capable endpoint
   * with a zero-data-retention policy. Every OpenRouter request carries
   * `provider.zdr: true` (`providerPrivacyBody`), so a model outside this set
   * is answered with a 404 "No endpoints found matching your data policy".
   *
   * Public endpoint, no key. A failed fetch keeps the last good list.
   */
  async refreshZdr(): Promise<boolean> {
    try {
      const res = await fetch(OPENROUTER_ZDR_URL, {
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        this.logger.warn(
          `OpenRouter ZDR list fetch failed: HTTP ${res.status}`,
        );
        return false;
      }
      const body = (await res.json()) as { data?: OpenRouterZdrEndpoint[] };
      const ids = new Set(
        (body.data ?? [])
          .filter(
            (e) =>
              typeof e.model_id === 'string' &&
              e.supported_parameters?.includes('tools'),
          )
          .map((e) => e.model_id),
      );
      if (!ids.size) {
        this.logger.warn(
          'OpenRouter ZDR list came back empty; keeping the previous one.',
        );
        return false;
      }
      this.zdr = { ids, at: Date.now() };
      return true;
    } catch (e) {
      this.logger.warn(
        `OpenRouter ZDR list fetch failed: ${e instanceof Error ? e.name : 'error'}`,
      );
      return false;
    }
  }

  /** Refresh the ZDR list when stale. Awaited on admin paths only. */
  private ensureZdr(): Promise<void> {
    if (this.zdr && Date.now() - this.zdr.at < ZDR_TTL_MS) {
      return Promise.resolve();
    }
    this.zdrLoading ??= this.refreshZdr()
      .then(() => undefined)
      .finally(() => {
        this.zdrLoading = null;
      });
    return this.zdrLoading;
  }

  zdrStatus(providerSlug: string, modelId: string): ZdrStatus {
    if (providerSlug !== 'openrouter') return 'ok';
    if (isOpenRouterRouter(modelId)) return 'ok';
    if (!this.zdr) return 'unknown';
    return this.zdr.ids.has(modelId) ? 'ok' : 'none';
  }

  /* ---------------------------------------------------------------------- *
   * Model health (fallback cooldowns)
   * ---------------------------------------------------------------------- */

  reportFailure(
    providerSlug: string,
    modelId: string,
    reason: ModelFailureReason,
  ): void {
    this.health.set(`${providerSlug}/${modelId}`, {
      reason,
      at: new Date(),
      until: Date.now() + COOLDOWN_MS[reason],
    });
  }

  reportSuccess(providerSlug: string, modelId: string): void {
    this.health.delete(`${providerSlug}/${modelId}`);
  }

  private coolingDown(providerSlug: string, modelId: string): boolean {
    const h = this.health.get(`${providerSlug}/${modelId}`);
    return !!h && h.until > Date.now();
  }

  /** What Admin › AI shows beside a model the assistant is not using. */
  issueFor(providerSlug: string, modelId: string): string | null {
    if (this.zdrStatus(providerSlug, modelId) === 'none') return NOT_ZDR_TEXT;
    const h = this.health.get(`${providerSlug}/${modelId}`);
    if (!h || h.until <= Date.now()) return null;
    return `Last request failed at ${h.at.toISOString().slice(11, 16)} UTC: ${MODEL_FAILURE_TEXT[h.reason]} Skipped for now; the next one in line answers.`;
  }

  /* ---------------------------------------------------------------------- *
   * OpenRouter sync
   * ---------------------------------------------------------------------- */

  /**
   * Refresh the OpenRouter catalog from its public models API.
   *
   * Tool-capable only (the assistant is useless without tool calls), and
   * either free, or paid with a zero-data-retention endpoint: a paid model
   * outside the ZDR list could never be called (see `refreshZdr`), so listing
   * it would only offer a switch that cannot work. Without the ZDR list the
   * sync falls back to free models only.
   *
   * Paid models arrive disabled like every other; nothing is spent until a
   * platform admin switches one on.
   */
  async syncOpenRouter(): Promise<{ synced: number; skipped: number }> {
    let payload: { data?: OpenRouterModel[] };
    try {
      const res = await fetch(OPENROUTER_MODELS_URL, {
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        this.logger.warn(`OpenRouter model sync failed: HTTP ${res.status}`);
        return { synced: 0, skipped: 0 };
      }
      payload = await res.json();
    } catch (e) {
      this.logger.warn(
        `OpenRouter model sync failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      return { synced: 0, skipped: 0 };
    }

    const zdrKnown = await this.refreshZdr();
    const all = payload.data ?? [];
    // Pricing values are strings ('0'), not numbers — compare as strings.
    const isFree = (m: OpenRouterModel) =>
      m.pricing?.prompt === '0' && m.pricing?.completion === '0';
    const usable = all.filter(
      (m) =>
        m.supported_parameters?.includes('tools') &&
        (isFree(m) ||
          (zdrKnown && this.zdrStatus('openrouter', m.id) === 'ok')),
    );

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
    const wasFree = new Map(before.map((r) => [r.modelId, r]));

    for (const m of usable) {
      const free = isFree(m);
      await this.prisma.aiModel.upsert({
        where: {
          providerSlug_modelId: { providerSlug: 'openrouter', modelId: m.id },
        },
        create: {
          providerSlug: 'openrouter',
          modelId: m.id,
          label: m.name ?? m.id,
          modality: 'text',
          isFree: free,
          contextWindow: m.context_length ?? null,
          supportsTools: true,
          // Disabled until an admin vets it (BE-AI-10, AI-11): a model a
          // provider just listed must not become the live model unasked.
          enabled: false,
        },
        update: {
          label: m.name ?? m.id,
          contextWindow: m.context_length ?? null,
          isFree: free,
          supportsTools: true,
        },
      });
    }

    // Withdraw models OpenRouter no longer offers (or no longer lists as
    // usable), so the picker cannot route to something gone.
    //
    // Disabled rather than deleted. `enabled` and `isDefault` are operator
    // choices — the upserts above are careful never to clobber them — and
    // deleting the row discards them just the same.
    const liveIds = usable.map((m) => m.id);
    const withdrawn = await this.prisma.aiModel.updateMany({
      where: {
        providerSlug: 'openrouter',
        modelId: { notIn: liveIds },
        enabled: true,
      },
      data: { enabled: false, isFree: false, isDefault: false },
    });

    // A model an admin switched on while it was free must not start charging
    // without anyone deciding to pay for it.
    const nowPaid = usable
      .filter((m) => !isFree(m) && wasFree.get(m.id)?.isFree === true)
      .filter((m) => wasFree.get(m.id)?.enabled === true)
      .map((m) => m.id);
    if (nowPaid.length) {
      await this.prisma.aiModel.updateMany({
        where: { providerSlug: 'openrouter', modelId: { in: nowPaid } },
        data: { enabled: false, isDefault: false },
      });
    }

    const free = usable.filter(isFree).length;
    this.logger.log(
      `OpenRouter catalog: ${usable.length} tool-capable models synced (${free} free, ${usable.length - free} paid with ZDR), ` +
        `${withdrawn.count + nowPaid.length} switched off (gone or no longer free), of ${all.length} total`,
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

  async listModels(providerSlug?: string): Promise<CatalogModelView[]> {
    await this.ensureZdr();
    const rows = await this.prisma.aiModel.findMany({
      where: providerSlug ? { providerSlug } : undefined,
      orderBy: [{ providerSlug: 'asc' }, { label: 'asc' }],
    });
    return rows.map((r) => ({
      ...r,
      issue: this.issueFor(r.providerSlug, r.modelId),
    }));
  }

  /**
   * Switch a model on or off, keeping exactly one sensible default per
   * provider:
   *
   *  - switching the default off hands the flag to the next enabled
   *    tool-capable text model (widest context), or to none;
   *  - switching a model on when the provider has no enabled default makes
   *    it the default, so the admin's latest choice is the one that runs.
   *
   * A model OpenRouter can only serve outside the zero-data-retention policy
   * is refused (MODEL_NOT_ZDR): switching it on would make every chat turn
   * fail with a 404.
   */
  async setEnabled(id: string, enabled: boolean): Promise<CatalogModelView> {
    const row = await this.prisma.aiModel.findUnique({ where: { id } });
    if (!row) throw new NotFoundException(`Unknown AI model: ${id}`);

    if (enabled) {
      await this.ensureZdr();
      if (this.zdrStatus(row.providerSlug, row.modelId) === 'none') {
        throw new BadRequestException({
          code: 'MODEL_NOT_ZDR',
          message: `${row.label} can’t be switched on: it has no zero-data-retention endpoint on OpenRouter, and the assistant only sends business data to providers that keep none. Pick a model without this warning.`,
        });
      }
    }

    const assistantModel = row.modality === 'text' && row.supportsTools;
    await this.prisma.$transaction(async (tx) => {
      await tx.aiModel.update({
        where: { id },
        data: enabled ? { enabled } : { enabled, isDefault: false },
      });
      if (!assistantModel) return;

      const current = await tx.aiModel.findFirst({
        where: {
          providerSlug: row.providerSlug,
          enabled: true,
          isDefault: true,
          modality: 'text',
          supportsTools: true,
        },
        select: { id: true },
      });
      if (current) return;

      const next = enabled
        ? { id }
        : await tx.aiModel.findFirst({
            where: {
              providerSlug: row.providerSlug,
              enabled: true,
              modality: 'text',
              supportsTools: true,
            },
            orderBy: [{ contextWindow: 'desc' }, { label: 'asc' }],
            select: { id: true },
          });
      // Clear stale flags on disabled rows so the catalog never shows a
      // default nobody can use.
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
    });

    const updated = await this.prisma.aiModel.findUnique({ where: { id } });
    if (!updated) throw new NotFoundException(`Unknown AI model: ${id}`);
    return {
      ...updated,
      issue: this.issueFor(updated.providerSlug, updated.modelId),
    };
  }

  /**
   * Make an enabled tool-capable text model its provider's default: the one
   * the assistant tries first.
   */
  async setDefault(id: string): Promise<CatalogModelView> {
    const row = await this.prisma.aiModel.findUnique({ where: { id } });
    if (!row) throw new NotFoundException(`Unknown AI model: ${id}`);
    if (!row.enabled || row.modality !== 'text' || !row.supportsTools) {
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
    return {
      ...row,
      isDefault: true,
      issue: this.issueFor(row.providerSlug, row.modelId),
    };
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
    void this.ensureZdr();

    const rows = await this.prisma.aiModel.findMany({
      where: {
        providerSlug,
        enabled: true,
        modality: 'text',
        supportsTools: true,
      },
      orderBy: [{ isDefault: 'desc' }, { contextWindow: 'desc' }],
      select: { modelId: true },
    });
    const ids = rows
      .map((r) => r.modelId)
      .filter((m) => this.zdrStatus(providerSlug, m) !== 'none');
    const fresh = ids.filter((m) => !this.coolingDown(providerSlug, m));
    const cooled = ids.filter((m) => this.coolingDown(providerSlug, m));
    return [...fresh, ...cooled].slice(0, limit);
  }

  /** The first model `resolveCandidates` would try, or null. */
  async resolveModel(providerSlug: string): Promise<string | null> {
    return (await this.resolveCandidates(providerSlug, 1))[0] ?? null;
  }
}
