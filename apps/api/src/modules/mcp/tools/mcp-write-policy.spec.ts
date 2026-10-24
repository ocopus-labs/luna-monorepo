/* eslint-disable @typescript-eslint/no-unsafe-assignment -- hand-built Prisma mocks and jest mock args are untyped */
import { McpContext } from '../interfaces';
import { registerAllTools } from './index';
import {
  DESTRUCTIVE_TOOL_NAMES,
  MCP_MONEY_TOOL_NAMES,
  isMcpMoneyTool,
  isReadOnlyToolName,
} from '../destructive-tools';
import {
  FEATURE_SCOPES,
  VALID_PERMISSIONS,
  isWritePermission,
} from '@ocopus/domain';
import { USER_ROLES, getRolePermissions } from 'src/lib/auth/roles.constants';
import { allPackMcpTools } from '../../../../test/helpers/mcp-pack-tools';

/**
 * BE-KEY-09 (AI-08): an MCP key has nobody approving each call, so a
 * state-changing tool registers only with a write permission in its scope,
 * and money tools only with `destructive` too. BE-KEY-01: every write that
 * registers is audited before it runs, and doesn't run if it can't be.
 */

type Handler = (...a: unknown[]) => Promise<unknown>;

function register(
  scopes: string[],
  permissions: string[],
  opts: {
    source?: 'mcp' | 'agent';
    toolAudit?: McpContext['toolAudit'];
    role?: string;
  } = {},
): Map<string, Handler> {
  const tools = new Map<string, Handler>();
  const server = {
    tool: (name: string, ...rest: unknown[]) => {
      tools.set(name, rest[rest.length - 1] as Handler);
    },
  } as never;
  const ctx = {
    businessId: 'b-1',
    userId: 'u-1',
    userName: 'U',
    scopes,
    permissions,
    role: opts.role ?? 'restaurant_owner',
    readOnlyScopes: [],
    source: opts.source ?? 'mcp',
    toolAudit: opts.toolAudit,
    hasScope: (s: string) => scopes.includes(s),
    hasPermission: (p: string) => permissions.includes(p),
    canDestruct: () => scopes.includes('destructive'),
    audit: jest.fn(),
    // BND-3b: the packs' tool groups, as the full-pack app provides them.
    packTools: allPackMcpTools(),
  } as unknown as McpContext;
  registerAllTools(server, ctx);
  return tools;
}

const ALL_SCOPES = [...FEATURE_SCOPES] as string[];
const ALL_PERMS = [...VALID_PERMISSIONS] as string[];
const READ_PERMS = ALL_PERMS.filter((p) => !isWritePermission(p));
const OWNER_PERMS = getRolePermissions(USER_ROLES.RESTAURANT_OWNER);

describe('MCP write policy (BE-KEY-09)', () => {
  it('a read-only key gets no state-changing tool at all', () => {
    const names = [...register(ALL_SCOPES, READ_PERMS).keys()];
    expect(names.length).toBeGreaterThan(20);
    expect(names.filter((n) => !isReadOnlyToolName(n))).toEqual([]);
  });

  it('the same key with destructive still gets no writes', () => {
    const names = [
      ...register([...ALL_SCOPES, 'destructive'], READ_PERMS).keys(),
    ];
    expect(names.filter((n) => !isReadOnlyToolName(n))).toEqual([]);
  });

  it('a write permission in one scope unlocks that scope only', () => {
    const names = [
      ...register(
        ['orders', 'menu'],
        ['operations:read', 'operations:update', 'catalog:read'],
      ).keys(),
    ];
    expect(names).toContain('list-orders');
    // Menu has no write permission here.
    expect(names).not.toContain('create-menu-item');
    // Order status is a money write (cancel is a void): needs destructive.
    expect(names).not.toContain('update-order-status');
  });

  it('a non-money write registers with its scope’s write permission', () => {
    const names = [
      ...register(
        ['menu'],
        ['catalog:read', 'catalog:create', 'catalog:update'],
      ).keys(),
    ];
    expect(names).toContain('toggle-item-availability');
    // A new item sets a price, so it is a money write too.
    expect(names).not.toContain('create-menu-item');
    // Price changes are money writes.
    expect(names).not.toContain('update-item-price');
    expect(names).not.toContain('update-menu-item');
  });

  it('money writes need destructive as well', () => {
    const without = [...register(ALL_SCOPES, OWNER_PERMS).keys()];
    const withIt = [
      ...register([...ALL_SCOPES, 'destructive'], OWNER_PERMS).keys(),
    ];
    for (const money of MCP_MONEY_TOOL_NAMES) {
      expect(without).not.toContain(money);
    }
    expect(withIt.filter(isMcpMoneyTool).length).toBeGreaterThan(5);
    expect(withIt).toContain('create-payment');
  });

  it('every money tool is a real, state-changing tool and not already destructive', () => {
    const all = [
      ...register([...ALL_SCOPES, 'destructive'], ALL_PERMS, {
        source: 'agent',
      }).keys(),
    ];
    for (const money of MCP_MONEY_TOOL_NAMES) {
      expect(all).toContain(money);
      expect(isReadOnlyToolName(money)).toBe(false);
      expect(DESTRUCTIVE_TOOL_NAMES.has(money)).toBe(false);
    }
  });

  it('the in-app assistant is unaffected (its approval gate covers writes)', () => {
    const agent = [
      ...register(['orders'], ['operations:read', 'operations:update'], {
        source: 'agent',
      }).keys(),
    ];
    expect(agent).toContain('update-order-status');
  });
});

