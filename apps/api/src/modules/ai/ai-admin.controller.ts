import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Body,
  Logger,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Roles, Session } from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { writePlatformAudit } from 'src/lib/billing';
import type { UserSession } from 'src/lib/common';
import { AdminTwoFactorGuard } from 'src/modules/admin';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { AiProviderService } from './ai-provider.service';
import { ModelCatalogService } from './model-catalog.service';
import {
  AiModelListDto,
  AiModelMutationDto,
  AiModelSyncDto,
  AiProviderListDto,
  AiProviderMutationDto,
  AiProviderTestDto,
  SetEnabledDto,
} from './dto';
import {
  isGatewayConfigured,
  isGatewayAuthenticated,
  CF_ACCOUNT_ENV,
  CF_GATEWAY_ENV,
  CF_TOKEN_ENV,
} from './provider-registry';

/**
 * Platform-level AI configuration (pa17). SUPER_ADMIN with two-step
 * verification, like the rest of the console; every change writes a
 * platform audit row (§8). Provider credentials live in env vars, so nothing
 * here reads or returns a secret: only the env var's *name*.
 */
@Controller('admin/ai')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Roles([USER_ROLES.SUPER_ADMIN])
@UseGuards(AdminTwoFactorGuard)
export class AiAdminController {
  private readonly logger = new Logger(AiAdminController.name);

  constructor(
    private readonly providers: AiProviderService,
    private readonly catalog: ModelCatalogService,
    private readonly prisma: PrismaService,
  ) {}

  private audit(
    session: UserSession,
    req: Request,
    action: string,
    targetType: 'ai_provider' | 'ai_model',
    targetId: string | null,
    after: Record<string, string | number | boolean | null>,
  ) {
    const ua = req.headers['user-agent'];
    return writePlatformAudit(this.prisma, {
      actorUserId: session.user.id,
      action,
      targetType,
      targetId,
      after,
      ip: req.ip ?? null,
      userAgent: (typeof ua === 'string' ? ua : ua?.[0]) ?? null,
    });
  }

  @Get('providers')
  @ApiOkResponse({ type: AiProviderListDto })
  async listProviders(): Promise<AiProviderListDto> {
    const providers = await this.providers.list();
    return {
      providers,
      gateway: {
        configured: isGatewayConfigured(),
        authenticated: isGatewayAuthenticated(),
        accountEnv: CF_ACCOUNT_ENV,
        gatewayEnv: CF_GATEWAY_ENV,
        tokenEnv: CF_TOKEN_ENV,
      },
    };
  }

  @Patch('providers/:slug')
  @ApiOkResponse({ type: AiProviderMutationDto })
  async setProviderEnabled(
    @Param('slug') slug: string,
    @Body() dto: SetEnabledDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<AiProviderMutationDto> {
    const provider = await this.providers.setEnabled(slug, dto.enabled);
    await this.audit(
      session,
      req,
      'admin.ai.provider_enabled',
      'ai_provider',
      slug,
      {
        enabled: dto.enabled,
      },
    );
    this.logger.log(
      `AI provider ${slug} ${dto.enabled ? 'enabled' : 'disabled'}`,
    );
    return { provider };
  }

  @Post('providers/:slug/test')
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @ApiOkResponse({ type: AiProviderTestDto })
  async testProvider(@Param('slug') slug: string): Promise<AiProviderTestDto> {
    return this.providers.testConnection(slug);
  }

  @Get('models')
  @ApiOkResponse({ type: AiModelListDto })
  async listModels(): Promise<AiModelListDto> {
    const models = await this.catalog.listModels();
    return { models };
  }

  @Patch('models/:id')
  @ApiOkResponse({ type: AiModelMutationDto })
  async setModelEnabled(
    @Param('id') id: string,
    @Body() dto: SetEnabledDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<AiModelMutationDto> {
    const model = await this.catalog.setEnabled(id, dto.enabled);
    await this.audit(session, req, 'admin.ai.model_enabled', 'ai_model', id, {
      enabled: dto.enabled,
      modelId: model.modelId,
    });
    return { model };
  }

  /** Make a switched-on model its provider's default (tried first). */
  @Post('models/:id/default')
  @ApiOkResponse({ type: AiModelMutationDto })
  async setModelDefault(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<AiModelMutationDto> {
    const model = await this.catalog.setDefault(id);
    await this.audit(session, req, 'admin.ai.model_default', 'ai_model', id, {
      isDefault: true,
      modelId: model.modelId,
    });
    return { model };
  }

  /**
   * Re-seed static catalogs and re-pull OpenRouter's tool-capable list (free,
   * plus paid models with a zero-data-retention endpoint). New models arrive
   * disabled (BE-AI-10); models gone or no longer free are switched off.
   */
  @Post('models/sync')
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @ApiOkResponse({ type: AiModelSyncDto })
  async syncModels(
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<AiModelSyncDto> {
    await this.catalog.seedStaticModels();
    const openrouter = await this.catalog.syncOpenRouter();
    const models = await this.catalog.listModels();
    await this.audit(session, req, 'admin.ai.models_synced', 'ai_model', null, {
      synced: openrouter.synced,
      total: models.length,
    });
    return { openrouter, total: models.length };
  }
}
