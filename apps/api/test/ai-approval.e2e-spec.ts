import { streamText, stepCountIs, tool } from 'ai';
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test';
import { z } from 'zod';
import { isDestructiveTool } from '../src/modules/agent/system-prompt';
import { resolveEffectiveToolName } from '../src/modules/agent/tool-router.core';
import { DESTRUCTIVE_TOOL_CASES } from '../src/modules/mcp/destructive-tools';

/**
 * End-to-end coverage of the destructive-tool approval gate.
 *
 * Runs the real `streamText` machinery with a scripted model, so it exercises
 * the actual path — the toolApproval predicate, router unwrapping, the
 * approval-requested stream part, and whether `execute()` is suppressed —
 * rather than re-asserting unit logic.
 *
 * Lives under test/ because `ai` is ESM-only: the unit Jest config cannot load
 * it, while this config transforms it (see transformIgnorePatterns).
 */

/** The approval predicate exactly as agent-chat.service.ts configures it. */
const toolApproval = ({ toolCall }: { toolCall: any }) =>
  isDestructiveTool(
    resolveEffectiveToolName(toolCall.toolName, toolCall.input),
  )
    ? ('user-approval' as const)
    : ('not-applicable' as const);

/**
 * A model that calls one tool on its first step, then answers with text.
 *
 * The second step matters: a model that repeats the same tool call forever
 * would run it once per step and mask whether the gate suppressed the first
 * call.
 */
function scriptedModel(toolName: string, input: unknown) {
  let step = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const isFirst = step++ === 0;
      const chunks = isFirst
        ? [
            { type: 'stream-start', warnings: [] },
            {
              type: 'tool-call',
              toolCallId: 'call-1',
              toolName,
              input: JSON.stringify(input),
            },
            {
              type: 'finish',
              finishReason: 'tool-calls',
              usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            },
          ]
        : [
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: 't0' },
            { type: 'text-delta', id: 't0', delta: 'Done.' },
            { type: 'text-end', id: 't0' },
            {
              type: 'finish',
              finishReason: 'stop',
              usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            },
          ];
      return { stream: simulateReadableStream({ chunks: chunks as any }) };
    },
  });
}

async function collect(result: any): Promise<any[]> {
  const parts: any[] = [];
  for await (const p of result.stream ?? result.fullStream) parts.push(p);
  return parts;
}

function hasApproval(parts: any[]): boolean {
  return parts.some((p) => String(p.type).includes('approval'));
}

describe('destructive tool approval (e2e)', () => {
  it('pauses a destructive tool and does not execute it', async () => {
    const executed: string[] = [];
    const result = streamText({
      model: scriptedModel('refund-payment', { orderId: 'ord-1' }),
      messages: [{ role: 'user', content: 'refund order ord-1' }],
      tools: {
        'refund-payment': tool({
          description: 'Refund a payment',
          inputSchema: z.object({ orderId: z.string() }),
          execute: async ({ orderId }) => {
            executed.push(orderId);
            return { refunded: orderId };
          },
        }),
      },
      stopWhen: stepCountIs(3),
      toolApproval,
    });

    const parts = await collect(result);

    expect(hasApproval(parts)).toBe(true);
    // The whole point: the refund must not have happened.
    expect(executed).toEqual([]);
  });

  it('runs a harmless tool with no approval step', async () => {
    const executed: string[] = [];
    const result = streamText({
      model: scriptedModel('list-orders', {}),
      messages: [{ role: 'user', content: 'list orders' }],
      tools: {
        'list-orders': tool({
          description: 'List orders',
          inputSchema: z.object({}),
          execute: async () => {
            executed.push('ran');
            return { orders: [] };
          },
        }),
      },
      stopWhen: stepCountIs(3),
      toolApproval,
    });

    const parts = await collect(result);

    expect(executed).toEqual(['ran']);
    expect(hasApproval(parts)).toBe(false);
  });

  it('gates a destructive tool reached through the router', async () => {
    // Regression: the predicate sees `invoke_tool`, so without unwrapping the
    // inner name every routed refund would execute unapproved.
    const executed: string[] = [];
    const result = streamText({
      model: scriptedModel('invoke_tool', {
        name: 'refund-payment',
        arguments: { orderId: 'ord-2' },
      }),
      messages: [{ role: 'user', content: 'refund it' }],
      tools: {
        invoke_tool: tool({
          description: 'Run a tool by name',
          inputSchema: z.object({
            name: z.string(),
            arguments: z.record(z.string(), z.unknown()).optional(),
          }),
          execute: async ({ name }) => {
            executed.push(name);
            return { ran: name };
          },
        }),
      },
      stopWhen: stepCountIs(3),
      toolApproval,
    });

    const parts = await collect(result);

    expect(hasApproval(parts)).toBe(true);
    expect(executed).toEqual([]);
  });

  it('does not gate a harmless tool reached through the router', async () => {
    const executed: string[] = [];
    const result = streamText({
      model: scriptedModel('invoke_tool', { name: 'list-orders' }),
      messages: [{ role: 'user', content: 'list' }],
      tools: {
        invoke_tool: tool({
          description: 'Run a tool by name',
          inputSchema: z.object({
            name: z.string(),
            arguments: z.record(z.string(), z.unknown()).optional(),
          }),
          execute: async ({ name }) => {
            executed.push(name);
            return { ran: name };
          },
        }),
      },
      stopWhen: stepCountIs(3),
      toolApproval,
    });

    await collect(result);

    expect(executed).toEqual(['list-orders']);
  });

  /**
   * Every tool the MCP server gates behind its `destructive` scope must also
   * pause here — driven through the real machinery, not just the predicate.
   */
  describe.each(DESTRUCTIVE_TOOL_CASES.map((c) => c.tool))(
    '%s',
    (toolName) => {
      it('is suspended pending approval', async () => {
        const executed: string[] = [];
        const result = streamText({
          model: scriptedModel(toolName, {}),
          messages: [{ role: 'user', content: 'do it' }],
          tools: {
            [toolName]: tool({
              description: toolName,
              inputSchema: z.object({}),
              execute: async () => {
                executed.push(toolName);
                return { ok: true };
              },
            }),
          },
          stopWhen: stepCountIs(3),
          toolApproval,
        });

        const parts = await collect(result);

        expect(hasApproval(parts)).toBe(true);
        expect(executed).toEqual([]);
      });
    },
  );
});
