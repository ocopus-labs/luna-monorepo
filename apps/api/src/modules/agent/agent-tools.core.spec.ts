import {
  ToolCollector,
  deriveAgentAccess,
  toolErrorMessage,
  unwrapToolResult,
} from './agent-tools.core';
import { USER_ROLES, getRolePermissions } from 'src/lib/auth/roles.constants';
import { FEATURE_SCOPES } from 'src/modules/mcp/scopes';

describe('deriveAgentAccess', () => {
  it('grants every feature scope to an owner', () => {
    const access = deriveAgentAccess(USER_ROLES.RESTAURANT_OWNER);
    for (const scope of FEATURE_SCOPES) {
      expect(access.scopes).toContain(scope);
    }
  });

  it('mirrors ROLE_PERMISSIONS exactly rather than widening it', () => {
    for (const role of [
      USER_ROLES.RESTAURANT_OWNER,
      USER_ROLES.MANAGER,
      USER_ROLES.STAFF,
    ]) {
      expect(deriveAgentAccess(role).permissions).toEqual(
        getRolePermissions(role),
      );
    }
  });

  it('withholds the destructive meta-scope from staff', () => {
    expect(deriveAgentAccess(USER_ROLES.STAFF).scopes).not.toContain(
      'destructive',
    );
  });

  it('grants the destructive meta-scope to manager and above', () => {
    for (const role of [
      USER_ROLES.MANAGER,
      USER_ROLES.RESTAURANT_OWNER,
      USER_ROLES.FRANCHISE_OWNER,
      USER_ROLES.SUPER_ADMIN,
    ]) {
      expect(deriveAgentAccess(role).scopes).toContain('destructive');
    }
  });

  // Business VIEWER was removed (2026-10-07); a leftover `viewer` row is an
  // unknown role and fails closed.
  it('gives a removed viewer role nothing at all', () => {
    expect(deriveAgentAccess('viewer')).toEqual({
      scopes: [],
      permissions: [],
    });
  });

  // BusinessUser.role is a plain string column. A role added to the database
  // before the code knows about it must not inherit anyone else's access.
  it('fails closed on an unrecognised role', () => {
    for (const role of ['', 'owner', 'Manager', 'head_chef', 'super-admin']) {
      expect(deriveAgentAccess(role)).toEqual({ scopes: [], permissions: [] });
    }
  });

  /**
   * `BusinessUser.permissions` is not an "extras" list — it is seeded from the
   * role at membership creation and then edited by grant/revoke. Reading the
   * role instead hands back a permission an owner explicitly took away, inside
   * the widest write surface in the product.
   */
  it('honours the per-member permission list over the role defaults', () => {
    const rolePerms = getRolePermissions(USER_ROLES.MANAGER);
    const revoked = rolePerms.filter((p) => p !== 'billing:process_payment');

    const access = deriveAgentAccess(USER_ROLES.MANAGER, revoked);
    expect(access.permissions).not.toContain('billing:process_payment');
    expect(access.permissions).toEqual(revoked);
  });

  it('falls back to the role when the member list is empty', () => {
    // The schema default is `[]`, so rows created outside team.service /
    // business.service have nothing to go on.
    for (const empty of [undefined, []]) {
      expect(deriveAgentAccess(USER_ROLES.MANAGER, empty).permissions).toEqual(
        getRolePermissions(USER_ROLES.MANAGER),
      );
    }
  });

  it('still refuses the removed viewer role even with permissions attached', () => {
    expect(
      deriveAgentAccess('viewer', ['operations:read', 'billing:refund']),
    ).toEqual({ scopes: [], permissions: [] });
  });

  it('does not let a permission list rehabilitate an unknown role', () => {
    expect(deriveAgentAccess('head_chef', ['operations:read'])).toEqual({
      scopes: [],
      permissions: [],
    });
  });
});

describe('ToolCollector', () => {
  it('keeps what the tool modules register, in order', () => {
    const c = new ToolCollector();
    const handler = jest.fn();
    c.tool('list-orders', 'List orders', {}, handler);
    c.tool('get-order', 'Get an order', { id: 'zod' }, handler);

    expect(c.size).toBe(2);
    expect(c.names()).toEqual(['list-orders', 'get-order']);
    expect(c.entries()[1]).toEqual({
      name: 'get-order',
      description: 'Get an order',
      shape: { id: 'zod' },
      handler,
    });
  });

  it('lets a later registration of the same name win', () => {
    const c = new ToolCollector();
    c.tool('x', 'first', {}, jest.fn());
    c.tool('x', 'second', {}, jest.fn());
    expect(c.size).toBe(1);
    expect(c.entries()[0].description).toBe('second');
  });

  // The whole design depends on borrowing `registerAllTools`. If a tool module
  // starts using an API the collector doesn't implement, the tools it registers
  // would silently vanish from the assistant — so that has to be loud.
  it('throws when the tool modules reach for an unimplemented method', () => {
    const guarded = new ToolCollector().guard() as unknown as Record<
      string,
      unknown
    >;
    expect(() => guarded.registerTool).toThrow(/registerTool/);
    expect(() => guarded.prompt).toThrow(/does not implement/);
  });

  it('passes through the methods it does implement', () => {
    const guarded = new ToolCollector().guard();
    expect(() => guarded.tool('a', 'b', {}, jest.fn())).not.toThrow();
    expect(guarded.size).toBe(1);
  });
});

