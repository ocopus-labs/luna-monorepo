import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import {
  invokeTool,
  searchTools,
  ROUTER_INVOKE_TOOL,
  ROUTER_SEARCH_TOOL,
  type RoutableToolSet,
} from './tool-router.core';
import { toModelJson } from './tool-output-compact';

/**
 * Two-tier tool routing — SDK wiring only; the logic lives in
 * `tool-router.core.ts` so it can be unit-tested without loading the ESM-only
 * `ai` package.
 *
 * The MCP surface is larger than any provider accepts in one request (Groq
 * caps at 128; an operator key can expose 200+), and model accuracy degrades
 * well before that cap. Rather than truncating, the long tail is reached
 * through a router: `search_tools` finds candidates by keyword and returns
 * their schemas, `invoke_tool` runs one by name.
 */

export {
  ROUTER_SEARCH_TOOL,
  ROUTER_INVOKE_TOOL,
  resolveEffectiveToolName,
  resolveEffectiveToolInput,
} from './tool-router.core';

export interface RouterOptions {
  /** Every tool the operator's key exposes, including those passed directly. */
  allTools: ToolSet;
  /** Names already passed directly, so search can flag them as callable now. */
  directNames: Set<string>;
}

export function buildRouterTools({
  allTools,
  directNames,
}: RouterOptions): ToolSet {
  const routable = allTools as unknown as RoutableToolSet;
  const total = Object.keys(allTools).length;

  return {
    [ROUTER_SEARCH_TOOL]: tool({
      description:
        `Find one of the other ${total} business tools when none you can see fits. ` +
        `Returns names, descriptions and input schemas; run one with ${ROUTER_INVOKE_TOOL}.`,
      inputSchema: z.object({
        query: z
          .string()
          .describe(
            'What you are trying to do, e.g. "refund a payment" or "supplier purchase orders"',
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(10)
          .optional()
          .describe('Maximum results to return (default 5)'),
      }),
      execute: ({ query, limit }) =>
        searchTools(routable, directNames, query, limit ?? 5),
    }),

    [ROUTER_INVOKE_TOOL]: tool({
      description:
        `Run a tool found via ${ROUTER_SEARCH_TOOL}. ` +
        `Pass the exact tool name and arguments matching the schema the search returned.`,
      inputSchema: z.object({
        name: z.string().describe('Exact tool name from search_tools'),
        arguments: z
          .record(z.string(), z.unknown())
          .optional()
          .describe('Arguments object matching the tool input schema'),
      }),
      execute: ({ name, arguments: args }, options) =>
        invokeTool(routable, name, args, options),
      toModelOutput: ({ output }) => toModelJson(output),
    }),
  };
}
