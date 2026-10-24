import { FEATURE_SCOPES, VALID_PERMISSIONS } from '@ocopus/domain';
import type { McpContext } from '../interfaces';
import { registerAllTools } from './index';
import { allPackMcpTools } from '../../../../test/helpers/mcp-pack-tools';

/**
 * BND-3b: the packs register their tool groups under `MCP_TOOL_PROVIDERS`.
 * The MCP write policy and read-only mode are computed from the scope a group
 * *declares*, so a group must gate on exactly that scope, and the groups must
 * keep the slots (the order tools are offered in) they had in core.
 */
function names(scopes: string[], packTools = allPackMcpTools()): string[] {
  const out: string[] = [];
  const server = { tool: (name: string) => out.push(name) } as never;
  const ctx = {
    businessId: 'b-1',
    userId: 'u-1',
    userName: 'U',
    role: 'restaurant_owner',
    scopes,
    permissions: [...VALID_PERMISSIONS],
    readOnlyScopes: [],
    source: 'agent',
    hasScope: (s: string) => scopes.includes(s),
    hasPermission: () => true,
    canDestruct: () => scopes.includes('destructive'),
    audit: jest.fn(),
    packTools,
  } as unknown as McpContext;
  registerAllTools(server, ctx);
  return out;
}

const groups = allPackMcpTools().flatMap((p) => p.toolGroups);

describe('pack MCP tool groups (BND-3b)', () => {
  it.each(groups.map((g) => [g.scope, g] as const))(
    '%s gates on the scope it declares',
    (scope, group) => {
      const only = { toolGroups: [group] };
      expect(names([scope, 'destructive'], [only]).length).toBeGreaterThan(0);
      const others = [...FEATURE_SCOPES, 'destructive'].filter(
        (s) => s !== scope,
      ) as string[];
      // Every other scope granted: the group adds nothing to the core's tools.
      expect(names(others, [only])).toEqual(names(others, []));
    },
  );

  it('fills the core slots in order, and appends a group without a slot', () => {
    const all = [...FEATURE_SCOPES, 'destructive'] as string[];
    const full = names(all);
    // The table tools come right after the orders and menu tools, as they
    // did when the group lived in core.
    const ordersMenu = names(['orders', 'menu', 'destructive'], []);
    const tables = names(['tables', 'destructive']);
    expect(tables.length).toBeGreaterThan(0);
    expect(full.slice(0, ordersMenu.length)).toEqual(ordersMenu);
    expect(
      full.slice(ordersMenu.length, ordersMenu.length + tables.length),
    ).toEqual(tables);

    const extra = {
      toolGroups: [
        {
          scope: 'orders',
          register: (s: { tool: (n: string) => void }) => s.tool('zz-extra'),
        },
      ],
    };
    // A group whose scope already has a core register still lands after
    // every slotted group (no slot of its own).
    const withExtra = names(all, [...allPackMcpTools(), extra as never]);
    expect(withExtra.at(-1)).toBe('zz-extra');
    expect(withExtra.slice(0, -1)).toEqual(full);
  });

  it('without packs, no pack tool is offered', () => {
    const all = [...FEATURE_SCOPES, 'destructive'] as string[];
    const core = names(all, []);
    const full = names(all);
    expect(core.length).toBeLessThan(full.length);
    for (const n of core) expect(full).toContain(n);
  });
});
