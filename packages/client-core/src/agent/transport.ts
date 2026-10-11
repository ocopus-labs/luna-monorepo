import type { UIMessageChunk } from 'ai';
import { toApiError } from '@ocopus/contract';

/**
 * The assistant's own transport (PRD 15 AI-FR-11, AI-FR-14, AI-FR-23;
 * contract v1.7 §4). It sends exactly one of the four allowed bodies, never a
 * transcript and never a tool part, reads the HTTP status and JSON `code`
 * before the stream, and reads mid-stream `error` parts as JSON codes. No
 * regular expression ever runs over error text.
 */

export type ChatBody =
  | { message: { role: 'user'; parts: { type: 'text'; text: string }[] } }
  | { regenerateFromMessageId: string }
  | {
      regenerateFromMessageId: string;
      message: { role: 'user'; parts: { type: 'text'; text: string }[] };
    }
  | { approvals: { toolCallId: string; approved: boolean }[] };

export function userMessageBody(text: string): ChatBody {
  return { message: { role: 'user', parts: [{ type: 'text', text }] } };
}

export function regenerateBody(messageId: string, replacementText?: string): ChatBody {
  return replacementText === undefined
    ? { regenerateFromMessageId: messageId }
    : {
        regenerateFromMessageId: messageId,
        message: { role: 'user', parts: [{ type: 'text', text: replacementText }] },
      };
}

export function approvalsBody(
  answers: readonly { toolCallId: string; approved: boolean }[],
): ChatBody {
  return { approvals: answers.map(({ toolCallId, approved }) => ({ toolCallId, approved })) };
}

/** A failure the assistant UI renders by `code`. */
export class AgentError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryAfterSeconds?: number;
  /** True when the stream had started (the turn is partly saved). */
  readonly midStream: boolean;
  /** The server's small `details` object (v1.8: `QUOTA_EXCEEDED` scope and reset). */
  readonly details?: Record<string, unknown>;

  constructor(init: {
    code: string;
    status: number;
    message?: string;
    retryAfterSeconds?: number;
    midStream?: boolean;
    details?: unknown;
  }) {
    super(init.message ?? init.code);
    this.name = 'AgentError';
    this.code = init.code;
    this.status = init.status;
    this.retryAfterSeconds = init.retryAfterSeconds;
    this.midStream = init.midStream ?? false;
    if (init.details && typeof init.details === 'object' && !Array.isArray(init.details)) {
      this.details = init.details as Record<string, unknown>;
    }
  }

  /** `QUOTA_EXCEEDED.details.scope`: whose allowance ran out. */
  get quotaScope(): 'business' | 'person' | null {
    const scope = this.details?.scope;
    return scope === 'business' || scope === 'person' ? scope : null;
  }
}

/** The code for an error of any origin. Network failures are `NETWORK`. */
export function agentErrorOf(error: unknown): AgentError {
  if (error instanceof AgentError) return error;
  if (error && typeof error === 'object' && 'status' in error) {
    const e = error as {
      status: number;
      code?: string;
      message?: string;
      retryAfterSeconds?: number;
      details?: unknown;
    };
    if (e.status === 0) return new AgentError({ code: 'NETWORK', status: 0, message: e.message });
    return new AgentError({
      code: e.code ?? codeForStatus(e.status),
      status: e.status,
      message: e.message,
      retryAfterSeconds: e.retryAfterSeconds,
      details: e.details,
    });
  }
  if (error instanceof DOMException && error.name === 'AbortError') {
    return new AgentError({ code: 'ABORTED', status: 0 });
  }
  return new AgentError({ code: 'NETWORK', status: 0, message: String(error) });
}

/** A codeless response: 403 is the role state (AI-FR-01), 429 a rate limit. */
export function codeForStatus(status: number): string {
  if (status === 403) return 'ROLE_REQUIRED';
  if (status === 404) return 'SESSION_NOT_FOUND';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 503) return 'NO_PROVIDER';
  if (status === 0) return 'NETWORK';
  return 'UNKNOWN';
}

/** A mid-stream `errorText` (v1.7: JSON with a `code`) → its code. */
export function parseStreamErrorText(errorText: string): { code: string; message: string } {
  try {
    const parsed: unknown = JSON.parse(errorText);
    if (parsed && typeof parsed === 'object') {
      const p = parsed as { code?: unknown; message?: unknown };
      if (typeof p.code === 'string') {
        return { code: p.code, message: typeof p.message === 'string' ? p.message : '' };
      }
    }
  } catch {
    // Not JSON: an older server or an SDK default sentence.
  }
  return { code: 'UNKNOWN', message: errorText };
}

/** Server-sent events → UI message chunks. `[DONE]` ends the stream. */
export function sseToChunks(body: ReadableStream<Uint8Array>): ReadableStream<UIMessageChunk> {
  const decoder = new TextDecoder();
  let buffer = '';
  const reader = body.getReader();
  return new ReadableStream<UIMessageChunk>({
    async pull(controller) {
      for (;;) {
        const boundary = buffer.indexOf('\n\n');
        if (boundary >= 0) {
          const event = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const data = event
            .split('\n')
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trimStart())
            .join('\n');
          if (!data) continue;
          if (data === '[DONE]') {
            controller.close();
            return;
          }
          try {
            controller.enqueue(JSON.parse(data) as UIMessageChunk);
            return;
          } catch {
            continue;
          }
        }
        const { value, done } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

export interface ChatRequestInit {
  url: string;
  body: ChatBody;
  signal?: AbortSignal;
  fetch?: typeof fetch;
  onUnauthorized?: () => void;
}

/**
 * POST a chat body. Resolves with the chunk stream once the server has
 * accepted it; rejects with an `AgentError` carrying the server's code for a
 * refusal before the stream opened.
 */
export async function postChat(init: ChatRequestInit): Promise<ReadableStream<UIMessageChunk>> {
  const doFetch = init.fetch ?? globalThis.fetch.bind(globalThis);
  let response: Response;
  try {
    response = await doFetch(init.url, {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify(init.body),
      signal: init.signal,
    });
  } catch (error) {
    throw agentErrorOf(error);
  }
  if (!response.ok) {
    if (response.status === 401) init.onUnauthorized?.();
    const body: unknown = await response.json().catch(() => null);
    const api = toApiError(response, body);
    throw new AgentError({
      code: api.code ?? codeForStatus(response.status),
      status: response.status,
      message: api.message,
      retryAfterSeconds: api.retryAfterSeconds,
      details: api.details,
    });
  }
  if (!response.body) throw new AgentError({ code: 'UNKNOWN', status: response.status });
  return sseToChunks(response.body);
}
