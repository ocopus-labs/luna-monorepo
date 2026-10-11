/**
 * What the fake AI provider says next, decided from the prompt alone.
 *
 * Deterministic so a test, an e2e run or a screenshot gets the same turn every
 * time, and import-free so it is unit-testable without the ESM `ai` package.
 * `fake-provider.ts` turns a plan into model stream parts.
 *
 * Triggers (case-insensitive, matched on the latest user message):
 *
 * | Say | Does |
 * |---|---|
 * | "low stock", "running low" | calls `get-low-stock-alerts` |
 * | "active orders", "open orders", "orders today" | calls `get-active-orders` |
 * | "cancel order ORD-1043" | calls `update-order-status` (pauses for approval) |
 * | "cancel orders ORD-1 and ORD-2" | two approvals in one turn |
 * | "fail" | calls `get-order` with an id that doesn't exist (tool error) |
 * | "provider error" | starts answering, then the provider drops |
 * | "slow" | a long answer streamed slowly (streaming screenshots) |
 * | "everything" | keeps calling tools at 25k tokens a step (`TURN_TOO_LARGE`) |
 * | anything else | a short plain answer |
 *
 * A tool the role can't reach is called through `invoke_tool` when only the
 * router is available, and answered in prose when neither is.
 */

export type FakePlan =
  | { kind: 'text'; text: string; chunkDelayMs: number }
  | {
      kind: 'tool';
      preface?: string;
      calls: { toolName: string; input: Record<string, unknown> }[];
      /** Reported input tokens for the step, overriding the estimate. */
      inputTokens?: number;
    }
  | { kind: 'provider-error'; partial: string };

/** The subset of a model prompt message the script reads. */
export interface FakePromptMessage {
  role: string;
  content: unknown;
}

const DEFAULT_DELAY_MS = 15;

/** Tokens a "heavy" step reports, so three steps pass the 60k ceiling. */
export const HEAVY_STEP_TOKENS = 25_000;
const SLOW_DELAY_MS = 120;

const INTRO =
  'I can look up orders, menu items, stock and tables, and make changes after you confirm them. What would you like to check?';

const SLOW_ANSWER = [
  'Yesterday was steady. Lunch carried most of the day, with the busiest hour between 1 and 2 pm, and dinner picked up after 8.',
  '',
  'A few things worth a look:',
  '- Paneer tikka and dal makhani were the two most ordered dishes.',
  '- Two takeaway orders waited more than 20 minutes before they were marked ready.',
  '- Table 6 was turned three times, more than any other table.',
  '',
  'Ask me about any of these and I will pull up the details.',
].join('\n');

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as unknown[])
    .map((part) =>
      isRecord(part) && part.type === 'text' && typeof part.text === 'string'
        ? part.text
        : '',
    )
    .join(' ');
}

