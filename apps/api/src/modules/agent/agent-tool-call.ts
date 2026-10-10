/**
 * Reading tool calls back out of a finished assistant turn.
 *
 * The AI SDK writes each call into the message's `parts` array as it happens,
 * so by the time the stream ends the transcript already describes every call,
 * its input, its approval answer and its result. `AgentToolCall` exists because
 * that array is a bad thing to query: it is JSON inside a row keyed by session,
 * and the question compliance actually asks — "what did the assistant change in
 * this business, and who approved it" — would mean unpacking every message of
 * every session to answer.
 *
 * Pure and import-free so it can be unit-tested without the ESM `ai` package.
 */

/** Part states the SDK emits for a tool call, in the order they occur. */
export type ToolCallState =
  | 'input-streaming'
  | 'input-available'
  | 'approval-requested'
  | 'approval-responded'
  | 'output-available'
  | 'output-denied'
  | 'output-error';

export interface ExtractedToolCall {
  toolCallId: string;
  toolName: string;
  state: ToolCallState;
  input?: unknown;
  errorText?: string;
  /** True when the destructive gate paused this call for a human. */
  requiredApproval: boolean;
  /** Undefined until answered; false means the operator rejected it. */
  approved?: boolean;
}

/**
 * A description of what a call returned, rather than the return value.
 *
 * Deliberately not the payload. The full output is already persisted verbatim
 * in `AgentMessage.parts`, and a tool result can carry customer PII that the
 * `Customer` table keeps encrypted at rest — copying it into a second,
 * unencrypted table would double that exposure to buy nothing the audit
 * question needs. "Returned a table of 24 rows" is what an auditor is reading
 * this row for.
 */
export interface ToolOutputSummary {
  kind: string;
  title?: string;
  rowCount?: number;
  fieldCount?: number;
  pointCount?: number;
  /** Serialized size, so an outsized result is visible without storing it. */
  bytes: number;
}

/* -------------------------------------------------------------------------- *
 * PII redaction
 * -------------------------------------------------------------------------- */

/**
 * Input keys whose values are personal data.
 *
 * Redacted from the persisted input for the same reason the output is
 * summarised: `create-customer` carries a phone number and an address, and the
 * `Customer` model encrypts exactly those fields. An audit row saying a
 * customer was created with `phone: [redacted]` answers "what did the
 * assistant do" without minting a plaintext copy of the thing the schema went
 * to some trouble to protect.
 */
const PII_KEYS = new Set([
  // A person's name (BE-CUS-51). `name` also covers non-person names (an
  // item, a category); over-redacting those costs an audit detail, not data.
  'name',
  'customername',
  'fullname',
  'phone',
  'phonenumber',
  'customerphone',
  'email',
  'customeremail',
  'address',
  'deliveryaddress',
  'billingaddress',
  'taxid',
  'to',
  'recipient',
  'recipients',
  'message',
  'body',
]);

const REDACTED = '[redacted]';

/** Cap on a persisted input, so one enormous argument cannot bloat the table. */
const MAX_INPUT_BYTES = 4_000;

