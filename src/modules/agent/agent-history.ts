/**
 * Merging a client turn into server-owned history.
 *
 * Import-free on purpose. `agent-chat.service.ts` pulls in the ESM-only `ai`
 * package, which the CommonJS Jest transform cannot load at all, so the rules
 * that decide what a client is allowed to contribute to a conversation would
 * otherwise be untestable — see `tool-router.core.ts` and `session-registry.ts`
 * for the same split. These rules are a security boundary; they need tests more
 * than the SDK wiring around them does.
 */

/** Minimal UIMessage shape — enough to merge without depending on the SDK. */
export interface HistoryMessage {
  id: string;
  role: 'user' | 'assistant';
  parts: unknown[];
}

interface ToolPartLike {
  type: string;
  toolCallId?: string;
  state?: string;
  input?: unknown;
  approval?: { id?: string; approved?: boolean };
}

function isToolPart(part: unknown): part is ToolPartLike {
  if (typeof part !== 'object' || part === null) return false;
  const type = (part as { type?: unknown }).type;
  return (
    typeof type === 'string' &&
    (type.startsWith('tool-') || type === 'dynamic-tool')
  );
}

/**
 * Structural equality for tool inputs.
 *
 * `JSON.stringify` comparison would be key-order sensitive, and the client
 * round-trips the part through JSON, so key order is not guaranteed to survive.
 * A false mismatch here silently drops a legitimate approval.
 */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((item, i) => deepEqual(item, b[i]));
  }
  if (typeof a === 'object') {
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    const aKeys = Object.keys(ao);
    const bKeys = Object.keys(bo);
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every(
      (k) =>
        Object.prototype.hasOwnProperty.call(bo, k) && deepEqual(ao[k], bo[k]),
    );
  }
  return false;
}

/** Tool calls in a persisted assistant turn that are waiting on an answer. */
export function pendingApprovalCallIds(message: HistoryMessage): Set<string> {
  const ids = new Set<string>();
  for (const part of message.parts) {
    if (
      isToolPart(part) &&
      part.state === 'approval-requested' &&
      typeof part.toolCallId === 'string'
    ) {
      ids.add(part.toolCallId);
    }
  }
  return ids;
}

export interface MergeResult {
  parts: unknown[];
  /** How many pending calls the client actually answered. */
  applied: number;
  /**
   * Parts the client sent that were discarded. Non-zero means either a client
   * bug or a forgery attempt; the caller logs it either way.
   */
  rejected: number;
}

/**
 * Fold a client's approval answers into the assistant turn the server stored.
 *
 * The server's copy is the base, and a client part replaces its counterpart
 * only when all three hold:
 *
 *   1. the server's part is genuinely waiting on approval,
 *   2. `toolCallId` matches, and
 *   3. `input` is byte-for-byte what the server recorded.
 *
 * Everything else the client sent is dropped — added text, extra tool parts,
 * fabricated `output-available` results for calls that never ran. Without (3) a
 * client could answer "approve" to a refund of ₹450 while swapping the amount
 * to ₹45,000; the SDK's HMAC over the approval would still verify, because it
 * signs the approval, not the transcript the model is replayed.
 */
export function mergeApprovalResponses(
  persisted: HistoryMessage,
  incomingParts: unknown[],
): MergeResult {
  const pending = pendingApprovalCallIds(persisted);
  if (pending.size === 0) {
    return {
      parts: persisted.parts,
      applied: 0,
      rejected: incomingParts.length,
    };
  }

  const answers = new Map<string, ToolPartLike>();
  let rejected = 0;

  for (const part of incomingParts) {
    if (!isToolPart(part) || typeof part.toolCallId !== 'string') {
      rejected++;
      continue;
    }
    if (!pending.has(part.toolCallId)) {
      rejected++;
      continue;
    }
    answers.set(part.toolCallId, part);
  }

  let applied = 0;
  const parts = persisted.parts.map((part) => {
    if (!isToolPart(part) || typeof part.toolCallId !== 'string') return part;
    const answer = answers.get(part.toolCallId);
    if (!answer) return part;
    if (!deepEqual(answer.input, part.input)) {
      rejected++;
      return part;
    }
    applied++;
    return answer;
  });

  return { parts, applied, rejected };
}
