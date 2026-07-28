import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { UpdateOnboardingStateDto } from 'src/modules/onboarding';
import { McpContext } from '../interfaces';

/**
 * Not exposed: `listIncompleteForOwner(ownerId)` — it is keyed on an owner id
 * and returns every business in that owner's portfolio, which is outside the
 * tenant scope of a business-scoped MCP key.
 */
export function registerOnboardingTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('onboarding')) return;

  if (ctx.hasPermission('business:read')) {
    server.tool(
      'get-onboarding-status',
      'Get the business setup wizard status: current step, furthest step reached, skipped steps, per-step completion, and whether setup is finished',
      {},
      async () => {
        const result = await ctx.onboardingService.getStatus(ctx.businessId);
        await ctx.audit('onboarding.status', 'onboarding', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('business:manage_settings')) {
    server.tool(
      'update-onboarding-state',
      'Update the business setup wizard progress. The payload is deep-MERGED into the saved state, so omitted fields are preserved rather than cleared. This tool cannot mark setup complete — use complete-onboarding for that.',
      {
        currentStepId: z
          .string()
          .optional()
          .describe('Id of the step the user is currently on'),
        furthestStepId: z
          .string()
          .optional()
          .describe('Id of the furthest step the user has reached'),
        skippedStepIds: z
          .array(z.string())
          .optional()
          .describe('Ids of steps the user chose to skip'),
        completed: z
          .record(z.string(), z.boolean())
          .optional()
          .describe('Per-step completion flags, keyed by step id'),
        summaries: z
          .record(z.string(), z.string())
          .optional()
          .describe('Short human-readable summary per step, keyed by step id'),
        selectedFeatures: z
          .array(z.string())
          .optional()
          .describe('Feature slugs the user selected during setup'),
      },
      async ({
        currentStepId,
        furthestStepId,
        skippedStepIds,
        completed,
        summaries,
        selectedFeatures,
      }) => {
        // `complete` is intentionally never accepted or set here — it is a
        // one-way stamp with no un-complete path. See complete-onboarding.
        const dto: UpdateOnboardingStateDto = {
          currentStepId,
          furthestStepId,
          skippedStepIds,
          completed,
          summaries,
          selectedFeatures,
        };
        const result = await ctx.onboardingService.updateState(
          ctx.businessId,
          dto,
          ctx.userId,
        );
        await ctx.audit('onboarding.update_state', 'onboarding', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('business:manage_settings')) {
    server.tool(
      'complete-onboarding',
      'ONE-WAY AND IRREVERSIBLE. Marks business setup as finished and stamps onboardingCompletedAt. There is no un-complete path in the service — the setup wizard cannot be reopened through the API afterwards. Only call when the owner has explicitly confirmed setup is done.',
      {},
      async () => {
        const result = await ctx.onboardingService.updateState(
          ctx.businessId,
          { complete: true },
          ctx.userId,
        );
        await ctx.audit('onboarding.complete', 'onboarding', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
