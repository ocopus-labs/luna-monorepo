import { ApiError, outcomeUnknown } from '@ocopus/client-core';

/**
 * RX-10: one idempotency key per transfer write attempt, kept across a
 * reload while its outcome is unresolved (the ORD-3b counter-attempt rule,
 * `$lib/pos/counter-attempt.ts`). A dispatch posts stock and issues a
 * challan number; a receive posts stock at the destination. If the answer
 * never came (network, timeout, 5xx), the next try must send the **same key
 * and the same body**, so the server replays the first result instead of
 * writing twice; so the pending attempt (key + exact body) is saved per
 * business, action and transfer in `localStorage` until the server has
 * answered.
 *
 * The API checks the key before anything else: a match is replayed, the
 * same key with another body is 409 `IDEMPOTENCY_KEY_REUSED` (it went
 * through under the first body). Errors raised before that lookup (401,
 * 403, 429) say nothing about the earlier try.
 */

export type TransferAction =
  'create' | 'approve' | 'cancel' | 'dispatch' | 'receive' | 'credit_note';

export type TransferFailureKind =
  /** No answer: it may or may not have been recorded. Retry the same request. */
  | 'unknown'
  /** The key already holds a result under another body: it went through. */
  | 'went-through'
  /** Refused before the key lookup while an earlier try is unresolved: keep the key. */
  | 'retry-later'
  /** Refused for this request, nothing recorded under the key: release it. */
  | 'refused';

export interface PendingTransferAttempt<Body> {
  readonly key: string;
  readonly body: Body;
  /** When the attempt was first sent (ms). */
  readonly at: number;
}

/** The subset of `Storage` this needs (tests pass a Map-backed one). */
export interface AttemptStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** An unresolved attempt older than this is dropped (the transfer has moved on). */
export const ATTEMPT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const PREFIX = 'ocopus:transfer-attempt';

export function attemptScope(
  businessId: string,
  action: TransferAction,
  transferId: string = 'new',
): string {
  return `${PREFIX}:${businessId}:${action}:${transferId}`;
}

function defaultStorage(): AttemptStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function readAttempt<Body>(
  scope: string,
  storage: AttemptStorage | null = defaultStorage(),
  now: number = Date.now(),
): PendingTransferAttempt<Body> | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(scope);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingTransferAttempt<Body>>;
    if (typeof parsed.key !== 'string' || typeof parsed.at !== 'number' || !('body' in parsed)) {
      storage.removeItem(scope);
      return null;
    }
    if (now - parsed.at > ATTEMPT_MAX_AGE_MS) {
      storage.removeItem(scope);
      return null;
    }
    return parsed as PendingTransferAttempt<Body>;
  } catch {
    return null;
  }
}

export function clearAttempt(
  scope: string,
  storage: AttemptStorage | null = defaultStorage(),
): void {
  try {
    storage?.removeItem(scope);
  } catch {
    // storage unavailable: nothing was kept
  }
}

function saveAttempt<Body>(
  scope: string,
  attempt: PendingTransferAttempt<Body>,
  storage: AttemptStorage | null,
): void {
  try {
    storage?.setItem(scope, JSON.stringify(attempt));
  } catch {
    // quota / private mode: the key still lives for this page
  }
}

export function transferFailureKind(failure: unknown, retrying: boolean): TransferFailureKind {
  if (outcomeUnknown(failure)) return 'unknown';
  const err = failure instanceof ApiError ? failure : null;
  if (err?.code === 'IDEMPOTENCY_KEY_REUSED') return 'went-through';
  if (!retrying) return 'refused';
  const status = err?.status ?? 0;
  return status === 401 || status === 403 || status === 429 ? 'retry-later' : 'refused';
}

export type AttemptOutcome<Result> =
  | { readonly ok: true; readonly result: Result; readonly retried: boolean }
  | { readonly ok: false; readonly kind: TransferFailureKind; readonly error: unknown };

/**
 * Send one write under its attempt: the pending one (same key, same body,
 * byte for byte) when an earlier try is unresolved, else a new key and
 * `build(key)`. The attempt is saved before the request leaves and kept
 * only while the outcome is unknown (or refused before the key lookup).
 */
export async function runAttempt<Body, Result>(
  scope: string,
  build: (key: string) => Body,
  send: (body: Body) => Promise<Result>,
  opts: {
    storage?: AttemptStorage | null;
    newKey?: () => string;
    now?: () => number;
  } = {},
): Promise<AttemptOutcome<Result>> {
  const storage = opts.storage === undefined ? defaultStorage() : opts.storage;
  const now = opts.now ?? Date.now;
  const pending = readAttempt<Body>(scope, storage, now());
  const attempt: PendingTransferAttempt<Body> = pending ?? {
    key: (opts.newKey ?? (() => crypto.randomUUID()))(),
    body: undefined as Body,
    at: now(),
  };
  const sent: PendingTransferAttempt<Body> = pending ?? { ...attempt, body: build(attempt.key) };
  saveAttempt(scope, sent, storage);
  try {
    const result = await send(sent.body);
    clearAttempt(scope, storage);
    return { ok: true, result, retried: !!pending };
  } catch (error) {
    const kind = transferFailureKind(error, !!pending);
    if (kind === 'refused' || kind === 'went-through') clearAttempt(scope, storage);
    return { ok: false, kind, error };
  }
}
