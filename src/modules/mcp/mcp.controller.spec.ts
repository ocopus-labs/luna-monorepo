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
});
