/**
 * What a client may contribute to a server-owned conversation.
 *
 * Import-free on purpose. `agent-chat.service.ts` pulls in the ESM-only `ai`
 * package, which the CommonJS Jest transform cannot load at all, so the rules
 * that decide what a client is allowed to contribute to a conversation would
 * otherwise be untestable — see `tool-router.core.ts` and `session-registry.ts`
 * for the same split. These rules are a security boundary; they need tests more
 * than the SDK wiring around them does.
 *
 * Two rules live here (contract v1.7):
 *
 *  - **A user turn is text and nothing else** (BE-AI-02, AI-14). File and URL
 *    parts were passed straight to the SDK, which may download a URL server
 *    side; tool parts in a user turn were stored verbatim. Now only
 *    `{ type: 'text', text }` survives, within a size cap.
 *  - **An approval continuation is the answer and nothing else** (BE-AI-02,
 *    AI-07). The client says `{ toolCallId, approved }`; the server builds the
 *    `approval-responded` part from the copy it stored, signed approval and
 *    all. Until v1.7 the client's whole part was copied back, so it could
 *    fabricate an `output-available` result.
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
  approval?: Record<string, unknown> & { id?: string; approved?: boolean };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isToolPart(part: unknown): part is ToolPartLike {
  if (!isRecord(part)) return false;
  const type = part.type;
  return (
    typeof type === 'string' &&
    (type.startsWith('tool-') || type === 'dynamic-tool')
  );
}

/* -------------------------------------------------------------------------- *
 * User turns
 * -------------------------------------------------------------------------- */

/**
 * Cap on a user turn's text. A question, not a document: the old limit was the
 * 5 MB body limit, and every byte is replayed (and billed) on every later turn.
 */
export const MAX_USER_TEXT_CHARS = 8_000;

/** Cap on parts in one user turn; the composer sends one. */
export const MAX_USER_PARTS = 20;

export interface TextPart {
  type: 'text';
  text: string;
}

export type UserPartsResult =
  { ok: true; parts: TextPart[] } | { ok: false; reason: string };

/**
 * Validate and normalise a user turn's parts.
 *
 * Rebuilds each part rather than passing it through, so an extra field on an
 * otherwise valid text part (`providerMetadata`, a stray `url`) never reaches
 * storage or the model.
 */
export function validateUserParts(parts: unknown): UserPartsResult {
  if (!Array.isArray(parts) || parts.length === 0) {
    return { ok: false, reason: 'A message needs at least one text part.' };
  }
  if (parts.length > MAX_USER_PARTS) {
    return { ok: false, reason: 'A message has too many parts.' };
  }

  const clean: TextPart[] = [];
  let total = 0;
  for (const part of parts as unknown[]) {
    if (
      !isRecord(part) ||
      part.type !== 'text' ||
      typeof part.text !== 'string'
    ) {
      return {
        ok: false,
        reason:
          'Only text can be sent to the assistant. Approvals go in `approvals`.',
      };
    }
    total += part.text.length;
    clean.push({ type: 'text', text: part.text });
  }

  if (!clean.some((p) => p.text.trim().length > 0)) {
    return { ok: false, reason: 'A message cannot be empty.' };
  }
  if (total > MAX_USER_TEXT_CHARS) {
    return {
      ok: false,
      reason: `A message can be at most ${MAX_USER_TEXT_CHARS.toLocaleString('en-IN')} characters.`,
    };
  }
  return { ok: true, parts: clean };
}

/* -------------------------------------------------------------------------- *
 * Approval continuations
 * -------------------------------------------------------------------------- */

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

export interface ApprovalAnswer {
  toolCallId: string;
  approved: boolean;
}

/** Records when an answer was given, beside the tool part (contract v1.7). */
export interface ApprovalDataPart {
  type: 'data-approval';
  id: string;
  data: { toolCallId: string; approved: boolean; answeredAt: string };
}

