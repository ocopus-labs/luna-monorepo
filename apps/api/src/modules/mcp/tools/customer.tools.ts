import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';
import { maskEmail, maskPhone } from 'src/lib/common/utils/pii-mask';
import { USER_ROLES, canSeeRevenue } from 'src/lib/auth/roles.constants';
import {
  paginatedTableResult,
  recordResult,
  tableResult,
  type ColumnOptions,
} from './envelope';

/**
 * Customer rows carry decrypted PII — `phone` and `email` come back in the
 * clear from `decryptCustomer`. That is the same data the customers screen
 * shows to the same operator, so displaying it is not a new disclosure; the
 * thing to keep out is the blind-index hash, which `deriveColumns` hides
 * globally and which would otherwise read as "we store your number like this".
 */
const CUSTOMER_COLUMNS: ColumnOptions = {
  prefer: ['name', 'phone', 'email', 'status', 'tags', 'createdAt'],
};

/**
 * Whether the caller sees full contact details in list rows (customers-brief
 * §3, D8). MANAGER and above hold `customers:export`; STAFF don't, so their
 * list rows and the insights top list carry `•••• 3210` / `a•••@domain`
 * instead. A STAFF caller still sees the full record when opening one
 * customer (`get-customer`), as the REST profile does.
 */
function seesFullContact(ctx: McpContext): boolean {
  return ctx.hasPermission('customers:export');
}

/**
 * Who is acting, as `CustomerService` records it. The role is the caller's
 * when the transport knows it, but never more than the key's permissions
 * allow: without `customers:export` the service treats the call as STAFF
 * (e.g. a manager's key minted without it can't set marketing consent).
 */
function customerViewer(ctx: McpContext): { userId: string; role: string } {
  const manager = seesFullContact(ctx);
  const role = manager ? (ctx.role ?? USER_ROLES.MANAGER) : USER_ROLES.STAFF;
  return { userId: ctx.userId, role };
}

/** A customer row with the phone and email masked and the address/tax id dropped. */
export function maskCustomerRow<T>(row: T): T {
  if (!row || typeof row !== 'object') return row;
  const {
    address: _address,
    taxId: _taxId,
    ...rest
  } = row as Record<string, unknown>;
  void _address;
  void _taxId;
  return {
    ...rest,
    ...('phone' in rest
      ? { phone: maskPhone(rest.phone as string | null | undefined) }
      : {}),
    ...('email' in rest
      ? { email: maskEmail(rest.email as string | null | undefined) }
      : {}),
  } as T;
}

const addressSchema = z
  .object({
    street: z.string().optional().describe('Street address'),
    city: z.string().optional().describe('City'),
    state: z.string().optional().describe('State / province'),
    postalCode: z.string().optional().describe('Postal / ZIP code'),
  })
  .optional()
  .describe('Customer address');