/** Order references in a message: `ORD-1043`, `#1043`. */
function orderRefs(text: string): string[] {
  const refs = Array.from(text.matchAll(/\b(?:ORD-\d+|#\d+)\b/gi), (m) =>
    m[0].toUpperCase(),
  );
  return [...new Set(refs)];
}

function summariseToolResults(content: unknown): string {
  if (!Array.isArray(content)) return 'Done.';
  const lines: string[] = [];
  for (const part of content as unknown[]) {
    if (!isRecord(part) || part.type !== 'tool-result') continue;
    const output = isRecord(part.output) ? part.output : {};
    const type = output.type;
    if (type === 'execution-denied') {
      lines.push("Okay, I didn't do that. Nothing was changed.");
      continue;
    }
    if (type === 'error-text' || type === 'error-json') {
      lines.push(
        "That didn't work, so nothing was changed. The step above says why.",
      );
      continue;
    }
    const value = output.value;
    const rows =
      isRecord(value) && Array.isArray(value.rows)
        ? value.rows.length
        : Array.isArray(value)
          ? value.length
          : null;
    if (part.toolName === 'update-order-status') {
      lines.push('Done. The order is updated and the kitchen has been told.');
    } else if (rows === 0) {
      lines.push('There is nothing to report there right now.');
    } else if (rows !== null) {
      lines.push(
        `I found ${rows} ${rows === 1 ? 'entry' : 'entries'}. The details are in the result above.`,
      );
    } else {
      lines.push('Here is what I found. The details are in the result above.');
    }
  }
  return lines.length ? lines.join('\n\n') : 'Done.';
}

/**
 * Pick the tool name the model may actually call: the tool itself when it was
 * passed directly, `invoke_tool` when only the router can reach it.
 */
function reach(
  tools: ReadonlySet<string>,
  toolName: string,
  input: Record<string, unknown>,
): { toolName: string; input: Record<string, unknown> } | null {
  if (tools.has(toolName)) return { toolName, input };
  if (tools.has('invoke_tool')) {
    return {
      toolName: 'invoke_tool',
      input: { name: toolName, arguments: input },
    };
  }
  return null;
}

export function planFakeTurn(
  prompt: readonly FakePromptMessage[],
  toolNames: readonly string[],
): FakePlan {
  const tools = new Set(toolNames);
  const last = prompt[prompt.length - 1];

  const lastUserText = textOf(
    [...prompt].reverse().find((m) => m.role === 'user')?.content,
  ).toLowerCase();
  // "Everything": a turn that never settles, so the per-turn token ceiling
  // (BE-AI-07) is what ends it.
  if (lastUserText.includes('everything')) {
    const call = reach(tools, 'get-active-orders', {});
    if (call) {
      return {
        kind: 'tool',
        calls: [call],
        inputTokens: HEAVY_STEP_TOKENS,
      };
    }
  }

  // Tool results (or answered approvals) came back: close the turn in prose.
  if (last?.role === 'tool') {
    return {
      kind: 'text',
      text: summariseToolResults(last.content),
      chunkDelayMs: DEFAULT_DELAY_MS,
    };
  }

  const lastUser = [...prompt].reverse().find((m) => m.role === 'user');
  const said = textOf(lastUser?.content).trim();
  const lower = said.toLowerCase();

  if (lower.includes('provider error')) {
    return { kind: 'provider-error', partial: 'Let me check that for you. ' };
  }
  if (lower.includes('slow')) {
    return { kind: 'text', text: SLOW_ANSWER, chunkDelayMs: SLOW_DELAY_MS };
  }

  const refuse = (what: string): FakePlan => ({
    kind: 'text',
    text: `I can't ${what} with your role's permissions. Ask an owner or manager if you need it done.`,
    chunkDelayMs: DEFAULT_DELAY_MS,
  });

  if (lower.includes('cancel')) {
    const refs = orderRefs(said);
    const targets = refs.length ? refs : ['ORD-1043'];
    const calls = targets
      .slice(0, 2)
      .map((orderId) =>
        reach(tools, 'update-order-status', { orderId, status: 'cancelled' }),
      );
    if (calls.some((c) => c === null)) return refuse('cancel orders');
    return {
      kind: 'tool',
      preface:
        targets.length > 1
          ? `I'll cancel ${targets.slice(0, 2).join(' and ')}. Please confirm each one.`
          : `I'll cancel order ${targets[0]}. Please confirm.`,
      calls: calls,
    };
  }

  const read = (toolName: string, input: Record<string, unknown> = {}) => {
    const call = reach(tools, toolName, input);
    return call
      ? ({ kind: 'tool', calls: [call] } as FakePlan)
      : refuse('look that up');
  };

  if (lower.includes('fail')) return read('get-order', { orderId: 'ORD-0000' });
  if (/(low|running out|stock)/.test(lower))
    return read('get-low-stock-alerts');
  if (/(active|open|today'?s?) orders|orders (today|right now)/.test(lower)) {
    return read('get-active-orders');
  }

  return { kind: 'text', text: INTRO, chunkDelayMs: DEFAULT_DELAY_MS };
}

/** A short title for the auto-titler, from the first user words. */
export function fakeTitle(prompt: string): string {
  const firstLine =
    prompt.split('\n').find((l) => l.trim() && !/^title this/i.test(l)) ?? '';
  const words = firstLine
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .split(/\s+/);
  const title = words.slice(0, 5).join(' ');
  return title ? title[0].toUpperCase() + title.slice(1) : 'New conversation';
}

/** Split text into stream deltas: words with their trailing space. */
export function chunkText(text: string): string[] {
  return text.match(/\S+\s*|\s+/g) ?? [];
}
