/**
 * `mcp.service.ts` loads the ESM-only MCP SDK and `src/lib/common` re-exports
 * `@thallesp/nestjs-better-auth`; neither is needed to test the controller's
 * tenant scoping, so both are stubbed.
 */
jest.mock('./mcp.service', () => ({ McpService: class {} }));
jest.mock('./api-key.service', () => ({ ApiKeyService: class {} }));
jest.mock('@thallesp/nestjs-better-auth', () => {
  const noopDecorator = () => () => undefined;
  return {
    AllowAnonymous: noopDecorator,
    OptionalAuth: noopDecorator,
    Session: noopDecorator,
    Roles: noopDecorator,
    Hook: noopDecorator,
    BeforeHook: noopDecorator,
    AfterHook: noopDecorator,
    AuthGuard: class {},
    AuthService: class {},
    AuthModule: class {},
  };
});
jest.mock('better-auth/node', () => ({
  fromNodeHeaders: () => new Headers(),
  toNodeHandler: () => () => undefined,
}));

import { McpController } from './mcp.controller';
import { TenantContext } from 'src/lib/tenant';

/**
 * AI-09: `/mcp` is not a `business/:businessId` URL, so no tenant scope was
 * ever opened for it and the Prisma tenant extension passed every tool query
 * through. The controller now runs each transport call inside the key's scope.
 */

const KEY = {
  id: 'k-1',
  name: 'k',
  userId: 'u-1',
  restaurantId: 'b-tenant',
  scopes: ['orders'],
  permissions: ['operations:read'],
  rateLimit: 60,
  userName: 'U',
};

const makeController = () => {
  const seen: Record<string, string | undefined> = {};
  const mcpService = {
    handleRequest: jest.fn(async () => {
      // A tool handler runs somewhere inside this call.
      await Promise.resolve();
      seen.post = TenantContext.getRestaurantId();
    }),
    handleGetRequest: jest.fn(() => {
      seen.get = TenantContext.getRestaurantId();
      return Promise.resolve();
    }),
    handleDeleteRequest: jest.fn(() => {
      seen.delete = TenantContext.getRestaurantId();
      return Promise.resolve();
    }),
  };
  const apiKeyService = { validate: jest.fn().mockResolvedValue(KEY) };
  const controller = new McpController(
    mcpService as never,
    apiKeyService as never,
  );
  const res = {
    headersSent: false,
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
  };
  const req = {
    headers: { authorization: 'Bearer pos_k_x' },
    body: { jsonrpc: '2.0', method: 'tools/call' },
  };
  return { controller, mcpService, apiKeyService, seen, req, res };
};

describe('McpController — tenant scope during MCP calls (AI-09)', () => {
  it('runs a POST (tool call) inside the key’s tenant scope', async () => {
    const { controller, seen, req, res } = makeController();

    await controller.handlePost(req, res);

    expect(seen.post).toBe('b-tenant');
  });

  it('runs GET and DELETE inside the same scope', async () => {
    const { controller, seen, req, res } = makeController();

    await controller.handleGet(req, res);
    await controller.handleDelete(req, res);

    expect(seen.get).toBe('b-tenant');
    expect(seen.delete).toBe('b-tenant');
  });

  it('leaves no scope behind after the request', async () => {
    const { controller, req, res } = makeController();

    await controller.handlePost(req, res);

    expect(TenantContext.getRestaurantId()).toBeUndefined();
  });

  it('opens no scope and calls nothing when the key is refused', async () => {
    const { controller, mcpService, apiKeyService, req, res } =
      makeController();
    apiKeyService.validate.mockRejectedValue(new Error('revoked'));

    await controller.handlePost(req, res);

    expect(mcpService.handleRequest).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
  });

  it('answers every refusal with the same generic text (BE-KEY-07)', async () => {
    const { controller, apiKeyService, req, res } = makeController();
    apiKeyService.validate.mockRejectedValue(
      Object.assign(new Error('API key has expired'), { reason: 'expired' }),
    );

    await controller.handlePost(req, res);

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error: { code: -32001, message: 'Invalid API key' },
      }),
    );
  });

  it('after ten failures from one address, 429 without a lookup (BE-KEY-07)', async () => {
    const { controller, apiKeyService, res } = makeController();
    apiKeyService.validate.mockRejectedValue(new Error('unknown'));
    const bad = {
      ip: '203.0.113.5',
      headers: { authorization: 'Bearer pos_k_guess' },
      body: {},
    };

    for (let i = 0; i < 10; i++) await controller.handlePost(bad, res);
    expect(apiKeyService.validate).toHaveBeenCalledTimes(10);

    await controller.handlePost(bad, res);

    expect(apiKeyService.validate).toHaveBeenCalledTimes(10);
    expect(res.status).toHaveBeenLastCalledWith(429);
    expect(res.set).toHaveBeenCalledWith('Retry-After', expect.any(String));
  });

  it('passes the caller address on so the key can stamp its network', async () => {
    const { controller, apiKeyService, res } = makeController();
    await controller.handlePost(
      {
        ip: '198.51.100.7',
        headers: { authorization: 'Bearer pos_k_x' },
        body: {},
      },
      res,
    );
    expect(apiKeyService.validate).toHaveBeenCalledWith(
      'pos_k_x',
      '198.51.100.7',
    );
  });
});
