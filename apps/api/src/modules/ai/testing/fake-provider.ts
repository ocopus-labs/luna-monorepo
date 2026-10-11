import { MockLanguageModelV4, simulateReadableStream } from 'ai/test';
import type { AiProviderDefinition } from '../provider-registry';
import {
  chunkText,
  fakeTitle,
  planFakeTurn,
  type FakePromptMessage,
} from './fake-script';

/**
 * The scripted AI provider behind `AI_PROVIDER_FAKE=1` (development and tests
 * only; see `src/lib/ai/ai-provider-mode.ts` for the boot rules).
 *
 * It is a real `LanguageModelV4`, so everything downstream — `streamText`, the
 * tool loop, the approval gate, persistence, metering — runs exactly as it does
 * against Groq. Only the words are scripted (`fake-script.ts`), and no request
 * leaves the process.
 */

export const FAKE_PROVIDER_SLUG = 'fake';
export const FAKE_MODEL_ID = 'fake-scripted';

/** Shown in the disclosure and the provider list while the fake is active. */
export const FAKE_PROVIDER: AiProviderDefinition = {
  slug: FAKE_PROVIDER_SLUG,
  label: 'Test provider (no data leaves this server)',
  envVar: 'AI_PROVIDER_FAKE',
  modalities: ['text'],
  fallbackOrder: 0,
  maxTools: 120,
  seedModels: [],
  keyUrl: '',
  notes: 'Scripted responses for development and tests.',
};

type StreamPart = Parameters<
  typeof simulateReadableStream<unknown>
>[0]['chunks'][number];

const usage = (input: number, output: number) => ({
  inputTokens: {
    total: input,
    noCache: input,
    cacheRead: 0,
    cacheWrite: 0,
  },
  outputTokens: { total: output, text: output, reasoning: 0 },
});

function estimateTokens(value: unknown): number {
  try {
    return Math.max(1, Math.ceil(JSON.stringify(value).length / 4));
  } catch {
    return 1;
  }
}

let callSeq = 0;

/** One scripted model. A fresh instance per request is fine; it is stateless. */
export function createFakeModel(modelId = FAKE_MODEL_ID): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    provider: FAKE_PROVIDER_SLUG,
    modelId,
    doGenerate: (options) => {
      // Only the auto-titler uses non-streaming generation.
      const prompt = options.prompt as unknown as FakePromptMessage[];
      const text = fakeTitle(
        prompt
          .filter((m) => m.role === 'user')
          .map((m) =>
            Array.isArray(m.content)
              ? (m.content as { type?: string; text?: string }[])
                  .map((p) => (p.type === 'text' ? (p.text ?? '') : ''))
                  .join(' ')
              : typeof m.content === 'string'
                ? m.content
                : '',
          )
          .join('\n'),
      );
      return Promise.resolve({
        content: [{ type: 'text', text }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: usage(estimateTokens(options.prompt), estimateTokens(text)),
        warnings: [],
      });
    },
    doStream: (options) => {
      const prompt = options.prompt as unknown as FakePromptMessage[];
      const toolNames = (options.tools ?? []).map((t) => t.name);
      const plan = planFakeTurn(prompt, toolNames);
      const inputTokens = estimateTokens(options.prompt);
      const chunks: StreamPart[] = [{ type: 'stream-start', warnings: [] }];
      let delay = 15;

      const text = (id: string, body: string) => {
        chunks.push({ type: 'text-start', id });
        for (const delta of chunkText(body)) {
          chunks.push({ type: 'text-delta', id, delta });
        }
        chunks.push({ type: 'text-end', id });
      };

      if (plan.kind === 'text') {
        delay = plan.chunkDelayMs;
        text('t1', plan.text);
        chunks.push({
          type: 'finish',
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: usage(inputTokens, estimateTokens(plan.text)),
        });
      } else if (plan.kind === 'tool') {
        if (plan.preface) text('t1', plan.preface);
        for (const call of plan.calls) {
          callSeq += 1;
          chunks.push({
            type: 'tool-call',
            toolCallId: `fake-call-${Date.now().toString(36)}-${callSeq}`,
            toolName: call.toolName,
            input: JSON.stringify(call.input),
          });
        }
        chunks.push({
          type: 'finish',
          finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
          usage: usage(
            plan.inputTokens ?? inputTokens,
            estimateTokens(plan.calls),
          ),
        });
      } else {
        text('t1', plan.partial);
        chunks.push({
          type: 'error',
          error: new Error('Fake provider: simulated upstream failure'),
        });
      }

      return Promise.resolve({
        stream: simulateReadableStream({
          chunks,
          initialDelayInMs: 120,
          chunkDelayInMs: delay,
        }) as ReadableStream<never>,
      });
    },
  });
}