describe('unwrapToolResult', () => {
  it('parses the single JSON text part every tool in this repo returns', () => {
    const result = unwrapToolResult({
      content: [{ type: 'text', text: '{"total":1250,"currency":"INR"}' }],
    });
    expect(result).toEqual({ total: 1250, currency: 'INR' });
  });

  it('returns prose as a bare string', () => {
    expect(
      unwrapToolResult({
        content: [{ type: 'text', text: 'Order cancelled' }],
      }),
    ).toBe('Order cancelled');
  });

  it('leaves multi-part and non-text results untouched', () => {
    const multi = {
      content: [
        { type: 'text', text: '"a"' },
        { type: 'text', text: '"b"' },
      ],
    };
    expect(unwrapToolResult(multi)).toBe(multi);

    const image = { content: [{ type: 'image', data: 'x', mimeType: 'png' }] };
    expect(unwrapToolResult(image)).toBe(image);
  });

  it('leaves anything that is not an envelope untouched', () => {
    expect(unwrapToolResult('plain')).toBe('plain');
    expect(unwrapToolResult(null)).toBeNull();
    expect(unwrapToolResult({ ok: true })).toEqual({ ok: true });
    expect(unwrapToolResult({ content: [] })).toEqual({ content: [] });
  });

  // JSON.parse('null') succeeds and yields null, which must not be mistaken
  // for a parse failure and turned back into the string "null".
  it('preserves a JSON null', () => {
    expect(
      unwrapToolResult({ content: [{ type: 'text', text: 'null' }] }),
    ).toBeNull();
  });
});

describe('toolErrorMessage', () => {
  it('prefers a Nest exception response message', () => {
    expect(
      toolErrorMessage({
        message: 'Not Found',
        response: { message: 'Order 1043 does not exist', statusCode: 404 },
      }),
    ).toBe('Order 1043 does not exist');
  });

  it('joins a validation-pipe message array', () => {
    expect(
      toolErrorMessage({
        response: { message: ['id must be a UUID', 'qty must be positive'] },
      }),
    ).toBe('id must be a UUID; qty must be positive');
  });

  it('falls back to the error message', () => {
    expect(toolErrorMessage(new Error('connection refused'))).toBe(
      'connection refused',
    );
  });

  // A thrown string or a message-less error must not become "undefined" in a
  // transcript the operator reads.
  it('never returns an empty or undefined message', () => {
    expect(toolErrorMessage('boom')).toBe('The tool failed.');
    expect(toolErrorMessage(undefined)).toBe('The tool failed.');
    const bare = new Error('');
    expect(toolErrorMessage(bare)).toBe('Error');
  });
});

/**
 * AI-04: the assistant's tool surface follows the business's enabled features,
 * and IDT-02: a member's permission list can narrow the role, never widen it.
 */
describe('deriveAgentAccess — features and effective permissions', () => {
  it('drops loyalty scopes when the loyalty feature is disabled', () => {
    const access = deriveAgentAccess(USER_ROLES.MANAGER, undefined, [
      'pos',
      'orders',
      'customers',
    ]);
    expect(access.scopes).not.toContain('loyalty');
    expect(access.scopes).toContain('orders');
  });

  it('keeps every scope when the feature set is unknown', () => {
    const access = deriveAgentAccess(USER_ROLES.MANAGER);
    expect(access.scopes).toEqual(expect.arrayContaining([...FEATURE_SCOPES]));
  });

  it('ignores permissions above the role stored on the member row', () => {
    const access = deriveAgentAccess(USER_ROLES.MANAGER, [
      'operations:read',
      'billing:refund',
      'staff:manage',
    ]);
    expect(access.permissions).toEqual(['operations:read']);
  });
});

describe('deriveAgentAccess — warehouse kind (RX-08)', () => {
  const SELLING = [
    'orders',
    'payments',
    'cash-drawer',
    'customers',
    'receipts',
  ];

  it('drops the selling scopes at a warehouse, with or without a feature set', () => {
    const withFeatures = deriveAgentAccess(
      USER_ROLES.RESTAURANT_OWNER,
      undefined,
      ['analytics', 'menu', 'inventory', 'ai-assistant'],
      null,
      'warehouse',
    );
    const unknown = deriveAgentAccess(
      USER_ROLES.RESTAURANT_OWNER,
      undefined,
      undefined,
      null,
      'warehouse',
    );
    for (const access of [withFeatures, unknown]) {
      for (const scope of SELLING) expect(access.scopes).not.toContain(scope);
      expect(access.scopes).toContain('inventory');
      expect(access.scopes).toContain('menu');
    }
  });

  it('a store keeps them', () => {
    const access = deriveAgentAccess(
      USER_ROLES.RESTAURANT_OWNER,
      undefined,
      ['pos', 'orders', 'customers', 'analytics'],
      null,
      'store',
    );
    for (const scope of SELLING) expect(access.scopes).toContain(scope);
  });
});