export type ApprovalPlan =
  | {
      outcome: 'ok';
      /** The stored turn with the answered parts rebuilt server-side. */
      parts: unknown[];
      answers: ApprovalAnswer[];
      /** One per answer; already appended to `parts`. */
      dataParts: ApprovalDataPart[];
    }
  /** Nothing is waiting (already answered, superseded, or never asked). */
  | { outcome: 'nothing-pending' }
  /** An answer names a call that is not pending — a stale client. */
  | { outcome: 'unknown-call'; toolCallId: string }
  /** Not every pending call was answered, or one was answered twice. */
  | { outcome: 'incomplete'; missing: string[]; duplicated: string[] };

/**
 * Apply the client's answers to the assistant turn the server stored.
 *
 * Only `approved` is taken from the client. The part itself — type, input,
 * the signed approval request — is the server's copy, moved to
 * `approval-responded`; any `output` or `errorText` is dropped, because a
 * pending call has neither and the client has no business supplying one.
 *
 * Every pending call must be answered in the same continuation. The SDK runs
 * the approved calls when the model resumes, and resuming with one call still
 * `approval-requested` would leave it orphaned — answerable by nobody, since
 * the claim on its siblings already consumed the turn.
 */
/** What a dangling approved call reads as to the model and the operator. */
export const UNRECORDED_OUTCOME_TEXT =
  "This action was approved but its result wasn't recorded. Check the order or payment before trying again.";

/**
 * Close approved calls whose outcome was never stored.
 *
 * An `approval-responded` part with no result in any turn *other than* the one
 * being resumed right now means the tool may or may not have run (the result
 * was lost to a persistence failure or a dropped stream). Replaying it as
 * pending would make the provider reject the transcript, or the model re-run
 * the money action. It becomes `output-error` with a sentence telling the
 * operator to check before retrying. Mutates in place; returns how many.
 */
export function settleDanglingApprovals(
  messages: HistoryMessage[],
  exceptIndex = -1,
): number {
  let settled = 0;
  messages.forEach((message, index) => {
    if (index === exceptIndex || message.role !== 'assistant') return;
    message.parts = message.parts.map((part) => {
      if (!isToolPart(part) || part.state !== 'approval-responded') return part;
      settled++;
      return {
        ...part,
        state: 'output-error',
        errorText: UNRECORDED_OUTCOME_TEXT,
      };
    });
  });
  return settled;
}

export function applyApprovalAnswers(
  persisted: HistoryMessage,
  answers: readonly ApprovalAnswer[],
  answeredAt: Date,
): ApprovalPlan {
  const pending = pendingApprovalCallIds(persisted);
  if (pending.size === 0) return { outcome: 'nothing-pending' };

  const byId = new Map<string, boolean>();
  const duplicated: string[] = [];
  for (const answer of answers) {
    if (!pending.has(answer.toolCallId)) {
      return { outcome: 'unknown-call', toolCallId: answer.toolCallId };
    }
    if (byId.has(answer.toolCallId)) duplicated.push(answer.toolCallId);
    byId.set(answer.toolCallId, answer.approved);
  }
  const missing = [...pending].filter((id) => !byId.has(id));
  if (missing.length || duplicated.length) {
    return { outcome: 'incomplete', missing, duplicated };
  }

  const stamp = answeredAt.toISOString();
  const dataParts: ApprovalDataPart[] = [];
  const parts = persisted.parts.map((part) => {
    if (
      !isToolPart(part) ||
      part.state !== 'approval-requested' ||
      typeof part.toolCallId !== 'string'
    ) {
      return part;
    }
    const approved = byId.get(part.toolCallId);
    if (approved === undefined) return part;

    dataParts.push({
      type: 'data-approval',
      id: part.toolCallId,
      data: { toolCallId: part.toolCallId, approved, answeredAt: stamp },
    });

    // Rebuilt from the stored part. `output`/`errorText` are dropped rather
    // than spread: the SDK schema forbids them on `approval-responded`.
    const {
      output: _o,
      errorText: _e,
      ...rest
    } = part as ToolPartLike & {
      output?: unknown;
      errorText?: unknown;
    };
    void _o;
    void _e;
    return {
      ...rest,
      state: 'approval-responded',
      approval: { ...(part.approval ?? {}), approved },
    };
  });

  return {
    outcome: 'ok',
    parts: [...parts, ...dataParts],
    answers: [...byId].map(([toolCallId, approved]) => ({
      toolCallId,
      approved,
    })),
    dataParts,
  };
}
