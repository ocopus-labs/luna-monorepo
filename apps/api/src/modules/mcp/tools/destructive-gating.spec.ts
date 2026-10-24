import { McpContext } from '../interfaces';
import { registerAllTools } from './index';
import { DESTRUCTIVE_TOOL_CASES } from '../destructive-tools';
import { allPackMcpTools } from '../../../../test/helpers/mcp-pack-tools';

/**
 * These tests pin the security contract of the MCP tool surface:
 *
 *  1. A tool group is not registered at all unless the key holds its scope.
 *  2. A destructive tool is not registered at all unless the key ALSO holds
 *     the explicit `destructive` scope.
 *
 * Registration-time gating (rather than a check inside the handler) is the
 * point: a tool the key may not use never appears in tools/list, so the model
 * cannot see it, attempt it, or be talked into attempting it.
 */

/** Records what registerAllTools() registers, standing in for McpServer. */
function createServerSpy() {
  const names: string[] = [];
  return {
    names,
    server: {
      tool: (name: string) => {
        names.push(name);
      },
    } as never,
  };
}

function createContext(scopes: string[], permissions: string[]): McpContext {
  const ctx = {
    businessId: 'business-1',
    userId: 'user-1',
    userName: 'Test User',
    apiKeyId: 'key-1',
    apiKeyName: 'test key',
    scopes,
    permissions,
    hasScope(scope: string) {
      return this.scopes.includes(scope);
    },
    hasPermission(perm: string) {
      return this.permissions.includes(perm);
    },
    canDestruct() {
      return this.scopes.includes('destructive');
    },
    audit: jest.fn().mockResolvedValue(undefined),
    // BND-3b: the packs' tool groups, as the full-pack app provides them.
    packTools: allPackMcpTools(),
  };

  // The tool factories only touch services inside handlers, which these tests
  // never invoke — registration itself reads scopes/permissions only.
  return ctx as unknown as McpContext;
}

function register(scopes: string[], permissions: string[]): string[] {
  const { server, names } = createServerSpy();
  registerAllTools(server, createContext(scopes, permissions));
  return names;
}

/** Destructive tools paired with the scope + permission that would expose them. */
const DESTRUCTIVE_CASES = DESTRUCTIVE_TOOL_CASES;

describe('MCP destructive gating', () => {
  describe.each(DESTRUCTIVE_CASES)('$tool', ({ tool, scope, permission }) => {
    it('is not registered without the destructive scope', () => {
      expect(register([scope], [permission])).not.toContain(tool);
    });

    it('is registered once the destructive scope is granted', () => {
      expect(register([scope, 'destructive'], [permission])).toContain(tool);
    });

    it('stays unregistered when the destructive scope is present but the permission is not', () => {
      expect(register([scope, 'destructive'], [])).not.toContain(tool);
    });
  });

  it('lists the campaign and segment deletes as destructive (BE-CUS-16)', () => {
    const tools = DESTRUCTIVE_CASES.map((c) => c.tool);
    expect(tools).toEqual(
      expect.arrayContaining([
        'delete-campaign',
        'delete-customer-segment',
        'configure-loyalty-tiers',
      ]),
    );
    expect(tools).not.toContain('send-sms');
  });

  it('registers nothing at all for a key with no scopes', () => {
    expect(register([], [])).toHaveLength(0);
  });

  it('grants nothing on its own — `destructive` alone registers no tools', () => {
    expect(
      register(['destructive'], ['operations:update', 'billing:refund']),
    ).toHaveLength(0);
  });

  it('does not leak destructive tools from one scope into another', () => {
    // A key destructive-enabled for customers must not gain loyalty's
    // destructive tools, since it lacks the loyalty scope.
    const names = register(
      ['customers', 'destructive'],
      ['customers:export', 'loyalty:manage', 'billing:refund'],
    );
    expect(names).toContain('delete-customer');
    expect(names).not.toContain('adjust-loyalty-points');
  });

  it('still registers ordinary read tools without the destructive scope', () => {
    const names = register(['customers'], ['customers:read']);
    expect(names).toContain('list-customers');
    expect(names).not.toContain('delete-customer');
  });

  it('never registers tools excluded for tenant-isolation reasons', () => {
    // These wrap platform-global or cross-tenant service methods and must not
    // be reachable from a business-scoped key under ANY scope combination.
    const everyScope = [
      'customers',
      'reservations',
      'waitlist',
      'delivery',
      'kitchen',
      'loyalty',
      'coupons',
      'cash-drawer',
      'receipts',
      'tax',
      'accounting',
      'purchase-orders',
      'subscription',
      'franchise',
      'staff-schedule',
      'notifications',
      'announcements',
      'reviews',
      'qr',
      'onboarding',
      'destructive',
    ];
    const everyPermission = [
      'operations:create',
      'operations:read',
      'operations:update',
      'operations:cancel',
      'catalog:create',
      'catalog:read',
      'catalog:update',
      'catalog:delete',
      'scheduling:create',
      'scheduling:read',
      'scheduling:update',
      'scheduling:delete',
      'inventory:create',
      'inventory:read',
      'inventory:update',
      'inventory:manage_stock',
      'billing:create_invoice',
      'billing:read_invoice',
      'billing:process_payment',
      'billing:refund',
      'billing:view_reports',
      'billing:manage_subscriptions',
      'analytics:view',
      'analytics:export',
      'business:read',
      'business:update',
      'business:manage_settings',
      'staff:manage',
      'staff:manage_shifts',
      'franchise:read',
      'franchise:update',
      'franchise:delete',
      'franchise:manage_businesses',
      'franchise:manage_franchise_staff',
      'restaurant:manage_tables',
      'customers:read',
      'customers:write',
      'customers:export',
      'customers:consent',
      'loyalty:redeem',
      'loyalty:manage',
      'coupons:manage',
      'campaigns:manage',
    ];
    const names = register(everyScope, everyPermission);

    // Platform-global announcement mutations (no tenant scoping in the service).
    expect(names).not.toContain('create-announcement');
    expect(names).not.toContain('delete-announcement');
    expect(names).not.toContain('toggle-announcement-publish');
    // Known data-loss path: overwrites MenuItem.categories at every location.
    expect(names).not.toContain('push-menu-to-locations');
    // Subscription money movement and webhook-driven state.
    expect(names).not.toContain('cancel-subscription');
    expect(names).not.toContain('change-plan');
    // Bulk PII export.
    expect(names).not.toContain('export-customers-csv');
    // Free-number SMS: removed at launch (BE-CUS-16).
    expect(names).not.toContain('send-sms');
  });
});
