import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';

/**
 * Read-only plan and usage tools, for the current business (plans are per
 * business, platform-admin brief §3).
 *
 * Deliberately omitted: checkout, change plan, cancel, resume and the
 * billing portal (they move money or open a payment session), every
 * webhook-driven transition, and the platform-wide jobs.
 */
export function registerSubscriptionTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('subscription')) return;

  const json = (value: unknown) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }],
  });

  if (ctx.hasPermission('billing:read_invoice')) {
    server.tool(
      'get-business-subscription',
      "Get the current business's plan: what it is entitled to now, its status and its billing period",
      {},
      async () => {
        const e = await ctx.subscriptionService.getEntitlement(ctx.businessId);
        await ctx.audit('subscription.read_business', 'subscription', null);
        return json({
          plan: { slug: e.plan.slug, name: e.plan.displayName },
          tier: e.tier,
          entitled: e.entitled,
          status: e.status,
          source: e.source,
          currentPeriodEnd: e.periodEnd,
          cancelAtPeriodEnd: e.cancelAtPeriodEnd,
          trialEndsAt: e.trialEndsAt,
          pastDueEndsAt: e.pastDueEndsAt,
          pendingPlan: e.pendingPlan?.displayName ?? null,
        });
      },
    );
  }

  if (ctx.hasPermission('business:read')) {
    server.tool(
      'get-subscription-usage',
      "Get the current business's team seats and orders this month against its plan",
      {},
      async () => {
        const result = await ctx.usageTrackingService.getBusinessUsage(
          ctx.businessId,
        );
        await ctx.audit('subscription.read_usage', 'subscription', null);
        return json(result);
      },
    );

    server.tool(
      'check-order-limit',
      'Check whether the current business is within its plan order limit this month',
      {},
      async () => {
        const result = await ctx.usageTrackingService.checkOrderLimit(
          ctx.businessId,
        );
        await ctx.audit('subscription.check_order_limit', 'subscription', null);
        return json(result);
      },
    );

    server.tool(
      'check-team-member-limit',
      'Check whether the current business is within its plan team-member limit',
      {},
      async () => {
        const result = await ctx.usageTrackingService.checkTeamMemberLimit(
          ctx.businessId,
        );
        await ctx.audit('subscription.check_team_limit', 'subscription', null);
        return json(result);
      },
    );

    server.tool(
      'check-plan-feature-access',
      "Check whether the current business's plan grants a feature (registry slug, e.g. kds, api)",
      { feature: z.string().describe('The feature slug to check') },
      async ({ feature }) => {
        const result = await ctx.subscriptionService.checkBusinessFeatureAccess(
          ctx.businessId,
          feature,
        );
        await ctx.audit(
          'subscription.check_feature_access',
          'subscription',
          null,
          { feature },
        );
        return json(result);
      },
    );
  }
}
