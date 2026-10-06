import { McpContext } from '../interfaces';
import { registerAllTools } from './index';
import { isReadOnlyToolName } from '../destructive-tools';
import { graceReadOnlyScopes } from '../scopes';
import { McpSessionStore } from '../mcp-session-store';
import { deriveAgentAccess } from 'src/modules/agent/agent-tools.core';
import { USER_ROLES, getRolePermissions } from 'src/lib/auth/roles.constants';

/**
 * L3: during the feature grace period the HTTP side lets reads through on
 * feature-gated routes and 403s writes. MCP and the assistant must match:
 * gated tool groups register their read tools only.
 */

function register(
  scopes: string[],
  permissions: string[],
  readOnlyScopes: string[] = [],
): string[] {
  const names: string[] = [];
  const server = {
    tool: (name: string) => {
      names.push(name);
    },
  } as never;
  const ctx = {
    businessId: 'b-1',
    userId: 'u-1',
    userName: 'U',
    scopes,
    permissions,
    readOnlyScopes,
    hasScope: (s: string) => scopes.includes(s),
    hasPermission: (p: string) => permissions.includes(p),
    canDestruct: () => scopes.includes('destructive'),
    audit: jest.fn(),
  } as unknown as McpContext;
  registerAllTools(server, ctx);
  return names;
}

const ALL_PERMS = getRolePermissions(USER_ROLES.RESTAURANT_OWNER);

describe('registerAllTools — read-only scopes (L3)', () => {
  it('a read-only scope registers its read tools only', () => {
    const full = register(['loyalty'], ALL_PERMS);
    const graced = register(['loyalty'], ALL_PERMS, ['loyalty']);

    expect(full.some((n) => !isReadOnlyToolName(n))).toBe(true);
    expect(graced.length).toBeGreaterThan(0);
    expect(graced.every((n) => isReadOnlyToolName(n))).toBe(true);
    expect(graced).toEqual(full.filter((n) => isReadOnlyToolName(n)));
  });

  it('other scopes keep their write tools', () => {
    const graced = register(['orders', 'loyalty'], ALL_PERMS, ['loyalty']);
    const ordersOnly = register(['orders'], ALL_PERMS);

    for (const name of ordersOnly) expect(graced).toContain(name);
  });
});

describe('graceReadOnlyScopes', () => {
  const future = new Date(Date.now() + 60_000);

  it('marks only feature-gated scopes, and only while grace runs', () => {
    expect(graceReadOnlyScopes(['orders', 'loyalty'], future)).toEqual([
      'loyalty',
    ]);
    expect(graceReadOnlyScopes(['loyalty'], new Date(Date.now() - 1))).toEqual(
      [],
    );
    expect(graceReadOnlyScopes(['loyalty'], null)).toEqual([]);
  });

  it('the assistant gets the same read-only scopes', () => {
    const access = deriveAgentAccess(
      USER_ROLES.MANAGER,
      undefined,
      ['pos', 'orders', 'customers', 'loyalty'],
      future,
    );
    expect(access.readOnlyScopes).toEqual(['loyalty']);
  });
});

describe('McpSessionStore.closeForKey (L4)', () => {
  it('closes and forgets every session of that key only', async () => {
    const store = new McpSessionStore();
    const close = jest.fn().mockResolvedValue(undefined);
    const other = jest.fn().mockResolvedValue(undefined);
    const entry = (apiKeyId: string, c: jest.Mock) => ({
      transport: { handleRequest: jest.fn() },
      server: { close: c },
      lastActivity: Date.now(),
      apiKeyId,
    });
    store.registry.add('s-1', entry('k-1', close));
    store.registry.add('s-2', entry('k-1', close));
    store.registry.add('s-3', entry('k-2', other));

    await expect(store.closeForKey('k-1')).resolves.toBe(2);

    expect(close).toHaveBeenCalledTimes(2);
    expect(other).not.toHaveBeenCalled();
    expect(store.registry.has('s-1')).toBe(false);
    expect(store.registry.has('s-3')).toBe(true);
  });
});
