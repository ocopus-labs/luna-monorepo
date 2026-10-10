import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { SEGMENT_RULE_LIMITS } from '@ocopus/domain';
import { McpContext } from '../interfaces';
import { tableResult } from './envelope';

const L = SEGMENT_RULE_LIMITS;

/** The same bounds as `SegmentRulesDto`; the service re-checks them. */
const segmentRulesSchema = z
  .object({
    minOrders: z
      .number()
      .int()
      .min(0)
      .max(L.minOrdersMax)
      .optional()
      .describe('At least this many completed orders'),
    minSpend: z
      .number()
      .min(0)
      .max(L.minSpendMax)
      .optional()
      .describe('At least this much spend, net of refunds'),
    lastVisitDays: z
      .number()
      .int()
      .min(L.lastVisitDaysMin)
      .max(L.lastVisitDaysMax)
      .optional()
      .describe('Last completed order within this many days (business time)'),
    tags: z
      .array(z.string().max(L.tagMaxLength))
      .max(L.tagsMax)
      .optional()
      .describe('Carries any of these tags'),
    status: z
      .enum(['active', 'inactive'])
      .optional()
      .describe('Defaults to active'),
    tierId: z
      .string()
      .uuid()
      .optional()
      .describe('In this loyalty tier (loyalty on)'),
  })
  .strict()
  .describe('Segment rules; customers must match every rule');

const json = (result: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
});

/**
 * Segments and campaigns (customers-brief §3, §5.6-5.7; BE-CUS-16, -26): their
 * own `campaigns` scope, dropped when the feature is off, and MANAGER+ through
 * `campaigns:manage`. Previews are masked; nothing here returns contact details.
 */
