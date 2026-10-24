import { AGENT_ROLES, FEATURE_REGISTRY, USER_ROLES } from '@ocopus/domain';
import { McpContext } from 'src/modules/mcp/interfaces';
import { registerAllTools } from 'src/modules/mcp/tools';
import { deriveAgentAccess } from './agent-tools.core';
import { allPackMcpTools } from '../../../test/helpers/mcp-pack-tools';

/**
 * BE-AI-12, brief §8.1 and D3: the assistant never shows STAFF a money
 * aggregate — sales, revenue, the payments ledger, cash-drawer totals,
 * expenses, costs or margins — not in an answer and not in a tool card. The
 * tools are permission-gated one by one; nothing pinned the rule as a whole,
 * so a new tool or a widened permission could quietly hand a counter terminal
 * the day's takings. This builds the real tool set for each role with every
 * feature switched on and checks it.
 *
 * Order-level amounts are allowed (D3): a single order's total and the
 * payments on one order are on the bill STAFF already hand over, and the
 * customers screen shows STAFF one customer's spend.
 */

type Handler = (args: Record<string, unknown>) => Promise<unknown>;

const EVERY_FEATURE = FEATURE_REGISTRY.map((f) => f.slug);

function toolsFor(
  role: string,
  services: Record<string, unknown> = {},
): Map<string, Handler> {
  const access = deriveAgentAccess(role, undefined, EVERY_FEATURE);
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
    role,
    // The assistant's own tool set: no MCP write policy (it has approvals).
    source: 'agent',
    scopes: access.scopes,
    permissions: access.permissions,
    hasScope: (s: string) => access.scopes.includes(s),
    hasPermission: (p: string) => access.permissions.includes(p),
    canDestruct: () => access.scopes.includes('destructive'),
    audit: jest.fn().mockResolvedValue(undefined),
    ...services,
    // BND-3b: the packs' tool groups, as the full-pack app provides them.
    packTools: allPackMcpTools(services),
  } as unknown as McpContext;
  registerAllTools(server, ctx);
  return tools;
}

/**
 * Tools whose result is a money aggregate. None of them may reach STAFF.
 * Revenue roles (MANAGER and above) keep them.
 */
const MONEY_AGGREGATE_TOOLS = [
  // Sales and revenue
  'get-dashboard-stats',
  'get-sales-summary',
  'get-top-selling-items',
  'get-revenue-trends',
  'get-payment-breakdown',
  'get-payment-summary',
  'get-peak-hours',
  // Cash drawer totals
  'get-current-cash-drawer-session',
  'get-cash-drawer-history',
  'get-cash-drawer-session',
  // Expenses and costs
  'list-expenses',
  'get-expense-summary',
  // Tax and accounting totals
  'get-gst-summary',
  'export-tax-report',
  'list-accounting-exports',
  'create-accounting-export',
  'download-accounting-export',
  // Business-wide customer spend and rankings (top spenders, lifetime value)
  'get-customer-insights',
  'get-loyalty-leaderboard',
];

/**
 * STAFF's whole tool set, pinned. A change here is a decision about what the
 * floor can ask the assistant, so it has to be made on purpose: check the new
 * tool's output for money totals before adding it.
 */
// CX5: drivers, zones and assigning are MANAGER+ (as over HTTP), so a
// STAFF member's assistant no longer gets them.
const STAFF_TOOLS = [
  'calculate-delivery-fee',
  'create-customer',
  'create-expense',
  'estimate-wait-time',
  'find-customer-by-phone',
  'find-delivery-zone-for-point',
  'get-active-orders',
  'get-business-subscription',
  'get-customer',
  'get-customer-stats',
  'get-customer-with-orders',
  'get-full-menu',
  'get-inventory-item',
  'get-inventory-stats',
  'get-kitchen-station',
  'get-low-stock-alerts',
  'get-loyalty-account',
  'get-loyalty-account-transactions',
  'get-loyalty-tier-progress',
  'get-loyalty-tiers',
  'get-menu-item',
  'get-order',
  'get-order-by-number',
  'get-order-stats',
  'get-payment',
  'get-payments-by-order',
  'get-purchase-order',
  'get-receipt-deliveries',
  'get-reservation',
  'get-reservation-stats',
  'get-review-aggregate',
  'get-review-aggregates',
  'get-table',
  'get-table-stats',
  'get-unassigned-kitchen-categories',
  'get-waitlist-queue',
  'global-search',
  'list-active-deliveries',
  'list-active-loyalty-promotions',
  'list-all-loyalty-promotions',
  'list-categories',
  'list-customers',
  'list-delivery-drivers',
  'list-delivery-zones',
  'list-expense-categories',
  'list-inventory',
  'list-item-reviews',
  'list-kitchen-stations',
  'list-menu-items',
  'list-orders',
  'list-payments',
  'list-purchase-orders',
  'list-reservations',
  'list-reviews',
  'list-tables',
  'update-customer',
  'update-delivery-status',
  'update-order-status',
  'validate-coupon',
];

