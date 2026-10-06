import {
  Controller,
  Post,
  Get,
  Delete,
  Req,
  Res,
  Logger,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { AllowAnonymous } from 'src/lib/common';
import { TenantContext } from 'src/lib/tenant';
import { McpService } from './mcp.service';
import { RateLimitedException } from './rate-limiter';
import { ApiKeyService, type ValidatedApiKey } from './api-key.service';

/**
 * Run `fn` inside the key's tenant scope.
 *
 * `/mcp` is not a `business/:businessId` URL, so the tenant middleware never
 * opens a scope for it and the Prisma tenant extension passed every tool query
 * through unchecked (AI-09). The scope is opened only after the key is
 * validated (the key lookup itself is cross-tenant by nature) and wraps the
 * whole transport call, which is where the tool handlers run.
 */
function inKeyTenant<T>(
  key: ValidatedApiKey,
  fn: () => Promise<T>,
): Promise<T> {
  return TenantContext.run({ restaurantId: key.restaurantId }, fn);
}

@Controller('mcp')
@AllowAnonymous()
@SkipThrottle()
export class McpController {
  private readonly logger = new Logger(McpController.name);

  constructor(
    private readonly mcpService: McpService,
    private readonly apiKeyService: ApiKeyService,
  ) {}

  @Post()
  async handlePost(@Req() req: any, @Res() res: any) {
    const apiKeyContext = await this.extractAndValidateKey(req, res);
    if (!apiKeyContext) return;

    try {
      await inKeyTenant(apiKeyContext, () =>
        this.mcpService.handleRequest(req, res, req.body, apiKeyContext),
      );
    } catch (err) {
      // Rate limiting is an expected outcome, not a fault: it is answered with
      // a 429 and the wait, and is not worth an error-level log line per hit.
      if (err instanceof RateLimitedException) {
        if (!res.headersSent) {
          res
            .status(429)
            .set('Retry-After', String(err.retryAfterSeconds))
            .json({
              jsonrpc: '2.0',
              error: { code: -32029, message: 'Rate limit exceeded' },
              id: null,
            });
        }
        return;
      }
      this.logger.error(`MCP request error: ${(err as Error).message}`);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal server error' },
          id: null,
        });
      }
    }
  }

  @Get()
  async handleGet(@Req() req: any, @Res() res: any) {
    const apiKeyContext = await this.extractAndValidateKey(req, res);
    if (!apiKeyContext) return;

    try {
      await inKeyTenant(apiKeyContext, () =>
        this.mcpService.handleGetRequest(req, res, apiKeyContext.id),
      );
    } catch (err) {
      this.logger.error(`MCP GET error: ${(err as Error).message}`);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Internal server error' });
      }
    }
  }

  @Delete()
  async handleDelete(@Req() req: any, @Res() res: any) {
    const apiKeyContext = await this.extractAndValidateKey(req, res);
    if (!apiKeyContext) return;

    try {
      await inKeyTenant(apiKeyContext, () =>
        this.mcpService.handleDeleteRequest(req, res, apiKeyContext.id),
      );
    } catch (err) {
      this.logger.error(`MCP DELETE error: ${(err as Error).message}`);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Internal server error' });
      }
    }
  }

  private async extractAndValidateKey(
    req: any,
    res: any,
  ): Promise<ValidatedApiKey | null> {
    const authHeader = req.headers['authorization'] as string | undefined;
    if (!authHeader?.startsWith('Bearer ')) {
      res.status(401).json({
        jsonrpc: '2.0',
        error: {
          code: -32001,
          message: 'Missing or invalid Authorization header',
        },
        id: null,
      });
      return null;
    }

    const rawKey = authHeader.slice(7);
    try {
      return await this.apiKeyService.validate(rawKey);
    } catch (err) {
      const message = (err as Error).message || 'Invalid API key';
      res.status(401).json({
        jsonrpc: '2.0',
        error: { code: -32001, message },
        id: null,
      });
      return null;
    }
  }
}
