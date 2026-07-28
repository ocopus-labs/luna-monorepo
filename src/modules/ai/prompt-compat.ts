/**
 * Wire-format fixups applied to a prompt on its way to a provider.
 *
 * Import-free on purpose — `agent-chat.service.ts` pulls in the ESM-only `ai`
 * package, and the rule below is worth testing on its own. Same split as
 * `agent-history.ts` and `tool-router.core.ts`.
 */

/** Loose shape of a provider-level prompt message; enough to rewrite one. */
export interface PromptMessageLike {
  role: string;
  content: string | unknown[];
}

function isReasoningPart(part: unknown): boolean {
  if (typeof part !== 'object' || part === null) return false;
  const type = (part as { type?: unknown }).type;
  return type === 'reasoning' || type === 'reasoning-file';
}

/**
 * Drop the model's own reasoning from assistant turns.
 *
 * `@ai-sdk/openai-compatible` round-trips a reasoning part back to the provider
 * as `reasoning_content` on the assistant message. Cerebras rejects the field
 * outright:
 *
 *   400 `messages.2.assistant.reasoning_content: property ... is unsupported`
 *
 * which killed every tool-calling turn on that rung — step 1 streams reasoning
 * plus a tool call, and step 2 replays it. The same replay happens for any
 * stored turn whose reasoning we persisted, so a thread that once produced
 * reasoning stayed broken on reload.
 *
 * Stripping rather than flagging per provider: the chat-completions API is
 * stateless, none of the registry's providers require their own reasoning
 * handed back, and the text stays in the transcript for the operator to read —
 * it is only the wire copy that goes.
 *
 * An assistant message left with nothing (reasoning-only, e.g. an aborted turn)
 * is dropped rather than sent empty. Such a message can never carry a tool
 * call, so no tool result is orphaned by its removal.
 */
export function stripAssistantReasoning<T extends PromptMessageLike>(
  prompt: readonly T[],
): T[] {
  const out: T[] = [];

  for (const message of prompt) {
    if (message.role !== 'assistant' || !Array.isArray(message.content)) {
      out.push(message);
      continue;
    }

    const kept = message.content.filter((part) => !isReasoningPart(part));
    if (kept.length === message.content.length) {
      out.push(message);
      continue;
    }
    if (kept.length === 0) continue;

    out.push({ ...message, content: kept });
  }

  return out;
}
