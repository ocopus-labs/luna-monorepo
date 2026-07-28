import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';

/**
 * Not exposed:
 *   - `submitReview` — requires an endCustomerId plus a verified completed
 *     order. It is a customer-identity action, not a staff action.
 *   - `myReviews` — keyed on an endCustomerId the MCP key does not have.
 *   - `getRestaurantIdBySlug` — cross-tenant slug resolution.
 */
export function registerReviewTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('reviews')) return;

  if (ctx.hasPermission('catalog:read')) {
    server.tool(
      'list-reviews',
      'List all menu-item reviews for the business (admin view) with pagination',
      {
        skip: z.number().optional().describe('Rows to skip (default 0)'),
        take: z
          .number()
          .optional()
          .describe('Rows to return (default 50, clamped 1-100)'),
      },
      async ({ skip, take }) => {
        const result = await ctx.reviewService.adminList(ctx.businessId, {
          skip,
          take,
        });
        await ctx.audit('review.list', 'review', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-review-aggregate',
      'Get the average rating and review count for a single menu item',
      { menuItemId: z.string().describe('The menu item UUID') },
      async ({ menuItemId }) => {
        const result = await ctx.reviewService.getAggregate(
          ctx.businessId,
          menuItemId,
        );
        await ctx.audit('review.aggregate', 'review', menuItemId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-review-aggregates',
      'Get average rating and review count for every rated menu item, keyed by menu item id',
      {},
      async () => {
        const result = await ctx.reviewService.getAggregates(ctx.businessId);
        await ctx.audit('review.aggregates', 'review', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'list-item-reviews',
      'List the most recent written reviews for a menu item, plus its rating aggregate',
      {
        menuItemId: z.string().describe('The menu item UUID'),
        limit: z
          .number()
          .optional()
          .describe('Number of reviews to return (default 20, clamped 1-50)'),
      },
      async ({ menuItemId, limit }) => {
        const result = await ctx.reviewService.listItemReviews(
          ctx.businessId,
          menuItemId,
          limit ?? 20,
        );
        await ctx.audit('review.list_item', 'review', menuItemId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('catalog:update')) {
    server.tool(
      'delete-review',
      'IRREVERSIBLE. Permanently deletes a customer review. This is a hard delete — the review text and rating cannot be recovered, and the item aggregate is recomputed without it.',
      { reviewId: z.string().describe('The review UUID to delete') },
      async ({ reviewId }) => {
        const result = await ctx.reviewService.adminDelete(
          ctx.businessId,
          reviewId,
        );
        await ctx.audit('review.delete', 'review', reviewId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