/**
 * Every write an MCP key can reach without `destructive`, reviewed by hand:
 * none takes or moves money, voids a sale, or changes what a customer pays.
 * A new state-changing tool fails this test until someone classifies it —
 * here (reviewed, not money), in `MCP_MONEY_TOOL_NAMES`, or behind
 * `canDestruct()` — so nothing is reachable by omission.
 */
const MCP_NON_MONEY_WRITES = [
  'add-business-to-franchise',
  'add-to-waitlist',
  'assign-delivery',
  'bulk-create-shifts',
  'complete-reservation',
  'confirm-reservation',
  'create-accounting-export',
  'create-campaign',
  'create-customer',
  'create-customer-segment',
  'create-delivery-driver',
  'create-kitchen-station',
  'create-leave-request',
  'create-reservation',
  'create-shift',
  'create-shift-template',
  'dismiss-announcement',
  'generate-loyalty-referral-code',
  'generate-payment-qr',
  'generate-table-qr',
  'invite-franchise-staff',
  'mark-purchase-order-sent',
  'refresh-customer-segment',
  'seat-reservation',
  'seat-waitlist-customer',
  'toggle-item-availability',
  'update-customer',
  'update-delivery-driver',
  'update-delivery-status',
  'update-franchise',
  'update-franchise-menu-template',
  'update-franchise-settings',
  'update-franchise-staff',
  'update-kitchen-station',
  'update-onboarding-state',
  'update-reservation',
  'upsert-auto-reorder-rule',
];

describe('MCP write policy — closed world (BE-KEY-09)', () => {
  it('without destructive, a key with every permission reaches exactly the reviewed writes', () => {
    const names = [...register(ALL_SCOPES, ALL_PERMS).keys()]
      .filter((n) => !isReadOnlyToolName(n))
      .sort();
    expect(names).toEqual([...MCP_NON_MONEY_WRITES].sort());
  });

  it('table QR tools (the link carries the QR token) are MANAGER+ only', () => {
    const qr = ['get-table-qr', 'generate-table-qr', 'generate-all-table-qrs'];
    const all = [...ALL_SCOPES, 'destructive'];
    for (const role of ['staff', 'accountant', 'unknown']) {
      const names = [...register(all, ALL_PERMS, { role }).keys()];
      for (const t of qr) expect(names).not.toContain(t);
    }
    const manager = [...register(all, ALL_PERMS, { role: 'manager' }).keys()];
    for (const t of qr) expect(manager).toContain(t);
  });

  it('a context that does not say where it came from gets the policy (fails closed)', () => {
    const tools = new Map<string, unknown>();
    const scopes = ['menu'];
    const permissions = ['catalog:read'];
    registerAllTools(
      {
        tool: (name: string) => tools.set(name, true),
      } as never,
      {
        businessId: 'b-1',
        userId: 'u-1',
        userName: 'U',
        scopes,
        permissions,
        readOnlyScopes: [],
        hasScope: (s: string) => scopes.includes(s),
        hasPermission: (p: string) => permissions.includes(p),
        canDestruct: () => false,
        audit: jest.fn(),
      } as unknown as McpContext,
    );
    expect([...tools.keys()].every((n) => isReadOnlyToolName(n))).toBe(true);
  });

  it('delivery fees and new menu prices need destructive', () => {
    const names = [...register(ALL_SCOPES, ALL_PERMS).keys()];
    for (const t of [
      'create-delivery-zone',
      'update-delivery-zone',
      'create-menu-item',
      'create-purchase-order',
      'receive-purchase-order-items',
    ]) {
      expect(names).not.toContain(t);
    }
    const withIt = [
      ...register([...ALL_SCOPES, 'destructive'], ALL_PERMS).keys(),
    ];
    expect(withIt).toContain('update-delivery-zone');
    expect(withIt).toContain('create-menu-item');
  });
});

describe('MCP write audit (BE-KEY-01)', () => {
  const writeKey = () => {
    const audit = {
      start: jest.fn().mockResolvedValue('a-1'),
      finish: jest.fn().mockResolvedValue(undefined),
    };
    const tools = register(
      ['menu'],
      ['catalog:read', 'catalog:create', 'catalog:update'],
      { toolAudit: audit },
    );
    return { tools, audit };
  };

  it('audits a write before it runs and records the outcome', async () => {
    const { tools, audit } = writeKey();
    const handler = tools.get('toggle-item-availability');

    // The real handler calls a service the spec doesn't provide, so it fails;
    // the audit row must still be opened first and closed as failed.
    await handler({ itemId: 'i-1', isAvailable: false }, {}).catch(
      () => undefined,
    );

    expect(audit.start).toHaveBeenCalledWith('toggle-item-availability', {
      itemId: 'i-1',
      isAvailable: false,
    });
    expect(audit.finish).toHaveBeenCalledWith('a-1', {
      status: 'failed',
      durationMs: expect.any(Number),
    });
    expect(audit.start.mock.invocationCallOrder[0]).toBeLessThan(
      audit.finish.mock.invocationCallOrder[0],
    );
  });

  it('a write whose audit row cannot be written does not run', async () => {
    const { tools, audit } = writeKey();
    audit.start.mockRejectedValueOnce(new Error('audit down'));

    await expect(
      tools.get('toggle-item-availability')(
        { itemId: 'i-1', isAvailable: false },
        {},
      ),
    ).rejects.toThrow('audit down');
    expect(audit.finish).not.toHaveBeenCalled();
  });

  it('reads are not audited', async () => {
    const { tools, audit } = writeKey();
    const read = [...tools.keys()].find((n) => isReadOnlyToolName(n));
    await tools
      .get(read)({}, {})
      .catch(() => undefined);
    expect(audit.start).not.toHaveBeenCalled();
  });
});