describe('assistant tool sets never carry money aggregates to STAFF (BE-AI-12)', () => {
  it('STAFF get exactly the pinned set', () => {
    expect([...toolsFor(USER_ROLES.STAFF).keys()].sort()).toEqual(
      [...STAFF_TOOLS].sort(),
    );
  });

  it('STAFF get none of the money-aggregate tools', () => {
    const staff = toolsFor(USER_ROLES.STAFF);
    const leaked = MONEY_AGGREGATE_TOOLS.filter((name) => staff.has(name));
    expect(leaked).toEqual([]);
  });

  it('the denylist names real tools: a manager reaches them', () => {
    // Otherwise a renamed tool would pass the STAFF check by not existing.
    const manager = toolsFor(USER_ROLES.MANAGER);
    const owner = toolsFor(USER_ROLES.RESTAURANT_OWNER);
    const missing = MONEY_AGGREGATE_TOOLS.filter(
      (name) => !manager.has(name) && !owner.has(name),
    );
    expect(missing).toEqual([]);
  });

  it('ACCOUNTANT gets no assistant tools at all', () => {
    expect(toolsFor(USER_ROLES.ACCOUNTANT).size).toBe(0);
    expect(deriveAgentAccess(USER_ROLES.ACCOUNTANT)).toEqual({
      scopes: [],
      permissions: [],
    });
  });

  it('every AGENT_ROLE gets a tool set; nothing else does', () => {
    for (const role of Object.values(USER_ROLES)) {
      const has = toolsFor(role).size > 0;
      expect({ role, has }).toEqual({
        role,
        has: (AGENT_ROLES as readonly string[]).includes(role),
      });
    }
  });
});

describe('STAFF tools strip money totals from mixed results', () => {
  it('get-order-stats drops revenue and average order value for STAFF', async () => {
    const orderService = {
      getOrderStats: jest.fn().mockResolvedValue({
        stats: {
          totalOrders: 12,
          activeOrders: 3,
          totalRevenue: 18450,
          averageOrderValue: 1537.5,
        },
      }),
    };
    const run = (role: string) =>
      toolsFor(role, { orderService }).get('get-order-stats')({});

    const staff = JSON.stringify(await run(USER_ROLES.STAFF));
    expect(staff).not.toContain('totalRevenue');
    expect(staff).not.toContain('18450');
    expect(staff).not.toContain('averageOrderValue');
    expect(staff).toContain('totalOrders');

    const manager = JSON.stringify(await run(USER_ROLES.MANAGER));
    expect(manager).toContain('18450');
  });

  it('get-inventory-stats asks the service for no cost when STAFF call it', async () => {
    const inventoryService = {
      getInventoryStats: jest.fn().mockResolvedValue({ total: 4 }),
    };
    await toolsFor(USER_ROLES.STAFF, { inventoryService }).get(
      'get-inventory-stats',
    )({});
    expect(inventoryService.getInventoryStats).toHaveBeenCalledWith(
      'b-1',
      false,
    );
  });

  it('purchase orders come without costs for STAFF', async () => {
    const purchaseOrderService = {
      findAll: jest.fn().mockResolvedValue({ purchaseOrders: [] }),
      findById: jest.fn().mockResolvedValue({}),
    };
    const tools = toolsFor(USER_ROLES.STAFF, { purchaseOrderService });
    await tools.get('list-purchase-orders')({ limit: 50, offset: 0 });
    await tools.get('get-purchase-order')({ poId: 'po-1' });
    expect(purchaseOrderService.findAll).toHaveBeenCalledWith(
      'b-1',
      expect.anything(),
      false,
    );
    expect(purchaseOrderService.findById).toHaveBeenCalledWith(
      'b-1',
      'po-1',
      false,
    );
  });

  it('list-payments is the STAFF member’s own shift, never the business ledger', async () => {
    const paymentService = {
      getPayments: jest.fn().mockResolvedValue({ payments: [], total: 0 }),
    };
    await toolsFor(USER_ROLES.STAFF, { paymentService }).get('list-payments')({
      limit: 20,
      offset: 0,
    });
    expect(paymentService.getPayments).toHaveBeenCalledWith(
      'b-1',
      expect.objectContaining({ scope: 'own_shift', actorId: 'u-1' }),
    );
  });

  it('get-business-subscription carries no price', async () => {
    const subscriptionService = {
      getEntitlement: jest.fn().mockResolvedValue({
        plan: { slug: 'pro', displayName: 'Pro', priceMinor: 249900 },
        tier: 'PRO',
        entitled: 'paid',
        status: 'active',
        source: 'dodo',
        periodEnd: null,
        cancelAtPeriodEnd: false,
        trialEndsAt: null,
        pastDueEndsAt: null,
        pendingPlan: null,
      }),
    };
    const out = JSON.stringify(
      await toolsFor(USER_ROLES.STAFF, { subscriptionService }).get(
        'get-business-subscription',
      )({}),
    );
    expect(out).not.toContain('249900');
    expect(out).not.toMatch(/price|amount/i);
  });
});
