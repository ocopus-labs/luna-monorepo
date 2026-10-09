import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';
import {
  CreateCouponDto,
  UpdateCouponDto,
} from 'src/modules/coupon/dto/coupon.dto';

const couponFields = {
  description: z
    .string()
    .max(160)
    .optional()
    .describe('Internal description of the coupon'),
  discountValue: z
    .number()
    .min(0)
    .optional()
    .describe('Flat amount or percentage, depending on discountType'),
  maxDiscount: z
    .number()
    .min(0)
    .optional()
    .describe('Cap on the discount amount (useful for percent coupons)'),
  minOrderValue: z
    .number()
    .min(0)
    .optional()
    .describe('Minimum order subtotal required for the coupon to apply'),
  firstOrderOnly: z
    .boolean()
    .optional()
    .describe('Restrict the coupon to a customer first order'),
  totalRedemptionLimit: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('Maximum total redemptions across all customers'),
  perCustomerLimit: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('Maximum redemptions per customer'),
  validFrom: z
    .string()
    .optional()
    .describe('ISO-8601 date/time the coupon becomes valid'),
  validUntil: z
    .string()
    .optional()
    .describe('ISO-8601 date/time the coupon expires'),
  active: z.boolean().optional().describe('Whether the coupon is live'),
};

export function registerCouponTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('coupons')) return;

  // BE-CUS-39: the full list (limits, uses) is MANAGER+ as on REST; the
  // read-only check a cashier needs at the till is on `operations:create`
  // (STAFF+, not ACCOUNTANT).
  if (ctx.hasPermission('coupons:manage')) {
    server.tool(
      'list-coupons',
      'List all discount coupons with their discount type, limits, validity window and redemption counts',
      {},
      async () => {
        const result = await ctx.couponService.list(ctx.businessId);
        await ctx.audit('coupon.list', 'coupon', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('operations:create')) {
    server.tool(
      'validate-coupon',
      'Validate a coupon code against a prospective order and compute the discount it would produce. Read-only — this does NOT redeem the coupon or consume a redemption slot.',
      {
        code: z.string().describe('The coupon code to validate'),
        subtotal: z
          .number()
          .min(0)
          .describe('Order subtotal the discount is computed against'),
        orderType: z.string().describe('Order type, e.g. takeaway or delivery'),
        endCustomerId: z
          .string()
          .nullable()
          .optional()
          .describe('End-customer UUID, for per-customer limit checks'),
        isFirstOrder: z
          .boolean()
          .optional()
          .describe('Whether this is the customer first order'),
      },
      async ({ code, subtotal, orderType, endCustomerId, isFirstOrder }) => {
        const result = await ctx.couponService.validateAndCompute(
          ctx.businessId,
          code,
          {
            subtotal,
            orderType,
            endCustomerId,
            isFirstOrder,
            channel: 'pos',
            audience: 'staff',
          },
        );
        await ctx.audit('coupon.validate', 'coupon', null, { code });
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  code: result.terms.code,
                  terms: result.terms,
                  discountAmount: result.discountAmount,
                  freeDelivery: result.freeDelivery,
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

  // Writes are MANAGER+ (customers-brief §3, BE-CUS-16).
  if (ctx.hasPermission('coupons:manage')) {
    server.tool(
      'create-coupon',
      'Create a new discount coupon (flat amount, percentage, or free delivery)',
      {
        code: z
          .string()
          .max(40)
          .regex(/^[A-Za-z0-9_-]+$/)
          .describe('Coupon code — letters, numbers, hyphens and underscores'),
        discountType: z
          .enum(['flat', 'percent', 'free_delivery'])
          .describe('How the discount is calculated'),
        ...couponFields,
      },
      async (args) => {
        const dto = args as CreateCouponDto;
        const result = await ctx.couponService.create(ctx.businessId, dto);
        await ctx.audit('coupon.create', 'coupon', null, { code: args.code });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('coupons:manage')) {
    server.tool(
      'update-coupon',
      'Update an existing coupon. Only the fields you pass are changed.',
      {
        couponId: z.string().describe('The coupon UUID to update'),
        code: z
          .string()
          .max(40)
          .regex(/^[A-Za-z0-9_-]+$/)
          .optional()
          .describe('New coupon code'),
        discountType: z
          .enum(['flat', 'percent', 'free_delivery'])
          .optional()
          .describe('How the discount is calculated'),
        ...couponFields,
      },
      async ({ couponId, ...rest }) => {
        const dto = rest as UpdateCouponDto;
        const result = await ctx.couponService.update(
          ctx.businessId,
          couponId,
          dto,
        );
        await ctx.audit('coupon.update', 'coupon', couponId, {
          ...dto,
        } as Record<string, unknown>);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('coupons:manage')) {
    server.tool(
      'delete-coupon',
      'DESTRUCTIVE: Permanently delete a coupon. This is a hard delete — the coupon row and its configuration are removed and cannot be restored. Consider updating the coupon to active=false instead.',
      { couponId: z.string().describe('The coupon UUID to delete') },
      async ({ couponId }) => {
        const result = await ctx.couponService.remove(ctx.businessId, couponId);
        await ctx.audit('coupon.delete', 'coupon', couponId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
