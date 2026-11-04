import { Module, OnModuleInit, Logger } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import {
  AI_TENANT_ENABLE_ENV,
  assertAiProviderEnv,
  isFakeAiActive,
} from 'src/lib/ai';
import { AiProviderService } from './ai-provider.service';
import { ModelCatalogService } from './model-catalog.service';
import { AiAdminController } from './ai-admin.controller';

/**
 * Platform-level AI configuration: which providers are enabled and what models
 * they expose.
 *
 * The assistant itself lives in `src/modules/agent`. Everything conversational
 * — prompts, tool routing, transcripts, streaming — moved there in B1, and B2
 * removed the last shared piece: `McpToolsService`, which connected to this
 * process's own MCP endpoint over HTTP using an operator API key. The agent
 * builds its tools in-process now, so this module is the SUPER_ADMIN-facing
 * surface it was always meant to be.
 */
@Module({
  imports: [PrismaModule],
  controllers: [AiAdminController],
  providers: [AiProviderService, ModelCatalogService],
  exports: [AiProviderService, ModelCatalogService],
})
export class AiModule implements OnModuleInit {
  private readonly logger = new Logger(AiModule.name);

  constructor(
    private readonly providers: AiProviderService,
    private readonly catalog: ModelCatalogService,
  ) {}

  /**
   * Populate provider rows and the static model catalog on boot so a fresh
   * install shows a usable admin panel without a seed step. OpenRouter's live
   * catalog is not synced here — it is a network call on a cold path, and the
   * admin panel has an explicit sync action for it.
   */
  async onModuleInit() {
    // Outside the try on purpose: a fake provider in production, or a real one
    // under NODE_ENV=test, must stop boot (also checked in main.ts; this covers
    // test harnesses that build the app without it).
    assertAiProviderEnv();
    if (isFakeAiActive()) {
      this.logger.warn(
        'AI_PROVIDER_FAKE is on: the assistant answers from a script and no AI provider is called.',
      );
    }
    try {
      await this.providers.syncRegistry();
      await this.catalog.seedStaticModels();
      await this.warnFreeTierInProduction();
      // OpenRouter's zero-data-retention list, so the first chat turn already
      // skips models it can't serve. Not awaited: boot never waits on it.
      if (!isFakeAiActive() && process.env.NODE_ENV !== 'test') {
        void this.catalog.refreshZdr();
      }
    } catch (err) {
      // Never block boot on this — the POS must start even if AI config is
      // broken or the DB is mid-migration.
      this.logger.warn(
        `AI registry sync skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Compliance PR-1: free-tier model plans rarely carry no-training or
   * no-retention terms. A production boot with one enabled, while the
   * assistant is open to businesses, says so loudly.
   */
  private async warnFreeTierInProduction(): Promise<void> {
    if (process.env.NODE_ENV !== 'production') return;
    if (!(process.env[AI_TENANT_ENABLE_ENV] ?? '').trim()) return;
    const free = await this.catalog.enabledFreeModels();
    if (free.length) {
      this.logger.warn(
        `The assistant is enabled for businesses (${AI_TENANT_ENABLE_ENV}) with free-tier models enabled: ${free.join(', ')}. Free tiers may log or train on prompts; use paid plans with no-training and zero-retention terms.`,
      );
    }
  }
}
