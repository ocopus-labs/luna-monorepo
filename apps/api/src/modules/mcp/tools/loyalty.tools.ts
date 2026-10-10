import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreatePromotionDto,
  UpdateLoyaltySettingsDto,
} from 'src/modules/loyalty';
import { LOYALTY_PROMOTION_TYPES } from '@ocopus/domain';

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
      'Get a customer loyalty summary: points balance, lifetime points, tier, next tier and the soonest-expiring points',
      { customerId: z.string().uuid().describe('The customer UUID') },
      async ({ customerId }) => {
        const result = await ctx.loyaltyService.getSummary(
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
      'Get a customer points ledger (earn, redeem, release, reverse, expire, adjust), newest first',
      {
        customerId: z.string().uuid().describe('The customer UUID'),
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
        const result = await ctx.loyaltyService.getLedger(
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
      'Get the loyalty program settings (enabled flag, points-per-unit, redemption rate, minimum, expiry, and the redemption cap). Tiers are separate: get-loyalty-tiers.',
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
      'Create a loyalty promotion (bonus points or a points multiplier) between two business-timezone days. The best single active promotion applies to each earn (no stacking).',
      {
        name: z
          .string()
          .min(1)
          .max(80)
          .describe('Display name of the promotion'),
        type: z
          .enum(LOYALTY_PROMOTION_TYPES)
          .describe('Promotion type: bonus_points or multiplier'),
        startDate: z
          .string()
          .describe(
            'First day (YYYY-MM-DD, business timezone) or an ISO instant',
          ),
        endDate: z
          .string()
          .describe(
            'Last day, inclusive (YYYY-MM-DD, business timezone) or an ISO instant',
          ),
        minOrderAmount: z
          .number()
          .min(0)
          .optional()
          .describe('Only orders whose earn base is at least this amount'),
        bonusPoints: z
          .number()
          .int()
          .min(1)
          .max(100000)
          .optional()
          .describe('Flat bonus points awarded (for type bonus_points)'),
        multiplier: z
          .number()
          .min(1.01)
          .max(10)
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
        minOrderAmount,
        bonusPoints,
        multiplier,
        active,
      }) => {
        const dto: CreatePromotionDto = {
          name,
          type,
          startDate,
          endDate,
          ...(minOrderAmount != null && { conditions: { minOrderAmount } }),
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

    // No award tool (BE-CUS-03): points are earned automatically when an
    // order with a customer completes, so an agent can't farm points from
    // walk-in orders.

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
      'Update loyalty program settings. Only the fields you pass are changed; omitted fields keep their current values. Validated exactly like the REST settings form.',
      {
        enabled: z
          .boolean()
          .optional()
          .describe('Turn the loyalty program on or off'),
        pointsPerUnit: z
          .number()
          .min(0)
          .max(10000)
          .optional()
          .describe('Points earned per currency unit spent'),
        redemptionRate: z
          .number()
          .min(0)
          .max(100)
          .optional()
          .describe('Currency value of one point (e.g. 0.1 = 10 points per 1)'),
        minimumRedemption: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('Fewest points that can be redeemed at once'),
        pointsExpiryDays: z
          .number()
          .int()
          .min(1)
          .max(3650)
          .nullable()
          .optional()
          .describe('Days until earned points expire; null = never'),
        redemption: z
          .object({
            enabled: z.boolean().optional(),
            maxPctOfBill: z.number().int().min(1).max(100).optional(),
            oncePerDay: z.boolean().optional(),
          })
          .optional()
          .describe(
            'Paying with points at the till: on/off, cap as % of the bill, once a day',
          ),
      },
      async (args) => {
        // The REST DTO is the one rulebook (BE-CUS-33).
        const dto = plainToInstance(UpdateLoyaltySettingsDto, args);
        const errors = await validate(dto, {
          whitelist: true,
          forbidNonWhitelisted: true,
        });
        if (errors.length > 0) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Invalid settings: ${errors.map((e) => e.property).join(', ')}`,
              },
            ],
          };
        }
        const result = await ctx.loyaltyService.updateSettings(
          ctx.businessId,
          dto,
          ctx.userId,
        );
        await ctx.audit('loyalty.settings.update', 'loyalty', null, {
          fields: Object.keys(args),
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('loyalty:redeem')) {
    server.tool(
      'redeem-loyalty-points',
      "Pay part of an unpaid order with the attached customer's points (0 removes them). The server prices and caps it, and the points come back if the order is cancelled or refunded. There is no standalone redeem.",
      {
        orderId: z
          .string()
          .uuid()
          .describe('The unpaid order (it must have a customer)'),
        points: z
          .number()
          .int()
          .min(0)
          .max(10000000)
          .describe('Points to put on the bill; 0 removes the redemption'),
      },
      async ({ orderId, points }) => {
        const result = await ctx.orderService.setLoyaltyRedemption(
          ctx.businessId,
          orderId,
          ctx.userId,
          { points },
        );
        await ctx.audit('loyalty.points.redeem', 'order', orderId, { points });
        const pricing = (result.order?.pricing ?? {}) as Record<
          string,
          unknown
        >;
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  orderId,
                  loyaltyRedemption: pricing.loyaltyRedemption ?? null,
                  total: pricing.total,
                },
                null,
                2,
              ),
            },
          ],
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
                .max(10)
                .describe('Points-earning multiplier at this tier'),
              perks: z
                .array(z.string())
                .optional()
                .describe('Perk descriptions shown to the customer'),
              color: z.string().optional().describe('Display colour token'),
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
