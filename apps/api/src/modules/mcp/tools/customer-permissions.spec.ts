import { ROLE_PERMISSIONS, USER_ROLES, type UserRole } from '@ocopus/domain';
import { McpContext } from '../interfaces';
import { FEATURE_SCOPES, DESTRUCTIVE_SCOPE } from '../scopes';
import { registerAllTools } from './index';

/**
 * BE-CUS-16: the MCP customer, loyalty, coupon and campaign tools follow the
 * customers-brief §3 role table, through the role's default permissions.
 * ACCOUNTANT holds `operations:read` but must not read customer PII; STAFF
 * hold `operations:create/update` but must not build segments or campaigns.
 */

type Handler = (args: Record<string, unknown>) => Promise<unknown>;

function contextFor(
  permissions: string[],
  services: Record<string, unknown> = {},
): McpContext {
  const scopes: string[] = [...FEATURE_SCOPES, DESTRUCTIVE_SCOPE];
  return {
    businessId: 'business-1',
    userId: 'user-1',
    userName: 'Test User',
    scopes,
    permissions,
    hasScope: (s: string) => scopes.includes(s),
    hasPermission: (p: string) => permissions.includes(p),
    canDestruct: () => true,
    audit: jest.fn().mockResolvedValue(undefined),
    ...services,
  } as unknown as McpContext;
}

function registerFor(
  permissions: string[],
  services?: Record<string, unknown>,
): Map<string, Handler> {
  const tools = new Map<string, Handler>();
  const server = {
    tool: (name: string, ...rest: unknown[]) => {
      tools.set(name, rest[rest.length - 1] as Handler);
    },
  } as never;
  registerAllTools(server, contextFor(permissions, services));
  return tools;
}

const forRole = (role: UserRole, services?: Record<string, unknown>) =>
  registerFor([...ROLE_PERMISSIONS[role]], services);

async function run(tools: Map<string, Handler>, name: string) {
  const handler = tools.get(name);
  if (!handler) throw new Error(`${name} is not registered`);
  return JSON.stringify(await handler({}));
}

describe('MCP customer tools follow the customers-brief §3 roles', () => {
  it('an ACCOUNTANT key gets no customer PII tools', () => {
    const tools = forRole(USER_ROLES.ACCOUNTANT);
    for (const name of [
      'list-customers',
      'get-customer',
      'find-customer-by-phone',
      'get-customer-with-orders',
      'get-customer-insights',
      'get-loyalty-account',
      'get-loyalty-account-transactions',
      'get-loyalty-leaderboard',
      'list-campaigns',
      'create-customer',
    ]) {
      expect({ name, registered: tools.has(name) }).toEqual({
        name,
        registered: false,
      });
    }
    // Figures without PII, and tiers/promotions, stay readable (§3).
    expect(tools.has('get-customer-stats')).toBe(true);
    expect(tools.has('get-loyalty-tiers')).toBe(true);
  });

  it('a STAFF key reads and edits customers but cannot touch campaigns, segments, coupons or loyalty settings', () => {
    const tools = forRole(USER_ROLES.STAFF);
    expect(tools.has('list-customers')).toBe(true);
    expect(tools.has('create-customer')).toBe(true);
    expect(tools.has('update-customer')).toBe(true);
    expect(tools.has('get-loyalty-account')).toBe(true);
    for (const name of [
      'create-campaign',
      'create-customer-segment',
      'refresh-customer-segment',
      'list-customer-segments',
      'send-campaign',
      'delete-campaign',
      'delete-customer',
      'create-coupon',
      'update-coupon',
      'delete-coupon',
      'get-loyalty-leaderboard',
      'update-loyalty-settings',
      'create-loyalty-promotion',
      'adjust-loyalty-points',
    ]) {
      expect({ name, registered: tools.has(name) }).toEqual({
        name,
        registered: false,
      });
    }
  });

  it('a MANAGER key gets the campaign, coupon and loyalty management tools', () => {
    const tools = forRole(USER_ROLES.MANAGER);
    for (const name of [
      'create-campaign',
      'create-customer-segment',
      'send-campaign',
      'delete-campaign',
      'delete-customer-segment',
      'delete-customer',
      'create-coupon',
      'delete-coupon',
      'get-loyalty-leaderboard',
      'update-loyalty-settings',
      'adjust-loyalty-points',
    ]) {
      expect({ name, registered: tools.has(name) }).toEqual({
        name,
        registered: true,
      });
    }
  });

  it('never registers send-sms, for any role', () => {
    for (const role of Object.values(USER_ROLES)) {
      expect(forRole(role).has('send-sms')).toBe(false);
    }
  });
});

describe('list-customers masks contact details for STAFF', () => {
  const row = {
    id: 'c1',
    name: 'Priya Shah',
    phone: '+919876543210',
    email: 'priya@gmail.com',
    address: { street: '12 MG Road', city: 'Bengaluru' },
    taxId: '29ABCDE1234F1Z5',
    status: 'active',
  };
  const services = () => ({
    customerService: {
      findAll: jest.fn().mockResolvedValue({ customers: [row], total: 1 }),
      getCustomerInsights: jest.fn().mockResolvedValue({
        totalCustomers: 1,
        topCustomers: [{ id: 'c1', name: 'Priya Shah', phone: row.phone }],
      }),
    },
  });

  it('STAFF see •••• 3210 and p•••@gmail.com, and no address or tax id', async () => {
    const tools = forRole(USER_ROLES.STAFF, services());
    const out = await run(tools, 'list-customers');
    expect(out).not.toContain('9876543210');
    expect(out).not.toContain('priya@gmail.com');
    expect(out).not.toContain('MG Road');
    expect(out).not.toContain('29ABCDE1234F1Z5');
    expect(out).toContain('•••• 3210');
    expect(out).toContain('p•••@gmail.com');
    expect(out).toContain('Priya Shah');
  });

  it('STAFF get no insights tool: it carries business-wide spend (BE-AI-12)', () => {
    expect(
      forRole(USER_ROLES.STAFF, services()).has('get-customer-insights'),
    ).toBe(false);
  });

  it('a revenue key without customers:export gets the insights top list masked', async () => {
    const tools = registerFor(['customers:read', 'analytics:view'], services());
    const out = await run(tools, 'get-customer-insights');
    expect(out).not.toContain('9876543210');
    expect(out).toContain('•••• 3210');
  });

  it('a MANAGER sees the full contact details', async () => {
    const tools = forRole(USER_ROLES.MANAGER, services());
    const out = await run(tools, 'list-customers');
    expect(out).toContain('+919876543210');
    expect(out).toContain('priya@gmail.com');
  });
});
