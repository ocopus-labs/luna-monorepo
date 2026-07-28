import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';

/**
 * Read-only subscription/billing tools.
 *
 * Deliberately omitted: cancelSubscription, changePlan, createCheckoutSession
 * (move real money and/or require a full Prisma User record, not an id),
 * activateSubscription / handleCancellation / handlePaymentFailure /
 * updateBillingPeriod (webhook-driven, must stay signature-verified) and the
 * platform-wide cron jobs (handleExpiredGracePeriods, handleExpiredSubscriptions,
 * resetMonthlyUsage).
 */
export function registerSubscriptionTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('subscription')) return;

  if (ctx.hasPermission('billing:read_invoice')) {
    server.tool(
      'get-active-subscription',
      "Get the acting user's active subscription (including trialing and past_due) with its plan",
      {},
      async () => {
        const result = await ctx.subscriptionService.getActiveSubscription(
          ctx.userId,
        );
        await ctx.audit('subscription.read_active', 'subscription', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-business-subscription',
      'Get the subscription that covers the current business (resolved via the business owner)',
      {},
      async () => {
        const result = await ctx.subscriptionService.getBusinessSubscription(
          ctx.businessId,
        );
        await ctx.audit('subscription.read_business', 'subscription', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-billing-portal-url',
      'Get a link to the hosted customer billing portal for the acting user',
      {},
      async () => {
        const result = await ctx.subscriptionService.getCustomerPortalUrl(
          ctx.userId,
        );
        await ctx.audit('subscription.read_portal_url', 'subscription', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('business:read')) {
    server.tool(
      'get-subscription-usage',
      "Get the acting user's current billing-period usage counters",
      {},
      async () => {
        const result = await ctx.subscriptionService.getCurrentUsage(
          ctx.userId,
        );
        await ctx.audit('subscription.read_usage', 'subscription', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'check-order-limit',
      'Check whether the current business is within its plan order limit',
      {},
      async () => {
        const result = await ctx.subscriptionService.checkOrderLimit(
          ctx.businessId,
        );
        await ctx.audit('subscription.check_order_limit', 'subscription', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'check-team-member-limit',
      'Check whether the current business is within its plan team-member limit',
      {},
      async () => {
        const result = await ctx.subscriptionService.checkTeamMemberLimit(
          ctx.businessId,
        );
        await ctx.audit('subscription.check_team_limit', 'subscription', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'check-location-limit',
      "Check whether the acting user is within their plan's location limit",
      {},
      async () => {
        const result = await ctx.subscriptionService.checkLocationLimit(
          ctx.userId,
        );
        await ctx.audit(
          'subscription.check_location_limit',
          'subscription',
          null,
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'check-multi-location-access',
      "Check whether the acting user's plan allows multi-location (franchise) usage",
      {},
      async () => {
        const result = await ctx.subscriptionService.checkMultiLocationAccess(
          ctx.userId,
        );
        await ctx.audit(
          'subscription.check_multi_location',
          'subscription',
          null,
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'check-plan-feature-access',
      "Check whether the acting user's plan includes a named feature",
      { feature: z.string().describe('The plan feature key to check') },
      async ({ feature }) => {
        const result = await ctx.subscriptionService.checkFeatureAccess(
          ctx.userId,
          feature,
        );
        await ctx.audit(
          'subscription.check_feature_access',
          'subscription',
          null,
          { feature },
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
