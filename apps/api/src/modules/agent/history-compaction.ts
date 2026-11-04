/**
 * What of a long conversation is replayed to the model.
 *
 * Every turn used to replay the whole thread, every tool result in full, so a
 * session's tenth question paid for the nine before it, raw rows and all.
 * The stored transcript is untouched (it stays encrypted at rest per
 * `agent-message-parts.ts`); this only shapes the copy sent to the provider:
 *
 *  - at most `MAX_REPLAYED_MESSAGES` messages, cut at a user turn so the
 *    replay never starts with an orphaned answer;
 *  - tool results of turns before the last `KEEP_RESULTS_TURNS` user turns
 *    are replaced by a short stub. The call and its arguments stay, so the
 *    model still knows what it looked up and can look again; the text of
 *    each answer stays too, and it already states the figures.
 *
 * The trailing turn is never touched: an approval continuation resumes it,
 * and its signed approval parts must reach the SDK exactly as stored.
 *
 * Import-free, so Jest can load it.
 */

import { OMITTED_RESULT } from './tool-output-compact';

export const MAX_REPLAYED_MESSAGES = 16;
export const KEEP_RESULTS_TURNS = 2;

interface MessageLike {
  id: string;
  role: string;
  parts: unknown[];
}

function isToolPart(part: unknown): part is Record<string, unknown> {
  if (typeof part !== 'object' || part === null) return false;
  const type = (part as { type?: unknown }).type;
  return (
    typeof type === 'string' &&
    (type.startsWith('tool-') || type === 'dynamic-tool')
  );
}

/** A tool part whose result is replaced by the stub. */
function stubResult(part: unknown): unknown {
  if (!isToolPart(part) || part.state !== 'output-available') return part;
  return { ...part, output: OMITTED_RESULT };
}

/** Index of the first message kept: the window start, moved to a user turn. */
function windowStart(messages: readonly MessageLike[]): number {
  let start = Math.max(0, messages.length - MAX_REPLAYED_MESSAGES);
  while (start < messages.length - 1 && messages[start].role !== 'user') {
    start += 1;
  }
  return start;
}

/** Index of the user turn from which results are kept in full. */
function keepResultsFrom(messages: readonly MessageLike[]): number {
  let seen = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== 'user') continue;
    seen += 1;
    if (seen === KEEP_RESULTS_TURNS) return i;
  }
  return 0;
}

export interface CompactedHistory<T> {
  messages: T[];
  /** Messages left out of the replay (oldest first). */
  dropped: number;
  /** Tool results replaced by the stub. */
  stubbed: number;
}

export function compactHistory<T extends MessageLike>(
  messages: readonly T[],
): CompactedHistory<T> {
  const start = windowStart(messages);
  const window = messages.slice(start);
  const keepFrom = keepResultsFrom(window);
  const last = window.length - 1;
  let stubbed = 0;
  // Only assistant turns before the kept window, and never the last turn.
  const stale = (m: T, i: number) =>
    m.role === 'assistant' && i < Math.min(keepFrom, last);
  const out = window.map((m, i) => {
    if (!stale(m, i)) return m;
    const parts = m.parts.map((p) => {
      const next = stubResult(p);
      if (next !== p) stubbed += 1;
      return next;
    });
    return { ...m, parts };
  });
  return { messages: out, dropped: start, stubbed };
}

/** The text of a part, or empty for anything that isn't a text part. */
function textOf(part: unknown): string {
  if (typeof part !== 'object' || part === null) return '';
  const p = part as { type?: unknown; text?: unknown };
  return p.type === 'text' && typeof p.text === 'string' ? p.text : '';
}

/** The operator's own words, oldest first, for the tool router. */
export function userTexts(
  messages: readonly MessageLike[],
  last = 3,
): string[] {
  return messages
    .filter((m) => m.role === 'user')
    .slice(-last)
    .map((m) => m.parts.map(textOf).join(' ').trim());
}
