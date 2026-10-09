import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';
import { maskEmail, maskPhone } from 'src/lib/common/utils/pii-mask';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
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

const segmentRulesSchema = z
  .object({
    minOrders: z
      .number()
      .optional()
      .describe('Minimum lifetime order count to match'),
    minSpend: z.number().optional().describe('Minimum lifetime spend to match'),
    lastVisitDays: z
      .number()
      .optional()
      .describe('Match customers whose last visit was within N days'),
    tags: z
      .array(z.string())
      .optional()
      .describe('Match customers carrying any of these tags'),
    status: z.string().optional().describe('Match status: active, inactive'),
  })
  .describe('Segment rule set');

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
        const result = await ctx.customerService.findWithOrders(
          ctx.businessId,
          customerId,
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

    server.tool(
      'get-customer-insights',
      'Get customer insights: top spenders, at-risk customers, and behaviour trends',
      {},
      async () => {
        const result = await ctx.customerService.getCustomerInsights(
          ctx.businessId,
        );
        await ctx.audit('customer.insights', 'customer', null);
        // STAFF get the top list without phone numbers (customers-brief §3).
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

  // Segments and campaigns are MANAGER+ (customers-brief §3).
  if (ctx.hasPermission('campaigns:manage')) {
    server.tool(
      'list-customer-segments',
      'List all customer segments with their rules and matched customer counts',
      {},
      async () => {
        const result = await ctx.segmentService.getSegments(ctx.businessId);
        await ctx.audit('customer_segment.list', 'customer_segment', null);
        return tableResult(result, {
          prefer: ['name', 'description', 'customerCount', 'updatedAt'],
          labels: { customerCount: 'Customers' },
          title: 'Customer segments',
        });
      },
    );

    server.tool(
      'get-customer-segment',
      'Get a specific customer segment including its recent campaigns',
      { segmentId: z.string().describe('The segment UUID') },
      async ({ segmentId }) => {
        const result = await ctx.segmentService.getSegment(
          ctx.businessId,
          segmentId,
        );
        await ctx.audit('customer_segment.read', 'customer_segment', segmentId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'preview-customer-segment',
      'Preview how many customers a set of segment rules would match, without saving a segment',
      { rules: segmentRulesSchema },
      async ({ rules }) => {
        const result = await ctx.segmentService.previewSegment(
          ctx.businessId,
          rules,
        );
        await ctx.audit('customer_segment.preview', 'customer_segment', null, {
          rules,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'list-campaigns',
      'List all marketing campaigns with their segment and recipient counts',
      {},
      async () => {
        const result = await ctx.campaignService.getCampaigns(ctx.businessId);
        await ctx.audit('campaign.list', 'campaign', null);
        return tableResult(result, {
          prefer: ['name', 'channel', 'status', 'recipientCount', 'sentAt'],
          labels: { recipientCount: 'Recipients' },
          title: 'Campaigns',
        });
      },
    );

    server.tool(
      'get-campaign',
      'Get a specific marketing campaign by its ID',
      { campaignId: z.string().describe('The campaign UUID') },
      async ({ campaignId }) => {
        const result = await ctx.campaignService.getCampaign(
          ctx.businessId,
          campaignId,
        );
        await ctx.audit('campaign.read', 'campaign', campaignId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-campaign-stats',
      'Get delivery and engagement statistics for a campaign',
      { campaignId: z.string().describe('The campaign UUID') },
      async ({ campaignId }) => {
        const result = await ctx.campaignService.getCampaignStats(
          ctx.businessId,
          campaignId,
        );
        await ctx.audit('campaign.stats', 'campaign', campaignId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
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

  if (ctx.hasPermission('campaigns:manage')) {
    server.tool(
      'create-customer-segment',
      'Create a saved customer segment from a set of matching rules',
      {
        name: z.string().describe('Segment name'),
        rules: segmentRulesSchema,
        autoRefresh: z
          .boolean()
          .optional()
          .describe('Recompute the segment membership automatically'),
      },
      async (params) => {
        const result = await ctx.segmentService.createSegment(ctx.businessId, {
          name: params.name,
          rules: params.rules,
          autoRefresh: params.autoRefresh,
        });
        await ctx.audit(
          'customer_segment.create',
          'customer_segment',
          result?.segment?.id ?? null,
          { name: params.name },
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'create-campaign',
      'Create a marketing campaign draft. Creating does NOT send it — use send-campaign to deliver.',
      {
        name: z.string().describe('Campaign name'),
        segmentId: z
          .string()
          .optional()
          .describe('Target segment UUID (omit to target all customers)'),
        channel: z.string().describe('Delivery channel: email, sms, or both'),
        subject: z.string().optional().describe('Subject line (email only)'),
        body: z.string().describe('Message body'),
        scheduledAt: z
          .string()
          .optional()
          .describe('ISO 8601 timestamp to schedule delivery'),
      },
      async (params) => {
        const result = await ctx.campaignService.createCampaign(
          ctx.businessId,
          {
            name: params.name,
            segmentId: params.segmentId,
            channel: params.channel,
            subject: params.subject,
            body: params.body,
            scheduledAt: params.scheduledAt,
          },
          ctx.userId,
        );
        await ctx.audit(
          'campaign.create',
          'campaign',
          result?.campaign?.id ?? null,
          { name: params.name, channel: params.channel },
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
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
          .describe('Status: active or inactive (erase and merge are separate, manager-only actions)'),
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

  if (ctx.hasPermission('campaigns:manage')) {
    server.tool(
      'refresh-customer-segment',
      'Recompute a segment membership against the current customer base',
      { segmentId: z.string().describe('The segment UUID') },
      async ({ segmentId }) => {
        const result = await ctx.segmentService.refreshSegment(
          ctx.businessId,
          segmentId,
        );
        await ctx.audit(
          'customer_segment.refresh',
          'customer_segment',
          segmentId,
        );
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

  if (ctx.canDestruct() && ctx.hasPermission('campaigns:manage')) {
    server.tool(
      'delete-customer-segment',
      'IRREVERSIBLE. Permanently delete a customer segment.',
      { segmentId: z.string().describe('The segment UUID') },
      async ({ segmentId }) => {
        const result = await ctx.segmentService.deleteSegment(
          ctx.businessId,
          segmentId,
        );
        await ctx.audit(
          'customer_segment.delete',
          'customer_segment',
          segmentId,
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'send-campaign',
      'IRREVERSIBLE. Immediately send a campaign as bulk SMS/email to every customer in its segment. Messages cannot be recalled once dispatched.',
      { campaignId: z.string().describe('The campaign UUID') },
      async ({ campaignId }) => {
        const result = await ctx.campaignService.sendCampaign(
          ctx.businessId,
          campaignId,
        );
        await ctx.audit('campaign.send', 'campaign', campaignId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'delete-campaign',
      'IRREVERSIBLE. Permanently delete a campaign and its recipient records.',
      { campaignId: z.string().describe('The campaign UUID') },
      async ({ campaignId }) => {
        const result = await ctx.campaignService.deleteCampaign(
          ctx.businessId,
          campaignId,
        );
        await ctx.audit('campaign.delete', 'campaign', campaignId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