export function registerCustomerTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('customers')) return;

  // BE-CUS-16: customer tools check the customer permissions REST mirrors
  // (customers-brief §3), not `operations:*` — ACCOUNTANT holds
  // `operations:read` but may not read customer PII, and STAFF hold
  // `operations:create/update` but may not build segments or campaigns.
  if (ctx.hasPermission('customers:read')) {
    server.tool(
      'list-customers',
      'List customers with optional search, status, tag filters and pagination',
      {
        search: z
          .string()
          .optional()
          .describe('Free-text search across name, phone, email'),
        status: z
          .string()
          .optional()
          .describe('Filter by status: active, inactive'),
        tags: z
          .array(z.string())
          .optional()
          .describe('Filter to customers carrying any of these tags'),
        limit: z
          .number()
          .min(1)
          .max(100)
          .default(25)
          .describe('Number of results'),
        offset: z.number().min(0).default(0).describe('Pagination offset'),
      },
      async (params) => {
        const result = await ctx.customerService.findAll(ctx.businessId, {
          search: params.search,
          status: params.status,
          tags: params.tags,
          limit: params.limit,
          offset: params.offset,
        });
        // Filters only: a search term may be a full phone or email (§10).
        await ctx.audit('customer.list', 'customer', null, {
          filters: {
            status: params.status ?? null,
            tags: params.tags ?? null,
            searched: !!params.search,
            limit: params.limit,
            offset: params.offset,
          },
        });
        const rows = seesFullContact(ctx)
          ? result
          : { ...result, customers: result.customers.map(maskCustomerRow) };
        return paginatedTableResult(rows, 'customers', {
          ...CUSTOMER_COLUMNS,
          title: 'Customers',
        });
      },
    );

    server.tool(
      'get-customer',
      'Get a specific customer by their ID',
      { customerId: z.string().describe('The customer UUID') },
      async ({ customerId }) => {
        const result = await ctx.customerService.findById(
          ctx.businessId,
          customerId,
        );
        await ctx.audit('customer.read', 'customer', customerId);
        return recordResult(result.customer, {
          ...CUSTOMER_COLUMNS,
          title: 'Customer',
          max: 10,
        });
      },
    );

    server.tool(
      'find-customer-by-phone',
      'Look up a single customer by their phone number',
      { phone: z.string().describe('The customer phone number') },
      async ({ phone }) => {
        const result = await ctx.customerService.findByPhone(
          ctx.businessId,
          phone,
        );
        // The phone number is deliberately *not* in the audit details. It is
        // the search term, so writing it here would copy plaintext PII into
        // `audit_logs` — a table with no encryption and a much longer
        // retention than the customer record it describes. The resolved id
        // identifies the same person to anyone entitled to look.
        await ctx.audit(
          'customer.read',
          'customer',
          result?.customer?.id ?? null,
        );
        return recordResult(result.customer, {
          ...CUSTOMER_COLUMNS,
          title: 'Customer',
          max: 10,
        });
      },
    );

    server.tool(
      'get-customer-with-orders',
      'Get a customer along with their order history',
      { customerId: z.string().describe('The customer UUID') },
      async ({ customerId }) => {
        // Spend and order prices only for revenue roles: STAFF get the
        // visit history without money, as on the customers screen.
        const result = await ctx.customerService.findWithOrders(
          ctx.businessId,
          customerId,
          canSeeRevenue(ctx.role),
        );
        await ctx.audit('customer.read_orders', 'customer', customerId);
        return recordResult(result, {
          prefer: [
            'customer.name',
            'customer.phone',
            'customer.status',
            'totalOrders',
            'totalSpent',
            'averageOrderValue',
            'lastVisit',
          ],
          title: 'Customer history',
          max: 10,
        });
      },
    );

    // Business-wide spend: top spenders' totals and average/maximum
    // lifetime value. A money aggregate, so revenue roles only — the
    // assistant never shows STAFF one (BE-AI-12, brief §8.1). Per-customer
    // spend is revenue-roles only too (`get-customer-with-orders`).
    if (ctx.hasPermission('analytics:view')) {
      server.tool(
        'get-customer-insights',
        'Get customer insights: top spenders, at-risk customers, and behaviour trends',
        {},
        async () => {
          const result = await ctx.customerService.getCustomerInsights(
            ctx.businessId,
          );
          await ctx.audit('customer.insights', 'customer', null);
          // A caller without `customers:export` (e.g. a restricted API key)
          // gets the top list without phone numbers (customers-brief §3).
          const shown = seesFullContact(ctx)
            ? result
            : {
                ...result,
                topCustomers: (result.topCustomers ?? []).map(maskCustomerRow),
              };
          return {
            content: [{ type: 'text', text: JSON.stringify(shown, null, 2) }],
          };
        },
      );
    }
  }

  // Figures only, no PII: ACCOUNTANT reads these too, as over REST.
  if (
    ctx.hasPermission('customers:read') ||
    ctx.hasPermission('operations:read')
  ) {
    server.tool(
      'get-customer-stats',
      'Get aggregate customer statistics (totals, new, active, repeat rate)',
      {},
      async () => {
        const result = await ctx.customerService.getStats(ctx.businessId);
        await ctx.audit('customer.stats', 'customer', null);
        return recordResult(result, {
          title: 'Customer statistics',
          max: 10,
        });
      },
    );
  }

  if (ctx.hasPermission('customers:write')) {
    server.tool(
      'create-customer',
      'Create a new customer record',
      {
        name: z.string().describe('Customer full name'),
        phone: z
          .string()
          .describe('Customer phone number (unique per business)'),
        email: z.string().optional().describe('Customer email address'),
        address: addressSchema,
        notes: z.string().optional().describe('Free-form notes'),
        tags: z.array(z.string()).optional().describe('Tags to attach'),
        taxId: z.string().optional().describe('Tax identification number'),
      },
      async (params) => {
        const result = await ctx.customerService.create(
          ctx.businessId,
          {
            name: params.name,
            phone: params.phone,
            email: params.email,
            address: params.address,
            notes: params.notes,
            tags: params.tags,
            taxId: params.taxId,
          },
          customerViewer(ctx),
        );
        await ctx.audit(
          'customer.create',
          'customer',
          result?.customer?.id ?? null,
          { fields: ['name', 'phone', ...(params.email ? ['email'] : [])] },
        );
        return recordResult(result?.customer, {
          ...CUSTOMER_COLUMNS,
          title: 'Customer created',
          max: 10,
        });
      },
    );
  }

  if (ctx.hasPermission('customers:write')) {
    server.tool(
      'update-customer',
      'Update an existing customer record',
      {
        customerId: z.string().describe('The customer UUID'),
        name: z.string().optional().describe('Customer full name'),
        phone: z.string().optional().describe('Customer phone number'),
        email: z.string().optional().describe('Customer email address'),
        address: addressSchema,
        notes: z.string().optional().describe('Free-form notes'),
        tags: z.array(z.string()).optional().describe('Tags to attach'),
        taxId: z.string().optional().describe('Tax identification number'),
        status: z
          .enum(['active', 'inactive'])
          .optional()
          .describe(
            'Status: active or inactive (erase and merge are separate, manager-only actions)',
          ),
      },
      async (params) => {
        const result = await ctx.customerService.update(
          ctx.businessId,
          params.customerId,
          {
            name: params.name,
            phone: params.phone,
            email: params.email,
            address: params.address,
            notes: params.notes,
            tags: params.tags,
            taxId: params.taxId,
            status: params.status,
          },
          customerViewer(ctx),
        );
        await ctx.audit('customer.update', 'customer', params.customerId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  // Delete sits with erase and data export: MANAGER+ (customers-brief §3).
  if (ctx.canDestruct() && ctx.hasPermission('customers:export')) {
    server.tool(
      'delete-customer',
      'IRREVERSIBLE. Permanently delete a customer record and its PII. This is a hard delete, not a deactivation.',
      { customerId: z.string().describe('The customer UUID') },
      async ({ customerId }) => {
        const result = await ctx.customerService.delete(
          ctx.businessId,
          customerId,
          ctx.userId,
        );
        await ctx.audit('customer.delete', 'customer', customerId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