export function registerCampaignTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('campaigns') || !ctx.hasPermission('campaigns:manage'))
    return;

  server.tool(
    'list-customer-segments',
    'List customer segments with their rules, member counts and email-reachable counts',
    {},
    async () => {
      const result = await ctx.segmentService.getSegments(ctx.businessId);
      await ctx.audit('customer_segment.list', 'customer_segment', null);
      return tableResult(result, {
        prefer: ['name', 'customerCount', 'emailReachableCount', 'refreshedAt'],
        labels: {
          customerCount: 'Customers',
          emailReachableCount: 'Email reachable',
        },
        title: 'Customer segments',
      });
    },
  );

  server.tool(
    'get-customer-segment',
    'Get a customer segment',
    { segmentId: z.string().uuid().describe('The segment UUID') },
    async ({ segmentId }) => {
      const result = await ctx.segmentService.getSegment(
        ctx.businessId,
        segmentId,
      );
      await ctx.audit('customer_segment.read', 'customer_segment', segmentId);
      return json(result);
    },
  );

  server.tool(
    'preview-customer-segment',
    'Count the customers a set of rules matches (and how many can be emailed), with up to 20 masked examples, without saving',
    { rules: segmentRulesSchema },
    async ({ rules }) => {
      const result = await ctx.segmentService.previewSegment(
        ctx.businessId,
        rules,
      );
      await ctx.audit('customer_segment.preview', 'customer_segment', null, {
        rules,
      });
      return json(result);
    },
  );

  server.tool(
    'create-customer-segment',
    'Save a customer segment from a set of rules',
    {
      name: z.string().min(1).max(120).describe('Segment name'),
      rules: segmentRulesSchema,
    },
    async (params) => {
      const result = await ctx.segmentService.createSegment(ctx.businessId, {
        name: params.name,
        rules: params.rules,
      });
      await ctx.audit(
        'customer_segment.create',
        'customer_segment',
        result?.segment?.id ?? null,
        {
          name: params.name,
        },
      );
      return json(result);
    },
  );

  server.tool(
    'refresh-customer-segment',
    'Recompute a segment’s member counts against the current customers',
    { segmentId: z.string().uuid().describe('The segment UUID') },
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
      return json(result);
    },
  );

  server.tool(
    'list-campaigns',
    'List email campaigns with status and sent/failed counts',
    {},
    async () => {
      const result = await ctx.campaignService.getCampaigns(ctx.businessId);
      await ctx.audit('campaign.list', 'campaign', null);
      return tableResult(
        {
          campaigns: result.campaigns.map((c) => ({
            id: c.id,
            name: c.name,
            status: c.status,
            sent: c.figures.sent,
            failed: c.figures.failed,
            scheduledAt: c.scheduledAt,
            sentAt: c.sentAt,
          })),
        },
        {
          prefer: ['name', 'status', 'sent', 'failed', 'scheduledAt', 'sentAt'],
          title: 'Campaigns',
        },
      );
    },
  );

  server.tool(
    'get-campaign',
    'Get a campaign with its status and recipient figures (counts only)',
    { campaignId: z.string().uuid().describe('The campaign UUID') },
    async ({ campaignId }) => {
      const result = await ctx.campaignService.getCampaign(
        ctx.businessId,
        campaignId,
      );
      await ctx.audit('campaign.read', 'campaign', campaignId);
      return json(result);
    },
  );

  server.tool(
    'get-campaign-audience',
    'Who would receive a campaign now, and how many are excluded and why (no consent, unsubscribed, no email, contacted recently)',
    {
      segmentId: z
        .string()
        .uuid()
        .optional()
        .describe('Segment UUID; omit for all active customers'),
    },
    async ({ segmentId }) => {
      const result = await ctx.campaignService.audience(
        ctx.businessId,
        segmentId ?? null,
      );
      await ctx.audit('campaign.audience', 'campaign', null);
      return json(result);
    },
  );

  server.tool(
    'create-campaign',
    'Create an email campaign draft. Creating does NOT send it — use send-campaign.',
    {
      name: z.string().min(1).max(120).describe('Campaign name'),
      segmentId: z
        .string()
        .uuid()
        .optional()
        .describe('Target segment UUID (omit for all active customers)'),
      subject: z.string().min(1).max(150).describe('Subject line'),
      body: z
        .string()
        .min(1)
        .max(10_000)
        .describe('Plain text; paragraphs, **bold** and [links](https://…)'),
    },
    async (params) => {
      const result = await ctx.campaignService.createCampaign(
        ctx.businessId,
        {
          name: params.name,
          segmentId: params.segmentId,
          subject: params.subject,
          body: params.body,
          channel: 'email',
        },
        ctx.userId,
      );
      await ctx.audit(
        'campaign.create',
        'campaign',
        result?.campaign?.id ?? null,
        { name: params.name },
      );
      return json(result);
    },
  );

  if (!ctx.canDestruct()) return;

  server.tool(
    'delete-customer-segment',
    'IRREVERSIBLE. Permanently delete a customer segment.',
    { segmentId: z.string().uuid().describe('The segment UUID') },
    async ({ segmentId }) => {
      const result = await ctx.segmentService.deleteSegment(
        ctx.businessId,
        segmentId,
      );
      await ctx.audit('customer_segment.delete', 'customer_segment', segmentId);
      return json(result);
    },
  );

  server.tool(
    'send-campaign',
    'IRREVERSIBLE. Send (or schedule) an email campaign to every customer in its audience who has email consent. Emails cannot be recalled. Pass the same idempotencyKey to retry safely.',
    {
      campaignId: z.string().uuid().describe('The campaign UUID'),
      sendAt: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
        .optional()
        .describe(
          'Business-time wall clock YYYY-MM-DDTHH:mm inside the send window; omit to send now',
        ),
      idempotencyKey: z
        .string()
        .regex(/^[A-Za-z0-9_-]{8,100}$/)
        .optional()
        .describe(
          'Attempt key; reuse it on retry so the campaign is sent once',
        ),
    },
    async ({ campaignId, sendAt, idempotencyKey }) => {
      const result = await ctx.campaignService.sendCampaign(
        ctx.businessId,
        campaignId,
        { idempotencyKey: idempotencyKey ?? `mcp-${randomUUID()}`, sendAt },
        { userId: ctx.userId, role: ctx.role ?? '' },
      );
      await ctx.audit('campaign.send', 'campaign', campaignId, {
        scheduled: !!sendAt,
      });
      return json(result);
    },
  );

  server.tool(
    'delete-campaign',
    'IRREVERSIBLE. Permanently delete a campaign (draft, cancelled or finished) and its recipient counts.',
    { campaignId: z.string().uuid().describe('The campaign UUID') },
    async ({ campaignId }) => {
      const result = await ctx.campaignService.deleteCampaign(
        ctx.businessId,
        campaignId,
        ctx.userId,
      );
      await ctx.audit('campaign.delete', 'campaign', campaignId);
      return json(result);
    },
  );
}
