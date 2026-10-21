/**
 * Client error reports (PostHog plan §1.11, PR 4) without the SDK's error
 * extension: posthog-js's `ErrorTrackingExtensions` only ships inside the
 * pre-bundled `extension-bundles` file, which doesn't tree-shake (measured:
 * +64 KB gz on the SDK chunk for every consented session). The app's own
 * listener (`$lib/analytics/errors.ts`) and SvelteKit's `handleError` hand
 * the gate an error's type, message and stack as plain strings; this turns
 * them into PostHog's `$exception_list` (raw stack frames, so PR 6's source
 * maps resolve them) on the way out, through `sanitizeEvent`, for the full
 * SDK and the lite transport alike.
 */

/** What the gate keeps of an error (strings only, captured when it happened). */
export interface ErrorHint {
  readonly type: string;
  readonly value: string;
  readonly stack: string;
  /** False for an uncaught error or rejection. */
  readonly handled: boolean;
  /** `onerror`, `onunhandledrejection`, `sveltekit`, `generic`. */
  readonly mechanism: string;
}

/** One stack frame as PostHog's error tracking reads it (`raw`, `web:javascript`). */
export interface RawFrame {
  filename: string;
  function: string;
  lineno?: number;
  colno?: number;
  in_app: boolean;
  platform: 'web:javascript';
}

const MAX_FRAMES = 50;
// V8: `    at fn (url:1:2)`, `    at url:1:2`, `    at async fn (url:1:2)`.
const V8 = /^\s*at (?:(?:async )?(.+?) \()?((?:[a-z][\w+.-]*:)?[^\s()]+?):(\d+):(\d+)\)?\s*$/i;
// Gecko / WebKit: `fn@url:1:2`, `@url:1:2`.
const GECKO = /^\s*(.*?)@(.+?):(\d+):(\d+)\s*$/;

/** Frames from an `Error.stack` (V8, Gecko or WebKit), innermost last as PostHog expects. */
export function parseStack(stack: string): RawFrame[] {
  const frames: RawFrame[] = [];
  for (const line of stack.split('\n')) {
    const m = V8.exec(line) ?? GECKO.exec(line);
    if (!m) continue;
    const [, fn, file, lineno, colno] = m;
    if (!file || file === 'native' || file === '<anonymous>') continue;
    frames.push({
      filename: file,
      function: (fn ?? '').trim() || '?',
      lineno: Number(lineno),
      colno: Number(colno),
      in_app: !/\/node_modules\/|\/\.vite\/deps\//.test(file),
      platform: 'web:javascript',
    });
    if (frames.length >= MAX_FRAMES) break;
  }
  return frames.reverse();
}

/** An error's type, message and stack as strings, safe to keep before consent is known. */
export function errorHint(error: unknown, handled: boolean, mechanism: string): ErrorHint {
  const e =
    error instanceof Error
      ? error
      : error && typeof error === 'object' && 'message' in error
        ? (error as { name?: unknown; message?: unknown; stack?: unknown })
        : null;
  const value = e
    ? String(e.message ?? '')
    : typeof error === 'string'
      ? error
      : 'Non-Error value thrown';
  return {
    type: (e && typeof e.name === 'string' && e.name) || 'Error',
    value: value.slice(0, 1_000),
    stack: e && typeof e.stack === 'string' ? e.stack.slice(0, 8_000) : '',
    handled,
    mechanism,
  };
}

/** `$exception_list` for a hint (scrubbed later by `sanitizeEvent`). */
export function exceptionList(hint: ErrorHint): Record<string, unknown>[] {
  const frames = parseStack(hint.stack);
  return [
    {
      type: hint.type,
      value: hint.value,
      mechanism: { handled: hint.handled, synthetic: false, type: hint.mechanism },
      ...(frames.length && { stacktrace: { type: 'raw', frames } }),
    },
  ];
}

/** Whether `v` is an `ErrorHint` (the gate's `__error` property). */
export function isErrorHint(v: unknown): v is ErrorHint {
  if (!v || typeof v !== 'object') return false;
  const h = v as Record<string, unknown>;
  return (
    typeof h.type === 'string' &&
    typeof h.value === 'string' &&
    typeof h.stack === 'string' &&
    typeof h.handled === 'boolean' &&
    typeof h.mechanism === 'string'
  );
}
