import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';
import { CreatePromotionDto, LoyaltySettings } from 'src/modules/loyalty';

export function registerLoyaltyTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('loyalty')) return;

  // Gates follow customers-brief §3 (BE-CUS-16, BE-CUS-39): tiers and
  // promotions are readable by every role, ACCOUNTANT included; a customer's
  // account, history and tier progress need `customers:read` (not
  // ACCOUNTANT); settings, the leaderboard and every write are MANAGER+
  // (`loyalty:manage`).
  if (ctx.hasPermission('operations:read')) {
    server.tool(
      'get-loyalty-tiers',
      'List the configured loyalty tiers with their point thresholds, multipliers and perks',
      {},
      async () => {
        const result = await ctx.loyaltyService.getTiers(ctx.businessId);
        await ctx.audit('loyalty.tiers.read', 'loyalty', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'list-active-loyalty-promotions',
      'List currently active loyalty promotions (running now, within their start/end window)',
      {},
      async () => {
        const result = await ctx.loyaltyService.getPromotions(ctx.businessId);
        await ctx.audit('loyalty.promotions.list_active', 'loyalty', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'list-all-loyalty-promotions',
      'List every loyalty promotion including expired, scheduled and inactive ones',
      {},
      async () => {
        const result = await ctx.loyaltyService.getAllPromotions(
          ctx.businessId,
        );
        await ctx.audit('loyalty.promotions.list_all', 'loyalty', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('customers:read')) {
    server.tool(
      'get-loyalty-account',
      'Get a customer loyalty account: current points balance, lifetime points and tier',
      { customerId: z.string().describe('The customer UUID') },
      async ({ customerId }) => {
        const result = await ctx.loyaltyService.getAccount(
          ctx.businessId,
          customerId,
        );
        await ctx.audit('loyalty.account.read', 'loyalty', customerId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-loyalty-account-transactions',
      'Get a customer loyalty account together with its paginated points transaction history',
      {
        customerId: z.string().describe('The customer UUID'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe('Page size for the transaction list'),
        offset: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('Number of transactions to skip'),
      },
      async ({ customerId, limit, offset }) => {
        const result = await ctx.loyaltyService.getAccountWithTransactions(
          ctx.businessId,
          customerId,
          { limit, offset },
        );
        await ctx.audit(
          'loyalty.account.transactions.read',
          'loyalty',
          customerId,
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-loyalty-tier-progress',
      'Get a customer progress toward the next loyalty tier (current tier, next tier, points remaining)',
      { customerId: z.string().describe('The customer UUID') },
      async ({ customerId }) => {
        const result = await ctx.loyaltyService.getAccountTierProgress(
          ctx.businessId,
          customerId,
        );
        await ctx.audit('loyalty.tier_progress.read', 'loyalty', customerId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('loyalty:manage')) {
    server.tool(
      'get-loyalty-settings',
      'Get the loyalty program settings (enabled flag, points-per-unit, redemption rate, tier thresholds and multipliers)',
      {},
      async () => {
        const result = await ctx.loyaltyService.getSettings(ctx.businessId);
        await ctx.audit('loyalty.settings.read', 'loyalty', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-loyalty-leaderboard',
      'Get the top loyalty members by lifetime points: name, tier and points only (no contact details)',
      {
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe('How many customers to return (default 10)'),
      },
      async ({ limit }) => {
        const result = await ctx.loyaltyService.getLeaderboard(
          ctx.businessId,
          limit ?? 10,
        );
        await ctx.audit('loyalty.leaderboard.read', 'loyalty', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'create-loyalty-promotion',
      'Create a loyalty promotion (bonus points, points multiplier or free item) that runs between a start and end date',
      {
        name: z.string().describe('Display name of the promotion'),
        type: z
          .string()
          .describe('Promotion type: bonus_points, multiplier or free_item'),
        startDate: z
          .string()
          .describe('ISO-8601 date/time the promotion starts'),
        endDate: z.string().describe('ISO-8601 date/time the promotion ends'),
        conditions: z
          .record(z.string(), z.unknown())
          .optional()
          .describe('Optional condition object gating when the promo applies'),
        bonusPoints: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('Flat bonus points awarded (for type bonus_points)'),
        multiplier: z
          .number()
          .min(0.01)
          .optional()
          .describe('Points multiplier (for type multiplier)'),
        active: z
          .boolean()
          .optional()
          .describe('Whether the promotion is active (default true)'),
      },
      async ({
        name,
        type,
        startDate,
        endDate,
        conditions,
        bonusPoints,
        multiplier,
        active,
      }) => {
        const dto: CreatePromotionDto = {
          name,
          type,
          startDate: new Date(startDate),
          endDate: new Date(endDate),
          conditions,
          bonusPoints,
          multiplier,
          active,
        };
        const result = await ctx.loyaltyService.createPromotion(
          ctx.businessId,
          dto,
        );
        await ctx.audit('loyalty.promotion.create', 'loyalty', null, { name });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'award-loyalty-points-for-order',
      'Award loyalty points to a customer for a completed order, applying their tier multiplier and any active promotions',
      {
        customerId: z.string().describe('The customer UUID'),
        orderId: z.string().describe('The order UUID to award points for'),
      },
      async ({ customerId, orderId }) => {
        const result = await ctx.loyaltyService.awardPointsForOrder(
          ctx.businessId,
          customerId,
          orderId,
        );
        await ctx.audit('loyalty.points.award', 'loyalty', customerId, {
          orderId,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'generate-loyalty-referral-code',
      'Generate (or fetch) a referral code for a customer to share with new customers',
      { customerId: z.string().describe('The customer UUID') },
      async ({ customerId }) => {
        const result = await ctx.loyaltyService.generateReferralCode(
          ctx.businessId,
          customerId,
        );
        await ctx.audit('loyalty.referral.generate', 'loyalty', customerId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'process-loyalty-referral',
      'Redeem a referral code for a newly signed-up customer, crediting the referrer',
      {
        referralCode: z.string().describe('The referral code being redeemed'),
        newCustomerId: z
          .string()
          .describe('The UUID of the newly referred customer'),
      },
      async ({ referralCode, newCustomerId }) => {
        const result = await ctx.loyaltyService.processReferral(
          ctx.businessId,
          referralCode,
          newCustomerId,
        );
        await ctx.audit('loyalty.referral.process', 'loyalty', newCustomerId, {
          referralCode,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'update-loyalty-settings',
      'Update loyalty program settings. Only the fields you pass are changed; omitted fields keep their current values.',
      {
        enabled: z
          .boolean()
          .optional()
          .describe('Turn the loyalty program on or off'),
        pointsPerUnit: z
          .number()
          .min(0)
          .optional()
          .describe('Points earned per currency unit spent'),
        redemptionRate: z
          .number()
          .min(0)
          .optional()
          .describe('Currency value of one point (e.g. 0.1 = 10 points per 1)'),
        minimumRedemption: z
          .number()
          .min(1)
          .optional()
          .describe('Minimum points balance required to redeem'),
        tiers: z
          .object({
            silver: z.number(),
            gold: z.number(),
            platinum: z.number(),
          })
          .optional()
          .describe('Lifetime-points thresholds for each tier'),
        tierMultipliers: z
          .object({
            bronze: z.number(),
            silver: z.number(),
            gold: z.number(),
            platinum: z.number(),
          })
          .optional()
          .describe('Points-earning multiplier applied at each tier'),
      },
      async (args) => {
        const updates: Partial<LoyaltySettings> = {};
        if (args.enabled !== undefined) updates.enabled = args.enabled;
        if (args.pointsPerUnit !== undefined)
          updates.pointsPerUnit = args.pointsPerUnit;
        if (args.redemptionRate !== undefined)
          updates.redemptionRate = args.redemptionRate;
        if (args.minimumRedemption !== undefined)
          updates.minimumRedemption = args.minimumRedemption;
        if (args.tiers !== undefined) updates.tiers = args.tiers;
        if (args.tierMultipliers !== undefined)
          updates.tierMultipliers = args.tierMultipliers;

        const result = await ctx.loyaltyService.updateSettings(
          ctx.businessId,
          updates,
          ctx.userId,
        );
        await ctx.audit('loyalty.settings.update', 'loyalty', null, updates);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('loyalty:redeem')) {
    server.tool(
      'redeem-loyalty-points',
      'DESTRUCTIVE: Burn points from a customer loyalty balance in exchange for discount value. The points are permanently spent and cannot be un-redeemed.',
      {
        customerId: z.string().describe('The customer UUID'),
        points: z
          .number()
          .int()
          .min(1)
          .describe('How many points to burn from the balance'),
      },
      async ({ customerId, points }) => {
        const result = await ctx.loyaltyService.redeemPoints(
          ctx.businessId,
          customerId,
          points,
        );
        await ctx.audit('loyalty.points.redeem', 'loyalty', customerId, {
          points,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('loyalty:manage')) {
    server.tool(
      'adjust-loyalty-points',
      'DESTRUCTIVE: Manually adjust a customer points balance. A negative value REMOVES points and destroys real value held by the customer. Requires a reason for the audit trail.',
      {
        customerId: z.string().describe('The customer UUID'),
        points: z
          .number()
          .int()
          .describe('Signed adjustment — negative removes points'),
        reason: z
          .string()
          .min(1)
          .describe('Why the adjustment is being made (audited)'),
      },
      async ({ customerId, points, reason }) => {
        const result = await ctx.loyaltyService.adjustPoints(
          ctx.businessId,
          customerId,
          points,
          reason,
          ctx.userId,
        );
        await ctx.audit('loyalty.points.adjust', 'loyalty', customerId, {
          points,
          reason,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('loyalty:manage')) {
    server.tool(
      'configure-loyalty-tiers',
      'DESTRUCTIVE: Replace the ENTIRE loyalty tier set. This is replace-set semantics — any existing tier NOT present in the array you pass is DELETED. Always read the current tiers first with get-loyalty-tiers and send the full list back, including tiers you do not want to change.',
      {
        tiers: z
          .array(
            z.object({
              id: z
                .string()
                .optional()
                .describe('Existing tier UUID — omit to create a new tier'),
              name: z.string().describe('Tier display name'),
              minPoints: z
                .number()
                .int()
                .min(0)
                .describe('Lifetime points needed to reach this tier'),
              multiplier: z
                .number()
                .min(0.01)
                .describe('Points-earning multiplier at this tier'),
              perks: z
                .array(z.string())
                .optional()
                .describe('Perk descriptions shown to the customer'),
              color: z.string().optional().describe('Display colour token'),
              sortOrder: z
                .number()
                .int()
                .min(0)
                .optional()
                .describe('Display ordering'),
            }),
          )
          .describe('The COMPLETE tier set — omitted tiers are deleted'),
      },
      async ({ tiers }) => {
        const result = await ctx.loyaltyService.configureTiers(
          ctx.businessId,
          tiers,
        );
        await ctx.audit('loyalty.tiers.configure', 'loyalty', null, {
          tierCount: tiers.length,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
