import {
  Controller,
  Post,
  Get,
  Delete,
  Req,
  Res,
  Logger,
} from '@nestjs/common';
import { SkipIpThrottle } from 'src/lib/common/decorators/skip-ip-throttle.decorator';
import { AllowAnonymous } from 'src/lib/common';
import { TenantContext } from 'src/lib/tenant';
import { McpService } from './mcp.service';
import { resolveClientIp } from 'src/lib/common/utils';
import { AuthFailureLimiter, RateLimitedException } from './rate-limiter';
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
  return TenantContext.run({ businessId: key.businessId }, fn);
}

/** The parts of the Express request and response the key check touches. */
interface McpAuthRequest {
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}
interface McpAuthResponse {
  status(code: number): McpAuthResponse;
  set(name: string, value: string): McpAuthResponse;
  json(body: unknown): unknown;
}

@Controller('mcp')
@AllowAnonymous()
@SkipIpThrottle()
export class McpController {
  private readonly logger = new Logger(McpController.name);
  /** Failed bearer checks per caller address (BE-KEY-07). */
  private readonly authFailures = new AuthFailureLimiter();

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

  /**
   * Resolve the bearer key, or answer the request and return null.
   *
   * Every refusal gets the same text, whatever the reason (unknown, revoked,
   * expired, minter removed, plan, business), so the endpoint can't be used to
   * learn which keys exist (BE-KEY-07). The reason is still logged without the
   * key. Ten failures a minute from one address and it gets 429 before any
   * lookup until the window ends.
   */
  private async extractAndValidateKey(
    req: McpAuthRequest,
    res: McpAuthResponse,
  ): Promise<ValidatedApiKey | null> {
    const ip: string | null = resolveClientIp(req) ?? req.ip ?? null;
    const address = ip ?? 'unknown';

    try {
      this.authFailures.assertAllowed(address);
    } catch (err) {
      if (err instanceof RateLimitedException) {
        res
          .status(429)
          .set('Retry-After', String(err.retryAfterSeconds))
          .json({
            jsonrpc: '2.0',
            error: {
              code: -32029,
              message: 'Too many failed attempts. Try again later.',
            },
            id: null,
          });
        return null;
      }
      throw err;
    }

    const header = req.headers['authorization'];
    const authHeader = typeof header === 'string' ? header : undefined;
    const rawKey = authHeader?.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : '';
    if (!rawKey) {
      this.authFailures.recordFailure(address);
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

    try {
      return await this.apiKeyService.validate(rawKey, ip);
    } catch (err) {
      this.authFailures.recordFailure(address);
      const reason = (err as { reason?: string }).reason ?? 'error';
      this.logger.warn(`MCP key refused (${reason})`);
      res.status(401).json({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Invalid API key' },
        id: null,
      });
      return null;
    }
  }
}