function redactValue(value: unknown, depth: number): unknown {
  if (depth > 4) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] = PII_KEYS.has(key.toLowerCase())
        ? REDACTED
        : redactValue(inner, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * The tool input, with personal fields replaced by a marker.
 *
 * Keys are preserved so the row still shows *which* fields were set — that is
 * usually the audit-relevant fact, and it is not personal data.
 */
export function redactToolInput(input: unknown): unknown {
  if (input === undefined || input === null) return input;
  const redacted = redactValue(input, 0);
  const serialized = safeStringify(redacted);
  if (serialized && serialized.length > MAX_INPUT_BYTES) {
    return {
      truncated: true,
      bytes: serialized.length,
      preview: serialized.slice(0, 500),
    };
  }
  return redacted;
}

function safeStringify(value: unknown): string | null {
  try {
    return JSON.stringify(value) ?? null;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- *
 * Output summary
 * -------------------------------------------------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Describe a tool result without keeping it.
 *
 * Understands the B3 envelope (`kind: 'table' | 'record' | …`) and degrades to
 * a size for anything else, including the tools that have not been migrated.
 */
export function summarizeToolOutput(output: unknown): ToolOutputSummary | null {
  if (output === undefined) return null;

  const bytes = safeStringify(output)?.length ?? 0;

  if (!isRecord(output)) {
    return { kind: Array.isArray(output) ? 'array' : typeof output, bytes };
  }

  const kind = typeof output.kind === 'string' ? output.kind : 'object';
  const summary: ToolOutputSummary = { kind, bytes };

  if (typeof output.title === 'string') summary.title = output.title;
  if (Array.isArray(output.rows)) summary.rowCount = output.rows.length;
  if (Array.isArray(output.fields)) summary.fieldCount = output.fields.length;
  if (Array.isArray(output.points)) summary.pointCount = output.points.length;

  return summary;
}

/* -------------------------------------------------------------------------- *
 * Extraction
 * -------------------------------------------------------------------------- */

const TOOL_CALL_STATES: ReadonlySet<string> = new Set<ToolCallState>([
  'input-streaming',
  'input-available',
  'approval-requested',
  'approval-responded',
  'output-available',
  'output-denied',
  'output-error',
]);

/**
 * Tool parts arrive as `tool-<name>` for statically-typed tools and as
 * `dynamic-tool` (with `toolName`) for those discovered at runtime. The
 * assistant's are collected at runtime, so both shapes occur.
 */
function toolNameOf(part: Record<string, unknown>): string | null {
  if (typeof part.toolName === 'string' && part.toolName) return part.toolName;
  if (typeof part.type === 'string' && part.type.startsWith('tool-')) {
    return part.type.slice('tool-'.length);
  }
  return null;
}

export interface ToolCallRecord extends ExtractedToolCall {
  outputSummary: ToolOutputSummary | null;
}

/**
 * Every tool call in a finished assistant message.
 *
 * Calls still mid-flight (`input-streaming`) are included: an aborted turn
 * leaves them there, and a row saying a call was started and never finished is
 * more useful than no row at all.
 */
export function extractToolCalls(parts: unknown): ToolCallRecord[] {
  if (!Array.isArray(parts)) return [];

  const calls: ToolCallRecord[] = [];
  const seen = new Set<string>();

  for (const raw of parts) {
    if (!isRecord(raw)) continue;
    const state = raw.state;
    if (typeof state !== 'string' || !TOOL_CALL_STATES.has(state)) continue;

    const toolName = toolNameOf(raw);
    const toolCallId =
      typeof raw.toolCallId === 'string' ? raw.toolCallId : null;
    if (!toolName || !toolCallId) continue;

    // A resumed turn re-emits the whole message, so the same call can appear
    // twice; the later part is the more advanced state and wins.
    if (seen.has(toolCallId)) {
      const index = calls.findIndex((c) => c.toolCallId === toolCallId);
      if (index >= 0) calls.splice(index, 1);
    }
    seen.add(toolCallId);

    const approval = isRecord(raw.approval) ? raw.approval : undefined;

    calls.push({
      toolCallId,
      toolName,
      state: state as ToolCallState,
      input: redactToolInput(raw.input),
      ...(typeof raw.errorText === 'string'
        ? { errorText: raw.errorText }
        : {}),
      // An automatic approval was resolved server-side without anyone being
      // asked, so it is not the "a human paused and answered this" the audit
      // trail is recording.
      requiredApproval: Boolean(approval) && approval?.isAutomatic !== true,
      ...(typeof approval?.approved === 'boolean'
        ? { approved: approval.approved }
        : {}),
      outputSummary: summarizeToolOutput(raw.output),
    });
  }

  return calls;
}
