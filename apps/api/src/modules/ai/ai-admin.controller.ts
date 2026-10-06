import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Body,
  Logger,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Roles } from '@thallesp/nestjs-better-auth';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { AiProviderService } from './ai-provider.service';
import { ModelCatalogService } from './model-catalog.service';
import { SetEnabledDto } from './dto';
import {
  isGatewayConfigured,
  isGatewayAuthenticated,
  CF_ACCOUNT_ENV,
  CF_GATEWAY_ENV,
  CF_TOKEN_ENV,
} from './provider-registry';

/**
 * Platform-level AI configuration. SUPER_ADMIN only — these settings affect
 * every tenant, and provider credentials live in env vars rather than here,
 * so nothing on this controller reads or returns a secret.
 */
@Controller('admin/ai')
@UsePipes(new ValidationPipe({ transform: true }))
@Roles([USER_ROLES.SUPER_ADMIN])
export class AiAdminController {
  private readonly logger = new Logger(AiAdminController.name);

  constructor(
    private readonly providers: AiProviderService,
    private readonly catalog: ModelCatalogService,
  ) {}

  @Get('providers')
  async listProviders() {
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
  async setProviderEnabled(
    @Param('slug') slug: string,
    @Body() dto: SetEnabledDto,
  ) {
    const provider = await this.providers.setEnabled(slug, dto.enabled);
    this.logger.log(
      `AI provider ${slug} ${dto.enabled ? 'enabled' : 'disabled'}`,
    );
    return { provider };
  }

  @Post('providers/:slug/test')
  async testProvider(@Param('slug') slug: string) {
    return this.providers.testConnection(slug);
  }

  @Get('models')
  async listModels() {
    const models = await this.catalog.listModels();
    return { models };
  }

  @Patch('models/:id')
  async setModelEnabled(@Param('id') id: string, @Body() dto: SetEnabledDto) {
    const model = await this.catalog.setEnabled(id, dto.enabled);
    return { model };
  }

  /** Re-seed static catalogs and re-pull OpenRouter's free tool-capable list. */
  @Post('models/sync')
  async syncModels() {
    await this.catalog.seedStaticModels();
    const openrouter = await this.catalog.syncOpenRouter();
    const models = await this.catalog.listModels();
    return { openrouter, total: models.length };
  }
}
